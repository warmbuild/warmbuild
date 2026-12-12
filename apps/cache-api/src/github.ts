import { githubHeaders, importAppKey, installationToken } from "@warmbuild/backend/github-app";
import { Context, Effect, Layer } from "effect";
import { WorkerEnv } from "./env.ts";

const TTL = 10 * 60 * 1000;

// The default branch of a repository, through the tenant's installation of the GitHub App.
// Undefined when unknown (no app configured, or GitHub unreachable).
export class DefaultBranch extends Context.Service<
  DefaultBranch,
  {
    readonly get: (
      repository: string,
      installationId: string | null,
    ) => Effect.Effect<string | undefined>;
  }
>()("warmbuild/DefaultBranch") {
  static readonly layer = Layer.effect(
    DefaultBranch,
    Effect.gen(function* () {
      const env = yield* WorkerEnv;
      const appId = env.GITHUB_APP_ID;
      const pem = env.GITHUB_APP_PRIVATE_KEY;
      const cache = new Map<string, { at: number; branch: string | undefined }>();
      let key: Promise<CryptoKey> | undefined;
      return {
        get: (repository, installationId) =>
          Effect.gen(function* () {
            if (!appId || !pem || !installationId) return undefined;
            const hit = cache.get(repository);
            if (hit && Date.now() - hit.at < TTL) return hit.branch;
            const branch = yield* Effect.tryPromise(async () => {
              key ??= importAppKey(pem);
              const token = await installationToken(appId, await key, installationId);
              const response = await fetch(`https://api.github.com/repos/${repository}`, {
                headers: githubHeaders(token),
              });
              if (!response.ok) return undefined;
              return ((await response.json()) as { default_branch?: string }).default_branch;
            }).pipe(Effect.orElseSucceed(() => undefined));
            cache.set(repository, { at: Date.now(), branch });
            return branch;
          }),
      };
    }),
  );

  static readonly fixed = (branch: string | undefined) =>
    Layer.succeed(DefaultBranch, { get: () => Effect.succeed(branch) });
}
