import { CACHING_NOTE, TARGET_IN } from "@warmbuild/api/ci-report/cacheability";
import {
  cacheLine,
  type CachingNote,
  type LogSection,
} from "@warmbuild/xcode/activity-log-section";
import { type ActivityLog } from "@warmbuild/xcode/activity-log";
import { compilerCrashNotes } from "@warmbuild/xcode/compiler-crash";
import { typecheckNotes } from "@warmbuild/xcode/typecheck-notes";
import type { XcresultBuildLog } from "@warmbuild/xcode/xcresult";
import { APPLE_EPOCH_SECONDS } from "./apple-epoch.ts";

type XcresultSection = NonNullable<XcresultBuildLog["subsections"]>[number];

const FIRST_LINE_CHARS = 2000;
const CACHING_NOTE_CHARS = 600;

const firstLine = (text: string | undefined) =>
  (text ?? "").split(/\r?\n/, 1)[0]!.slice(0, FIRST_LINE_CHARS).trim();

const outputOf = (section: XcresultSection) =>
  section.commandInvocationDetails?.emittedOutput ?? "";

const sectionCachingNotes = (section: XcresultSection): Array<CachingNote> => {
  const command = section.commandInvocationDetails?.commandDetails ?? section.title ?? "";
  const commandTarget = TARGET_IN.exec(command)?.[1] ?? "";
  return outputOf(section)
    .split(/\r\n|\r|\n/)
    .filter((line) => CACHING_NOTE.test(line))
    .map((message) => ({
      message: message.slice(0, CACHING_NOTE_CHARS),
      target: TARGET_IN.exec(message)?.[1] ?? commandTarget,
    }));
};

const xcresultAttachments = (section: XcresultSection) =>
  Object.fromEntries(
    (section.attachments ?? [])
      .filter((attachment) => attachment.uniformTypeIdentifier)
      .map((attachment) => [attachment.uniformTypeIdentifier!, attachment.data ?? ""]),
  );

const xcresultTask = (section: XcresultSection): LogSection => {
  const start = (section.startTime ?? 0) - APPLE_EPOCH_SECONDS;
  const output = outputOf(section);
  return {
    depth: 1,
    title: section.title ?? "",
    signature: firstLine(section.commandInvocationDetails?.commandDetails) || (section.title ?? ""),
    start,
    end: start + (section.duration ?? 0),
    head: cacheLine(output) ?? firstLine(output),
    attachments: xcresultAttachments(section),
    typecheck: typecheckNotes(output),
    compilerCrashes: compilerCrashNotes(output),
  };
};

export const activityLogFromXcresult = (log: XcresultBuildLog): ActivityLog => {
  const start = (log.startTime ?? 0) - APPLE_EPOCH_SECONDS;
  const sections = log.subsections ?? [];
  return {
    title: log.title ?? "",
    start,
    end: start + (log.duration ?? 0),
    complete: true,
    cachingNotes: sections.flatMap(sectionCachingNotes),
    sections: sections.map(xcresultTask),
  };
};
