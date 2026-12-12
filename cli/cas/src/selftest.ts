import { Effect, type FileSystem, type Path, type Scope } from "effect";

// The all-zero CAS id: never stored, so a healthy server answers NotFound.
const HEALTH_CHECK_ID = Buffer.alloc(32);
const NOT_FOUND = 1;
const DEFAULT_TIMEOUT_MS = 3000;

interface CasClient {
  readonly close: () => void;
  readonly Get: (
    request: unknown,
    options: { readonly deadline: number },
    callback: (error: unknown, response: { readonly outcome: number } | undefined) => void,
  ) => void;
}

// grpc-js (with node's http2 and tls) and the proto parser are a large part of the CLI's start-up:
// they load only when a command asks a server, not for --version, help, or a cache that is off.
const clientModules = Effect.promise(async () => ({
  grpc: await import("@grpc/grpc-js"),
  services: (await import("./grpc-server.ts")).loadServices,
}));

const lookUpHealthCheckId = (client: CasClient, timeoutMs: number) =>
  Effect.callback<boolean>((resume) => {
    const request = { casId: { id: HEALTH_CHECK_ID } };
    client.Get(request, { deadline: Date.now() + timeoutMs }, (error, response) => {
      resume(Effect.succeed(!error && response?.outcome === NOT_FOUND));
    });
  });

// True once the server on `socket` answers a CAS lookup within `timeoutMs`.
export const selftest = Effect.fn("selftest")(function* (
  socket: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Effect.fn.Return<boolean, never, FileSystem.FileSystem | Path.Path | Scope.Scope> {
  const { grpc, services: loadServices } = yield* clientModules;
  const services = yield* loadServices;
  const client = yield* Effect.acquireRelease(
    Effect.sync(
      (): CasClient =>
        new services.cas.CASDBService(`unix://${socket}`, grpc.credentials.createInsecure()),
    ),
    (opened) => Effect.sync(() => opened.close()),
  );
  return yield* lookUpHealthCheckId(client, timeoutMs);
}, Effect.scoped);
