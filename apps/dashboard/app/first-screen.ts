import type { Me } from "@warmbuild/api";
import { call } from "./api.ts";

export type GrowthDays = "7" | "30" | "90";

const DEFAULT_GROWTH_DAYS: GrowthDays = "30";

/** The requests the screens read when they open, in one place so the page can start them before
 * it knows who is signed in. */
export const loaders = {
  me: () => call((c) => c.account.me()),
  tenants: () => call((c) => c.admin.tenants()),
  settings: () => call((c) => c.admin.settings()),
  audit: () => call((c) => c.admin.audit()),
  inviteLinks: () => call((c) => c.admin.inviteLinks()),
  teamRequests: () => call((c) => c.admin.teamRequests()),
  growth: (days: GrowthDays) => call((c) => c.admin.growth({ query: { days } })),
};

type LoaderName = keyof typeof loaders;

type TenantLoadName = "tenant" | "stats" | "repositories";

/** The requests of one account's Overview, which the page reads when it opens. */
export const tenantLoaders = (tenantId: string) => ({
  tenant: () => call((c) => c.account.tenant({ params: { tenantId } })),
  stats: () => call((c) => c.account.stats({ params: { tenantId } })),
  repositories: () => call((c) => c.account.repositories({ params: { tenantId } })),
  insights: (repository: string) =>
    call((c) => c.account.insights({ params: { tenantId }, query: { repository } })),
});

type Repository = Awaited<ReturnType<ReturnType<typeof tenantLoaders>["repositories"]>>[number];

export const tenantKey = (name: TenantLoadName, tenantId: string) => `${name}:${tenantId}` as const;

export const insightsKey = (tenantId: string, repository: string) =>
  `insights:${tenantId}:${repository}` as const;

export type OpeningLoad =
  | LoaderName
  | ReturnType<typeof tenantKey>
  | ReturnType<typeof insightsKey>;

/** The repository the Overview shows jobs for: the one with the newest report. */
export const mostRecentRepository = (repositories: ReadonlyArray<Repository>) =>
  [...repositories].sort((a, b) => b.lastAt - a.lastAt)[0]?.repository;

/** Each loader as the screen first calls it. */
const OPENING_LOADS: Record<LoaderName, () => Promise<unknown>> = {
  me: loaders.me,
  tenants: loaders.tenants,
  settings: loaders.settings,
  audit: loaders.audit,
  inviteLinks: loaders.inviteLinks,
  teamRequests: loaders.teamRequests,
  growth: () => loaders.growth(DEFAULT_GROWTH_DAYS),
};

/** The Growth tab opens on this period, so only this one is started early. */
export const OPENING_GROWTH_DAYS = DEFAULT_GROWTH_DAYS;

const started = new Map<string, Promise<unknown>>();

const start = <A>(key: string, load: () => Promise<A>) => {
  const request = load();
  // A request nobody takes (the visitor is not an admin) must not raise an unhandled rejection.
  request.catch(() => undefined);
  started.set(key, request);
  return request;
};

const startTenantScreen = (tenantId: string) => {
  const loads = tenantLoaders(tenantId);
  void start(tenantKey("tenant", tenantId), loads.tenant);
  void start(tenantKey("stats", tenantId), loads.stats);
  const repositories = start(tenantKey("repositories", tenantId), loads.repositories);
  // The jobs of the newest repository wait only for the repository list, not for the page to draw.
  void repositories.then((list) => {
    const recent = mostRecentRepository(list);
    if (recent) void start(insightsKey(tenantId, recent), () => loads.insights(recent));
  });
};

/** With no account in the address the page opens the visitor's first one, which only `me` knows. */
const startFirstTenantScreen = (me: Promise<unknown>) => {
  void me.then((account) => {
    const first = (account as Me).tenants[0];
    if (first) startTenantScreen(first.id);
  });
};

const ADMIN_TAB_LOADS: Record<string, ReadonlyArray<LoaderName>> = {
  tenants: ["tenants", "settings"],
  audit: ["audit", "tenants"],
  invites: ["inviteLinks"],
  growth: ["growth", "teamRequests"],
};

const loadsForAdminTab = (tab: string | undefined) => ADMIN_TAB_LOADS[tab ?? "tenants"] ?? [];

const opensOverview = (tab: string | undefined) => tab === undefined || tab === "overview";

/** Starts the first screen's requests beside `/api/me` instead of after it. A request for a
 * screen the visitor may not open fails quietly and is never read. */
export const startFirstScreen = (route: ReadonlyArray<string>) => {
  const me = start("me", loaders.me);
  const [section, id, tab] = route;
  if (section === "t" && id && opensOverview(tab)) startTenantScreen(id);
  if (section === undefined) startFirstTenantScreen(me);
  if (section !== "admin") return;
  for (const name of loadsForAdminTab(id)) {
    void start(name, OPENING_LOADS[name]);
  }
};

/** The request started for this screen, once. A later load asks the server again. */
export const takeStarted = <A>(key: string): Promise<A> | undefined => {
  const request = started.get(key);
  started.delete(key);
  return request as Promise<A> | undefined;
};
