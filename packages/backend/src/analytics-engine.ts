import { Effect, type Redacted, Schema } from "effect";
import { type HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http";

const ERROR_BODY_CHARS = 200;

export interface AnalyticsAccount {
  readonly accountId: string;
  readonly token: Redacted.Redacted;
}

const AnalyticsRow = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Number]));

const AnalyticsResult = Schema.Struct({ data: Schema.Array(AnalyticsRow) });

export type AnalyticsRow = typeof AnalyticsRow.Type;

export class AnalyticsError extends Schema.TaggedError<AnalyticsError>()("AnalyticsError", {
  message: Schema.String,
}) {}

const sqlEndpoint = (accountId: string) =>
  `https://api.cloudflare.com/client/v4/accounts/${accountId}/analytics_engine/sql`;

const refused = (response: HttpClientResponse.HttpClientResponse) =>
  Effect.flatMap(response.text, (body) =>
    Effect.fail(
      new AnalyticsError({
        message: `analytics ${response.status}: ${body.slice(0, ERROR_BODY_CHARS)}`,
      }),
    ),
  );

const asAnalyticsError = (error: { readonly message: string }) =>
  error instanceof AnalyticsError ? error : new AnalyticsError({ message: error.message });

export const analyticsQuery =
  (client: HttpClient.HttpClient, account: AnalyticsAccount) =>
  (sql: string): Effect.Effect<ReadonlyArray<AnalyticsRow>, AnalyticsError> =>
    HttpClientRequest.post(sqlEndpoint(account.accountId)).pipe(
      HttpClientRequest.bearerToken(account.token),
      HttpClientRequest.bodyText(sql),
      client.execute,
      Effect.flatMap(
        HttpClientResponse.matchStatus({
          "2xx": (ok) => HttpClientResponse.schemaBodyJson(AnalyticsResult)(ok),
          orElse: refused,
        }),
      ),
      Effect.map((result) => result.data),
      Effect.mapError(asAnalyticsError),
    );
