import { Effect, Layer } from "effect";
import { Cas } from "./Cas.ts";
import { GrpcServer } from "./GrpcServer.ts";
import { LocalStore } from "./LocalStore.ts";
import { defaultRemoteOptions, Remote } from "./Remote.ts";
import { writeFile } from "node:fs/promises";
import { Stats } from "./Stats.ts";
import { CredentialSource, httpTransport, Transport } from "./Transport.ts";

export interface ServeOptions {
  readonly socket: string;
  readonly dir: string;
  readonly url: string;
  readonly statsFile?: string | undefined;
  // Never upload, even when the credential may write.
  readonly readOnly?: boolean | undefined;
  // Extra sockets whose key lookups are counted on their own (socket → tag): one per worktree on a
  // developer's Mac.
  readonly tagged?: ReadonlyMap<string, string> | undefined;
}

export const serverLayer = (options: ServeOptions, transport?: Layer.Layer<Transport>) => {
  const base = Layer.mergeAll(
    LocalStore.layer(options.dir),
    Stats.layer,
    transport ?? httpTransport(options.url).pipe(Layer.provide(CredentialSource.fromEnv)),
  );
  const cas = Cas.layer(undefined, { readOnly: options.readOnly === true }).pipe(Layer.provideMerge(Layer.mergeAll(base, Remote.layer(defaultRemoteOptions).pipe(Layer.provide(base)))));
  return GrpcServer.layer(options.socket, options.tagged).pipe(Layer.provideMerge(cas));
};

const FLUSH_TIMEOUT = "120 seconds";

const signalled = Effect.callback<void>((resume) => {
  const done = () => resume(Effect.void);
  process.once("SIGTERM", done);
  process.once("SIGINT", done);
});

// Serves until `until` completes (by default SIGTERM or SIGINT), then waits for uploads, reports
// the build, writes the counters and runs `then`. The CLI passes a process exit as `then`: it
// runs before the layers are released, because releasing them can hang on idle connections, and
// a server that does not stop holds up the build host.
export const serve = (
  options: ServeOptions,
  then: Effect.Effect<void> = Effect.void,
  until: Effect.Effect<void> = signalled,
  transport?: Layer.Layer<Transport>,
) =>
  Effect.gen(function* () {
    const started = Date.now();
    const { address } = yield* GrpcServer;
    const cas = yield* Cas;
    const stats = yield* Stats;
    const remote = yield* Transport;
    const statsFile = options.statsFile;
    const writeStats = statsFile
      ? Effect.promise(() =>
          writeFile(statsFile, JSON.stringify(options.tagged?.size ? { ...stats.snapshot(), tags: stats.tags() } : stats.snapshot())).catch(() => undefined),
        )
      : Effect.void;
    yield* writeStats.pipe(Effect.delay("2 seconds"), Effect.forever, Effect.forkDetach);
    yield* Effect.logInfo(`warmbuild: listening on ${address}, writer=${yield* cas.writer}`);
    yield* until;
    yield* Effect.logInfo("warmbuild: stopping, flushing uploads");
    yield* cas.flush(FLUSH_TIMEOUT);
    const s = stats.snapshot();
    yield* remote
      .report({
        hits: s.kvLocalHits + s.kvRemoteHits + s.kvBundleHits,
        misses: s.kvMisses,
        durationMs: Date.now() - started,
        remoteReads: s.remoteReads,
        remoteWrites: s.remoteWrites,
        bytesDown: s.bytesDown,
        bytesUp: s.bytesUp,
      })
      .pipe(Effect.timeout("10 seconds"), Effect.ignore);
    yield* writeStats;
    yield* Effect.logInfo(`warmbuild: stopped ${JSON.stringify(s)}`);
    yield* then;
  }).pipe(Effect.uninterruptible, Effect.provide(serverLayer(options, transport)));
