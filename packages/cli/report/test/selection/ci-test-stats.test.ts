import { describe, expect, it } from "@effect/vitest";
import { Effect } from "effect";
import { SecretStore } from "@warmbuild/auth/credentials";
import { cacheUrl, defaultBranchHints } from "@warmbuild/selection/ci-test-stats";
import { services } from "./repo.ts";

// Nothing listens on port 1, so the connection is refused at once.
const UNREACHABLE_URL = "http://127.0.0.1:1";

describe("CI test stats", () => {
  it.effect("prefers the --url flag over the environment", () =>
    Effect.gen(function* () {
      const fromFlag = yield* cacheUrl("https://flag.example");
      const fromEnvironment = yield* cacheUrl(undefined);
      expect(fromFlag).toBe("https://flag.example");
      expect(fromEnvironment).toBe("https://environment.example");
    }).pipe(
      Effect.provide(SecretStore.file),
      Effect.provide(
        services({
          WARMBUILD_URL: "https://environment.example",
          WARMBUILD_CREDENTIALS: "/nonexistent/warmbuild/credentials.json",
        }),
      ),
    ),
  );

  it.effect("runs on without hints when the cache cannot be reached", () =>
    Effect.gen(function* () {
      const hints = yield* defaultBranchHints(".", UNREACHABLE_URL);
      expect(hints).toBeNull();
    }).pipe(Effect.provide(services({ GITHUB_ACTIONS: "true" }))),
  );
});
