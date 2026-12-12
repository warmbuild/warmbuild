import { MAX_CRASH_TEXT } from "@warmbuild/api/ci-report/crashes";
import {
  crashingThread,
  exceptionOf,
  frameKey,
  frameOf,
  hex,
  imageOf,
  type Ips,
  type Lookup,
  NAME_CHARS,
  scrub,
  SYMBOL_CHARS,
} from "./ips.ts";
import type { IpsBody, IpsFrame, IpsImage, IpsThread } from "./ips-schema.ts";

const INDEX_WIDTH = 4;
const MODULE_WIDTH = 32;
const ADDRESS_WIDTH = 18;
const CUT_NOTE_ROOM = 200;

const frameLine = (body: IpsBody, frame: IpsFrame, index: number, lookup: Lookup) => {
  const image = imageOf(body, frame);
  const resolved = frameOf(body, frame, lookup);
  const address = image?.base !== undefined ? hex(image.base + (frame.imageOffset ?? 0)) : "";
  const symbolized = lookup.has(frameKey(frame)) || frame.symbolLocation === undefined;
  const offset = symbolized ? "" : ` + ${frame.symbolLocation}`;
  const lineSuffix = resolved.line !== null ? `:${resolved.line}` : "";
  const where = resolved.file ? ` (${resolved.file}${lineSuffix})` : "";
  const columns =
    `${String(index).padEnd(INDEX_WIDTH)}${resolved.module.padEnd(MODULE_WIDTH)} ` +
    `${address.padEnd(ADDRESS_WIDTH)} `;
  return `${columns}${resolved.symbol}${offset}${where}`;
};

const labelled = (label: string, value: string) => `${label}:`.padEnd(21) + value;

const osVersionOf = (ips: Ips) => {
  const version = ips.body.osVersion;
  if (!version) return ips.header.os_version ?? "?";
  return `${version.train ?? ""} (${version.build ?? ""})`;
};

const terminationLine = (body: IpsBody) => {
  const termination = body.termination;
  if (!termination) return [];
  const why = (termination.reasons ?? []).join(" · ") || (termination.indicator ?? "");
  const reason = `${termination.namespace ?? ""} ${termination.code ?? ""} ${why}`;
  return [labelled("Termination Reason", scrub(reason, SYMBOL_CHARS))];
};

const headerLines = (ips: Ips, test: string | null) => {
  const body = ips.body;
  const info = body.bundleInfo ?? {};
  const version = `${info.CFBundleShortVersionString ?? "?"} (${info.CFBundleVersion ?? "?"})`;
  return [
    labelled("Process", body.procName ?? ips.header.name ?? "?"),
    labelled("Identifier", info.CFBundleIdentifier ?? ips.header.bundleID ?? "?"),
    labelled("Version", version),
    labelled("Code Type", body.cpuType ?? "?"),
    labelled("Hardware Model", body.modelCode ?? "?"),
    labelled("OS Version", osVersionOf(ips)),
    labelled("Date/Time", body.captureTime ?? ""),
    ...(test ? [labelled("Test", test)] : []),
    "",
    labelled("Exception Type", exceptionOf(body)),
    ...(body.exception?.codes ? [labelled("Exception Codes", body.exception.codes)] : []),
    ...terminationLine(body),
  ];
};

const applicationInformation = (body: IpsBody) => {
  const messages = Object.values(body.asi ?? {}).flat();
  if (Object.keys(body.asi ?? {}).length === 0) return [];
  return [
    "",
    "Application Specific Information:",
    ...messages.map((message) => scrub(message, SYMBOL_CHARS)),
  ];
};

const triggeredLine = (body: IpsBody, crashed: number) => {
  const queue = crashingThread(body)?.queue;
  const dispatch = queue ? `, Dispatch Queue: ${scrub(queue, NAME_CHARS)}` : "";
  return ["", `Triggered by Thread: ${crashed}${dispatch}`];
};

const framesBlock = (
  title: string,
  body: IpsBody,
  frames: ReadonlyArray<IpsFrame>,
  lookup: Lookup,
) => [title, ...frames.map((frame, index) => frameLine(body, frame, index, lookup))].join("\n");

const threadTitle = (thread: IpsThread, index: number, crashed: number) => {
  const name = thread.name ? scrub(thread.name, NAME_CHARS) : "";
  const queue = thread.queue ? `Dispatch queue: ${scrub(thread.queue, NAME_CHARS)}` : "";
  const label = [name, queue].filter(Boolean).join("  ");
  const state = index === crashed ? " Crashed" : "";
  return `Thread ${index}${state}:${label ? `: ${label}` : ""}`;
};

const frameBlocks = (body: IpsBody, crashed: number, lookup: Lookup) => {
  const exception = body.lastExceptionBacktrace?.length
    ? [framesBlock("Last Exception Backtrace:", body, body.lastExceptionBacktrace, lookup)]
    : [];
  const threads = body.threads.map((thread, index) => ({ thread, index }));
  const ordered = [
    ...threads.filter((entry) => entry.index === crashed),
    ...threads.filter((entry) => entry.index !== crashed),
  ];
  const threadBlocks = ordered.map(({ thread, index }) =>
    framesBlock(threadTitle(thread, index, crashed), body, thread.frames ?? [], lookup),
  );
  return [...exception, ...threadBlocks];
};

const imageLine = (image: IpsImage) => {
  const start = hex(image.base!).padStart(ADDRESS_WIDTH);
  const end = hex(image.base! + (image.size ?? 0)).padStart(ADDRESS_WIDTH);
  const name = scrub(image.name!, NAME_CHARS);
  return `${start} - ${end} ${name} ${image.arch ?? ""} <${image.uuid ?? "?"}>`;
};

const binaryImages = (body: IpsBody) =>
  [
    "Binary Images:",
    ...(body.usedImages ?? [])
      .filter((image) => image.base !== undefined && image.name)
      .map(imageLine),
  ].join("\n");

export const crashText = (ips: Ips, lookup: Lookup, test: string | null): string => {
  const body = ips.body;
  const crashingIndex = crashingThread(body);
  const crashed = crashingIndex === undefined ? -1 : body.threads.indexOf(crashingIndex);
  const head = [
    ...headerLines(ips, test),
    ...applicationInformation(body),
    ...triggeredLine(body, crashed),
  ];
  const images = binaryImages(body);
  let text = head.join("\n");
  let cut = 0;
  for (const block of frameBlocks(body, crashed, lookup)) {
    if (text.length + block.length + images.length + CUT_NOTE_ROOM > MAX_CRASH_TEXT) {
      cut++;
      continue;
    }
    text += `\n\n${block}`;
  }
  if (cut > 0) text += `\n\n(${cut} more thread${cut === 1 ? "" : "s"} left out to fit)`;
  const tail = `\n\n${images}`;
  const whole = text.length + tail.length <= MAX_CRASH_TEXT ? text + tail : text;
  return whole.slice(0, MAX_CRASH_TEXT);
};
