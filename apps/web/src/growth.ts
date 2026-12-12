import type { Growth } from "@warmbuild/api";
import { EventColumns as C } from "@warmbuild/backend/events";
import { Context, Effect, Layer } from "effect";
import { SqlClient } from "effect/sql";
import { linkStatus, type LinkRow } from "./invite-links.ts";

const DAY = 86_400_000;

type Row = Record<string, string | number>;

// What the Growth page reads from Analytics Engine: the events dataset (docs/analytics.md) and
// the usage dataset (docs/architecture.md). Each part is undefined when it cannot be read.
export interface GrowthRows {
  // name, detail, n
  readonly counts?: ReadonlyArray<Row> | undefined;
  // day, name, n
  readonly daily?: ReadonlyArray<Row> | undefined;
  // host, n
  readonly referrers?: ReadonlyArray<Row> | undefined;
  // source, medium, campaign, n
  readonly campaigns?: ReadonlyArray<Row> | undefined;
  // code, n
  readonly inviteVisits?: ReadonlyArray<Row> | undefined;
  // tenant, day: cache traffic per tenant and day, 90 days
  readonly activity?: ReadonlyArray<Row> | undefined;
  // repos
  readonly warm?: ReadonlyArray<Row> | undefined;
}

export class GrowthSource extends Context.Service<
  GrowthSource,
  { readonly read: (days: number) => Effect.Effect<GrowthRows> }
>()("warmbuild/GrowthSource") {
  static readonly analyticsEngine = (options: {
    readonly accountId: string;
    readonly token: string;
    readonly events: string;
    readonly usage: string;
  }) => {
    const ev = options.events.replace(/[^a-z0-9_]/g, "");
    const us = options.usage.replace(/[^a-z0-9_]/g, "");
    const query = async (sql: string) => {
      const response = await fetch(
        `https://api.cloudflare.com/client/v4/accounts/${options.accountId}/analytics_engine/sql`,
        {
          method: "POST",
          headers: { authorization: `Bearer ${options.token}` },
          body: sql,
        },
      );
      if (!response.ok)
        throw new Error(`analytics ${response.status}: ${(await response.text()).slice(0, 200)}`);
      return ((await response.json()) as { data: Array<Row> }).data;
    };
    const safe = (sql: string) =>
      query(sql).catch((e) => {
        console.log(`growth query failed: ${String(e)}`);
        return undefined;
      });
    return Layer.succeed(GrowthSource, {
      read: (days) =>
        Effect.promise(async () => {
          const n = Math.max(1, Math.min(90, Math.floor(days)));
          const since = `timestamp > NOW() - INTERVAL '${n}' DAY`;
          const human = `${C.device} != 'bot'`;
          const [counts, daily, referrers, campaigns, inviteVisits, activity, warm] =
            await Promise.all([
              safe(
                `SELECT ${C.name} AS name, ${C.detail} AS detail, SUM(_sample_interval) AS n FROM ${ev} WHERE ${since} AND ${human} GROUP BY name, detail`,
              ),
              safe(
                `SELECT formatDateTime(toStartOfDay(timestamp), '%Y-%m-%d') AS day, ${C.name} AS name, SUM(_sample_interval) AS n FROM ${ev}
               WHERE ${since} AND ${human} AND ${C.name} IN ('page_view', 'install_script', 'sign_in') GROUP BY day, name`,
              ),
              safe(
                `SELECT ${C.referrer} AS host, SUM(_sample_interval) AS n FROM ${ev} WHERE ${since} AND ${human} AND ${C.name} = 'page_view' AND ${C.referrer} != '' GROUP BY host ORDER BY n DESC LIMIT 15`,
              ),
              safe(
                `SELECT ${C.utmSource} AS source, ${C.utmMedium} AS medium, ${C.utmCampaign} AS campaign, SUM(_sample_interval) AS n FROM ${ev}
               WHERE ${since} AND ${human} AND ${C.name} = 'page_view' AND (${C.utmSource} != '' OR ${C.utmCampaign} != '') GROUP BY source, medium, campaign ORDER BY n DESC LIMIT 15`,
              ),
              safe(
                `SELECT ${C.invite} AS code, SUM(_sample_interval) AS n FROM ${ev} WHERE ${since} AND ${human} AND ${C.name} = 'invite_visit' GROUP BY code`,
              ),
              safe(
                `SELECT index1 AS tenant, formatDateTime(toStartOfDay(timestamp), '%Y-%m-%d') AS day, SUM(_sample_interval) AS n FROM ${us}
               WHERE blob1 = 'batch' AND timestamp > NOW() - INTERVAL '90' DAY GROUP BY tenant, day`,
              ),
              safe(
                `SELECT COUNT(DISTINCT blob3) AS repos FROM ${us} WHERE blob1 = 'build' AND timestamp > NOW() - INTERVAL '7' DAY
               AND startsWith(blob4, 'refs/pull/') AND double16 > 0 AND double16 >= double17`,
              ),
            ]);
          return { counts, daily, referrers, campaigns, inviteVisits, activity, warm };
        }),
    });
  };

  static readonly unavailable = Layer.succeed(GrowthSource, { read: () => Effect.succeed({}) });

  static readonly fixed = (rows: GrowthRows) =>
    Layer.succeed(GrowthSource, { read: () => Effect.succeed(rows) });
}

const dayOf = (ms: number) => new Date(ms).toISOString().slice(0, 10);
// Monday of the UTC week.
const weekOf = (day: string) => {
  const d = new Date(`${day}T00:00:00Z`);
  return dayOf(d.getTime() - ((d.getUTCDay() + 6) % 7) * DAY);
};

