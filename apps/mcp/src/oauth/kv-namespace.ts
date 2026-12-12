import type { Effect } from "effect";
import { type ListOptions, OAuthStore, type PutOptions, type ValueType } from "./store.ts";

// The part of the KV namespace API the OAuth provider calls, as Promises: worker.ts passes the
// Worker's runtime as `run`.

export type RunStore = <A>(effect: Effect.Effect<A, never, OAuthStore>) => Promise<A>;

type GetOptions = ValueType | { readonly type?: ValueType | undefined } | undefined;

const valueType = (options: GetOptions): ValueType => {
  if (typeof options === "string") return options;
  return options?.type ?? "text";
};

export const oauthKvNamespace = (run: RunStore) => ({
  get: (key: string, options?: GetOptions) =>
    run(OAuthStore.use((store) => store.get(key, valueType(options)))),
  put: (key: string, value: string, options: PutOptions = {}) =>
    run(OAuthStore.use((store) => store.put(key, value, options))),
  delete: (key: string) => run(OAuthStore.use((store) => store.remove(key))),
  list: (options: ListOptions = {}) => run(OAuthStore.use((store) => store.list(options))),
});

export type OAuthKvNamespace = ReturnType<typeof oauthKvNamespace>;
