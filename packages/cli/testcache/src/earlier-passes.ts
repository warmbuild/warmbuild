import { Console, Effect, Layer, Option } from "effect";
import { warmbuildUrl } from "@warmbuild/core/environment-variables";
import { CredentialSource } from "@warmbuild/cas/transport/credential-source";
import { httpTransport } from "@warmbuild/cas/transport/http-transport";
import { Transport } from "@warmbuild/cas/transport/transport";

export const DEFAULT_URL = "https://cache.warmbuild.dev";
const RESULTS_TIMEOUT_BEFORE_RUNNING_EVERY_TARGET = "30 seconds";

const errorMessage = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

export const cacheUrl = Effect.fnUntraced(function* (given: Option.Option<string>) {
  const url = Option.getOrUndefined(given);
  if (url) return url;
  const configured = yield* warmbuildUrl;
  return configured || DEFAULT_URL;
});

const testResults = Effect.fnUntraced(function* (keys: ReadonlyArray<string>) {
  const transport = yield* Transport;
  return yield* transport.testResults(keys);
});

const everyTargetRuns = Effect.fnUntraced(function* (error: unknown) {
  yield* Console.error(
    `warmbuild: no earlier test results (${errorMessage(error)}); every target runs`,
  );
  return [];
});

export const earlierPasses = (keys: ReadonlyArray<string>, url: string) =>
  testResults(keys).pipe(
    Effect.provide(httpTransport(url).pipe(Layer.provide(CredentialSource.fromEnv))),
    Effect.timeout(RESULTS_TIMEOUT_BEFORE_RUNNING_EVERY_TARGET),
    Effect.catch(everyTargetRuns),
  );
