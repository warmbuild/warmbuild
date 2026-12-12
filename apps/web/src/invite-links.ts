import type { Credits, InviteLink } from "@warmbuild/api";
import { randomToken } from "@warmbuild/backend/crypto";
import { markMilestone, recordEvent } from "@warmbuild/backend/events";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { WebEnv } from "./env.ts";
import { inviteLinkRedemptionQueries } from "./invite-link-redemption-queries.ts";
import { LinkRow as LinkRowSchema, RedemptionRow } from "./invite-link-rows.ts";
import { Store, type StoreError, wrapStoreError } from "./store.ts";

export const CODE = /^[a-z0-9][a-z0-9-]{2,39}$/;
export const normalizeCode = (code: string) => code.trim().toLowerCase();
export const AUTO_REDEEM_SLACK_MS = 86_400_000;

const ALPHABET_WITHOUT_LOOK_ALIKES = "abcdefghjkmnpqrstuvwxyz23456789";
export const generateCode = () =>
  [...crypto.getRandomValues(new Uint8Array(8))]
    .map((b) => ALPHABET_WITHOUT_LOOK_ALIKES[b % ALPHABET_WITHOUT_LOOK_ALIKES.length])
    .join("");

export type LinkRow = typeof LinkRowSchema.Type;

export const linkStatus = (l: LinkRow, now = Date.now()): InviteLink["status"] =>
  l.disabled_at !== null
    ? "disabled"
    : l.expires_at !== null && l.expires_at <= now
      ? "expired"
      : l.redemptions >= l.max_redemptions
        ? "exhausted"
        : "active";

export const linkView = (l: LinkRow, publicUrl: string): InviteLink => ({
  id: l.id,
  code: l.code,
  url: `${publicUrl}/r/${l.code}`,
  label: l.label,
  creditCents: l.credit_cents,
  maxRedemptions: l.max_redemptions,
  redemptions: l.redemptions,
  createdBy: l.created_by,
  createdAt: l.created_at,
  expiresAt: l.expires_at,
  disabledAt: l.disabled_at,
  status: linkStatus(l),
});

export type RedeemResult =
  | {
      readonly _tag: "Redeemed";
      readonly code: string;
      readonly creditCents: number;
      readonly approved: boolean;
    }
  | { readonly _tag: "AlreadyRedeemed" }
  | { readonly _tag: "Unavailable" }
  | { readonly _tag: "Revoked" };

export class InviteLinks extends Context.Service<
  InviteLinks,
  {
    readonly create: (
      adminId: string,
      link: {
        readonly code: string;
        readonly label: string;
        readonly creditCents: number;
        readonly maxRedemptions: number;
        readonly expiresAt: number | null;
      },
    ) => Effect.Effect<Option.Option<LinkRow>, StoreError>;
    readonly list: Effect.Effect<ReadonlyArray<LinkRow>, StoreError>;
    readonly get: (id: string) => Effect.Effect<Option.Option<LinkRow>, StoreError>;
    readonly byCode: (code: string) => Effect.Effect<Option.Option<LinkRow>, StoreError>;
    readonly setActive: (
      id: string,
      active: boolean,
    ) => Effect.Effect<Option.Option<LinkRow>, StoreError>;
    readonly redemptions: (
      id: string,
    ) => Effect.Effect<ReadonlyArray<typeof RedemptionRow.Type>, StoreError>;
    readonly redemptionOf: (
      tenantId: string,
    ) => Effect.Effect<Option.Option<{ readonly code: string }>, StoreError>;
    readonly claim: (
      userId: string,
      linkId: string,
      visitedAt: number,
    ) => Effect.Effect<void, StoreError>;
    readonly claimOf: (
      userId: string,
    ) => Effect.Effect<
      Option.Option<{ readonly linkId: string; readonly visitedAt: number }>,
      StoreError
    >;
    readonly redeem: (
      tenantId: string,
      linkId: string,
      userId: string,
    ) => Effect.Effect<RedeemResult, StoreError>;
    readonly credits: (tenantId: string) => Effect.Effect<Credits, StoreError>;
  }
