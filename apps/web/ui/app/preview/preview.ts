// Dev-only: api.ts imports this behind `import.meta.env.DEV`, so builds leave it out.
import { Effect } from "effect";
import type { Client } from "../api.ts";
import { adminSettingsRoutes } from "./admin.ts";
import { crashRoutes } from "./crashes.ts";
import { growthRoutes } from "./growth.ts";
import { insightRoutes } from "./insights.ts";
import { creditRoutes, inviteLinkRoutes } from "./invite-links.ts";
import { setupRoutes } from "./setup.ts";
import { teamRoutes } from "./team.ts";
import { accountTenantRoutes, adminTenantRoutes } from "./tenants.ts";
import { tokenRoutes } from "./tokens.ts";

const client = {
  account: {
    ...accountTenantRoutes,
    ...teamRoutes,
    ...creditRoutes,
    ...tokenRoutes,
    ...insightRoutes,
    ...setupRoutes,
    ...crashRoutes,
  },
  admin: {
    ...growthRoutes,
    ...adminSettingsRoutes,
    ...inviteLinkRoutes,
    ...adminTenantRoutes,
  },
} as unknown as Client;

export const previewClient = Effect.succeed(client);
