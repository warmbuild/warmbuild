import { Effect, Layer } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";

export interface Sent {
  readonly method: string;
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string | undefined;
}

export interface Reply {
  readonly status: number;
  readonly json?: unknown;
  readonly text?: string;
}

const NO_BODY_STATUSES = new Set([204, 205, 304]);

const bodyOf = (reply: Reply) => {
  if (NO_BODY_STATUSES.has(reply.status)) return null;
  if (reply.json !== undefined) return JSON.stringify(reply.json);
  return reply.text ?? "";
};

const textOf = (body: { readonly _tag: string; readonly body?: unknown }) =>
  body._tag === "Uint8Array" && body.body instanceof Uint8Array
    ? new TextDecoder().decode(body.body)
    : undefined;

export const fakeHttp = (route: (sent: Sent) => Reply) => {
  const sent: Array<Sent> = [];
  const client = HttpClient.make((request, url) =>
    Effect.sync(() => {
      const entry: Sent = {
        method: request.method,
        url: url.toString(),
        headers: request.headers,
        body: textOf(request.body),
      };
      sent.push(entry);
      const reply = route(entry);
      return HttpClientResponse.fromWeb(
        request,
        new Response(bodyOf(reply), { status: reply.status }),
      );
    }),
  );
  return { layer: Layer.succeed(HttpClient.HttpClient, client), sent };
};

export const pathOf = (sent: Sent) => {
  const url = new URL(sent.url);
  return `${url.pathname}${url.search}`;
};
