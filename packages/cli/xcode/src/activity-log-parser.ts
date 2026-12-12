import { CACHING_NOTE, TARGET_IN } from "@warmbuild/api/ci-report/cacheability";
import {
  attachmentsOf,
  cachingLines,
  type CachingNote,
  headOf,
  isSection,
  type LogSection,
  messageText,
  textOf,
  timeOf,
} from "./activity-log-section.ts";
import { Malformed, type Reader } from "./activity-log-reader.ts";
import { compilerCrashNotes } from "./compiler-crash.ts";
import { typecheckNotes } from "./typecheck-notes.ts";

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
export const TYPED_SUBSECTIONS_FORMAT = 13;
const NOTE_CHARS = 600;
const MAX_CACHING_NOTES = 500;

const SKIPPED_VALUES: Readonly<Record<string, number>> = {
  IDEActivityLogAnalyzerResultMessage: 13,
  IDEActivityLogAnalyzerControlFlowStepMessage: 15,
  IDEActivityLogAnalyzerEventStepMessage: 15,
  DVTDocumentLocation: 2,
  DVTTextDocumentLocation: 9,
  IDEConsoleDocumentLocation: 3,
  DVTMemberDocumentLocation: 3,
  IBDocumentMemberLocation: 4,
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

export class Parser {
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

  // Subsections land in `sections` as they are read, so the field itself keeps nothing.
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
    return { message: textOf(title) };
  }

  private sectionOf(fields: ReadonlyArray<unknown>): LogSection {
    const taskText = textOf(fields[TEXT]);
    const notes = typecheckNotes(taskText);
    const crashes = compilerCrashNotes(taskText);
    return {
      depth: this.depth + 1,
      title: textOf(fields[TITLE]),
      signature: textOf(fields[SIGNATURE]),
      start: timeOf(fields[STARTED]),
      end: timeOf(fields[STOPPED]),
      head: headOf(taskText),
      attachments: attachmentsOf(fields[ATTACHMENTS]),
      ...(notes.length > 0 ? { typecheck: notes } : {}),
      ...(crashes.length > 0 ? { compilerCrashes: crashes } : {}),
    };
  }

  private noteCaching(fields: ReadonlyArray<unknown>, section: LogSection) {
    const messages = Array.isArray(fields[MESSAGES]) ? (fields[MESSAGES] as Array<unknown>) : [];
    const candidates = [...messages.map(messageText), ...cachingLines(textOf(fields[TEXT]))];
    for (const message of candidates) {
      if (!message || !CACHING_NOTE.test(message)) continue;
      if (this.cachingNotes.length >= MAX_CACHING_NOTES) return;
      const target = TARGET_IN.exec(message)?.[1] ?? TARGET_IN.exec(section.signature)?.[1] ?? "";
      this.cachingNotes.push({ message: message.slice(0, NOTE_CHARS), target });
    }
  }
}
