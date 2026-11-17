import { gunzipSync, constants as zlibConstants } from "node:zlib";
import { CACHING_NOTE, TARGET_IN } from "@warmbuild/api/Cacheability";
import { Result, Schema } from "effect";
import { compilerCrashNotes, type CompilerCrashNote } from "./compiler-crash.ts";
import { typecheckNotes, type TypecheckNote } from "./typecheck/Notes.ts";

// Reads Xcode's build logs (`Logs/Build/*.xcactivitylog`): gzip around SLF0, a token stream of
// integers, doubles, strings, arrays and class instances. Only titles, signatures, times and the
// target names are kept; the logs' text (command lines, output) is never returned.

export class ActivityLogError extends Schema.TaggedError<ActivityLogError>()("ActivityLogError", {
  message: Schema.String,
}) {}

// The parser descends recursively through the token stream. A malformed or cut-off log stops it
// with one of these two private exceptions, which `parseActivityLog` turns into a Result: no
// exception leaves this module.
class Malformed extends Error {}
class Truncated extends Error {
  constructor() {
    super("the log ends early");
  }
}

type Token =
  | { readonly t: "int"; readonly v: number }
  | { readonly t: "double"; readonly v: number }
  | { readonly t: "null" }
  | { readonly t: "string"; readonly v: string }
  | { readonly t: "data"; readonly v: string }
  | { readonly t: "array"; readonly n: number }
  | { readonly t: "class"; readonly name: string }
  | { readonly t: "instance"; readonly name: string };

const SLF_MAGIC = "SLF0";
// A double is its eight little-endian bytes, written as hex.
const DOUBLE_BYTES = 8;

const isLowerHexDigit = (byte: number) => (byte >= 48 && byte <= 57) || (byte >= 97 && byte <= 102);

class Reader {
  private at = SLF_MAGIC.length;
  private readonly classes: Array<string> = [];
  private readonly bytes: Buffer;

  constructor(bytes: Buffer) {
    this.bytes = bytes;
    if (bytes.toString("latin1", 0, SLF_MAGIC.length) !== SLF_MAGIC) {
      throw new Malformed("not an SLF0 log");
    }
  }

  get done() {
    return this.at >= this.bytes.length;
  }

  // The next value token. Class definitions ("%") only name a class for later instances, so they
  // are recorded and skipped.
  next(): Token {
    for (;;) {
      const token = this.token();
      if (token.t !== "class") return token;
      this.classes.push(token.name);
    }
  }

  // Every token is a run of hex digits (its number) followed by a one-character marker.
  private token(): Token {
    if (this.done) throw new Truncated();
    const start = this.at;
    const end = this.endOfDigits(start);
    if (end >= this.bytes.length) throw new Truncated();
    const marker = String.fromCharCode(this.bytes[end]!);
    const digits = this.bytes.toString("latin1", start, end);
    this.at = end + 1;
    return this.tokenFor(marker, digits, end);
  }

  private endOfDigits(start: number) {
    let end = start;
    while (end < this.bytes.length && isLowerHexDigit(this.bytes[end]!)) end++;
    return end;
  }

  private tokenFor(marker: string, digits: string, markerAt: number): Token {
    switch (marker) {
      case "#":
        return { t: "int", v: Number.parseInt(digits, 10) };
      case "^":
        return { t: "double", v: doubleOf(digits) };
      case "-":
        return { t: "null" };
      case '"':
        return { t: "string", v: this.text(Number.parseInt(digits, 10)) };
      case "*":
        // Length-prefixed bytes; attachments keep JSON here.
        return { t: "data", v: this.text(Number.parseInt(digits, 10)) };
      case "(":
        return { t: "array", n: Number.parseInt(digits, 10) };
      case "%":
        return { t: "class", name: this.className(Number.parseInt(digits, 10)) };
      case "@":
        return { t: "instance", name: this.classes[Number.parseInt(digits, 10) - 1] ?? "?" };
      default:
        throw new Malformed(`unexpected token ${JSON.stringify(marker)} at ${markerAt}`);
    }
  }

  private text(length: number) {
    if (this.at + length > this.bytes.length) throw new Truncated();
    const value = this.bytes.toString("utf8", this.at, this.at + length);
    this.at += length;
    return value;
  }

