import { Console, Effect, Layer } from "effect";
import { CredentialSource } from "@warmbuild/cas/transport/credential-source";
import { httpTransport } from "@warmbuild/cas/transport/http-transport";
import { Transport } from "@warmbuild/cas/transport/transport";

export const DEFAULT_URL = "https://cache.warmbuild.dev";
const RESULTS_TIMEOUT_BEFORE_RUNNING_EVERY_TARGET = "30 seconds";

const errorMessage = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

export const earlierPasses = (keys: ReadonlyArray<string>, url: string) =>
  Effect.gen(function* () {
    return yield* (yield* Transport).testResults(keys);
  }).pipe(
    Effect.provide(httpTransport(url).pipe(Layer.provide(CredentialSource.fromEnv))),
    Effect.timeout(RESULTS_TIMEOUT_BEFORE_RUNNING_EVERY_TARGET),
    Effect.catch((error) =>
      Console.error(
        `warmbuild: no earlier test results (${errorMessage(error)}); every target runs`,
      ).pipe(Effect.as([])),
    ),
  );
