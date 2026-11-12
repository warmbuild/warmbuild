import { MAX_CRASH_FRAMES, MAX_CRASH_TEXT, type CrashFrame } from "@warmbuild/api/Crashes";

// Reads a crash report in Apple's JSON format (.ips, bug_type 309): a one-line JSON header, then the
// report as one JSON document. macOS writes it for crashes in the Simulator too.

export interface IpsFrame {
  readonly imageOffset?: number;
  readonly imageIndex?: number;
  readonly symbol?: string;
  readonly symbolLocation?: number;
  readonly sourceFile?: string;
  readonly sourceLine?: number;
  readonly inline?: boolean;
}

export interface IpsThread {
  readonly id?: number;
  readonly name?: string;
  readonly queue?: string;
  readonly triggered?: boolean;
  readonly frames?: ReadonlyArray<IpsFrame>;
}

export interface IpsImage {
  readonly base?: number;
  readonly size?: number;
  readonly uuid?: string;
  readonly name?: string;
  readonly path?: string;
  readonly arch?: string;
  readonly CFBundleShortVersionString?: string;
  readonly CFBundleVersion?: string;
}

export interface IpsHeader {
  readonly bug_type?: string;
  readonly incident_id?: string;
  readonly app_name?: string;
  readonly name?: string;
  readonly bundleID?: string;
  readonly os_version?: string;
  readonly timestamp?: string;
}

export interface IpsBody {
  readonly procName?: string;
  readonly procPath?: string;
  readonly captureTime?: string;
  readonly modelCode?: string;
  readonly cpuType?: string;
  readonly osVersion?: { readonly train?: string; readonly build?: string };
  readonly bundleInfo?: { readonly CFBundleIdentifier?: string; readonly CFBundleShortVersionString?: string; readonly CFBundleVersion?: string };
  readonly exception?: { readonly type?: string; readonly signal?: string; readonly codes?: string; readonly subtype?: string; readonly message?: string };
  readonly termination?: { readonly namespace?: string; readonly code?: number; readonly indicator?: string; readonly reasons?: ReadonlyArray<string>; readonly byProc?: string };
  // Application Specific Information: per image, the messages it left (Swift's "Fatal error: …").
  readonly asi?: Readonly<Record<string, ReadonlyArray<string>>>;
  readonly faultingThread?: number;
  readonly threads?: ReadonlyArray<IpsThread>;
  readonly lastExceptionBacktrace?: ReadonlyArray<IpsFrame>;
  readonly usedImages?: ReadonlyArray<IpsImage>;
}

export interface Ips {
  readonly header: IpsHeader;
  readonly body: IpsBody;
}

// null for anything but a JSON crash report (spin and hang reports, older text reports).
export const parseIps = (text: string): Ips | null => {
  const nl = text.indexOf("\n");
  if (nl < 0) return null;
  try {
    const header = JSON.parse(text.slice(0, nl)) as IpsHeader;
    if (String(header.bug_type) !== "309") return null;
    const body = JSON.parse(text.slice(nl + 1)) as IpsBody;
    return body && Array.isArray(body.threads) ? { header, body } : null;
  } catch {
    return null;
  }
};

// Images Xcode supplies to tests (copied into a UI test runner's bundle) are not the job's own code.
const XCODE_IMAGES = /^(XCTest|XCTestCore|XCTestSupport|XCUIAutomation|XCUnit|XCTAutomationSupport|XCTestSwiftSupport|libXCTest.*|Testing|lib_Testing.*|libswift.*|libclang_rt.*|libMainThreadChecker\.dylib|libLogRedirect\.dylib|libViewDebuggerSupport\.dylib)$/;
// Where the Simulator and macOS keep their own images.
const SYSTEM_PATH = /^(\/System\/|\/usr\/lib\/|\/usr\/libexec\/|\/Library\/Developer\/CoreSimulator\/Volumes\/|\/Volumes\/VOLUME\/|\/Applications\/Xcode[^/]*\.app\/|\/Library\/Apple\/)/;

// An image built by the job: inside an app or test bundle the Simulator installed, or in the build
// products; not the OS, the Simulator runtime or Xcode's test frameworks.
export const isOwnImage = (image: IpsImage): boolean => {
  const name = image.name ?? image.path?.split("/").pop() ?? "";
  if (!name || XCODE_IMAGES.test(name)) return false;
  const path = image.path ?? "";
  if (!path || SYSTEM_PATH.test(path) || path.includes("/Contents/Developer/")) return false;
  return true;
};

