import { visitOf } from "@warmbuild/backend/events";
import { Effect, Option, Schema, Stream } from "effect";
import {
  TEAM_REQUEST_ACTION,
  TEAM_REQUEST_COPY,
  TEAM_REQUEST_LIMITS,
  TEAM_REQUEST_PARAM,
} from "../../ui/content/pricing/team-request.ts";
import { ProductEvents } from "../product-events.ts";
import { webRoute } from "../routes.ts";
import { TeamRequestNotifier } from "./email.ts";
import {
  newTeamRequest,
  TeamRequestEmail,
  TeamRequestInput,
  TeamRequests,
  TeamRequestStoreError,
} from "./team-requests.ts";

export const TEAM_REQUESTS_PATH = TEAM_REQUEST_ACTION;

// Every field at its limit, form-encoded in 3-byte characters, is about 22 KB.
const MAX_BODY_BYTES = 32 * 1024;

const redirectTo = (outcome: "sent" | "error") => `/?${TEAM_REQUEST_PARAM}=${outcome}#pricing`;

type BodyFormat = "json" | "form";

class BodyTooLarge extends Schema.TaggedError<BodyTooLarge>()("BodyTooLarge", {}) {}
class MalformedBody extends Schema.TaggedError<MalformedBody>()("MalformedBody", {}) {}
class InvalidTeamRequest extends Schema.TaggedError<InvalidTeamRequest>()("InvalidTeamRequest", {
  field: Schema.Literals(["email", "fields"]),
}) {}

type SubmitError = BodyTooLarge | MalformedBody | InvalidTeamRequest | TeamRequestStoreError;

const formatOf = (contentType: string | null): BodyFormat | undefined => {
  const type = (contentType ?? "").split(";")[0]!.trim().toLowerCase();
  if (type === "application/json") return "json";
  if (type === "application/x-www-form-urlencoded") return "form";
  return undefined;
};

const declaredTooLarge = (request: Request) =>
  Number(request.headers.get("content-length") ?? "0") > MAX_BODY_BYTES;

interface Received {
  readonly chunk: Uint8Array;
  readonly total: number;
}

const withRunningTotal = (total: number, chunk: Uint8Array) => {
  const next = total + chunk.byteLength;
  return [next, [{ chunk, total: next }]] as const;
};

// Stops reading at the limit whatever Content-Length claims.
const readCapped = (body: ReadableStream<Uint8Array>) =>
  Stream.fromReadableStream({ evaluate: () => body, onError: (cause) => cause }).pipe(
    Stream.mapAccum(() => 0, withRunningTotal),
    Stream.takeUntil((received) => received.total > MAX_BODY_BYTES),
    Stream.runCollect,
    Effect.orDie,
  );

const concatBytes = (received: ReadonlyArray<Received>, total: number) => {
  const bytes = new Uint8Array(total);
  for (const { chunk, total: end } of received) bytes.set(chunk, end - chunk.byteLength);
  return bytes;
};

const readBody = Effect.fn("readTeamRequestBody")(function* (request: Request) {
  if (declaredTooLarge(request)) return yield* new BodyTooLarge();
  const body = request.body;
  if (!body) return "";
  const received = yield* readCapped(body);
  const total = received.at(-1)?.total ?? 0;
  if (total > MAX_BODY_BYTES) return yield* new BodyTooLarge();
  return new TextDecoder().decode(concatBytes(received, total));
});

const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown));

const parseBody = (format: BodyFormat, text: string): Effect.Effect<unknown, MalformedBody> =>
  format === "json"
    ? decodeJson(text).pipe(Effect.mapError(() => new MalformedBody()))
    : Effect.succeed(Object.fromEntries(new URLSearchParams(text)));

const decodeHoneypot = Schema.decodeUnknownOption(Schema.Struct({ website: Schema.String }));

const isHoneypotHit = (raw: unknown) =>
  Option.exists(decodeHoneypot(raw), ({ website }) => website.trim() !== "");

const decodeEmail = Schema.decodeUnknownOption(Schema.Struct({ email: TeamRequestEmail }));

const emailIsValid = (raw: unknown) => Option.isSome(decodeEmail(raw));

const decodeInput = (raw: unknown) =>
  Schema.decodeUnknownEffect(TeamRequestInput)(raw).pipe(
    Effect.mapError(
      () => new InvalidTeamRequest({ field: emailIsValid(raw) ? "fields" : "email" }),
    ),
  );

const submit = Effect.fn("submitTeamRequest")(function* (format: BodyFormat, request: Request) {
  const store = yield* TeamRequests;
  const events = yield* ProductEvents;
  const notifier = yield* TeamRequestNotifier;
  const raw = yield* parseBody(format, yield* readBody(request));
  if (isHoneypotHit(raw)) return "dropped" as const;
  const input = yield* decodeInput(raw);
  const stored = newTeamRequest(input, request);
  const id = yield* store.add(stored);
  const visit = visitOf(request);
  const detail = stored.size || "unknown";
  yield* events.record({ ...visit, path: stored.page, name: "team_request", detail });
  yield* notifier.notify(id, stored);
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

const unsupportedBody = () => {
  const message = "Send the request as JSON or as a form.";
  return json(415, { ok: false, error: "UnsupportedBody", message });
};

export const teamRequestRoute = webRoute((request) => {
  if (request.method !== "POST") {
    return Effect.succeed(new Response(null, { status: 405, headers: { allow: "POST" } }));
  }
  const format = formatOf(request.headers.get("content-type"));
  if (!format) return Effect.succeed(unsupportedBody());
  return submit(format, request).pipe(
    Effect.tapError(logFailure),
    Effect.match({
      onSuccess: () => succeeded(format),
      onFailure: (error) => failed(format, error),
    }),
  );
});

export const withTeamRequestNotice = (request: Request, response: Response) => {
  const outcome = new URL(request.url).searchParams.get(TEAM_REQUEST_PARAM);
  if (outcome !== "sent" && outcome !== "error") return response;
  const selector = `[data-team-notice="${outcome}"]`;
  return new HTMLRewriter()
    .on(selector, { element: (element) => void element.removeAttribute("hidden") })
    .transform(response);
};
