import { Context } from "effect";

export class ExecutionCtx extends Context.Service<
  ExecutionCtx,
  { readonly waitUntil: (promise: Promise<unknown>) => void }
>()("warmbuild/ExecutionCtx") {}
