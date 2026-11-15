import { MAX_CRASH_FRAMES, MAX_CRASH_TEXT, type CrashFrame } from "@warmbuild/api/Crashes";
import { Option, Schema } from "effect";

// Reads a crash report in Apple's JSON format (.ips, bug_type 309): a one-line JSON header, then
// the report as one JSON document. macOS writes it for crashes in the Simulator too.

const optionalString = Schema.optional(Schema.String);
const optionalNumber = Schema.optional(Schema.Number);

export const IpsFrame = Schema.Struct({
  imageOffset: optionalNumber,
  imageIndex: optionalNumber,
  symbol: optionalString,
  symbolLocation: optionalNumber,
  sourceFile: optionalString,
  sourceLine: optionalNumber,
  inline: Schema.optional(Schema.Boolean),
});
export type IpsFrame = typeof IpsFrame.Type;

export const IpsThread = Schema.Struct({
  id: optionalNumber,
  name: optionalString,
  queue: optionalString,
  triggered: Schema.optional(Schema.Boolean),
  frames: Schema.optional(Schema.Array(IpsFrame)),
});
export type IpsThread = typeof IpsThread.Type;

export const IpsImage = Schema.Struct({
  base: optionalNumber,
  size: optionalNumber,
  uuid: optionalString,
  name: optionalString,
  path: optionalString,
  arch: optionalString,
  CFBundleShortVersionString: optionalString,
  CFBundleVersion: optionalString,
});
export type IpsImage = typeof IpsImage.Type;

export const IpsHeader = Schema.Struct({
  // "309" for a crash; some writers print it as a number.
  bug_type: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  incident_id: optionalString,
  app_name: optionalString,
  name: optionalString,
  bundleID: optionalString,
  os_version: optionalString,
  timestamp: optionalString,
});
export type IpsHeader = typeof IpsHeader.Type;

export const IpsBody = Schema.Struct({
  procName: optionalString,
  procPath: optionalString,
  captureTime: optionalString,
  modelCode: optionalString,
  cpuType: optionalString,
  osVersion: Schema.optional(Schema.Struct({ train: optionalString, build: optionalString })),
  bundleInfo: Schema.optional(
    Schema.Struct({
      CFBundleIdentifier: optionalString,
      CFBundleShortVersionString: optionalString,
      CFBundleVersion: optionalString,
    }),
  ),
  exception: Schema.optional(
    Schema.Struct({
      type: optionalString,
      signal: optionalString,
      codes: optionalString,
      subtype: optionalString,
      message: optionalString,
    }),
  ),
  termination: Schema.optional(
    Schema.Struct({
      namespace: optionalString,
      code: optionalNumber,
      indicator: optionalString,
      reasons: Schema.optional(Schema.Array(Schema.String)),
      byProc: optionalString,
    }),
  ),
  // Application Specific Information: per image, the messages it left (Swift's "Fatal error: …").
  asi: Schema.optional(Schema.Record(Schema.String, Schema.Array(Schema.String))),
  faultingThread: optionalNumber,
  // Every crash report has its threads; a report without them is not one this reads.
  threads: Schema.Array(IpsThread),
  lastExceptionBacktrace: Schema.optional(Schema.Array(IpsFrame)),
  usedImages: Schema.optional(Schema.Array(IpsImage)),
});
export type IpsBody = typeof IpsBody.Type;

export interface Ips {
  readonly header: IpsHeader;
  readonly body: IpsBody;
}

const decodeHeader = Schema.decodeUnknownOption(Schema.fromJsonString(IpsHeader));
const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(IpsBody));
const CRASH_BUG_TYPE = "309";

// null for anything but a JSON crash report (spin and hang reports, older text reports).
export const parseIps = (text: string): Ips | null => {
  const newline = text.indexOf("\n");
  if (newline < 0) return null;
  const header = Option.getOrUndefined(decodeHeader(text.slice(0, newline)));
  if (!header || String(header.bug_type) !== CRASH_BUG_TYPE) return null;
  const body = Option.getOrUndefined(decodeBody(text.slice(newline + 1)));
  return body ? { header, body } : null;
};

