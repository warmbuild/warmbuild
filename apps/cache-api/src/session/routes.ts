import {
  CacheApi,
  CacheDisabled,
  Limits,
  Unauthorized,
  type Credential,
  type SessionClaims,
} from "@warmbuild/api";
import { sha256Hex } from "@warmbuild/backend/crypto";
import { ruleAllows, TenantDirectory, type ApiTokenRow } from "@warmbuild/backend/tenants";
import { Effect, Option } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { Activation } from "../activation.ts";
import { CacheConfig } from "../config.ts";
import { DefaultBranch } from "../github.ts";
import { Usage } from "../usage.ts";
import { approved, storeFailure } from "./auth.ts";
import { Oidc } from "./oidc.ts";
import { Sessions } from "./tokens.ts";

// An allowlist: `pull_request_target`, `workflow_run` and `issue_comment` run untrusted code
// under the default branch's ref, and an event GitHub adds later starts read-only.
const WRITE_EVENTS = new Set(["push", "schedule", "workflow_dispatch", "merge_group"]);

const isRevokedOrExpired = (token: ApiTokenRow, now: number) =>
  token.revoked_at !== null || (token.expires_at !== null && token.expires_at < now);

export const SessionLive = HttpApiBuilder.group(
  CacheApi,
  "session",
  Effect.fn(function* (handlers) {
    const { cacheDisabled } = yield* CacheConfig;
    const oidc = yield* Oidc;
    const sessions = yield* Sessions;
    const tenants = yield* TenantDirectory;
    const defaultBranch = yield* DefaultBranch;
    const usage = yield* Usage;
    const activation = yield* Activation;

    const issue = (claims: Omit<SessionClaims, "expiresAt">, tokenExpiresAt?: number | null) =>
      Effect.gen(function* () {
        const expiresAt = Math.min(
          Date.now() + Limits.sessionSeconds * 1000,
          tokenExpiresAt ?? Number.POSITIVE_INFINITY,
        );
        const full: SessionClaims = { ...claims, expiresAt };
        yield* usage.record({
          kind: "session",
          ...claims,
          pool: claims.pool ?? "standard",
          counters: {},
        });
        return {
          token: yield* sessions.sign(full),
          expiresAt,
          tenantId: claims.tenantId,
          tenant: claims.tenant,
          canWrite: claims.canWrite,
        };
      });

    const exchangeOidc = (oidcToken: string) =>
      Effect.gen(function* () {
        const claims = yield* oidc
          .verify(oidcToken)
          .pipe(
            Effect.mapError(
              (e) => new Unauthorized({ message: `OIDC token rejected: ${e.reason}` }),
            ),
          );
        const record = yield* tenants
          .get(claims.repository_owner_id)
          .pipe(Effect.mapError(storeFailure));
        const { tenant, rules } = yield* approved(record, claims.repository_owner);
        const branch = yield* defaultBranch.get(claims.repository, tenant.installation_id);
        const canWrite =
          WRITE_EVENTS.has(claims.event_name) &&
          ruleAllows(rules, claims.repository, claims.ref, branch);
        yield* activation.mark(tenant.id, "first_ci_session");
        return yield* issue({
          tenantId: tenant.id,
          tenant: tenant.login,
          subject: claims.sub,
          repository: claims.repository,
          ref: claims.ref,
          event: claims.event_name,
          build: `${claims.repository}/${claims.run_id}/${claims.run_attempt}`,
          canWrite,
          pool: claims.repository_visibility === "public" ? "open-source" : "standard",
        });
      });

    const exchangeApiToken = (apiToken: string) =>
      Effect.gen(function* () {
        const hash = yield* Effect.promise(() => sha256Hex(apiToken));
        const token = yield* tenants.tokenByHash(hash).pipe(Effect.mapError(storeFailure));
        const now = Date.now();
        if (Option.isNone(token) || isRevokedOrExpired(token.value, now)) {
          return yield* new Unauthorized({ message: "unknown, revoked or expired API token" });
        }
        const row = token.value;
        const record = yield* tenants.get(row.tenant_id).pipe(Effect.mapError(storeFailure));
        const { tenant } = yield* approved(record, row.tenant_id);
        const blocked = yield* tenants
          .isBlocked(tenant.id, row.user_id)
          .pipe(Effect.mapError(storeFailure));
        if (blocked) {
          return yield* new Unauthorized({
            message: `an admin of ${tenant.login} revoked your access`,
          });
        }
        let repositories: ReadonlyArray<string> | undefined;
        if (row.scope === "repositories") {
          const live = yield* tenants
            .repositoriesOf(tenant.id, row.user_id)
            .pipe(Effect.mapError(storeFailure));
          if (live.length === 0) {
            return yield* new Unauthorized({
              message: `your access to ${tenant.login}'s repositories ended (GitHub access, invite or revoked); run warmbuild login`,
            });
          }
          if (!live.includes("*")) repositories = live;
        }
        yield* tenants.touchToken(row.id).pipe(Effect.ignore);
        return yield* issue(
          {
            tenantId: tenant.id,
            tenant: tenant.login,
            subject: `token:${row.id}`,
            repository: "",
            ref: "",
            build: `token:${row.id}/${now}`,
            canWrite: row.can_write === 1 && row.scope !== "repositories",
            ...(repositories ? { repositories } : {}),
          },
          row.expires_at,
        );
      });

    const exchange = (payload: Credential) =>
      Effect.gen(function* () {
        if (cacheDisabled) return yield* new CacheDisabled();
        if (payload.kind === "oidc") return yield* exchangeOidc(payload.token);
        return yield* exchangeApiToken(payload.token);
      });

    return handlers.handle("exchange", ({ payload }) => exchange(payload));
  }),
);
