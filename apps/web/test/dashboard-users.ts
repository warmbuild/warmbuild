import { api, signIn, type App } from "./helpers.ts";

export type DashboardUsers = Record<"admin" | "alice" | "bob" | "eve", ReturnType<typeof api>>;

export const signInDashboardUsers = async (app: App): Promise<DashboardUsers> => ({
  admin: api(app, await signIn(app, "code-admin")),
  alice: api(app, await signIn(app, "code-alice")),
  bob: api(app, await signIn(app, "code-bob")),
  eve: api(app, await signIn(app, "code-eve")),
});