// Images Xcode supplies to tests (copied into a UI test runner's bundle) are not the job's own
// code.
const XCODE_IMAGES = new RegExp(
  "^(XCTest|XCTestCore|XCTestSupport|XCUIAutomation|XCUnit|XCTAutomationSupport|" +
    "XCTestSwiftSupport|libXCTest.*|Testing|lib_Testing.*|libswift.*|libclang_rt.*|" +
    "libMainThreadChecker\\.dylib|libLogRedirect\\.dylib|libViewDebuggerSupport\\.dylib)$",
);
// Where the Simulator and macOS keep their own images.
const SYSTEM_PATH = new RegExp(
  "^(/System/|/usr/lib/|/usr/libexec/|/Library/Developer/CoreSimulator/Volumes/|" +
    "/Volumes/VOLUME/|/Applications/Xcode[^/]*\\.app/|/Library/Apple/)",
);

// An image built by the job: inside an app or test bundle the Simulator installed, or in the build
// products; not the OS, the Simulator runtime or Xcode's test frameworks.
export const isOwnImage = (image: IpsImage): boolean => {
  const name = image.name ?? image.path?.split("/").pop() ?? "";
  if (!name || XCODE_IMAGES.test(name)) return false;
  const path = image.path ?? "";
  if (!path || SYSTEM_PATH.test(path) || path.includes("/Contents/Developer/")) return false;
  return true;
};

// Report fields hold 300 characters; thread and queue names, 100; a frame's symbol, 500.
const FIELD_CHARS = 300;
const NAME_CHARS = 100;
const SYMBOL_CHARS = 500;
// The reason names the first two messages the runtime left.
const MAX_REASON_MESSAGES = 2;

