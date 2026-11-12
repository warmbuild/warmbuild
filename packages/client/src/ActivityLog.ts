import { gunzipSync, constants as zlibConstants } from "node:zlib";
import { typecheckNotes, type TypecheckNote } from "./typecheck/Notes.ts";
import { CACHING_NOTE, TARGET_IN } from "@warmbuild/api/Cacheability";

// Reads Xcode's build logs (`Logs/Build/*.xcactivitylog`): gzip around SLF0, a token stream of
// integers, doubles, strings, arrays and class instances. Only titles, signatures, times and the
// target names are kept; the logs' text (command lines, output) is never returned.

type Token =
  | { readonly t: "int"; readonly v: number }
  | { readonly t: "double"; readonly v: number }
  | { readonly t: "null" }
  | { readonly t: "string"; readonly v: string }
  | { readonly t: "data"; readonly v: string }
  | { readonly t: "array"; readonly n: number }
  | { readonly t: "class"; readonly name: string }
  | { readonly t: "instance"; readonly name: string };

export class Truncated extends Error {
  constructor() {
    super("the log ends early");
  }
}

class Reader {
  private at = 0;
  private readonly classes: Array<string> = [];
  private readonly bytes: Buffer;
  constructor(bytes: Buffer) {
    this.bytes = bytes;
    if (bytes.toString("latin1", 0, 4) !== "SLF0") throw new Error("not an SLF0 log");
    this.at = 4;
  }

  get done() {
    return this.at >= this.bytes.length;
  }

  next(): Token {
    for (;;) {
      if (this.at >= this.bytes.length) throw new Truncated();
      const start = this.at;
      let end = start;
      while (end < this.bytes.length) {
        const c = this.bytes[end]!;
        const isHex = (c >= 48 && c <= 57) || (c >= 97 && c <= 102);
        if (!isHex) break;
        end++;
      }
      if (end >= this.bytes.length) throw new Truncated();
      const marker = String.fromCharCode(this.bytes[end]!);
      const raw = this.bytes.toString("latin1", start, end);
      this.at = end + 1;
      switch (marker) {
        case "#":
          return { t: "int", v: Number.parseInt(raw, 10) };
        case "^": {
          // Eight bytes, little endian, as hex.
          const b = Buffer.from(raw, "hex");
          return { t: "double", v: b.length === 8 ? b.readDoubleLE(0) : Number.NaN };
        }
        case "-":
          return { t: "null" };
        case '"': {
          const n = Number.parseInt(raw, 10);
          if (this.at + n > this.bytes.length) throw new Truncated();
          const v = this.bytes.toString("utf8", this.at, this.at + n);
          this.at += n;
          return { t: "string", v };
        }
        case "*": {
          // Length-prefixed bytes; attachments keep JSON here.
          const n = Number.parseInt(raw, 10);
          if (this.at + n > this.bytes.length) throw new Truncated();
          const v = this.bytes.toString("utf8", this.at, this.at + n);
          this.at += n;
          return { t: "data", v };
        }
        case "(":
          return { t: "array", n: Number.parseInt(raw, 10) };
        case "%": {
          const n = Number.parseInt(raw, 10);
          const name = this.bytes.toString("latin1", this.at, this.at + n);
          this.at += n;
          this.classes.push(name);
          continue;
        }
        case "@":
          return { t: "instance", name: this.classes[Number.parseInt(raw, 10) - 1] ?? "?" };
        default:
          throw new Error(`unexpected token ${JSON.stringify(marker)} at ${end}`);
      }
    }
  }
}

// One section of the log, flattened: depth 1 are the build's tasks.
export interface LogSection {
  readonly depth: number;
  readonly title: string;
  readonly signature: string;
  // Seconds since 2001-01-01, as Xcode records them.
  readonly start: number;
  readonly end: number;
  // `Cache hit` or `Cache miss` when the task printed one, otherwise the first line of its text (a
  // command description). The cache result follows the diagnostics a task replays or prints, so a
  // task with warnings has it further down.
  readonly head: string;
  // Attachments by identifier (e.g. com.apple.dt.ActivityLogSectionAttachment.TaskMetrics), their JSON.
  readonly attachments: Readonly<Record<string, string>>;
  // Type-check times and failures the compiler printed in this task (typecheck/Notes.ts).
  readonly typecheck?: ReadonlyArray<TypecheckNote>;
}