// The Growth page: Analytics Engine for anonymous visits and activity, D1 for durable facts
// (new users, installs, approvals, activation, invite redemptions).
export const growth = (days: number, links: ReadonlyArray<LinkRow>) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* (yield* GrowthSource).read(days);
    const now = Date.now();
    const since = now - days * DAY;

    const users = yield* sql<{
      created_at: number;
    }>`SELECT created_at FROM users WHERE created_at > ${since}`;
    const tenants = yield* sql<{
      created_at: number;
    }>`SELECT created_at FROM tenants WHERE created_at > ${since}`;
    const milestones = yield* sql<{
      tenant_id: string;
      name: string;
      at: number;
    }>`SELECT tenant_id, name, at FROM tenant_milestones WHERE at > ${now - 90 * DAY}`;
    const redemptions = yield* sql<{
      invite_link_id: string;
      n: number;
    }>`SELECT invite_link_id, COUNT(*) AS n FROM invite_redemptions WHERE created_at > ${since} GROUP BY invite_link_id`;

    const events: Record<string, number> = {};
    for (const r of rows.counts ?? []) {
      const n = Number(r.n);
      events[String(r.name)] = (events[String(r.name)] ?? 0) + n;
      if (r.detail) events[`${r.name}:${r.detail}`] = (events[`${r.name}:${r.detail}`] ?? 0) + n;
    }
    const inPeriod = milestones.filter((m) => m.at > since);
    const reached = (name: string) => inPeriod.filter((m) => m.name === name).length;

    const daily = new Map<
      string,
      {
        day: string;
        visits: number;
        installScripts: number;
        signIns: number;
        installs: number;
        activated: number;
      }
    >();
    for (let t = now - (days - 1) * DAY; t <= now; t += DAY)
      daily.set(dayOf(t), {
        day: dayOf(t),
        visits: 0,
        installScripts: 0,
        signIns: 0,
        installs: 0,
        activated: 0,
      });
    const on = (day: string) => daily.get(day);
    for (const r of rows.daily ?? []) {
      const d = on(String(r.day));
      if (!d) continue;
      if (r.name === "page_view") d.visits += Number(r.n);
      if (r.name === "install_script") d.installScripts += Number(r.n);
    }
    for (const u of users) {
      const d = on(dayOf(u.created_at));
      if (d) d.signIns++;
    }
    for (const t of tenants) {
      const d = on(dayOf(t.created_at));
      if (d) d.installs++;
    }
    for (const m of inPeriod) {
      const d = m.name === "first_hit" ? on(dayOf(m.at)) : undefined;
      if (d) d.activated++;
    }

    const visitsByCode = new Map(
      (rows.inviteVisits ?? []).map((r) => [String(r.code), Number(r.n)]),
    );
    const redeemedById = new Map(redemptions.map((r) => [r.invite_link_id, Number(r.n)]));

    // Cache traffic by tenant and day, for weekly actives and retention.
    const active = new Map<string, Set<string>>();
    for (const r of rows.activity ?? []) {
      const tenant = String(r.tenant);
      if (!active.has(tenant)) active.set(tenant, new Set());
      active.get(tenant)!.add(String(r.day));
    }
    const weeks = new Map<string, Set<string>>();
    for (let i = 11; i >= 0; i--) weeks.set(weekOf(dayOf(now - i * 7 * DAY)), new Set());
    for (const [tenant, ds] of active) for (const d of ds) weeks.get(weekOf(d))?.add(tenant);
    const retained = (afterDays: number) => {
      let cohort = 0;
      let kept = 0;
      for (const m of milestones) {
        if (m.name !== "first_hit" || m.at > now - afterDays * DAY) continue;
        cohort++;
        const ds = active.get(m.tenant_id);
        if (!ds) continue;
        for (let t = m.at + (afterDays - 7) * DAY; t < m.at + afterDays * DAY; t += DAY) {
          if (ds.has(dayOf(t))) {
            kept++;
            break;
          }
        }
      }
      return { cohort, retained: kept };
    };

    const result: Growth = {
      days,
      eventsAvailable: rows.counts !== undefined,
      usageAvailable: rows.activity !== undefined,
      funnel: {
        visits: events.page_view ?? 0,
        installScripts: events.install_script ?? 0,
        signIns: users.length,
        installs: tenants.length,
        approved: reached("approved"),
        ciSessions: reached("first_ci_session"),
        activated: reached("first_hit"),
        warmPullRequests: reached("first_warm_pr"),
      },
      events,
      daily: [...daily.values()],
      referrers: (rows.referrers ?? []).map((r) => ({ host: String(r.host), visits: Number(r.n) })),
      campaigns: (rows.campaigns ?? []).map((r) => ({
        source: String(r.source),
        medium: String(r.medium),
        campaign: String(r.campaign),
        visits: Number(r.n),
      })),
      invites: links.map((l) => ({
        code: l.code,
        label: l.label,
        status: linkStatus(l, now),
        visits: visitsByCode.get(l.code) ?? 0,
        redemptions: redeemedById.get(l.id) ?? 0,
        totalRedemptions: l.redemptions,
        maxRedemptions: l.max_redemptions,
      })),
      weeklyActive: [...weeks].map(([week, set]) => ({ week, tenants: set.size })),
      retention: { week2: retained(14), week4: retained(28) },
      warmRepositories: rows.warm?.[0] ? Number(rows.warm[0].repos) : null,
    };
    return result;
  });