const UUID = /\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b/g;
const PATH = /(?:~|\/[^\s/:'"()]+)+\/([^\s/:'"()]+)/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
// Tokens this long with both digits and letters are ids, keys or hashes.
const OPAQUE_TOKEN = /[A-Za-z0-9+/_=-]{32,}/g;

const hidesOpaque = (token: string) => (/\d/.test(token) && /[A-Za-z]/.test(token) ? "…" : token);

// Text that leaves the runner: directories cut to the file name, long opaque tokens (ids, keys,
// hashes) and e-mail addresses replaced, one line, at most `max` characters.
export const scrub = (text: string, max = FIELD_CHARS) =>
  text
    .replace(/\s+/g, " ")
    .replace(PATH, "$1")
    .replace(EMAIL, "…@…")
    .replace(UUID, "…")
    .replace(OPAQUE_TOKEN, hidesOpaque)
    .trim()
    .slice(0, max);

// "EXC_CRASH (SIGABRT)".
export const exceptionOf = (body: IpsBody) => {
  const type = body.exception?.type ?? "unknown exception";
  const signal = body.exception?.signal;
  return signal ? `${type} (${signal})` : type;
};

// Why it ended: Swift's or the Objective-C runtime's message first, then the termination reason.
export const reasonOf = (body: IpsBody) => {
  const messages = Object.values(body.asi ?? {})
    .flat()
    .map((message) => message.trim())
    .filter(Boolean);
  const termination = body.termination;
  const reasons = termination?.reasons?.filter(Boolean) ?? [];
  const terminationReason =
    reasons.length > 0 ? [`${termination?.namespace ?? ""} ${reasons[0]}`.trim()] : [];
  // The indicator says little; it stands in only when nothing else does.
  const indicator =
    messages.length === 0 && reasons.length === 0 && termination?.indicator
      ? [termination.indicator]
      : [];
  const subtype = body.exception?.subtype ? [body.exception.subtype] : [];
  const parts = [
    ...messages.slice(0, MAX_REASON_MESSAGES),
    ...terminationReason,
    ...indicator,
    ...subtype,
  ];
  return scrub(parts.join(" · "));
};

export const crashingThread = (body: IpsBody): IpsThread | undefined =>
  body.threads[body.faultingThread ?? -1] ??
  body.threads.find((thread) => thread.triggered) ??
  body.threads[0];

// The frames the crash is about: the Objective-C exception's backtrace when there is one (the
// crashing thread then only shows the abort), else the crashing thread's.
export const crashingFrames = (body: IpsBody): ReadonlyArray<IpsFrame> => {
  if (body.lastExceptionBacktrace?.length) return body.lastExceptionBacktrace;
  return crashingThread(body)?.frames ?? [];
};

export const threadLabel = (body: IpsBody) => {
  const index = body.faultingThread ?? body.threads.findIndex((thread) => thread.triggered);
  const thread = crashingThread(body);
  return scrub(thread?.queue ?? thread?.name ?? `Thread ${index}`, NAME_CHARS);
};

// What symbolication found for one address: function, file name and line.
export interface Resolved {
  readonly symbol: string;
  readonly file: string | null;
  readonly line: number | null;
}

// Addresses are keyed as `${imageIndex}:${imageOffset}`.
export type Lookup = ReadonlyMap<string, Resolved>;
export const frameKey = (frame: IpsFrame) => `${frame.imageIndex ?? -1}:${frame.imageOffset ?? 0}`;

const baseName = (path: string | undefined) => (path ? path.split("/").pop()! : null);
const hex = (value: number) => `0x${value.toString(16)}`;
const imageOf = (body: IpsBody, frame: IpsFrame) => body.usedImages?.[frame.imageIndex ?? -1];

export const frameOf = (body: IpsBody, frame: IpsFrame, lookup: Lookup): CrashFrame => {
  const image = imageOf(body, frame);
  const module = scrub(image?.name ?? baseName(image?.path) ?? "???", FIELD_CHARS);
  const found = lookup.get(frameKey(frame));
  // The report's own name (from the binary's symbol table) unless atos found one with a line.
  const symbol = found?.symbol ?? frame.symbol ?? hex(frame.imageOffset ?? 0);
  const file = found?.file ?? baseName(frame.sourceFile);
  const line = found?.line ?? frame.sourceLine ?? null;
  return {
    module,
    symbol: symbol.slice(0, SYMBOL_CHARS),
    file: file && file !== "<compiler-generated>" ? scrub(file, FIELD_CHARS) : null,
    line: file && line !== null && line > 0 ? line : null,
    own: image ? isOwnImage(image) : false,
  };
};

export const topFrames = (body: IpsBody, lookup: Lookup) =>
  crashingFrames(body)
    .slice(0, MAX_CRASH_FRAMES)
    .map((frame) => frameOf(body, frame, lookup));

// ---- The report as text

// Column widths of a frame line, as Xcode's Organizer lays them out.
const INDEX_WIDTH = 4;
const MODULE_WIDTH = 32;
const ADDRESS_WIDTH = 18;
// Room kept for the "left out" line when blocks are cut.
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
) =>
  [title, ...frames.map((frame, index) => frameLine(body, frame, index, lookup))].join("\n");

const threadTitle = (thread: IpsThread, index: number, crashed: number) => {
  const name = thread.name ? scrub(thread.name, NAME_CHARS) : "";
  const queue = thread.queue ? `Dispatch queue: ${scrub(thread.queue, NAME_CHARS)}` : "";
  const label = [name, queue].filter(Boolean).join("  ");
  const state = index === crashed ? " Crashed" : "";
  return `Thread ${index}${state}:${label ? `: ${label}` : ""}`;
};

// The exception's backtrace, then the crashing thread, then the others in order.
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

// The whole report as text, symbolicated, the way Xcode's Organizer shows one: header, the
// exception, every thread's frames, the binary images by name and UUID. No paths, registers or
// instruction bytes. Threads after the crashing one are cut when the text grows past the limit.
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
