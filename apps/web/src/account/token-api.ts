import { CurrentUser, Invalid, type NewToken, NotFound, type WriteRules } from "@warmbuild/api";
import { Effect } from "effect";
import type { AccountDeps } from "./deps.ts";
import { requireTenantAdmin, storeDown, tenantFor } from "../api-access.ts";
import { DAY_MS } from "../sessions.ts";

interface TenantParams {
  readonly params: { readonly tenantId: string };
}

const RULE_REPOSITORY = /^[A-Za-z0-9_.*-]+\/[A-Za-z0-9_.*-]+$|^\*$/;
const RULE_REF = /^refs\/[A-Za-z0-9_./*-]+$/;
const DEFAULT_BRANCH_REF = "@default";

const validRule = (rule: { repository: string; ref: string }) =>
  RULE_REPOSITORY.test(rule.repository) &&
  (rule.ref === DEFAULT_BRANCH_REF || RULE_REF.test(rule.ref));

export const tokenHandlers = ({ store }: AccountDeps) => {
  const tokens = ({ params }: TenantParams) =>
    Effect.gen(function* () {
      yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      return yield* store.tokens(params.tenantId).pipe(Effect.catch(storeDown));
    });

  const createToken = ({
    params,
    payload,
  }: TenantParams & { readonly payload: typeof NewToken.Type }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const { role } = yield* tenantFor(store, user, params.tenantId);
      if (payload.canWrite) yield* requireTenantAdmin(role, "create write tokens");
      const expiresAt =
        payload.expiresInDays === null ? null : Date.now() + payload.expiresInDays * DAY_MS;
      return yield* store
        .createToken(params.tenantId, user.userId, {
          name: payload.name,
          canWrite: payload.canWrite,
          expiresAt,
        })
        .pipe(Effect.catch(storeDown));
    });

  const revokeToken = ({
    params,
  }: {
    readonly params: { readonly tenantId: string; readonly tokenId: string };
  }) =>
    Effect.gen(function* () {
      const { role } = yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      yield* requireTenantAdmin(role, "revoke tokens");
      const done = yield* store
        .revokeToken(params.tenantId, params.tokenId)
        .pipe(Effect.catch(storeDown));
      if (!done) return yield* new NotFound({ message: "no such token" });
    });

  const rules = ({ params }: TenantParams) =>
    Effect.gen(function* () {
      yield* tenantFor(store, yield* CurrentUser, params.tenantId);
      return { rules: yield* store.rules(params.tenantId).pipe(Effect.catch(storeDown)) };
    });

  const setRules = ({
    params,
    payload,
  }: TenantParams & { readonly payload: typeof WriteRules.Type }) =>
    Effect.gen(function* () {
      const user = yield* CurrentUser;
      const { role } = yield* tenantFor(store, user, params.tenantId);
      yield* requireTenantAdmin(role, "change write rules");
      const bad = payload.rules.find((rule) => !validRule(rule));
      if (bad)
        return yield* new Invalid({
          message:
            `bad rule ${bad.repository} ${bad.ref}: ` +
            "use owner/repo globs and refs/… or @default",
        });
      yield* store.setRules(params.tenantId, payload.rules).pipe(Effect.catch(storeDown));
      if (user.isAdmin) {
        yield* store
          .audit({
            adminId: user.userId,
            action: "set-rules",
            tenantId: params.tenantId,
            detail: payload,
          })
          .pipe(Effect.catch(storeDown));
      }
      return { rules: payload.rules };
    });

  return { tokens, createToken, revokeToken, rules, setRules };
};
