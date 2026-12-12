import { Protocol } from "@warmbuild/api";
import { hmacKey } from "@warmbuild/backend/crypto";
import { Effect, Option, Redacted, Schema } from "effect";
import { auditAutoApproved } from "../approval-audit.ts";
import { WebConfig } from "../config.ts";
import type { GitHubInstallation } from "./github.ts";
import { redeemClaim } from "../invite-links/claims.ts";
import { ProductEvents } from "../product-events.ts";
import { webRoute } from "../routes.ts";
import { Store } from "../store/store.ts";

const SIGNATURE_PREFIX = "sha256=";
const INSTALLED_ACTIONS = new Set(["created", "unsuspend", "new_permissions_accepted"]);
const REMOVED_ACTIONS = new Set(["deleted", "suspend"]);

const GitHubAccount = Schema.Struct({ id: Schema.Number, login: Schema.String });

const InstallationEvent = Schema.Struct({
  action: Schema.String,
  installation: Schema.Struct({
    id: Schema.Number,
    account: Schema.Struct({ ...GitHubAccount.fields, type: Schema.String }),
  }),
  sender: Schema.optionalKey(GitHubAccount),
});
type InstallationEvent = typeof InstallationEvent.Type;

const decodeInstallationEvent = Schema.decodeUnknownOption(
  Schema.fromJsonString(InstallationEvent),
);

const signatureOf = (header: string | null) =>
  header?.startsWith(SIGNATURE_PREFIX)
    ? Effect.try(() => Protocol.fromHex(header.slice(SIGNATURE_PREFIX.length))).pipe(Effect.option)
    : Effect.succeedNone;

const verifySignature = (secret: Redacted.Redacted, body: Uint8Array, header: string | null) =>
  Effect.gen(function* () {
    const signature = yield* signatureOf(header);
    if (Option.isNone(signature)) return false;
    const key = yield* Effect.promise(() => hmacKey(Redacted.value(secret)));
    return yield* Effect.promise(() => crypto.subtle.verify("HMAC", key, signature.value, body));
  });

const installationOf = (event: InstallationEvent) => {
  const { id, account } = event.installation;
  return {
    id: String(id),
    account: {
      id: String(account.id),
      login: account.login,
      type: account.type === "Organization" ? ("Organization" as const) : ("User" as const),
    },
  } satisfies GitHubInstallation;
};

const installed = (event: InstallationEvent, installation: GitHubInstallation) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const events = yield* ProductEvents;
    const created = yield* store.installed(installation);
    yield* store.audit({
      adminId: "github",
      action: `installation:${event.action}`,
      tenantId: installation.account.id,
      detail: { login: installation.account.login },
    });
    yield* auditAutoApproved(Option.toArray(created));
    if (event.action === "created")
      yield* events.record({
        name: "app_install",
        tenantId: installation.account.id,
        detail: installation.account.type,
      });
    if (event.action === "created" && event.sender)
      yield* redeemClaim(String(event.sender.id), installation.account.id).pipe(Effect.ignore);
  });

// The tenant keeps its status: whether it stays approved is the admin's call.
const removed = (event: InstallationEvent, installation: GitHubInstallation) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const events = yield* ProductEvents;
    const tenant = yield* store.uninstalled(installation.id);
    if (event.action === "deleted")
      yield* events.record({ name: "app_uninstall", tenantId: installation.account.id });
    yield* store.audit({
      adminId: "github",
      action: `installation:${event.action}`,
      tenantId: Option.getOrElse(tenant, () => installation.account.id),
      detail: { login: installation.account.login },
    });
  });

const handleInstallationEvent = (event: InstallationEvent) => {
  const installation = installationOf(event);
  if (INSTALLED_ACTIONS.has(event.action)) return installed(event, installation);
  if (REMOVED_ACTIONS.has(event.action)) return removed(event, installation);
  return Effect.void;
};

const noContent = () => new Response(null, { status: 204 });

const receive = (request: Request, secret: Redacted.Redacted) =>
  Effect.gen(function* () {
    const body = new Uint8Array(yield* Effect.promise(() => request.arrayBuffer()));
    const signature = request.headers.get("x-hub-signature-256");
    const verified = yield* verifySignature(secret, body, signature);
    if (!verified) return new Response("bad signature", { status: 401 });
    if (request.headers.get("x-github-event") !== "installation") return noContent();
    const event = decodeInstallationEvent(new TextDecoder().decode(body));
    if (Option.isNone(event)) return new Response("bad payload", { status: 400 });
    yield* handleInstallationEvent(event.value).pipe(Effect.orDie);
    return noContent();
  });

export const webhook = webRoute((request) =>
  Effect.gen(function* () {
    const { githubWebhookSecret } = yield* WebConfig;
    if (Option.isNone(githubWebhookSecret))
      return new Response("webhook secret not configured", { status: 503 });
    return yield* receive(request, githubWebhookSecret.value);
  }),
);
