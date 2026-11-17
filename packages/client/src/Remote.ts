import { Limits, Protocol } from "@warmbuild/api";
import {
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Request,
  RequestResolver,
  Schedule,
  Semaphore,
} from "effect";
import { Stats } from "./Stats.ts";
import { Transport, TransportError } from "./Transport.ts";

const { Status } = Protocol;

export interface RemoteOptions {
  // HTTP requests in flight at once.
  readonly concurrency: number;
  // How long concurrent operations are collected into one request.
  readonly batchWindow: Duration.Input;
  readonly maxBatchBytes: number;
  readonly retries: number;
  // How long the remote tier stays off after the service says it is unavailable.
  readonly cooldown: Duration.Input;
}

export const defaultRemoteOptions: RemoteOptions = {
  concurrency: 16,
  batchWindow: "5 millis",
  maxBatchBytes: 16 * 1024 * 1024,
  retries: 2,
  cooldown: "5 minutes",
};

// A request gets this long plus PER_MB_TIMEOUT_MS for every MB it carries: big uploads on slow
// links still finish, a hung connection does not hold a compile for long.
const BASE_TIMEOUT_MS = 20_000;
const PER_MB_TIMEOUT_MS = 1_000;
const MB = 1024 * 1024;
// What one operation adds to a batch besides its body (op, key, lengths), rounded up.
const OP_OVERHEAD_BYTES = 64;
const FIRST_RETRY_DELAY = "200 millis";

const timeoutFor = (bytes: number) =>
  Duration.millis(BASE_TIMEOUT_MS + Math.ceil(bytes / MB) * PER_MB_TIMEOUT_MS);

class RemoteOp extends Request.Class<{ readonly op: Protocol.BatchOp }, Protocol.BatchResult> {}
type Entry = Request.Entry<RemoteOp>;

const sizeOf = (entry: Entry) => entry.request.op.body.length + OP_OVERHEAD_BYTES;

// Splits the operations collected in one window into batches the API takes.
const chunk = (entries: ReadonlyArray<Entry>, maxBatchBytes: number) => {
  const chunks: Array<Array<Entry>> = [];
  let current: Array<Entry> = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = sizeOf(entry);
    const full = current.length >= Limits.maxOpsPerBatch || bytes + size > maxBatchBytes;
    if (current.length > 0 && full) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(entry);
    bytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
};

const errorResults = (ops: ReadonlyArray<Protocol.BatchOp>) =>
  ops.map(() => Protocol.result(Status.Error));

// The remote tier: every operation goes into a batch; anything that fails comes back as
// Status.Error, which callers treat as a miss or a lost write.
export class Remote extends Context.Service<
  Remote,
  {
    readonly run: (op: Protocol.BatchOp) => Effect.Effect<Protocol.BatchResult>;
    readonly available: () => boolean;
  }
>()("warmbuild/Remote") {
  static readonly layer = (options: RemoteOptions = defaultRemoteOptions) =>
    Layer.effect(Remote, makeRemote(options));
}

const makeRemote = (options: RemoteOptions) =>
  Effect.gen(function* () {
    const transport = yield* Transport;
    const stats = yield* Stats;
    const permits = yield* Semaphore.make(options.concurrency);
    const cooldownMs = Duration.toMillis(Duration.fromInputUnsafe(options.cooldown));
    let offUntil = 0;
    // The last failure warned about: the same one is not logged for every batch.
    let lastWarning = "";

    const sendOnce = (ops: ReadonlyArray<Protocol.BatchOp>, bytes: number) =>
      Effect.suspend(() => {
        stats.add("httpRequests");
        return transport.send(ops);
      }).pipe(
        Effect.timeoutOrElse({
          duration: timeoutFor(bytes),
          orElse: () =>
            Effect.fail(new TransportError({ message: "timed out", unavailable: false })),
        }),
      );

    const giveUp = (ops: ReadonlyArray<Protocol.BatchOp>, error: TransportError) =>
      Effect.gen(function* () {
        stats.add("httpFailures");
        if (error.unavailable) offUntil = Date.now() + cooldownMs;
        if (lastWarning !== error.message) {
          lastWarning = error.message;
          yield* Effect.logWarning(
            `warmbuild: remote cache unavailable (${error.message}); building on`,
          );
        }
        return errorResults(ops);
      });

    const sendChunk = (ops: ReadonlyArray<Protocol.BatchOp>) => {
      const bytes = ops.reduce((total, op) => total + op.body.length, 0);
      const withRetries = sendOnce(ops, bytes).pipe(
        Effect.retry({
          schedule: Schedule.exponential(FIRST_RETRY_DELAY),
          times: options.retries,
          while: (error) => !error.unavailable,
        }),
        Effect.catch((error) => giveUp(ops, error)),
      );
      return permits.withPermits(1)(withRetries);
    };

    // Declared before the resolver, which sends a deferred read through it again.
    let run: (op: Protocol.BatchOp) => Effect.Effect<Protocol.BatchResult>;

    // Entries still open when the resolver returns fail, so a deferred read is asked again (in a
    // later batch) before it does.
    const complete = (entry: Entry, result: Protocol.BatchResult) => {
      if (result.status !== Status.Deferred) {
        return Effect.sync(() => entry.completeUnsafe(Exit.succeed(result)));
      }
      stats.add("deferred");
      return run(entry.request.op).pipe(
        Effect.tap((again) => Effect.sync(() => entry.completeUnsafe(Exit.succeed(again)))),
      );
    };

    const resolveChunk = (group: ReadonlyArray<Entry>) =>
      sendChunk(group.map((entry) => entry.request.op)).pipe(
        Effect.flatMap((results) =>
          Effect.forEach(group, (entry, index) => complete(entry, results[index]!), {
            concurrency: "unbounded",
            discard: true,
          }),
        ),
      );

    const resolver = RequestResolver.make<RemoteOp>((entries) =>
      Effect.forEach(chunk(entries, options.maxBatchBytes), resolveChunk, {
        concurrency: "unbounded",
        discard: true,
      }),
    ).pipe(RequestResolver.setDelay(options.batchWindow));

    const countError = (cause: unknown) =>
      Effect.sync(() => {
        stats.add("errors");
        return Protocol.result(Status.Error);
      }).pipe(Effect.tap(() => Effect.logDebug(cause)));

    run = (op) =>
      Effect.suspend(() => {
        if (Date.now() < offUntil) return Effect.succeed(Protocol.result(Status.Error));
        return Effect.request(new RemoteOp({ op }), resolver).pipe(Effect.catchCause(countError));
      });

    return { run, available: () => Date.now() >= offUntil };
  });
