import { Limits, Protocol } from "@warmbuild/api";
import {
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  RequestResolver,
  Schedule,
  Semaphore,
} from "effect";
import {
  chunk,
  type Entry,
  errorResults,
  isUpload,
  READS_PER_REQUEST,
  RemoteOp,
  timeoutFor,
} from "./remote-batches.ts";
import { failureStat, Stats } from "./stats.ts";
import { Transport, TransportError } from "./transport/transport.ts";

const { Status } = Protocol;

export interface RemoteOptions {
  readonly concurrency: number;
  readonly bulkConcurrency: number;
  readonly uploadConcurrency: number;
  readonly batchWindow: Duration.Input;
  readonly maxBatchBytes: number;
  readonly retries: number;
  readonly cooldown: Duration.Input;
}

export const defaultRemoteOptions: RemoteOptions = {
  concurrency: 16,
  bulkConcurrency: 96,
  uploadConcurrency: 8,
  batchWindow: "5 millis",
  maxBatchBytes: 16 * 1024 * 1024,
  retries: 2,
  cooldown: "5 minutes",
};

const FIRST_RETRY_DELAY = "200 millis";

export class Remote extends Context.Service<
  Remote,
  {
    readonly run: (op: Protocol.BatchOp, bulk?: boolean) => Effect.Effect<Protocol.BatchResult>;
    readonly available: () => boolean;
  }
>()("warmbuild/Remote") {
  static readonly layer = (options: RemoteOptions = defaultRemoteOptions) =>
    Layer.effect(Remote, makeRemote(options));
}

// Read time counts while any read is in flight, so parallel reads are not counted twice.
const makeRequestTimer = (stats: Stats["Service"]) => {
  let readsInFlight = 0;
  let readsBusySince = 0;

  const readStarted = () => {
    if (readsInFlight === 0) readsBusySince = Date.now();
    readsInFlight += 1;
  };
  const readEnded = () => {
    readsInFlight -= 1;
    if (readsInFlight === 0) stats.add("readBusyMs", Date.now() - readsBusySince);
  };
  const requestEnded = (upload: boolean, started: number) =>
    Effect.sync(() => {
      if (!upload) readEnded();
      stats.add(upload ? "uploadRequests" : "readRequests");
      stats.add(upload ? "uploadMs" : "readMs", Date.now() - started);
    });

  return Effect.fnUntraced(function* <A, E>(send: Effect.Effect<A, E>, upload: boolean) {
    const started = Date.now();
    if (!upload) readStarted();
    return yield* Effect.ensuring(send, requestEnded(upload, started));
  });
};

const timedOut = () =>
  Effect.fail(new TransportError({ message: "timed out", unavailable: false, reason: "network" }));

const makeRemote = (options: RemoteOptions) =>
  Effect.gen(function* () {
    const transport = yield* Transport;
    const stats = yield* Stats;
    const readPermits = yield* Semaphore.make(options.concurrency);
    const bulkPermits = yield* Semaphore.make(options.bulkConcurrency);
    const uploadPermits = yield* Semaphore.make(options.uploadConcurrency);
    const timed = makeRequestTimer(stats);
    const cooldownMs = Duration.toMillis(Duration.fromInputUnsafe(options.cooldown));
    let offUntil = 0;
    let lastWarning = "";

    const sendOnce = (ops: ReadonlyArray<Protocol.BatchOp>, bytes: number) =>
      Effect.gen(function* () {
        stats.add("httpRequests");
        return yield* transport.send(ops);
      }).pipe(Effect.timeoutOrElse({ duration: timeoutFor(bytes), orElse: timedOut }));

    const giveUp = (ops: ReadonlyArray<Protocol.BatchOp>, error: TransportError) =>
      Effect.gen(function* () {
        stats.add("httpFailures");
        stats.add(failureStat(error.reason));
        if (error.unavailable) offUntil = Date.now() + cooldownMs;
        if (lastWarning !== error.message) {
          lastWarning = error.message;
          yield* Effect.logWarning(
            `warmbuild: remote cache unavailable (${error.message}); building on`,
          );
        }
        return errorResults(ops);
      });

    const sendChunk = (ops: ReadonlyArray<Protocol.BatchOp>, permits: Semaphore.Semaphore) => {
      const bytes = ops.reduce((total, op) => total + op.body.length, 0);
      const withRetries = sendOnce(ops, bytes).pipe(
        Effect.retry({
          schedule: Schedule.exponential(FIRST_RETRY_DELAY),
          times: options.retries,
          while: (error) => !error.unavailable,
        }),
        Effect.catch((error) => giveUp(ops, error)),
      );
      return permits.withPermits(1)(timed(withRetries, permits === uploadPermits));
    };

    // Declared before the resolver, which sends a deferred read through it again.
    let run: (op: Protocol.BatchOp, bulk?: boolean) => Effect.Effect<Protocol.BatchResult>;

    const complete = Effect.fnUntraced(function* (entry: Entry, result: Protocol.BatchResult) {
      if (result.status !== Status.Deferred) {
        entry.completeUnsafe(Exit.succeed(result));
        return;
      }
      stats.add("deferred");
      const again = yield* run(entry.request.op, entry.request.bulk);
      entry.completeUnsafe(Exit.succeed(again));
    });

    const resolveChunk = Effect.fnUntraced(function* (
      group: ReadonlyArray<Entry>,
      permits: Semaphore.Semaphore,
    ) {
      const ops = group.map((entry) => entry.request.op);
      const results = yield* sendChunk(ops, permits);
      yield* Effect.forEach(group, (entry, index) => complete(entry, results[index]!), {
        concurrency: "unbounded",
        discard: true,
      });
    });

    const resolveLane = (entries: ReadonlyArray<Entry>, permits: Semaphore.Semaphore) =>
      Effect.forEach(
        chunk(
          entries,
          options.maxBatchBytes,
          permits === uploadPermits ? Limits.maxOpsPerBatch : READS_PER_REQUEST,
        ),
        (group) => resolveChunk(group, permits),
        { concurrency: "unbounded", discard: true },
      );

    // Reads and uploads never share a request: the API answers a request when all of its
    // operations are done, so a read beside 16 MB of uploads would wait for them.
    const resolver = RequestResolver.make<RemoteOp>((entries) =>
      Effect.all(
        [
          resolveLane(
            entries.filter((entry) => !isUpload(entry) && !entry.request.bulk),
            readPermits,
          ),
          resolveLane(
            entries.filter((entry) => !isUpload(entry) && entry.request.bulk),
            bulkPermits,
          ),
          resolveLane(entries.filter(isUpload), uploadPermits),
        ],
        { concurrency: "unbounded", discard: true },
      ),
    ).pipe(RequestResolver.setDelay(options.batchWindow));

    const countError = Effect.fnUntraced(function* (cause: unknown) {
      stats.add("errors");
      yield* Effect.logDebug(cause);
      return Protocol.result(Status.Error);
    });

    run = Effect.fnUntraced(function* (op: Protocol.BatchOp, bulk = false) {
      if (Date.now() < offUntil) return Protocol.result(Status.Error);
      const request = new RemoteOp({ op, bulk });
      return yield* Effect.request(request, resolver).pipe(Effect.catchCause(countError));
    });

    return { run, available: () => Date.now() >= offUntil };
  });
