import { Invalid, NotFound, type Quotas, type TenantStatus } from "@warmbuild/api";
import { Effect, Option } from "effect";
import { requireAdmin, storeDown } from "../api-access.ts";
import type { ProductEvents } from "../product-events.ts";
import { type Store, tenantView } from "../store/store.ts";

const GiB = 1024 ** 3;
const MAX_QUOTA = 1e6 * GiB;

interface TenantParams {
  readonly params: { readonly tenantId: string };
}

const invalidQuota = (value: number) => !Number.isFinite(value) || value < 0 || value > MAX_QUOTA;

export const adminTenantHandlers = (store: Store["Service"], events: ProductEvents["Service"]) => {
  const list = () =>
    Effect.gen(function* () {
      yield* requireAdmin;
      return yield* store.allTenants.pipe(Effect.catch(storeDown));
    });

  const setStatus = ({
    params,
    payload,
  }: TenantParams & { readonly payload: { readonly status: typeof TenantStatus.Type } }) =>
    Effect.gen(function* () {
      const admin = yield* requireAdmin;
      const tenant = yield* store
        .setStatus(params.tenantId, payload.status)
        .pipe(Effect.catch(storeDown));
      if (Option.isNone(tenant)) return yield* new NotFound({ message: "no such tenant" });
      yield* store
        .audit({
          adminId: admin.userId,
          action: `status:${payload.status}`,
          tenantId: params.tenantId,
          detail: { login: tenant.value.login },
        })
        .pipe(Effect.catch(storeDown));
      if (payload.status === "approved")
        yield* events.milestone(params.tenantId, "approved", "admin");
      return tenantView(tenant.value);
    });

  const setQuotas = ({ params, payload }: TenantParams & { readonly payload: Quotas }) =>
    Effect.gen(function* () {
      const admin = yield* requireAdmin;
      const values = [payload.storageBytes, payload.egressBytes, payload.ops];
      if (values.some(invalidQuota))
        return yield* new Invalid({ message: "quotas must be between 0 and 1 PiB" });
      const tenant = yield* store.setQuotas(params.tenantId, payload).pipe(Effect.catch(storeDown));
      if (Option.isNone(tenant)) return yield* new NotFound({ message: "no such tenant" });
      yield* store
        .audit({
          adminId: admin.userId,
          action: "set-quotas",
          tenantId: params.tenantId,
          detail: payload,
        })
        .pipe(Effect.catch(storeDown));
      return tenantView(tenant.value);
    });

  return { list, setStatus, setQuotas };
};