  private className(length: number) {
    const name = this.bytes.toString("latin1", this.at, this.at + length);
    this.at += length;
    return name;
  }
}

const doubleOf = (hex: string) => {
  const bytes = Buffer.from(hex, "hex");
  return bytes.length === DOUBLE_BYTES ? bytes.readDoubleLE(0) : Number.NaN;
};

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
  // Attachments by identifier (e.g. com.apple.dt.ActivityLogSectionAttachment.TaskMetrics), their
  // JSON.
  readonly attachments: Readonly<Record<string, string>>;
  // Type-check times and failures the compiler printed in this task (typecheck/Notes.ts).
  readonly typecheck?: ReadonlyArray<TypecheckNote>;
  // Where the Swift compiler crashed in this task (compiler-crash.ts).
  readonly compilerCrashes?: ReadonlyArray<CompilerCrashNote>;
}

const CACHE_LINE = /^[ \t]*(Cache hit|Cache miss)[ \t]*$/m;

export const cacheLine = (text: string): string | undefined => {
  if (!text.includes("Cache ")) return undefined;
  return CACHE_LINE.exec(text.replace(/\r\n?/g, "\n"))?.[1];
};

export interface CachingNote {
  readonly message: string;
  readonly target: string;
}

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
  readonly cachingNotes?: ReadonlyArray<CachingNote>;
}

// The fields of IDEActivityLogSection in format 12 (Xcode 26): sectionType, domainType, title,
// signature, timeStartedRecording, timeStoppedRecording, subsections, text, messages, wasCancelled,
// isQuiet, wasFetchedFromCache, an int, subtitle, location, commandDetailDesc, uniqueIdentifier,
// localizedResultString, xcbuildSignature, attachments. Format 13 (Xcode 27) follows each section,
// the top one included, with an integer.
const SECTION_FIELDS = 20;
const TITLE = 2;
const SIGNATURE = 3;
const STARTED = 4;
const STOPPED = 5;
const SUBSECTIONS = 6;
const TEXT = 7;
const MESSAGES = 8;
const ATTACHMENTS = 19;
const UNIT_TEST_EXTRA = 6;
// Xcode 26 writes format 12; older formats lay sections out differently.
const OLDEST_FORMAT = 12;
// From format 13 on, subsections are a typed array and every section ends with an integer.
const TYPED_SUBSECTIONS_FORMAT = 13;
// A task's head and a caching note are for display; the rest of the text stays on the runner.
const HEAD_CHARS = 200;
const NOTE_CHARS = 600;
// A build with a caching problem repeats the same warning per task; this many make the point.
const MAX_CACHING_NOTES = 500;

const isSection = (name: string) =>
  (name.startsWith("IDEActivityLog") && name.endsWith("Section")) ||
  name === "IDECommandLineBuildLog" ||
  name === "DBGConsoleLog";

// Lines of a task's text that could be caching warnings.
const cachingLines = (text: string) => {
  if (!/cach|-fcas-include-tree|Explicit modules is/i.test(text)) return [];
  return text.split(/\r\n|\r|\n/).filter((line) => CACHING_NOTE.test(line));
};

// How many values follow each message or location class, after the ones a section needs.
const SKIPPED_VALUES: Readonly<Record<string, number>> = {
  IDEActivityLogAnalyzerResultMessage: 13,
  IDEActivityLogAnalyzerControlFlowStepMessage: 15,
  IDEActivityLogAnalyzerEventStepMessage: 15,
  DVTDocumentLocation: 2,
  DVTTextDocumentLocation: 9,
  IDEConsoleDocumentLocation: 3,
  DVTMemberDocumentLocation: 3,
  IBDocumentMemberLocation: 4,
  // The project file itself, on a warning about a target or a script phase: a URL and a time.
  Xcode3ProjectDocumentLocation: 2,
};

// title, shortTitle, timeEmitted, rangeEnd, rangeStart, subMessages, severity, type, location,
// categoryIdent, secondaryLocations, additionalDescription: the title and eleven more.
const MESSAGE_CLASSES = new Set([
  "IDEActivityLogMessage",
  "IDEDiagnosticActivityLogMessage",
  "IDEClangDiagnosticActivityLogMessage",
]);
const MESSAGE_FIELDS_AFTER_TITLE = 11;

