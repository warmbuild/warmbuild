import { CACHING_NOTE } from "@warmbuild/api/ci-report/cacheability";
import type { CompilerCrashNote } from "./compiler-crash.ts";
import type { TypecheckNote } from "./typecheck-notes.ts";

export interface LogSection {
  readonly depth: number;
  readonly title: string;
  readonly signature: string;
  // Seconds since 2001-01-01, as Xcode records them.
  readonly start: number;
  readonly end: number;
  readonly head: string;
  readonly attachments: Readonly<Record<string, string>>;
  readonly typecheck?: ReadonlyArray<TypecheckNote>;
  readonly compilerCrashes?: ReadonlyArray<CompilerCrashNote>;
}

export interface CachingNote {
  readonly message: string;
  readonly target: string;
}

const CACHE_LINE = /^[ \t]*(Cache hit|Cache miss)[ \t]*$/m;
const HEAD_CHARS = 200;
const ATTACHMENT_IDENTIFIER = 0;
const ATTACHMENT_DATA = 3;

export const cacheLine = (text: string): string | undefined => {
  if (!text.includes("Cache ")) return undefined;
  return CACHE_LINE.exec(text.replace(/\r\n?/g, "\n"))?.[1];
};

export const isSection = (name: string) =>
  (name.startsWith("IDEActivityLog") && name.endsWith("Section")) ||
  name === "IDECommandLineBuildLog" ||
  name === "DBGConsoleLog";

export const cachingLines = (text: string) => {
  if (!/cach|-fcas-include-tree|Explicit modules is/i.test(text)) return [];
  return text.split(/\r\n|\r|\n/).filter((line) => CACHING_NOTE.test(line));
};

export const textOf = (value: unknown) => (typeof value === "string" ? value : "");
export const timeOf = (value: unknown) => (typeof value === "number" ? value : 0);

export const messageText = (value: unknown) =>
  value && typeof value === "object" && "message" in value ? String(value.message) : "";

export const attachmentsOf = (value: unknown): Record<string, string> => {
  const attachments = Array.isArray(value) ? (value as Array<unknown>) : [];
  const named = attachments.filter(
    (attachment): attachment is Array<unknown> =>
      Array.isArray(attachment) && typeof attachment[ATTACHMENT_IDENTIFIER] === "string",
  );
  return Object.fromEntries(
    named.map((attachment) => [
      attachment[ATTACHMENT_IDENTIFIER] as string,
      textOf(attachment[ATTACHMENT_DATA]),
    ]),
  );
};

export const headOf = (taskText: string) => {
  const newline = taskText.indexOf("\n");
  const firstLine = newline < 0 ? taskText : taskText.slice(0, newline);
  return cacheLine(taskText) ?? firstLine.slice(0, HEAD_CHARS).trim();
};
