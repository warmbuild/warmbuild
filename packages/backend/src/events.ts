import { Result } from "effect";

// No cookies, IP addresses or user ids; a tenant id only on events about a tenant. Layout and
// event names: docs/analytics.md.

export const EVENT_NAMES = [
  "page_view",
  "install_script",
  "invite_visit",
  "invite_redeem",
  "sign_in",
  "cli_login",
  "mcp_sign_in",
  "app_install",
  "app_uninstall",
  "tenant_approved",
  "milestone",
  "team_request",
  "install_copy",
  "cta_click",
] as const;
export type EventName = (typeof EVENT_NAMES)[number];

export const BEACON_EVENTS: ReadonlySet<string> = new Set<EventName>(["install_copy", "cta_click"]);

export interface ProductEvent {
  readonly name: EventName;
  readonly path?: string | undefined;
  readonly referrer?: string | undefined;
  readonly utmSource?: string | undefined;
  readonly utmMedium?: string | undefined;
  readonly utmCampaign?: string | undefined;
  readonly country?: string | undefined;
  readonly device?: Device | undefined;
  readonly invite?: string | undefined;
  readonly tenantId?: string | undefined;
  readonly detail?: string | undefined;
}

// Blob positions; the web Worker's Growth queries read the same ones.
export const EventColumns = {
  name: "blob1",
  path: "blob2",
  referrer: "blob3",
  utmSource: "blob4",
  utmMedium: "blob5",
  utmCampaign: "blob6",
  country: "blob7",
  device: "blob8",
  invite: "blob9",
  tenantId: "blob10",
  detail: "blob11",
} as const;

const clip = (s: string | undefined, n = 96) => (s ?? "").slice(0, n);

// Product analytics are best effort: a write Analytics Engine refuses never fails the request.
export const recordEvent = (dataset: AnalyticsEngineDataset | undefined, e: ProductEvent) => {
  Result.try(() =>
    dataset?.writeDataPoint({
      indexes: [e.name],
      blobs: [
        e.name,
        clip(e.path, 200),
        clip(e.referrer),
        clip(e.utmSource),
        clip(e.utmMedium),
        clip(e.utmCampaign),
        clip(e.country, 8),
        e.device ?? "",
        clip(e.invite, 48),
        clip(e.tenantId, 48),
        clip(e.detail, 48),
      ],
      doubles: [1],
    }),
  );
};

export const MILESTONES = [
  "approved",
  "first_ci_session",
  "first_write",
  "first_hit",
  "first_warm_pr",
] as const;
export type Milestone = (typeof MILESTONES)[number];

// RETURNING answers a row only when the milestone is new, so each is recorded once.
const INSERT_MILESTONE = [
  "INSERT INTO tenant_milestones (tenant_id, name, at) VALUES (?, ?, ?)",
  "ON CONFLICT DO NOTHING RETURNING at",
].join(" ");

export const markMilestone = async (
  db: D1Database,
  events: AnalyticsEngineDataset | undefined,
  tenantId: string,
  name: Milestone,
  detail = "",
) => {
  const row = await db.prepare(INSERT_MILESTONE).bind(tenantId, name, Date.now()).first();
  if (row) {
    recordEvent(events, {
      name: name === "approved" ? "tenant_approved" : "milestone",
      tenantId,
      detail: name === "approved" ? detail : name,
    });
  }
  return row !== null;
};

export type Device = "desktop" | "mobile" | "tablet" | "bot" | "cli";

export const deviceClass = (userAgent: string | null): Device => {
  const ua = userAgent ?? "";
  if (
    !ua ||
    /bot|crawl|spider|slurp|preview|monitor|headless|lighthouse|facebookexternalhit|embedly/i.test(
      ua,
    )
  )
    return "bot";
  if (/^(curl|wget|httpie|python-requests|go-http-client|node)/i.test(ua)) return "cli";
  if (/ipad|tablet/i.test(ua)) return "tablet";
  if (/mobi|iphone|android/i.test(ua)) return "mobile";
  return "desktop";
};

export const referrerHost = (referrer: string | null, ownHost: string) => {
  if (!referrer) return "";
  const url = URL.parse(referrer);
  if (url === null) return "";
  const host = url.hostname.replace(/^www\./, "");
  return host === ownHost.replace(/^www\./, "") ? "" : host;
};

export const visitOf = (request: Request): Omit<ProductEvent, "name"> => {
  const url = new URL(request.url);
  const cf = (request as Request & { cf?: { country?: string } }).cf;
  const q = (k: string) => url.searchParams.get(k)?.toLowerCase() || undefined;
  return {
    path: url.pathname,
    referrer: referrerHost(request.headers.get("referer"), url.hostname),
    utmSource: q("utm_source") ?? q("ref"),
    utmMedium: q("utm_medium"),
    utmCampaign: q("utm_campaign"),
    country: cf?.country,
    invite: q("invite"),
    device: deviceClass(request.headers.get("user-agent")),
  };
};
