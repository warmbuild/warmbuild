import { Effect } from "effect";

// The server (grpc-js, the protos, the local tier) loads only for the commands that run one, so
// every other command starts without it.
export const serve = (...args: Parameters<typeof import("@warmbuild/cas/server").serve>) =>
  Effect.flatMap(
    Effect.promise(() => import("@warmbuild/cas/server")),
    (server) => server.serve(...args),
  );
