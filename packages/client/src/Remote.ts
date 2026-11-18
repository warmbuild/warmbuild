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
import { failureStat, Stats } from "./Stats.ts";
import { Transport, TransportError } from "./Transport.ts";

const { Op, Status } = Protocol;

export interface RemoteOptions {
  // HTTP requests of reads a compile waits for, in flight at once.
  readonly concurrency: number;
  // HTTP requests of reads nothing waits for yet (the preload), in flight at once. They have
  // their own limit so that a compile's read never queues behind them.
  readonly bulkConcurrency: number;
  // HTTP requests of uploads in flight at once. Uploads have their own requests and their own
  // limit: a compile waits for its reads, never for another task's upload.
  readonly uploadConcurrency: number;
  // How long concurrent operations are collected into one request.
  readonly batchWindow: Duration.Input;
  readonly maxBatchBytes: number;
  readonly retries: number;
  // How long the remote tier stays off after the service says it is unavailable.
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

class RemoteOp extends Request.Class<
  { readonly op: Protocol.BatchOp; readonly bulk: boolean },
  Protocol.BatchResult
> {}
type Entry = Request.Entry<RemoteOp>;

const sizeOf = (entry: Entry) => entry.request.op.body.length + OP_OVERHEAD_BYTES;

const UPLOADS: ReadonlySet<Protocol.Op> = new Set([Op.PutPacked, Op.PutKv, Op.PutList]);
const isUpload = (entry: Entry) => UPLOADS.has(entry.request.op.op);

// A Worker waits for at most six stores at once (Cloudflare's limit on connections waiting for
// their headers), so a request with more reads than that serves them in turns; reads go out six
// to a request and many requests at once instead.
const READS_PER_REQUEST = 6;

// Splits the operations collected in one window into batches the API takes.
const chunk = (entries: ReadonlyArray<Entry>, maxBatchBytes: number, maxOps: number) => {
  const chunks: Array<Array<Entry>> = [];
  let current: Array<Entry> = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = sizeOf(entry);
    const full = current.length >= maxOps || bytes + size > maxBatchBytes;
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
    // `bulk` marks a read nothing waits for yet.
    readonly run: (op: Protocol.BatchOp, bulk?: boolean) => Effect.Effect<Protocol.BatchResult>;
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
    const readPermits = yield* Semaphore.make(options.concurrency);
    const bulkPermits = yield* Semaphore.make(options.bulkConcurrency);
    const uploadPermits = yield* Semaphore.make(options.uploadConcurrency);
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

    // Counts a request and its time under its lane's names.
    const timed = <A, E>(send: Effect.Effect<A, E>, upload: boolean) =>
      Effect.suspend(() => {
        const started = Date.now();
        if (!upload) readStarted();
        return send.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              if (!upload) readEnded();
              stats.add(upload ? "uploadRequests" : "readRequests");
              stats.add(upload ? "uploadMs" : "readMs", Date.now() - started);
            }),
          ),
        );
      });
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
            Effect.fail(
              new TransportError({ message: "timed out", unavailable: false, reason: "network" }),
            ),
        }),
      );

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

    // Entries still open when the resolver returns fail, so a deferred read is asked again (in a
    // later batch) before it does.
    const complete = (entry: Entry, result: Protocol.BatchResult) => {
      if (result.status !== Status.Deferred) {
        return Effect.sync(() => entry.completeUnsafe(Exit.succeed(result)));
      }
      stats.add("deferred");
      return run(entry.request.op, entry.request.bulk).pipe(
        Effect.tap((again) => Effect.sync(() => entry.completeUnsafe(Exit.succeed(again)))),
      );
    };

    const resolveChunk = (group: ReadonlyArray<Entry>, permits: Semaphore.Semaphore) =>
      sendChunk(
        group.map((entry) => entry.request.op),
        permits,
      ).pipe(
        Effect.flatMap((results) =>
          Effect.forEach(group, (entry, index) => complete(entry, results[index]!), {
            concurrency: "unbounded",
            discard: true,
          }),
        ),
      );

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

    const countError = (cause: unknown) =>
      Effect.sync(() => {
        stats.add("errors");
        return Protocol.result(Status.Error);
      }).pipe(Effect.tap(() => Effect.logDebug(cause)));

    run = (op, bulk = false) =>
      Effect.suspend(() => {
        if (Date.now() < offUntil) return Effect.succeed(Protocol.result(Status.Error));
        const request = new RemoteOp({ op, bulk });
        return Effect.request(request, resolver).pipe(Effect.catchCause(countError));
      });

    return { run, available: () => Date.now() >= offUntil };
  });
