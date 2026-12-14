import { Effect, Schema } from "effect";
import type { HttpClientResponse } from "effect/http";

export class GitHubError extends Schema.TaggedError<GitHubError>()("GitHubError", {
  message: Schema.String,
}) {}

export const unexpectedStatus =
  (what: string) =>
  (response: HttpClientResponse.HttpClientResponse): Effect.Effect<never, GitHubError> =>
    Effect.fail(new GitHubError({ message: `${what} ${response.status}` }));

export const asGitHubError = (error: { readonly message: string }) =>
  error instanceof GitHubError ? error : new GitHubError({ message: error.message });
