// First-party product analytics: one Analytics Engine row per event in the events dataset
// (warmbuild_<stage>_events). No cookies, IP addresses or user ids; a tenant id only on events
// about a tenant. Layout and event names: docs/analytics.md.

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
  // A Team plan request from the pricing form (POST /api/team-requests).
  "team_request",
  // From the landing page's beacon (POST /api/e).
  "install_copy",
  "cta_click",
] as const;
export type EventName = (typeof EVENT_NAMES)[number];

// Events a page may send itself; everything else is recorded by the Workers.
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
  // What kind: new/returning for sign-ins, the milestone's name, how a tenant was approved.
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

export const recordEvent = (dataset: AnalyticsEngineDataset | undefined, e: ProductEvent) => {
  try {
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
    });
  } catch {
    // Analytics never fails a request.
  }
};

// A tenant's firsts (tenant_milestones, migrations/0008_analytics.sql): durable funnel facts.
export const MILESTONES = [
  "approved",
  "first_ci_session",
  "first_write",
  "first_hit",
  "first_warm_pr",
] as const;
export type Milestone = (typeof MILESTONES)[number];

// Records the milestone if the tenant has not reached it yet; true the first time, with an event.
export const markMilestone = async (
  db: D1Database,
  events: AnalyticsEngineDataset | undefined,
  tenantId: string,
  name: Milestone,
  detail = "",
) => {
  const row = await db
    .prepare(
      "INSERT INTO tenant_milestones (tenant_id, name, at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING RETURNING at",
    )
    .bind(tenantId, name, Date.now())
    .first();
  if (row)
    recordEvent(events, {
      name: name === "approved" ? "tenant_approved" : "milestone",
      tenantId,
      detail: name === "approved" ? detail : name,
    });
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

// The referring site's host, without our own.
export const referrerHost = (referrer: string | null, ownHost: string) => {
  if (!referrer) return "";
  try {
    const host = new URL(referrer).hostname.replace(/^www\./, "");
    return host === ownHost.replace(/^www\./, "") ? "" : host;
  } catch {
    return "";
  }
};

// What a request tells about an anonymous visitor: where from, campaign, country, device.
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