// identifier, majorVersion, minorVersion, data
const ATTACHMENT_CLASSES = new Set([
  "IDEActivityLogSectionAttachment",
  "IDEFoundation.IDEActivityLogSectionAttachment",
]);
const ATTACHMENT_FIELDS = 4;
const ATTACHMENT_IDENTIFIER = 0;
const ATTACHMENT_DATA = 3;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const time = (value: unknown) => (typeof value === "number" ? value : 0);

const messageText = (value: unknown) =>
  value && typeof value === "object" && "message" in value ? String(value.message) : "";

const attachmentsOf = (value: unknown): Record<string, string> => {
  const attachments = Array.isArray(value) ? (value as Array<unknown>) : [];
  const named = attachments.filter(
    (attachment): attachment is Array<unknown> =>
      Array.isArray(attachment) && typeof attachment[ATTACHMENT_IDENTIFIER] === "string",
  );
  return Object.fromEntries(
    named.map((attachment) => [
      attachment[ATTACHMENT_IDENTIFIER] as string,
      text(attachment[ATTACHMENT_DATA]),
    ]),
  );
};

const headOf = (taskText: string) => {
  const newline = taskText.indexOf("\n");
  const firstLine = newline < 0 ? taskText : taskText.slice(0, newline);
  return cacheLine(taskText) ?? firstLine.slice(0, HEAD_CHARS).trim();
};

class Parser {
  readonly sections: Array<LogSection> = [];
  readonly cachingNotes: Array<CachingNote> = [];
  private readonly reader: Reader;
  private readonly format: number;
  private depth = -1;

  constructor(reader: Reader, format: number) {
    this.reader = reader;
    this.format = format;
  }

  value(): unknown {
    const token = this.reader.next();
    switch (token.t) {
      case "int":
      case "double":
      case "string":
      case "data":
        return token.v;
      case "null":
      case "class":
        return null;
      case "array":
        return this.array(token.n);
      case "instance":
        return this.instance(token.name);
    }
  }

  section(kind: string): LogSection {
    this.depth++;
    const fields = this.sectionFields();
    if (kind === "IDEActivityLogUnitTestSection") this.skip(UNIT_TEST_EXTRA);
    this.depth--;
    const section = this.sectionOf(fields);
    this.noteCaching(fields, section);
    this.sections.push(section);
    return section;
  }

  private array(length: number) {
    const values: Array<unknown> = [];
    for (let index = 0; index < length; index++) values.push(this.value());
    return values;
  }

  private skip(count: number) {
    for (let index = 0; index < count; index++) this.value();
  }

  private sectionFields() {
    const fields: Array<unknown> = [];
    for (let index = 0; index < SECTION_FIELDS; index++) fields.push(this.sectionField(index));
    return fields;
  }

  private sectionField(index: number) {
    if (index === SUBSECTIONS && this.format >= TYPED_SUBSECTIONS_FORMAT) return this.subsections();
    return this.value();
  }

  // Format 13's subsections: sections, each followed by a value. They land in `sections` as they
  // are read, so the field itself keeps nothing.
  private subsections(): unknown {
    const token = this.reader.next();
    if (token.t !== "array") return null;
    for (let index = 0; index < token.n; index++) {
      const item = this.reader.next();
      if (item.t !== "instance" || !isSection(item.name)) {
        throw new Malformed(`unexpected subsection ${item.t}`);
      }
      this.section(item.name);
      this.value();
    }
    return [];
  }

  private instance(name: string): unknown {
    if (isSection(name)) return this.section(name);
    if (MESSAGE_CLASSES.has(name)) return this.message();
    if (ATTACHMENT_CLASSES.has(name)) return this.array(ATTACHMENT_FIELDS);
    const skipped = SKIPPED_VALUES[name];
    if (skipped === undefined) throw new Malformed(`unknown class ${name}`);
    this.skip(skipped);
    return undefined;
  }

  private message() {
    const title = this.value();
    this.skip(MESSAGE_FIELDS_AFTER_TITLE);
    return { message: text(title) };
  }

