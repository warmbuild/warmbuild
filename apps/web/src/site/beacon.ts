import { BEACON_EVENTS, EVENT_NAMES, visitOf } from "@warmbuild/backend/events";
import { Effect, Option, Schema } from "effect";
import { ProductEvents } from "../product-events.ts";
import { webRoute } from "../routes.ts";

const MAX_BEACON_CHARS = 1024;

const decodeBeacon = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ name: Schema.Literals(EVENT_NAMES) })),
);

const beaconEventOf = (text: string) =>
  Option.filter(decodeBeacon(text.slice(0, MAX_BEACON_CHARS)), ({ name }) =>
    BEACON_EVENTS.has(name),
  );

const refererPath = (referer: string | null) =>
  referer !== null && URL.canParse(referer) ? new URL(referer).pathname : "";

export const beacon = webRoute((request) =>
  Effect.gen(function* () {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    const events = yield* ProductEvents;
    const text = yield* Effect.promise(() => request.text());
    const event = beaconEventOf(text);
    if (Option.isNone(event)) return new Response("unknown event", { status: 400 });
    yield* events.record({
      ...visitOf(request),
      referrer: "",
      path: refererPath(request.headers.get("referer")),
      name: event.value.name,
    });
    return new Response(null, { status: 204 });
  }),
);