// Text that leaves the runner: directories cut to the file name, long opaque tokens (ids, keys,
// hashes) and e-mail addresses replaced, one line, at most `max` characters.
export const scrub = (text: string, max = 300) =>
  text
    .replace(/\s+/g, " ")
    .replace(/(?:~|\/[^\s/:'"()]+)+\/([^\s/:'"()]+)/g, "$1")
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "…@…")
    .replace(/\b[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}\b/g, "…")
    .replace(/[A-Za-z0-9+/_=-]{32,}/g, (t) => (/\d/.test(t) && /[A-Za-z]/.test(t) ? "…" : t))
    .trim()
    .slice(0, max);

// "EXC_CRASH (SIGABRT)".
export const exceptionOf = (b: IpsBody) => {
  const type = b.exception?.type ?? "unknown exception";
  const signal = b.exception?.signal;
  return `${type}${signal ? ` (${signal})` : ""}`;
};

// Why it ended: Swift's or the Objective-C runtime's message first, then the termination reason.
export const reasonOf = (b: IpsBody) => {
  const asi = Object.values(b.asi ?? {}).flat().map((m) => m.trim()).filter(Boolean);
  const termination = b.termination;
  const reasons = termination?.reasons?.filter(Boolean) ?? [];
  const parts = [
    ...asi.slice(0, 2),
    ...(reasons.length ? [`${termination?.namespace ?? ""} ${reasons[0]}`.trim()] : []),
    ...(!asi.length && !reasons.length && termination?.indicator ? [termination.indicator] : []),
    ...(b.exception?.subtype ? [b.exception.subtype] : []),
  ];
  return scrub(parts.join(" · "));
};

// The frames the crash is about: the Objective-C exception's backtrace when there is one (the
// crashing thread then only shows the abort), else the crashing thread's.
export const crashingFrames = (b: IpsBody): ReadonlyArray<IpsFrame> => {
  if (b.lastExceptionBacktrace?.length) return b.lastExceptionBacktrace;
  return crashingThread(b)?.frames ?? [];
};

export const crashingThread = (b: IpsBody): IpsThread | undefined =>
  b.threads?.[b.faultingThread ?? -1] ?? b.threads?.find((t) => t.triggered) ?? b.threads?.[0];

export const threadLabel = (b: IpsBody) => {
  const index = b.faultingThread ?? b.threads?.findIndex((t) => t.triggered) ?? 0;
  const t = crashingThread(b);
  return scrub(t?.queue ?? t?.name ?? `Thread ${index}`, 100);
};

// What symbolication found for one address: function, file name and line.
export interface Resolved {
  readonly symbol: string;
  readonly file: string | null;
  readonly line: number | null;
}

// Addresses are keyed as `${imageIndex}:${imageOffset}`.
export type Lookup = ReadonlyMap<string, Resolved>;
export const frameKey = (f: IpsFrame) => `${f.imageIndex ?? -1}:${f.imageOffset ?? 0}`;

const baseName = (p: string | undefined) => (p ? p.split("/").pop()! : null);

export const frameOf = (b: IpsBody, f: IpsFrame, lookup: Lookup): CrashFrame => {
  const image = b.usedImages?.[f.imageIndex ?? -1];
  const module = scrub(image?.name ?? baseName(image?.path) ?? "???", 300);
  const found = lookup.get(frameKey(f));
  // The report's own name (from the binary's symbol table) unless atos found one with a line.
  const symbol = found?.symbol ?? f.symbol ?? `0x${(f.imageOffset ?? 0).toString(16)}`;
  const file = found?.file ?? baseName(f.sourceFile);
  const line = found?.line ?? (f.sourceLine ?? null);
  return {
    module,
    symbol: symbol.slice(0, 500),
    file: file && file !== "<compiler-generated>" ? scrub(file, 300) : null,
    line: file && line !== null && line > 0 ? line : null,
    own: image ? isOwnImage(image) : false,
  };
};

export const topFrames = (b: IpsBody, lookup: Lookup) => crashingFrames(b).slice(0, MAX_CRASH_FRAMES).map((f) => frameOf(b, f, lookup));

const hex = (n: number) => `0x${n.toString(16)}`;

const frameLine = (b: IpsBody, f: IpsFrame, i: number, lookup: Lookup) => {
  const image = b.usedImages?.[f.imageIndex ?? -1];
  const fr = frameOf(b, f, lookup);
  const address = image?.base !== undefined ? hex(image.base + (f.imageOffset ?? 0)) : "";
  const offset = lookup.has(frameKey(f)) || f.symbolLocation === undefined ? "" : ` + ${f.symbolLocation}`;
  const where = fr.file ? ` (${fr.file}${fr.line !== null ? `:${fr.line}` : ""})` : "";
  return `${String(i).padEnd(4)}${fr.module.padEnd(32)} ${address.padEnd(18)} ${fr.symbol}${offset}${where}`;
};

const formatTime = (t: string | undefined) => t ?? "";

// The whole report as text, symbolicated, the way Xcode's Organizer shows one: header, the
// exception, every thread's frames, the binary images by name and UUID. No paths, registers or
// instruction bytes. Threads after the crashing one are cut when the text grows past the limit.
export const crashText = (ips: Ips, lookup: Lookup, test: string | null): string => {
  const b = ips.body;
  const info = b.bundleInfo ?? {};
  const head = [
    `Process:             ${b.procName ?? ips.header.name ?? "?"}`,
    `Identifier:          ${info.CFBundleIdentifier ?? ips.header.bundleID ?? "?"}`,
    `Version:             ${info.CFBundleShortVersionString ?? "?"} (${info.CFBundleVersion ?? "?"})`,
    `Code Type:           ${b.cpuType ?? "?"}`,
    `Hardware Model:      ${b.modelCode ?? "?"}`,
    `OS Version:          ${b.osVersion ? `${b.osVersion.train ?? ""} (${b.osVersion.build ?? ""})` : (ips.header.os_version ?? "?")}`,
    `Date/Time:           ${formatTime(b.captureTime)}`,
    ...(test ? [`Test:                ${test}`] : []),
    "",
    `Exception Type:      ${exceptionOf(b)}`,
    ...(b.exception?.codes ? [`Exception Codes:     ${b.exception.codes}`] : []),
    ...(b.termination ? [`Termination Reason:  ${scrub(`${b.termination.namespace ?? ""} ${b.termination.code ?? ""} ${(b.termination.reasons ?? []).join(" · ") || (b.termination.indicator ?? "")}`, 500)}`] : []),
  ];
  const asi = Object.entries(b.asi ?? {});
  if (asi.length) {
    head.push("", "Application Specific Information:");
    for (const [, messages] of asi) for (const m of messages) head.push(scrub(m, 500));
  }
  const crashed = b.threads?.indexOf(crashingThread(b)!) ?? -1;
  head.push("", `Triggered by Thread: ${crashed}${crashingThread(b)?.queue ? `, Dispatch Queue: ${scrub(crashingThread(b)!.queue!, 100)}` : ""}`);

  const blocks: Array<string> = [];
  if (b.lastExceptionBacktrace?.length) {
    blocks.push(["Last Exception Backtrace:", ...b.lastExceptionBacktrace.map((f, i) => frameLine(b, f, i, lookup))].join("\n"));
  }
  // The crashing thread first.
  const order = (b.threads ?? []).map((t, i) => ({ t, i })).sort((x, y) => (x.i === crashed ? -1 : y.i === crashed ? 1 : x.i - y.i));
  for (const { t, i } of order) {
    const label = [t.name ? `${scrub(t.name, 100)}` : "", t.queue ? `Dispatch queue: ${scrub(t.queue, 100)}` : ""].filter(Boolean).join("  ");
    blocks.push([`Thread ${i}${i === crashed ? " Crashed" : ""}:${label ? `: ${label}` : ""}`, ...(t.frames ?? []).map((f, j) => frameLine(b, f, j, lookup))].join("\n"));
  }
  const images = [
    "Binary Images:",
    ...(b.usedImages ?? [])
      .filter((im) => im.base !== undefined && im.name)
      .map((im) => `${hex(im.base!).padStart(18)} - ${hex(im.base! + (im.size ?? 0)).padStart(18)} ${scrub(im.name!, 100)} ${im.arch ?? ""} <${im.uuid ?? "?"}>`),
  ].join("\n");

  let text = head.join("\n");
  let cut = 0;
  for (const block of blocks) {
    if (text.length + block.length + images.length + 200 > MAX_CRASH_TEXT) {
      cut++;
      continue;
    }
    text += `\n\n${block}`;
  }
  if (cut) text += `\n\n(${cut} more thread${cut === 1 ? "" : "s"} left out to fit)`;
  const tail = `\n\n${images}`;
  return (text.length + tail.length <= MAX_CRASH_TEXT ? text + tail : text).slice(0, MAX_CRASH_TEXT);
};