  private sectionOf(fields: ReadonlyArray<unknown>): LogSection {
    const taskText = text(fields[TEXT]);
    const notes = typecheckNotes(taskText);
    const crashes = compilerCrashNotes(taskText);
    return {
      depth: this.depth + 1,
      title: text(fields[TITLE]),
      signature: text(fields[SIGNATURE]),
      start: time(fields[STARTED]),
      end: time(fields[STOPPED]),
      head: headOf(taskText),
      attachments: attachmentsOf(fields[ATTACHMENTS]),
      ...(notes.length > 0 ? { typecheck: notes } : {}),
      ...(crashes.length > 0 ? { compilerCrashes: crashes } : {}),
    };
  }

  private noteCaching(fields: ReadonlyArray<unknown>, section: LogSection) {
    const messages = Array.isArray(fields[MESSAGES]) ? (fields[MESSAGES] as Array<unknown>) : [];
    const candidates = [...messages.map(messageText), ...cachingLines(text(fields[TEXT]))];
    for (const message of candidates) {
      if (!message || !CACHING_NOTE.test(message)) continue;
      if (this.cachingNotes.length >= MAX_CACHING_NOTES) return;
      const target = TARGET_IN.exec(message)?.[1] ?? TARGET_IN.exec(section.signature)?.[1] ?? "";
      this.cachingNotes.push({ message: message.slice(0, NOTE_CHARS), target });
    }
  }
}

// A log Xcode is still writing is not a whole gzip stream yet: what inflates is read.
const inflate = (gzipped: Uint8Array): { bytes: Buffer; complete: boolean } => {
  try {
    return { bytes: gunzipSync(gzipped), complete: true };
  } catch {
    const partial = gunzipSync(gzipped, { finishFlush: zlibConstants.Z_SYNC_FLUSH });
    return { bytes: partial, complete: false };
  }
};

const logFormat = (reader: Reader) => {
  const version = reader.next();
  if (version.t !== "int") throw new Malformed("no log version");
  if (version.v < OLDEST_FORMAT) {
    throw new Malformed(`log format ${version.v} is older than Xcode 26`);
  }
  return version.v;
};

const topSectionKind = (reader: Reader) => {
  const top = reader.next();
  if (top.t !== "instance" || !isSection(top.name)) {
    throw new Malformed(`unexpected top-level ${top.t}`);
  }
  return top.name;
};

const tasksOf = (parser: Parser) => parser.sections.filter((section) => section.depth > 0);

const wholeLog = (reader: Reader, parser: Parser, format: number, complete: boolean) => {
  const top = parser.section(topSectionKind(reader));
  if (format >= TYPED_SUBSECTIONS_FORMAT && !reader.done) reader.next();
  // A format this parser misreads tends to stop early rather than fail.
  if (complete && !reader.done) {
    throw new Malformed(`log format ${format}: the build log continues after its end`);
  }
  const log: ActivityLog = {
    title: top.title,
    start: top.start,
    end: top.end,
    complete,
    sections: tasksOf(parser),
    cachingNotes: parser.cachingNotes,
  };
  return log;
};

// What a cut-off log holds: the tasks that were complete, timed by themselves.
const partialLog = (parser: Parser): ActivityLog => {
  const tasks = tasksOf(parser);
  return {
    title: "",
    start: Math.min(...tasks.map((task) => task.start)),
    end: Math.max(...tasks.map((task) => task.end)),
    complete: false,
    sections: tasks,
    cachingNotes: parser.cachingNotes,
  };
};

const readLog = (bytes: Buffer, complete: boolean): ActivityLog => {
  const reader = new Reader(bytes);
  const format = logFormat(reader);
  const parser = new Parser(reader, format);
  try {
    return wholeLog(reader, parser, format, complete);
  } catch (error) {
    if (complete || !(error instanceof Truncated)) throw error;
    return partialLog(parser);
  }
};

const failureMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

// A gzipped build log, or why this parser cannot read it.
export const parseActivityLog = (
  gzipped: Uint8Array,
): Result.Result<ActivityLog, ActivityLogError> => {
  try {
    const { bytes, complete } = inflate(gzipped);
    return Result.succeed(readLog(bytes, complete));
  } catch (error) {
    return Result.fail(new ActivityLogError({ message: failureMessage(error) }));
  }
};
