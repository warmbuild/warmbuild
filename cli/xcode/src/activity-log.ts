import { gunzipSync, constants as zlibConstants } from "node:zlib";
import { Result, Schema } from "effect";
import { Malformed, Reader, Truncated } from "./activity-log-reader.ts";
import { isSection, type CachingNote, type LogSection } from "./activity-log-section.ts";
import { Parser, TYPED_SUBSECTIONS_FORMAT } from "./activity-log-parser.ts";

// Only titles, signatures, times and target names leave this module, never a log's text.

export class ActivityLogError extends Schema.TaggedError<ActivityLogError>()("ActivityLogError", {
  message: Schema.String,
}) {}

export interface ActivityLog {
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly complete: boolean;
  readonly sections: ReadonlyArray<LogSection>;
  readonly cachingNotes?: ReadonlyArray<CachingNote>;
}

const OLDEST_FORMAT = 12;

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
