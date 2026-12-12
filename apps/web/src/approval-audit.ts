import { markMilestone } from "@warmbuild/backend/events";
import { Effect } from "effect";
import type { Env } from "./env.ts";
import { type NewTenant, Store } from "./store/store.ts";

export const auditAutoApproved = (env: Env, created: ReadonlyArray<NewTenant>) =>
  Effect.gen(function* () {
    const store = yield* Store;
    for (const tenant of created) {
      if (!tenant.approved) continue;
      yield* store.audit({
        adminId: "auto",
        action: "status:approved",
        tenantId: tenant.id,
        detail: { login: tenant.login, auto: true },
      });
      yield* Effect.promise(() =>
        markMilestone(env.DB, env.EVENTS, tenant.id, "approved", "auto").catch(() => false),
      );
    }
  });