const CACHE_LINE = /^[ \t]*(Cache hit|Cache miss)[ \t]*$/m;
export const cacheLine = (text: string): string | undefined => (text.includes("Cache ") ? CACHE_LINE.exec(text.replace(/\r\n?/g, "\n"))?.[1] : undefined);

export interface ActivityLog {
  readonly title: string;
  readonly start: number;
  readonly end: number;
  // False when the file ends early (Xcode had not finished writing it): `sections` then holds the
  // sections that were complete.
  readonly complete: boolean;
  readonly sections: ReadonlyArray<LogSection>;
  // Warnings about the compilation cache, from any section's messages or text (planning warnings
  // come once per target on the build), with the target they name or the task they came from.
  readonly cachingNotes?: ReadonlyArray<{ readonly message: string; readonly target: string }>;
}

// The fields of IDEActivityLogSection in format 12 (Xcode 26): sectionType, domainType, title,
// signature, timeStartedRecording, timeStoppedRecording, subsections, text, messages, wasCancelled,
// isQuiet, wasFetchedFromCache, an int, subtitle, location, commandDetailDesc, uniqueIdentifier,
// localizedResultString, xcbuildSignature, attachments. Format 13 (Xcode 27) follows each section,
// the top one included, with an integer.
const SECTION_FIELDS = 20;
const SUBSECTIONS = 6;
const TEXT = 7;
const ATTACHMENTS = 19;
const UNIT_TEST_EXTRA = 6;

const isSection = (name: string) => (name.startsWith("IDEActivityLog") && name.endsWith("Section")) || name === "IDECommandLineBuildLog" || name === "DBGConsoleLog";

// Lines of a task's text that could be caching warnings.
const cachingLines = (text: string) => (/cach|-fcas-include-tree|Explicit modules is/i.test(text) ? text.split(/\r\n|\r|\n/).filter((l) => CACHING_NOTE.test(l)) : []);

class Parser {
  readonly sections: Array<LogSection> = [];
  readonly cachingNotes: Array<{ message: string; target: string }> = [];
  private readonly r: Reader;
  private readonly version: number;
  private depth = -1;
  constructor(r: Reader, version: number) {
    this.r = r;
    this.version = version;
  }

  value(): unknown {
    const token = this.r.next();
    switch (token.t) {
      case "int":
      case "double":
      case "string":
      case "data":
        return token.v;
      case "null":
      case "class":
        return null;
      case "array": {
        const out: Array<unknown> = [];
        for (let i = 0; i < token.n; i++) out.push(this.value());
        return out;
      }
      case "instance":
        return this.instance(token.name);
    }
  }

  private subsections(): unknown {
    const token = this.r.next();
    if (token.t !== "array") return null;
    for (let i = 0; i < token.n; i++) {
      const item = this.r.next();
      if (item.t !== "instance" || !isSection(item.name)) throw new Error(`unexpected subsection ${item.t}`);
      this.section(item.name);
      this.value();
    }
    return [];
  }

  private values(n: number) {
    for (let i = 0; i < n; i++) this.value();
  }

  private instance(name: string): unknown {
    if (isSection(name)) return this.section(name);
    switch (name) {
      // title, shortTitle, timeEmitted, rangeEnd, rangeStart, subMessages, severity, type, location,
      // categoryIdent, secondaryLocations, additionalDescription
      case "IDEActivityLogMessage":
      case "IDEDiagnosticActivityLogMessage":
      case "IDEClangDiagnosticActivityLogMessage": {
        const title = this.value();
        this.values(11);
        return { message: typeof title === "string" ? title : "" };
      }
      case "IDEActivityLogAnalyzerResultMessage":
        return this.values(13);
      case "IDEActivityLogAnalyzerControlFlowStepMessage":
      case "IDEActivityLogAnalyzerEventStepMessage":
        return this.values(15);
      case "DVTDocumentLocation":
        return this.values(2);
      case "DVTTextDocumentLocation":
        return this.values(9);
      case "IDEConsoleDocumentLocation":
      case "DVTMemberDocumentLocation":
        return this.values(3);
      case "IBDocumentMemberLocation":
        return this.values(4);
      // identifier, majorVersion, minorVersion, data
      case "IDEActivityLogSectionAttachment":
      case "IDEFoundation.IDEActivityLogSectionAttachment": {
        const a = [this.value(), this.value(), this.value(), this.value()];
        return a;
      }
      default:
        throw new Error(`unknown class ${name}`);
    }
  }

