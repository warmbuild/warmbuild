import { githubHeaders, importAppKey, installationToken } from "@warmbuild/backend/github-app";
import { Context, Effect, Layer, Option, Redacted, Schema } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { CacheConfig, type GitHubAppConfig } from "./config.ts";

const BRANCH_TTL_MILLIS = 10 * 60 * 1000;

const GitHubRepository = Schema.Struct({ default_branch: Schema.optional(Schema.String) });

interface CachedBranch {
  readonly at: number;
  readonly branch: string | undefined;
}

export class DefaultBranch extends Context.Service<
  DefaultBranch,
  {
    readonly get: (
      repository: string,
      installationId: string | null,
    ) => Effect.Effect<string | undefined>;
  }
>()("warmbuild/DefaultBranch") {
  static readonly live = (app: GitHubAppConfig) =>
    Layer.effect(
      DefaultBranch,
      Effect.gen(function* () {
        const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient);
        const appKey = yield* Effect.cached(
          Effect.tryPromise(() => importAppKey(Redacted.value(app.privateKey))),
        );
        const cache = new Map<string, CachedBranch>();

        const fromGitHub = (repository: string, installationId: string) =>
          Effect.gen(function* () {
            const key = yield* appKey;
            const token = yield* Effect.tryPromise(() =>
              installationToken(app.appId, key, installationId),
            );
            const response = yield* client.get(`https://api.github.com/repos/${repository}`, {
              headers: githubHeaders(token),
            });
            const found = yield* HttpClientResponse.schemaBodyJson(GitHubRepository)(response);
            return found.default_branch;
          }).pipe(Effect.orElseSucceed(() => undefined));

        const cached = (repository: string) => {
          const hit = cache.get(repository);
          return hit && Date.now() - hit.at < BRANCH_TTL_MILLIS
            ? Option.some(hit.branch)
            : Option.none();
        };

        return {
          get: (repository, installationId) =>
            Effect.gen(function* () {
              if (!installationId) return undefined;
              const hit = cached(repository);
              if (Option.isSome(hit)) return hit.value;
              const branch = yield* fromGitHub(repository, installationId);
              cache.set(repository, { at: Date.now(), branch });
              return branch;
            }),
        };
      }),
    );

  static readonly fixed = (branch: string | undefined) =>
    Layer.succeed(DefaultBranch, { get: () => Effect.succeed(branch) });

  static readonly unconfigured = DefaultBranch.fixed(undefined);

  static readonly layer = Layer.unwrap(
    Effect.gen(function* () {
      const { githubApp } = yield* CacheConfig;
      return Option.match(githubApp, {
        onNone: () => DefaultBranch.unconfigured,
        onSome: DefaultBranch.live,
      });
    }),
  );
}
