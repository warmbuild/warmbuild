import { Limits, Protocol } from "@warmbuild/api";
import { Context, Duration, Effect, Exit, Layer, Request, RequestResolver, Schedule, Semaphore } from "effect";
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

class RemoteOp extends Request.Class<{ readonly op: Protocol.BatchOp }, Protocol.BatchResult> {}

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
    Layer.effect(
      Remote,
      Effect.gen(function* () {
        const transport = yield* Transport;
        const stats = yield* Stats;
        const permits = yield* Semaphore.make(options.concurrency);
        const cooldown = Duration.toMillis(Duration.fromInputUnsafe(options.cooldown));
        let offUntil = 0;
        let warned = "";

        const timeoutFor = (bytes: number) => Duration.millis(20_000 + Math.ceil(bytes / (1024 * 1024)) * 1_000);

        const sendChunk = (ops: ReadonlyArray<Protocol.BatchOp>) => {
          const bytes = ops.reduce((n, o) => n + o.body.length, 0);
          const once = Effect.suspend(() => {
            stats.add("httpRequests");
            return transport.send(ops);
          }).pipe(
            Effect.timeoutOrElse({
              duration: timeoutFor(bytes),
              orElse: () => Effect.fail(new TransportError({ message: "timed out", unavailable: false })),
            }),
          );
          return permits.withPermits(1)(
            once.pipe(
              Effect.retry({
                schedule: Schedule.exponential("200 millis"),
                times: options.retries,
                while: (e) => !e.unavailable,
              }),
              Effect.catch((e) =>
                Effect.gen(function* () {
                  stats.add("httpFailures");
                  if (e.unavailable) offUntil = Date.now() + cooldown;
                  if (warned !== e.message) {
                    warned = e.message;
                    yield* Effect.logWarning(`warmbuild: remote cache unavailable (${e.message}); building on`);
                  }
                  return ops.map(() => Protocol.result(Status.Error));
                }),
              ),
            ),
          );
        };

        const chunk = (entries: ReadonlyArray<Request.Entry<RemoteOp>>) => {
          const chunks: Array<Array<Request.Entry<RemoteOp>>> = [];
          let current: Array<Request.Entry<RemoteOp>> = [];
          let bytes = 0;
          for (const entry of entries) {
            const size = entry.request.op.body.length + 64;
            if (current.length > 0 && (current.length >= Limits.maxOpsPerBatch || bytes + size > options.maxBatchBytes)) {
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

        let run: (op: Protocol.BatchOp) => Effect.Effect<Protocol.BatchResult>;

        const resolver = RequestResolver.make<RemoteOp>((entries) =>
          Effect.forEach(
            chunk(entries),
            (group) =>
              sendChunk(group.map((e) => e.request.op)).pipe(
                Effect.flatMap((results) =>
                  Effect.forEach(
                    group,
                    (entry, i) => {
                      const r = results[i]!;
                      if (r.status !== Status.Deferred) return Effect.sync(() => entry.completeUnsafe(Exit.succeed(r)));
                      stats.add("deferred");
                      // Entries still open when the resolver returns fail, so a deferred read is
                      // asked again (in a later batch) before it does.
                      return run(entry.request.op).pipe(Effect.tap((again) => Effect.sync(() => entry.completeUnsafe(Exit.succeed(again)))));
                    },
                    { concurrency: "unbounded", discard: true },
                  ),
                ),
              ),
            { concurrency: "unbounded", discard: true },
          ),
        ).pipe(RequestResolver.setDelay(options.batchWindow));

        run = (op) =>
          Effect.suspend(() =>
            Date.now() < offUntil
              ? Effect.succeed(Protocol.result(Status.Error))
              : Effect.request(new RemoteOp({ op }), resolver).pipe(
                  Effect.catchCause((cause) =>
                    Effect.sync(() => {
                      stats.add("errors");
                      return Protocol.result(Status.Error);
                    }).pipe(Effect.tap(() => Effect.logDebug(cause))),
                  ),
                ),
          );

        return { run, available: () => Date.now() >= offUntil };
      }),
    );
}
