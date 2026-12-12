import {
  CacheDisabled,
  CurrentSession,
  NotApproved,
  QuotaExceeded,
  SessionAuth,
  Unauthorized,
} from "@warmbuild/api";
import { TenantDirectory, type TenantRecord } from "@warmbuild/backend/tenants";
import { Effect, Layer, Option, Redacted } from "effect";
import { CacheConfig } from "../config.ts";
import { Sessions } from "./tokens.ts";

export const approved = (record: Option.Option<TenantRecord>, tenantId: string) =>
  Option.isNone(record)
    ? Effect.fail(new NotApproved({ tenant: tenantId, status: "unknown" }))
    : record.value.tenant.status !== "approved"
      ? Effect.fail(
          new NotApproved({
            tenant: record.value.tenant.login,
            status: record.value.tenant.status,
          }),
        )
      : Effect.succeed(record.value);

export const storeFailure = () =>
  new Unauthorized({ message: "tenant directory unavailable, try again" });

export const SessionAuthLive = Layer.effect(
  SessionAuth,
  Effect.gen(function* () {
    const { cacheDisabled } = yield* CacheConfig;
    const sessions = yield* Sessions;
    const tenants = yield* TenantDirectory;
    return SessionAuth.of({
      bearer: (httpEffect, { credential }) =>
        Effect.gen(function* () {
          if (cacheDisabled) return yield* new CacheDisabled();
          const claims = yield* sessions.verify(Redacted.value(credential));
          if (!claims) return yield* new Unauthorized({ message: "invalid or expired session" });
          const record = yield* tenants.get(claims.tenantId).pipe(Effect.mapError(storeFailure));
          const tenant = yield* approved(record, claims.tenantId);
          const over = tenant.tenant.over_quota;
          if (over === "egress" || over === "ops") return yield* new QuotaExceeded({ quota: over });
          return yield* Effect.provideService(httpEffect, CurrentSession, claims);
        }),
    });
  }),
);
