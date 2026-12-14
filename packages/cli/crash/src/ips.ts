import { MAX_CRASH_FRAMES, type CrashFrame } from "@warmbuild/api/ci-report/crashes";
import { Option, Schema } from "effect";
import { IpsBody, type IpsFrame, IpsHeader, type IpsImage, type IpsThread } from "./ips-schema.ts";

export interface Ips {
  readonly header: IpsHeader;
  readonly body: IpsBody;
}

const decodeHeader = Schema.decodeUnknownOption(Schema.fromJsonString(IpsHeader));
const decodeBody = Schema.decodeUnknownOption(Schema.fromJsonString(IpsBody));
const CRASH_BUG_TYPE = "309";

export const parseIps = (text: string): Ips | null => {
  const newline = text.indexOf("\n");
  if (newline < 0) return null;
  const header = Option.getOrUndefined(decodeHeader(text.slice(0, newline)));
  if (!header || String(header.bug_type) !== CRASH_BUG_TYPE) return null;
  const body = Option.getOrUndefined(decodeBody(text.slice(newline + 1)));
  return body ? { header, body } : null;
};

// Xcode copies these into a UI test runner's bundle; they are not the job's own code.
const XCODE_IMAGES = new RegExp(
  "^(XCTest|XCTestCore|XCTestSupport|XCUIAutomation|XCUnit|XCTAutomationSupport|" +
    "XCTestSwiftSupport|libXCTest.*|Testing|lib_Testing.*|libswift.*|libclang_rt.*|" +
    "libMainThreadChecker\\.dylib|libLogRedirect\\.dylib|libViewDebuggerSupport\\.dylib)$",
);
const SYSTEM_PATH = new RegExp(
  "^(/System/|/usr/lib/|/usr/libexec/|/Library/Developer/CoreSimulator/Volumes/|" +
    "/Volumes/VOLUME/|/Applications/Xcode[^/]*\\.app/|/Library/Apple/)",
);

export const isOwnImage = (image: IpsImage): boolean => {
  const name = image.name ?? image.path?.split("/").pop() ?? "";
  if (!name || XCODE_IMAGES.test(name)) return false;
  const path = image.path ?? "";
  if (!path || SYSTEM_PATH.test(path) || path.includes("/Contents/Developer/")) return false;
  return true;
};

export const FIELD_CHARS = 300;
export const NAME_CHARS = 100;
export const SYMBOL_CHARS = 500;
const MAX_REASON_MESSAGES = 2;

const UUID = /\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b/g;
const PATH = /(?:~|\/[^\s/:'"()]+)+\/([^\s/:'"()]+)/g;
const EMAIL = /[\w.+-]+@[\w-]+\.[\w.-]+/g;
const OPAQUE_TOKEN = /[A-Za-z0-9+/_=-]{32,}/g;

const hidesOpaque = (token: string) => (/\d/.test(token) && /[A-Za-z]/.test(token) ? "…" : token);

// Text that leaves the runner: no directories, ids, keys, hashes or e-mail addresses.
export const scrub = (text: string, max = FIELD_CHARS) =>
  text
    .replace(/\s+/g, " ")
    .replace(PATH, "$1")
    .replace(EMAIL, "…@…")
    .replace(UUID, "…")
    .replace(OPAQUE_TOKEN, hidesOpaque)
    .trim()
    .slice(0, max);

export const exceptionOf = (body: IpsBody) => {
  const type = body.exception?.type ?? "unknown exception";
  const signal = body.exception?.signal;
  return signal ? `${type} (${signal})` : type;
};

export const reasonOf = (body: IpsBody) => {
  const messages = Object.values(body.asi ?? {})
    .flat()
    .map((message) => message.trim())
    .filter(Boolean);
  const termination = body.termination;
  const reasons = termination?.reasons?.filter(Boolean) ?? [];
  const terminationReason =
    reasons.length > 0 ? [`${termination?.namespace ?? ""} ${reasons[0]}`.trim()] : [];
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

// With an Objective-C exception the crashing thread only shows the abort.
export const crashingFrames = (body: IpsBody): ReadonlyArray<IpsFrame> => {
  if (body.lastExceptionBacktrace?.length) return body.lastExceptionBacktrace;
  return crashingThread(body)?.frames ?? [];
};

export const threadLabel = (body: IpsBody) => {
  const index = body.faultingThread ?? body.threads.findIndex((thread) => thread.triggered);
  const thread = crashingThread(body);
  return scrub(thread?.queue ?? thread?.name ?? `Thread ${index}`, NAME_CHARS);
};

export interface Resolved {
  readonly symbol: string;
  readonly file: string | null;
  readonly line: number | null;
}

export type Lookup = ReadonlyMap<string, Resolved>;
export const frameKey = (frame: IpsFrame) => `${frame.imageIndex ?? -1}:${frame.imageOffset ?? 0}`;

const baseName = (path: string | undefined) => (path ? path.split("/").pop()! : null);
export const hex = (value: number) => `0x${value.toString(16)}`;
export const imageOf = (body: IpsBody, frame: IpsFrame) =>
  body.usedImages?.[frame.imageIndex ?? -1];

const COMPILER_GENERATED = "<compiler-generated>";

const moduleOf = (image: IpsImage | undefined) =>
  scrub(image?.name ?? baseName(image?.path) ?? "???", FIELD_CHARS);

const sourceOf = (frame: IpsFrame, found: Resolved | undefined) => ({
  symbol: found?.symbol ?? frame.symbol ?? hex(frame.imageOffset ?? 0),
  file: found?.file ?? baseName(frame.sourceFile),
  line: found?.line ?? frame.sourceLine ?? null,
});

const shownFile = (file: string | null) =>
  file && file !== COMPILER_GENERATED ? scrub(file, FIELD_CHARS) : null;

const shownLine = (file: string | null, line: number | null) =>
  file && line !== null && line > 0 ? line : null;

export const frameOf = (body: IpsBody, frame: IpsFrame, lookup: Lookup): CrashFrame => {
  const image = imageOf(body, frame);
  const source = sourceOf(frame, lookup.get(frameKey(frame)));
  return {
    module: moduleOf(image),
    symbol: source.symbol.slice(0, SYMBOL_CHARS),
    file: shownFile(source.file),
    line: shownLine(source.file, source.line),
    own: image ? isOwnImage(image) : false,
  };
};

export const topFrames = (body: IpsBody, lookup: Lookup) =>
  crashingFrames(body)
    .slice(0, MAX_CRASH_FRAMES)
    .map((frame) => frameOf(body, frame, lookup));
