// Dev-only: api.ts imports this behind `import.meta.env.DEV`, so builds leave it out.
import { Effect } from "effect";
import type { Client } from "./api.ts";
import { adminSettingsRoutes } from "./preview-admin.ts";
import { crashRoutes } from "./preview-crashes.ts";
import { growthRoutes } from "./preview-growth.ts";
import { insightRoutes } from "./preview-insights.ts";
import { creditRoutes, inviteLinkRoutes } from "./preview-invite-links.ts";
import { setupRoutes } from "./preview-setup.ts";
import { teamRoutes } from "./preview-team.ts";
import { accountTenantRoutes, adminTenantRoutes } from "./preview-tenants.ts";
import { tokenRoutes } from "./preview-tokens.ts";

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
