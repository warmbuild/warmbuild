import { Effect, type Schema } from "effect";
import { HttpClientResponse } from "effect/http";
import { asGitHubError, unexpectedStatus } from "./github-error.ts";

export const GITHUB_API = "https://api.github.com";

export const jsonBody =
  <S extends Schema.Constraint>(schema: S) =>
  (response: HttpClientResponse.HttpClientResponse) =>
    HttpClientResponse.schemaBodyJson(schema)(response).pipe(Effect.mapError(asGitHubError));

export const okJson = <S extends Schema.Constraint>(schema: S, what: string) =>
  HttpClientResponse.matchStatus({ "2xx": jsonBody(schema), orElse: unexpectedStatus(what) });

export const requireOk = (what: string) =>
  HttpClientResponse.matchStatus({ "2xx": () => Effect.void, orElse: unexpectedStatus(what) });

export const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export const contentsPath = (repository: string, path: string, ref: string) =>
  `/repos/${encodePath(repository)}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`;

// The Contents API takes file contents as base64 of their UTF-8 bytes.
export const base64Of = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  const chars = Array.from(bytes, (byte) => String.fromCharCode(byte));
  return btoa(chars.join(""));
};
