import type { Credential } from "@warmbuild/api";
import { Context, Effect, type FileSystem, Layer, type Path, Schema } from "effect";
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/http";
import { readCredentials, SecretStore } from "@warmbuild/auth/credentials";
import {
  oidcRequestToken,
  oidcRequestUrl,
  warmbuildToken,
} from "@warmbuild/core/environment-variables";
import { TransportError } from "./transport.ts";

const OidcToken = Schema.Struct({ value: Schema.String });

const NO_CREDENTIALS =
  "no credentials: run in GitHub Actions with id-token: write, or set WARMBUILD_TOKEN or run " +
  "warmbuild login";

const requestOidcToken = (client: HttpClient.HttpClient, url: string, bearer: string) =>
  Effect.gen(function* () {
    const request = HttpClientRequest.get(`${url}&audience=warmbuild`).pipe(
      HttpClientRequest.bearerToken(bearer),
    );
    const response = yield* client.execute(request);
    if (response.status < 200 || response.status >= 300) {
      return yield* Effect.fail(new Error(`OIDC token request ${response.status}`));
    }
    const json = yield* response.json;
    const body = yield* Schema.decodeUnknownEffect(OidcToken)(json);
    return body.value;
  }).pipe(
    Effect.mapError(
      (error) =>
        new TransportError({ message: String(error), unavailable: false, reason: "token" }),
    ),
  );

const credentialFromEnvironment = (client: HttpClient.HttpClient) =>
  Effect.gen(function* () {
    const url = yield* oidcRequestUrl;
    const bearer = yield* oidcRequestToken;
    if (url && bearer) {
      const token = yield* requestOidcToken(client, url, bearer);
      return { kind: "oidc", token } as const;
    }
    const environmentToken = yield* warmbuildToken;
    const apiToken = environmentToken ?? (yield* readCredentials())?.token;
    if (apiToken) return { kind: "apiToken", token: apiToken } as const;
    return yield* new TransportError({
      message: NO_CREDENTIALS,
      unavailable: true,
      reason: "token",
    });
  });

export class CredentialSource extends Context.Service<
  CredentialSource,
  { readonly get: Effect.Effect<Credential, TransportError> }
>()("warmbuild/CredentialSource") {
  static readonly fromEnv = Layer.effect(
    CredentialSource,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;
      const services = yield* Effect.context<SecretStore | FileSystem.FileSystem | Path.Path>();
      return { get: credentialFromEnvironment(client).pipe(Effect.provide(services)) };
    }),
  ).pipe(Layer.provide([FetchHttpClient.layer, SecretStore.layer]));

  static readonly fixed = (credential: Credential) =>
    Layer.succeed(CredentialSource, { get: Effect.succeed(credential) });
}
