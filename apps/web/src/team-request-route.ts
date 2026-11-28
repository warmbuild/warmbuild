// POST /api/team-requests: the Team plan request form. The page's script sends JSON and reads a
// JSON answer; a plain form post (no script) gets a 303 back to the pricing section, where the
// page shows a notice for ?team-request=sent or =error.
import { recordEvent, visitOf } from "@warmbuild/backend/Events";
import { Effect, Option, Schema } from "effect";
import {
  TEAM_REQUEST_ACTION,
  TEAM_REQUEST_COPY,
  TEAM_REQUEST_LIMITS,
  TEAM_REQUEST_PARAM,
} from "../ui/content/team-request.ts";
import { WebEnv } from "./env.ts";
import { notifyTeamRequest } from "./team-request-email.ts";
import {
  newTeamRequest,
  TeamRequestEmail,
  TeamRequestInput,
  TeamRequests,
  TeamRequestStoreError,
} from "./team-requests.ts";

export const TEAM_REQUESTS_PATH = TEAM_REQUEST_ACTION;

/**
 * The longest honest body: every field at its limit, form-encoded, in 3-byte characters (9 bytes
 * each once percent-encoded) is about 22 KB. Anything bigger is not a person filling in the form.
 */
const MAX_BODY_BYTES = 32 * 1024;

/** The honeypot field: hidden on the page, so only bots fill it in. */
const HONEYPOT_FIELD = "website";

const redirectTo = (outcome: "sent" | "error") => `/?${TEAM_REQUEST_PARAM}=${outcome}#pricing`;

type BodyFormat = "json" | "form";

class BodyTooLarge extends Schema.TaggedError<BodyTooLarge>()("BodyTooLarge", {}) {}
class MalformedBody extends Schema.TaggedError<MalformedBody>()("MalformedBody", {}) {}
class InvalidTeamRequest extends Schema.TaggedError<InvalidTeamRequest>()("InvalidTeamRequest", {
  field: Schema.Literals(["email", "fields"]),
}) {}

type SubmitError = BodyTooLarge | MalformedBody | InvalidTeamRequest | TeamRequestStoreError;

/** JSON from the page's script, or a plain HTML form post; nothing else is read. */
const formatOf = (contentType: string | null): BodyFormat | undefined => {
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (type === "application/json") return "json";
  if (type === "application/x-www-form-urlencoded") return "form";
  return undefined;
};

const declaredTooLarge = (request: Request) =>
  Number(request.headers.get("content-length") ?? "0") > MAX_BODY_BYTES;

/** Reads the body, stopping at the limit whatever Content-Length claims. */
const readCapped = async (body: ReadableStream<Uint8Array> | null) => {
  if (!body) return "";
  const reader = body.getReader();
  const chunks: Array<Uint8Array> = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BODY_BYTES) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(concatBytes(chunks, total));
};

const concatBytes = (chunks: ReadonlyArray<Uint8Array>, total: number) => {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
};

const readBody = Effect.fn("readTeamRequestBody")(function* (request: Request) {
  if (declaredTooLarge(request)) return yield* new BodyTooLarge();
  const text = yield* Effect.promise(() => readCapped(request.body));
  if (text === undefined) return yield* new BodyTooLarge();
  return text;
});

const parseJson = (text: string) =>
  Effect.try({ try: (): unknown => JSON.parse(text), catch: () => new MalformedBody() });

const parseBody = (format: BodyFormat, text: string): Effect.Effect<unknown, MalformedBody> =>
  format === "json"
    ? parseJson(text)
    : Effect.succeed(Object.fromEntries(new URLSearchParams(text)));

const fieldOf = (raw: unknown, name: string): unknown =>
  typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>)[name] : undefined;

const isHoneypotHit = (raw: unknown) => {
  const value = fieldOf(raw, HONEYPOT_FIELD);
  return typeof value === "string" && value.trim() !== "";
};

const decodeEmail = Schema.decodeUnknownOption(TeamRequestEmail);

const emailIsValid = (raw: unknown) => Option.isSome(decodeEmail(fieldOf(raw, "email")));

/** Names the email when that is what's wrong, so the form can say so. */
const decodeInput = (raw: unknown) =>
  Schema.decodeUnknownEffect(TeamRequestInput)(raw).pipe(
    Effect.mapError(
      () => new InvalidTeamRequest({ field: emailIsValid(raw) ? "fields" : "email" }),
    ),
  );

/** Reads, checks and stores one request; "dropped" for a honeypot hit, which stores nothing. */
const submit = Effect.fn("submitTeamRequest")(function* (format: BodyFormat, request: Request) {
  const env = yield* WebEnv;
  const store = yield* TeamRequests;
  const raw = yield* parseBody(format, yield* readBody(request));
  if (isHoneypotHit(raw)) return "dropped" as const;
  const input = yield* decodeInput(raw);
  const stored = newTeamRequest(input, request);
  const id = yield* store.add(stored);
  const visit = visitOf(request);
  const detail = stored.size || "unknown";
  recordEvent(env.EVENTS, { ...visit, path: stored.page, name: "team_request", detail });
  yield* notifyTeamRequest(env.TEAM_REQUEST_EMAIL, id, stored);
  return "stored" as const;
});

const json = (status: number, body: Record<string, unknown>) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const seeOther = (location: string) =>
  new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });

const errorMessage = (error: SubmitError) => {
  if (error instanceof InvalidTeamRequest && error.field === "email") {
    return TEAM_REQUEST_COPY.invalidEmail;
  }
  if (error instanceof InvalidTeamRequest) {
    return `Keep the note under ${TEAM_REQUEST_LIMITS.note} characters and try again.`;
  }
  return TEAM_REQUEST_COPY.error;
};

const errorStatus = (error: SubmitError) => {
  if (error instanceof BodyTooLarge) return 413;
  if (error instanceof TeamRequestStoreError) return 503;
  return 400;
};

const succeeded = (format: BodyFormat) =>
  format === "form" ? seeOther(redirectTo("sent")) : json(200, { ok: true });

const failed = (format: BodyFormat, error: SubmitError) => {
  if (format === "form") return seeOther(redirectTo("error"));
  return json(errorStatus(error), { ok: false, error: error._tag, message: errorMessage(error) });
};

const logFailure = (error: SubmitError) =>
  error instanceof TeamRequestStoreError
    ? Effect.logError("team request not stored", error.cause)
    : Effect.void;

/** The whole endpoint: method, body format, then submit and answer in the caller's format. */
export const teamRequestRoute = (request: Request) => {
  if (request.method !== "POST") {
    return Effect.succeed(new Response(null, { status: 405, headers: { allow: "POST" } }));
  }
  const format = formatOf(request.headers.get("content-type"));
  if (!format) {
    const message = "Send the request as JSON or as a form.";
    return Effect.succeed(json(415, { ok: false, error: "UnsupportedBody", message }));
  }
  return submit(format, request).pipe(
    Effect.tapError(logFailure),
    Effect.match({
      onSuccess: () => succeeded(format),
      onFailure: (error) => failed(format, error),
    }),
  );
};

/** The landing page after a form post without script: unhides the notice for the outcome. */
export const withTeamRequestNotice = (request: Request, response: Response) => {
  const outcome = new URL(request.url).searchParams.get(TEAM_REQUEST_PARAM);
  if (outcome !== "sent" && outcome !== "error") return response;
  const selector = `[data-team-notice="${outcome}"]`;
  return new HTMLRewriter()
    .on(selector, { element: (element) => void element.removeAttribute("hidden") })
    .transform(response);
};