>()("warmbuild/InviteLinks") {
  static readonly layer = Layer.effect(
    InviteLinks,
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const select = sql`SELECT l.*, (SELECT COUNT(*) FROM invite_redemptions r WHERE r.invite_link_id = l.id) AS redemptions FROM invite_links l`;
      const findBy = (where: "id" | "code") =>
        SqlSchema.findOneOption({
          Request: Schema.String,
          Result: LinkRowSchema,
          execute: (v) =>
            where === "id" ? sql`${select} WHERE l.id = ${v}` : sql`${select} WHERE l.code = ${v}`,
        });
      const byId = findBy("id");
      const byCode = findBy("code");

      return {
        ...inviteLinkRedemptionQueries(sql, wrapStoreError),
        create: (adminId, link) =>
          wrapStoreError(
            Effect.gen(function* () {
              const id = randomToken("inl_", 9);
              const code = link.code || generateCode();
              const rows = yield* sql<{
                id: string;
              }>`INSERT INTO invite_links (id, code, label, credit_cents, max_redemptions, created_by, created_at, expires_at)
                VALUES (${id}, ${code}, ${link.label}, ${link.creditCents}, ${link.maxRedemptions}, ${adminId}, ${Date.now()}, ${link.expiresAt})
                ON CONFLICT (code) DO NOTHING RETURNING id`;
              return rows.length === 0 ? Option.none() : yield* byId(id);
            }),
          ),
        list: wrapStoreError(
          SqlSchema.findAll({
            Request: Schema.Void,
            Result: LinkRowSchema,
            execute: () => sql`${select} ORDER BY l.created_at DESC`,
          })(undefined),
        ),
        get: (id) => wrapStoreError(byId(id)),
        byCode: (code) => wrapStoreError(byCode(normalizeCode(code))),
        setActive: (id, active) =>
          wrapStoreError(
            sql`UPDATE invite_links SET disabled_at = ${active ? null : Date.now()} WHERE id = ${id}`.pipe(
              Effect.andThen(byId(id)),
            ),
          ),
        redemptions: (id) =>
          wrapStoreError(
            SqlSchema.findAll({
              Request: Schema.String,
              Result: RedemptionRow,
              execute: (linkId) =>
                sql`SELECT r.tenant_id, t.login, t.status, r.user_id, u.login AS user_login, r.credit_cents, r.created_at
                    FROM invite_redemptions r JOIN tenants t ON t.id = r.tenant_id LEFT JOIN users u ON u.id = r.user_id
                    WHERE r.invite_link_id = ${linkId} ORDER BY r.created_at DESC`,
            })(id),
          ),
        redemptionOf: (tenantId) =>
          wrapStoreError(
            sql<{
              code: string;
            }>`SELECT l.code FROM invite_redemptions r JOIN invite_links l ON l.id = r.invite_link_id WHERE r.tenant_id = ${tenantId}`.pipe(
              Effect.map((rows) => Option.fromNullishOr(rows[0])),
            ),
          ),
      };
    }),
  );
}

export const redeemInviteLink = (tenantId: string, linkId: string, userId: string) =>
  Effect.gen(function* () {
    const links = yield* InviteLinks;
    const store = yield* Store;
    const result = yield* links.redeem(tenantId, linkId, userId);
    if (result._tag === "Redeemed") {
      yield* store.audit({
        adminId: `invite:${result.code}`,
        action: "invite-link:redeem",
        tenantId,
        detail: {
          code: result.code,
          creditCents: result.creditCents,
          userId,
          approved: result.approved,
        },
      });
      const env = yield* WebEnv;
      recordEvent(env.EVENTS, {
        name: "invite_redeem",
        invite: result.code,
        tenantId,
        detail: result.approved ? "approved" : "credited",
      });
      if (result.approved)
        yield* Effect.promise(() =>
          markMilestone(env.DB, env.EVENTS, tenantId, "approved", "invite").catch(() => false),
        );
    }
    return result;
  });
