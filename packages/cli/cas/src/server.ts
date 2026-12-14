import { Deferred, Effect, FileSystem, Layer, type Path } from "effect";
import { Cas } from "./cas.ts";
import { GrpcServer } from "./grpc-server.ts";
import { DEFAULT_MAX_BYTES } from "./local-tier/gc.ts";
import { sweepLocalTier } from "./local-tier/sweeper.ts";
import { LocalStore } from "./local-tier/local-store.ts";
import { preloadLastBuild, preloadListedKeys, rememberBuild } from "./preload.ts";
import { stopRequested } from "@warmbuild/core/process/signals";
import { defaultRemoteOptions, Remote } from "./remote.ts";
import { type StatName, Stats } from "./stats.ts";
import { CredentialSource } from "./transport/credential-source.ts";
import { httpTransport } from "./transport/http-transport.ts";
import { Transport } from "./transport/transport.ts";

export interface ServeOptions {
  readonly socket: string;
  readonly dir: string;
  readonly url: string;
  readonly statsFile?: string | undefined;
  readonly readOnly?: boolean | undefined;
  readonly tagged?: ReadonlyMap<string, string> | undefined;
  readonly maxBytes?: number | undefined;
}

export const serverLayer = (options: ServeOptions, transport?: Layer.Layer<Transport>) => {
  const remoteTransport =
    transport ?? httpTransport(options.url).pipe(Layer.provide(CredentialSource.fromEnv));
  const base = Layer.mergeAll(LocalStore.layer(options.dir), Stats.layer, remoteTransport);
  const remote = Remote.layer(defaultRemoteOptions).pipe(Layer.provide(base));
  const cas = Cas.layer({ readOnly: options.readOnly === true }).pipe(
    Layer.provideMerge(Layer.mergeAll(base, remote)),
  );
  return GrpcServer.layer(options.socket, options.tagged).pipe(Layer.provideMerge(cas));
};

const FLUSH_TIMEOUT = "120 seconds";
const REPORT_TIMEOUT = "10 seconds";
const REMEMBER_TIMEOUT = "20 seconds";
const STATS_INTERVAL = "2 seconds";

const untilStopSignal = Effect.scoped(Effect.flatMap(stopRequested, Deferred.await));

const statsWriter = (statsFile: string | undefined, withTags: boolean) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const stats = yield* Stats;
    if (statsFile === undefined) return Effect.void;
    return Effect.suspend(() => {
      const counters = withTags ? { ...stats.snapshot(), tags: stats.tags() } : stats.snapshot();
      return fileSystem.writeFileString(statsFile, JSON.stringify(counters));
    }).pipe(Effect.ignore);
  });

const reportBuild = (startedAt: number) =>
  Effect.gen(function* () {
    const transport = yield* Transport;
    const stats = yield* Stats;
    const counters = stats.snapshot();
    const report = transport.report({
      hits: counters.kvLocalHits + counters.kvRemoteHits,
      misses: counters.kvMisses,
      durationMs: Date.now() - startedAt,
      remoteReads: counters.remoteReads,
      remoteWrites: counters.remoteWrites,
      bytesDown: counters.bytesDown,
      bytesUp: counters.bytesUp,
    });
    yield* report.pipe(Effect.timeout(REPORT_TIMEOUT), Effect.ignore);
    return counters;
  });

// `then` runs before the layers are released: the CLI passes a process exit, because releasing
// them can hang on idle connections.
export const serve = (
  options: ServeOptions,
  then: (
    counters: Readonly<Record<StatName, number>>,
  ) => Effect.Effect<void, never, FileSystem.FileSystem | Path.Path> = () => Effect.void,
  until: Effect.Effect<void> = untilStopSignal,
  transport?: Layer.Layer<Transport>,
) =>
  Effect.gen(function* () {
    const startedAt = Date.now();
    const { address } = yield* GrpcServer;
    const cas = yield* Cas;
    const writeStats = yield* statsWriter(options.statsFile, (options.tagged?.size ?? 0) > 0);
    yield* writeStats.pipe(Effect.delay(STATS_INTERVAL), Effect.forever, Effect.forkDetach);
    yield* Effect.forkDetach(sweepLocalTier(options.maxBytes ?? DEFAULT_MAX_BYTES));
    const writer = yield* cas.writer;
    yield* Effect.logInfo(`warmbuild: listening on ${address}, writer=${writer}`);
    yield* Effect.forkDetach(preloadLastBuild);
    yield* Effect.forkDetach(preloadListedKeys);
    yield* until;
    yield* Effect.logInfo("warmbuild: stopping, flushing uploads");
    yield* cas.flush(FLUSH_TIMEOUT);
    yield* rememberBuild.pipe(Effect.timeout(REMEMBER_TIMEOUT), Effect.ignore);
    const counters = yield* reportBuild(startedAt);
    yield* writeStats;
    yield* Effect.logInfo(`warmbuild: stopped ${JSON.stringify(counters)}`);
    yield* then(counters);
  }).pipe(Effect.uninterruptible, Effect.provide(serverLayer(options, transport)));