  section(kind: string): LogSection {
    this.depth++;
    const f: Array<unknown> = [];
    for (let i = 0; i < SECTION_FIELDS; i++) f.push(i === SUBSECTIONS && this.version >= 13 ? this.subsections() : this.value());
    if (kind === "IDEActivityLogUnitTestSection") this.values(UNIT_TEST_EXTRA);
    this.depth--;
    const text = str(f[TEXT]);
    const newline = text.indexOf("\n");
    const attachments = Array.isArray(f[ATTACHMENTS]) ? (f[ATTACHMENTS] as Array<unknown>) : [];
    void f[SUBSECTIONS];
    const section: LogSection = {
      depth: this.depth + 1,
      title: str(f[2]),
      signature: str(f[3]),
      start: typeof f[4] === "number" ? f[4] : 0,
      end: typeof f[5] === "number" ? f[5] : 0,
      head: cacheLine(text) ?? (newline < 0 ? text : text.slice(0, newline)).slice(0, 200).trim(),
      attachments: Object.fromEntries(
        attachments
          .filter((a): a is Array<unknown> => Array.isArray(a) && typeof a[0] === "string")
          .map((a) => [a[0] as string, str(a[3])]),
      ),
    };
    const messages = Array.isArray(f[8]) ? (f[8] as Array<unknown>) : [];
    for (const m of [...messages.map((x) => (x && typeof x === "object" && "message" in x ? String((x as { message: unknown }).message) : "")), ...cachingLines(text)])
      if (m && CACHING_NOTE.test(m) && this.cachingNotes.length < 500)
        this.cachingNotes.push({ message: m.slice(0, 600), target: TARGET_IN.exec(m)?.[1] ?? TARGET_IN.exec(section.signature)?.[1] ?? "" });
    const notes = typecheckNotes(text);
    if (notes.length) (section as { typecheck?: ReadonlyArray<TypecheckNote> }).typecheck = notes;
    this.sections.push(section);
    return section;
  }
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

const inflate = (gzipped: Uint8Array): { bytes: Buffer; complete: boolean } => {
  try {
    return { bytes: gunzipSync(gzipped), complete: true };
  } catch {
    return { bytes: gunzipSync(gzipped, { finishFlush: zlibConstants.Z_SYNC_FLUSH }), complete: false };
  }
};

// Throws on a log this parser does not understand.
export const parseActivityLog = (gzipped: Uint8Array): ActivityLog => {
  const { bytes, complete } = inflate(gzipped);
  const r = new Reader(bytes);
  const version = r.next();
  if (version.t !== "int") throw new Error("no log version");
  if (version.v < 12) throw new Error(`log format ${version.v} is older than Xcode 26`);
  const p = new Parser(r, version.v);
  const top = r.next();
  if (top.t !== "instance" || !isSection(top.name)) throw new Error(`unexpected top-level ${top.t}`);
  try {
    const s = p.section(top.name);
    if (version.v >= 13 && !r.done) r.next();
    // A format this parser misreads tends to stop early rather than fail.
    if (complete && !r.done) throw new Error(`log format ${version.v}: the build log continues after its end`);
    return { title: s.title, start: s.start, end: s.end, complete, sections: p.sections.filter((x) => x.depth > 0), cachingNotes: p.cachingNotes };
  } catch (e) {
    if (complete || !(e instanceof Truncated)) throw e;
    const tasks = p.sections.filter((x) => x.depth > 0);
    return {
      title: "",
      start: Math.min(...tasks.map((t) => t.start)),
      end: Math.max(...tasks.map((t) => t.end)),
      complete: false,
      sections: tasks,
      cachingNotes: p.cachingNotes,
    };
  }
};
