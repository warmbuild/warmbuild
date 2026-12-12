import { Protocol } from "@warmbuild/api";
import { hmacKey } from "@warmbuild/backend/crypto";
import { recordEvent } from "@warmbuild/backend/events";
import { Effect } from "effect";
import { auditAutoApproved } from "../approval-audit.ts";
import type { Env } from "../env.ts";
import type { GitHubInstallation } from "./github.ts";
import { redeemClaim } from "../invite-links/claims.ts";
import type { Run } from "../routes.ts";
import { Store } from "../store/store.ts";

const SIGNATURE_PREFIX = "sha256=";
const INSTALLED_ACTIONS = new Set(["created", "unsuspend", "new_permissions_accepted"]);
const REMOVED_ACTIONS = new Set(["deleted", "suspend"]);

interface InstallationEvent {
  readonly action: string;
  readonly installation: {
    readonly id: number;
    readonly account: { readonly id: number; readonly login: string; readonly type: string };
  };
  readonly sender?: { readonly id: number; readonly login: string };
}

const verifySignature = async (secret: string, body: Uint8Array, header: string | null) => {
  if (!header?.startsWith(SIGNATURE_PREFIX)) return false;
  let expected: Uint8Array;
  try {
    expected = Protocol.fromHex(header.slice(SIGNATURE_PREFIX.length));
  } catch {
    return false;
  }
  return crypto.subtle.verify("HMAC", await hmacKey(secret), expected, body);
};

const parseEvent = (body: Uint8Array): { readonly event: InstallationEvent } | undefined => {
  try {
    return { event: JSON.parse(new TextDecoder().decode(body)) as InstallationEvent };
  } catch {
    return undefined;
  }
};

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

const installed = (env: Env, event: InstallationEvent, installation: GitHubInstallation) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const created = yield* store.installed(installation);
    yield* store.audit({
      adminId: "github",
      action: `installation:${event.action}`,
      tenantId: installation.account.id,
      detail: { login: installation.account.login },
    });
    yield* auditAutoApproved(env, created._tag === "Some" ? [created.value] : []);
    if (event.action === "created")
      recordEvent(env.EVENTS, {
        name: "app_install",
        tenantId: installation.account.id,
        detail: installation.account.type,
      });
    if (event.action === "created" && event.sender)
      yield* redeemClaim(String(event.sender.id), installation.account.id).pipe(Effect.ignore);
  });

// The tenant keeps its status: whether it stays approved is the admin's call.
const removed = (env: Env, event: InstallationEvent, installation: GitHubInstallation) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const tenant = yield* store.uninstalled(installation.id);
    if (event.action === "deleted")
      recordEvent(env.EVENTS, { name: "app_uninstall", tenantId: installation.account.id });
    yield* store.audit({
      adminId: "github",
      action: `installation:${event.action}`,
      tenantId: tenant._tag === "Some" ? tenant.value : installation.account.id,
      detail: { login: installation.account.login },
    });
  });

const handleInstallationEvent = (env: Env, event: InstallationEvent) => {
  const installation = installationOf(event);
  if (INSTALLED_ACTIONS.has(event.action)) return installed(env, event, installation);
  if (REMOVED_ACTIONS.has(event.action)) return removed(env, event, installation);
  return Effect.void;
};

export const webhook = async (env: Env, request: Request, run: Run) => {
  if (!env.GITHUB_WEBHOOK_SECRET)
    return new Response("webhook secret not configured", { status: 503 });
  const body = new Uint8Array(await request.arrayBuffer());
  const signature = request.headers.get("x-hub-signature-256");
  const verified = await verifySignature(env.GITHUB_WEBHOOK_SECRET, body, signature);
  if (!verified) return new Response("bad signature", { status: 401 });
  const event = request.headers.get("x-github-event");
  if (event !== "installation") return new Response(null, { status: 204 });
  const parsed = parseEvent(body);
  if (!parsed) return new Response("bad payload", { status: 400 });
  await run(handleInstallationEvent(env, parsed.event));
  return new Response(null, { status: 204 });
};
