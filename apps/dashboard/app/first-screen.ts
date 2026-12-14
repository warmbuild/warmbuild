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
export type OpeningLoad = LoaderName;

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

const start = (name: LoaderName, load: () => Promise<unknown>) => {
  const request = load();
  // A request nobody takes (the visitor is not an admin) must not raise an unhandled rejection.
  request.catch(() => undefined);
  started.set(name, request);
};

const ADMIN_TAB_LOADS: Record<string, ReadonlyArray<LoaderName>> = {
  tenants: ["tenants", "settings"],
  audit: ["audit", "tenants"],
  invites: ["inviteLinks"],
  growth: ["growth", "teamRequests"],
};

const loadsForTab = (tab: string | undefined) => ADMIN_TAB_LOADS[tab ?? "tenants"] ?? [];

/** Starts the first screen's requests beside `/api/me` instead of after it. A request for a
 * screen the visitor may not open fails quietly and is never read. */
export const startFirstScreen = (route: ReadonlyArray<string>) => {
  start("me", loaders.me);
  const [section, tab] = route;
  if (section !== "admin") return;
  for (const name of loadsForTab(tab)) {
    start(name, OPENING_LOADS[name]);
  }
};

/** The request started for this screen, once. A later load asks the server again. */
export const takeStarted = <A>(name: LoaderName): Promise<A> | undefined => {
  const request = started.get(name);
  started.delete(name);
  return request as Promise<A> | undefined;
};
