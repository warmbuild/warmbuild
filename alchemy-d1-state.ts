// Alchemy state for deployed stages, kept in a D1 database outside the stack (so `destroy` keeps
// it), reached through the Cloudflare REST API with the deploy's own token.
import { STATE_STORE_VERSION } from "alchemy/State/HttpStateApi";
import { State, StateStoreError, type StateService } from "alchemy/State/State";
import { encodeState, reviveState } from "alchemy/State/StateEncoding";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

const OUTPUT = "__stack_output__";

interface D1Result {
  readonly results: ReadonlyArray<Record<string, unknown>>;
}

const makeD1State = (databaseName: string) =>
  Effect.gen(function* () {
    const accountId = yield* Config.String("CLOUDFLARE_ACCOUNT_ID");
    const token = yield* Config.Redacted("CLOUDFLARE_API_TOKEN");
    const base = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database`;

    const call = (path: string, init?: { method: string; body: unknown }) =>
      Effect.tryPromise({
        try: async () => {
          const response = await fetch(base + path, {
            method: init?.method ?? "GET",
            headers: {
              authorization: `Bearer ${Redacted.value(token)}`,
              "content-type": "application/json",
            },
            ...(init ? { body: JSON.stringify(init.body) } : {}),
          });
          const json = (await response.json()) as {
            success: boolean;
            result: unknown;
            errors?: ReadonlyArray<{ message: string }>;
          };
          if (!json.success) {
            throw new Error(
              json.errors?.map((e) => e.message).join("; ") ?? `HTTP ${response.status}`,
            );
          }
          return json.result;
        },
        catch: (cause) =>
          new StateStoreError({
            message: `D1 state store (${databaseName}): ${cause instanceof Error ? cause.message : String(cause)}`,
            ...(cause instanceof Error ? { cause } : {}),
          }),
      });

    const found = (yield* call(`?name=${encodeURIComponent(databaseName)}`)) as ReadonlyArray<{
      uuid: string;
      name: string;
    }>;
    const existing = found.find((d) => d.name === databaseName);
    const databaseId = existing
      ? existing.uuid
      : ((yield* call("", { method: "POST", body: { name: databaseName } })) as { uuid: string })
          .uuid;

    const query = (sql: string, params: ReadonlyArray<string> = []) =>
      call(`/${databaseId}/query`, { method: "POST", body: { sql, params } }).pipe(
        Effect.map(
          (result) =>
            ((result as ReadonlyArray<D1Result>)[0]?.results ?? []) as D1Result["results"],
        ),
      );

    yield* query(
      "CREATE TABLE IF NOT EXISTS state (stack TEXT NOT NULL, stage TEXT NOT NULL, fqn TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (stack, stage, fqn))",
    );

    const parse = (text: unknown) =>
      typeof text === "string" ? JSON.parse(text, reviveState) : undefined;

    const service: StateService = {
      id: `d1:${databaseName}`,
      getVersion: () => Effect.succeed(STATE_STORE_VERSION),
      listStacks: () =>
        query("SELECT DISTINCT stack FROM state").pipe(
          Effect.map((rows) => rows.map((r) => String(r.stack))),
        ),
      listStages: (stack) =>
        query("SELECT DISTINCT stage FROM state WHERE stack = ?", [stack]).pipe(
          Effect.map((rows) => rows.map((r) => String(r.stage))),
        ),
      get: ({ stack, stage, fqn }) =>
        query("SELECT value FROM state WHERE stack = ? AND stage = ? AND fqn = ?", [
          stack,
          stage,
          fqn,
        ]).pipe(Effect.map((rows) => parse(rows[0]?.value))),
      getReplacedResources: ({ stack, stage }) =>
        query("SELECT value FROM state WHERE stack = ? AND stage = ? AND fqn != ?", [
          stack,
          stage,
          OUTPUT,
        ]).pipe(
          Effect.map((rows) =>
            rows.map((r) => parse(r.value)).filter((v) => v?.status === "replaced"),
          ),
        ),
      set: ({ stack, stage, fqn, value }) =>
        query("INSERT OR REPLACE INTO state (stack, stage, fqn, value) VALUES (?, ?, ?, ?)", [
          stack,
          stage,
          fqn,
          JSON.stringify(encodeState(value)),
        ]).pipe(Effect.as(value)),
      delete: ({ stack, stage, fqn }) =>
        query("DELETE FROM state WHERE stack = ? AND stage = ? AND fqn = ?", [
          stack,
          stage,
          fqn,
        ]).pipe(Effect.asVoid),
      deleteStack: ({ stack, stage }) =>
        (stage === undefined
          ? query("DELETE FROM state WHERE stack = ?", [stack])
          : query("DELETE FROM state WHERE stack = ? AND stage = ?", [stack, stage])
        ).pipe(Effect.asVoid),
      list: ({ stack, stage }) =>
        query("SELECT fqn FROM state WHERE stack = ? AND stage = ? AND fqn != ?", [
          stack,
          stage,
          OUTPUT,
        ]).pipe(Effect.map((rows) => rows.map((r) => String(r.fqn)))),
      getOutput: ({ stack, stage }) =>
        query("SELECT value FROM state WHERE stack = ? AND stage = ? AND fqn = ?", [
          stack,
          stage,
          OUTPUT,
        ]).pipe(Effect.map((rows) => parse(rows[0]?.value))),
      setOutput: ({ stack, stage, value }) =>
        query("INSERT OR REPLACE INTO state (stack, stage, fqn, value) VALUES (?, ?, ?, ?)", [
          stack,
          stage,
          OUTPUT,
          JSON.stringify(encodeState(value)),
        ]).pipe(Effect.as(value)),
    };
    return service;
  });

export const d1State = (options: { readonly databaseName: string }) =>
  Layer.effect(State, Effect.cached(makeD1State(options.databaseName).pipe(Effect.orDie)));
