import { Schema } from "effect";

const Name = Schema.String.check(Schema.isMaxLength(300));

export const MAX_CRASHES = 10;
export const MAX_CRASH_FRAMES = 12;
export const MAX_CRASH_TEXT = 48 * 1024;

export const CrashFrame = Schema.Struct({
  module: Name,
  symbol: Schema.String.check(Schema.isMaxLength(500)),
  file: Schema.NullOr(Name),
  line: Schema.NullOr(Schema.Int),
  own: Schema.Boolean,
});
export type CrashFrame = typeof CrashFrame.Type;

export const SymbolicationStatus = Schema.Literals(["full", "partial", "names", "none"]);
export type SymbolicationStatus = typeof SymbolicationStatus.Type;

export const Crash = Schema.Struct({
  process: Name,
  bundleId: Name,
  version: Name,
  at: Schema.Number,
  exception: Name,
  reason: Name,
  thread: Name,
  frames: Schema.Array(CrashFrame).check(Schema.isMaxLength(MAX_CRASH_FRAMES)),
  test: Schema.NullOr(Name),
  signature: Name,
  source: Schema.Literals(["result bundle", "DiagnosticReports"]),
  symbolication: Schema.Struct({
    status: SymbolicationStatus,
    ms: Schema.Number,
    dsymutil: Schema.Boolean,
    note: Name,
  }),
  text: Schema.optional(Schema.String.check(Schema.isMaxLength(MAX_CRASH_TEXT))),
});
export type Crash = typeof Crash.Type;

