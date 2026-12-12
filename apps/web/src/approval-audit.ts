import { Effect } from "effect";
import { ProductEvents } from "./product-events.ts";
import { type NewTenant, Store } from "./store/store.ts";

export const auditAutoApproved = (created: ReadonlyArray<NewTenant>) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const events = yield* ProductEvents;
    for (const tenant of created) {
      if (!tenant.approved) continue;
      yield* store.audit({
        adminId: "auto",
        action: "status:approved",
        tenantId: tenant.id,
        detail: { login: tenant.login, auto: true },
      });
      yield* events.milestone(tenant.id, "approved", "auto");
    }
  });
