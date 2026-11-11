import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as State from "alchemy/State";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as D1State from "./alchemy-d1-state.ts";

const day = 24 * 60 * 60;

// Objects live 14 days and KV entries 7. The cache API re-uploads an object older than 7 days when a
// writer puts it again, so no KV entry outlives the objects it names.
export const Store = Cloudflare.R2.Bucket("Store", {
  lifecycleRules: [
    { id: "objects-14d", prefix: "t/", deleteObjectsTransition: { condition: { type: "Age", maxAge: 14 * day } } },
    { id: "abort-uploads-1d", abortMultipartUploadsTransition: { condition: { type: "Age", maxAge: day } } },
  ],
});

export const Database = Cloudflare.D1.Database("Database", { migrations: "./migrations" });

const state = Layer.unwrap(
  Effect.gen(function* () {
    const local = yield* Alchemy.ALCHEMY_DEV;
    return local ? State.localState() : D1State.d1State({ databaseName: "warmbuild-alchemy-state" });
  }).pipe(Effect.orDie),
);

export default Alchemy.Stack(
  "warmbuild",
  { providers: Cloudflare.providers(), state },
  Effect.gen(function* () {
    const stage = yield* Alchemy.Stage;
    const store = yield* Store;
    const db = yield* Database;
    const cacheApi = yield* Cloudflare.Worker("CacheApi", {
      name: `warmbuild-cache-api-${stage}`,
      main: "./apps/cache-api/src/worker.ts",
      env: { STORE: store, DB: db, STAGE: stage },
      dev: { host: "0.0.0.0", port: 8787 },
    });
    const web = yield* Cloudflare.Worker("Web", {
      name: `warmbuild-web-${stage}`,
      main: "./apps/web/src/worker.ts",
      env: { DB: db, STAGE: stage },
      dev: { host: "0.0.0.0", port: 8788 },
    });
    return { cacheApi: cacheApi.url, web: web.url };
  }),
);