const PLUMBING_MODULES = new Set([
  "libsystem_kernel.dylib",
  "libsystem_c.dylib",
  "libsystem_pthread.dylib",
  "libsystem_platform.dylib",
  "libc++abi.dylib",
  "libdyld.dylib",
  "dyld",
]);
const PLUMBING_SYMBOLS =
  /^(objc_exception_throw|objc_exception_rethrow|__exceptionPreprocess|-\[NSException raise\]|\+\[NSException raise:format:.*\]|_assertionFailure\(.*|_fatalErrorMessage\(.*|swift_.*Failure.*|swift::fatalError.*|abort|__abort_with_payload|abort_with_payload.*|abort_with_reason|__pthread_kill|pthread_kill|raise|__cxa_throw|std::terminate.*|std::__terminate.*|_os_crash.*|__assert_rtn)$/;

const isPlumbing = (f: Pick<CrashFrame, "module" | "symbol">) =>
  PLUMBING_MODULES.has(f.module) || PLUMBING_SYMBOLS.test(f.symbol);

export const meaningfulFrames = <F extends Pick<CrashFrame, "module" | "symbol">>(
  frames: ReadonlyArray<F>,
): ReadonlyArray<F> => {
  const rest = frames.filter((f) => !isPlumbing(f));
  return rest.length > 0 ? rest : frames;
};

const normalize = (symbol: string) =>
  symbol
    .replace(/\s*\+\s*\d+$/, "")
    .replace(/0x[0-9a-f]+/gi, "0x")
    .replace(/closure #\d+/g, "closure")
    .replace(/\.(cold|resume)\.\d+$/, "");

// FNV-1a, 52 bits: stable in every runtime without async crypto.
const hash = (text: string) => {
  let h = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(text)) {
    h ^= BigInt(byte);
    h = (h * 0x100000001b3n) & 0xffffffffffffffffn;
  }
  return (h >> 12n).toString(16).padStart(13, "0");
};

export const signatureFrames = (frames: ReadonlyArray<Pick<CrashFrame, "module" | "symbol">>) => {
  const meaningful = frames.filter((f) => !isPlumbing(f));
  return (meaningful.length > 0 ? meaningful : frames)
    .slice(0, 3)
    .map((f) => `${f.module}\`${normalize(f.symbol)}`);
};

export const crashSignature = (
  exception: string,
  frames: ReadonlyArray<Pick<CrashFrame, "module" | "symbol">>,
) => hash([exception.replace(/\s*\(.*\)$/, ""), ...signatureFrames(frames)].join("\n"));

export const headlineFrame = (frames: ReadonlyArray<CrashFrame>): CrashFrame | undefined => {
  const meaningful = frames.filter((f) => !isPlumbing(f));
  return meaningful.find((f) => f.own) ?? meaningful[0] ?? frames[0];
};

export const frameText = (f: CrashFrame) =>
  `${f.module}\`${f.symbol}${f.file ? ` ${f.file}${f.line !== null ? `:${f.line}` : ""}` : ""}`;

export const CrashOccurrence = Schema.Struct({
  reportId: Schema.Number,
  index: Schema.Int,
  runId: Name,
  runAttempt: Schema.Int,
  ref: Name,
  pr: Schema.NullOr(Schema.Int),
  sha: Name,
  at: Schema.Number,
  test: Schema.NullOr(Name),
});
export type CrashOccurrence = typeof CrashOccurrence.Type;

export const CrashGroup = Schema.Struct({
  signature: Name,
  process: Name,
  exception: Name,
  reason: Name,
  frames: Schema.Array(CrashFrame),
  jobs: Schema.Int,
  onPullRequests: Schema.Int,
  tests: Schema.Array(Name),
  occurrences: Schema.Array(CrashOccurrence),
});
export type CrashGroup = typeof CrashGroup.Type;

interface Row {
  readonly id: number;
  readonly createdAt: number;
  readonly report: {
    readonly job: {
      readonly runId: string;
      readonly runAttempt: number;
      readonly ref: string;
      readonly pr: number | null;
      readonly sha: string;
    };
    readonly crashes?: ReadonlyArray<Crash> | undefined;
  };
}

export const crashGroups = (rows: ReadonlyArray<Row>): Array<CrashGroup> => {
  const groups = new Map<string, { latest: Crash; occurrences: Array<CrashOccurrence> }>();
  for (const row of rows) {
    (row.report.crashes ?? []).forEach((c, index) => {
      // Recomputed, so reports from older clients and newer ones group alike.
      const signature = crashSignature(c.exception, c.frames);
      const g = groups.get(signature) ?? { latest: c, occurrences: [] };
      const j = row.report.job;
      g.occurrences.push({
        reportId: row.id,
        index,
        runId: j.runId,
        runAttempt: j.runAttempt,
        ref: j.ref,
        pr: j.pr,
        sha: j.sha,
        at: c.at || row.createdAt,
        test: c.test,
      });
      groups.set(signature, g);
    });
  }
  return [...groups].map(([signature, g]) => {
    const jobs = new Set(g.occurrences.map((o) => o.reportId));
    const prJobs = new Set(g.occurrences.filter((o) => o.pr !== null).map((o) => o.reportId));
    return {
      signature,
      process: g.latest.process,
      exception: g.latest.exception,
      reason: g.latest.reason,
      frames: g.latest.frames,
      jobs: jobs.size,
      onPullRequests: prJobs.size,
      tests: [...new Set(g.occurrences.map((o) => o.test).filter((t): t is string => !!t))].slice(
        0,
        5,
      ),
      occurrences: g.occurrences.slice(0, 20),
    };
  });
};

export const earlierOccurrence = (
  group: CrashGroup,
  current: number,
): CrashOccurrence | undefined => {
  const others = group.occurrences.filter((o) => o.reportId !== current);
  return others.find((o) => o.pr === null) ?? others[0];
};

export const refLabel = (o: Pick<CrashOccurrence, "ref" | "pr">) =>
  o.pr !== null ? `PR #${o.pr}` : o.ref.replace(/^refs\/(heads|tags)\//, "");

export const withoutCrashTexts = <
  R extends { readonly crashes?: ReadonlyArray<Crash> | undefined },
>(
  report: R,
): R =>
  report.crashes
    ? { ...report, crashes: report.crashes.map(({ text: _text, ...c }) => c) }
    : report;
