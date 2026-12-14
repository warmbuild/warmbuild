import type { Credits, InviteLink } from "@warmbuild/api";
import { randomToken } from "@warmbuild/backend/crypto";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { ProductEvents } from "../product-events.ts";
import { inviteLinkRedemptionQueries } from "./redemption-queries.ts";
import { LinkRow as LinkRowSchema, RedemptionRow } from "./rows.ts";
import { Store, type StoreError, wrapStoreError } from "../store/store.ts";

export const CODE = /^[a-z0-9][a-z0-9-]{2,39}$/;
export const normalizeCode = (code: string) => code.trim().toLowerCase();
export const AUTO_REDEEM_SLACK_MS = 86_400_000;

const ALPHABET_WITHOUT_LOOK_ALIKES = "abcdefghjkmnpqrstuvwxyz23456789";
const GENERATED_CODE_LENGTH = 8;

const letterOf = (byte: number) =>
  ALPHABET_WITHOUT_LOOK_ALIKES[byte % ALPHABET_WITHOUT_LOOK_ALIKES.length];

export const generateCode = () =>
  [...crypto.getRandomValues(new Uint8Array(GENERATED_CODE_LENGTH))].map(letterOf).join("");

export type LinkRow = typeof LinkRowSchema.Type;

export const linkStatus = (link: LinkRow, now = Date.now()): InviteLink["status"] => {
  if (link.disabled_at !== null) return "disabled";
  if (link.expires_at !== null && link.expires_at <= now) return "expired";
  if (link.redemptions >= link.max_redemptions) return "exhausted";
  return "active";
};

export const linkView = (link: LinkRow, publicUrl: string): InviteLink => ({
  id: link.id,
  code: link.code,
  url: `${publicUrl}/r/${link.code}`,
  label: link.label,
  creditCents: link.credit_cents,
  maxRedemptions: link.max_redemptions,
  redemptions: link.redemptions,
  createdBy: link.created_by,
  createdAt: link.created_at,
  expiresAt: link.expires_at,
  disabledAt: link.disabled_at,
  status: linkStatus(link),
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

type NewLink = Parameters<InviteLinks["Service"]["create"]>[1];

const selectLinks = (sql: SqlClient.SqlClient) => sql`SELECT l.*,
    (SELECT COUNT(*) FROM invite_redemptions r WHERE r.invite_link_id = l.id) AS redemptions
  FROM invite_links l`;

const insertLink = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  adminId: string,
  link: NewLink,
) {
  const id = randomToken("inl_", 9);
  const code = link.code || generateCode();
  const rows = yield* sql<{ id: string }>`INSERT INTO invite_links
      (id, code, label, credit_cents, max_redemptions, created_by, created_at, expires_at)
    VALUES (${id}, ${code}, ${link.label}, ${link.creditCents}, ${link.maxRedemptions},
      ${adminId}, ${Date.now()}, ${link.expiresAt})
    ON CONFLICT (code) DO NOTHING RETURNING id`;
  return rows.length === 0 ? Option.none<string>() : Option.some(id);
});

const findRedemptions = (sql: SqlClient.SqlClient) =>
  SqlSchema.findAll({
    Request: Schema.String,
    Result: RedemptionRow,
    execute: (linkId) => sql`SELECT r.tenant_id, t.login, t.status, r.user_id,
        u.login AS user_login, r.credit_cents, r.created_at
      FROM invite_redemptions r JOIN tenants t ON t.id = r.tenant_id
        LEFT JOIN users u ON u.id = r.user_id
      WHERE r.invite_link_id = ${linkId} ORDER BY r.created_at DESC`,
  });

const redemptionCodeOf = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, tenantId: string) {
  const rows = yield* sql<{ code: string }>`SELECT l.code FROM invite_redemptions r
    JOIN invite_links l ON l.id = r.invite_link_id WHERE r.tenant_id = ${tenantId}`;
  return Option.fromNullishOr(rows[0]);
});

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
      const select = selectLinks(sql);
      const findBy = (where: "id" | "code") =>
        SqlSchema.findOneOption({
          Request: Schema.String,
          Result: LinkRowSchema,
          execute: (value) =>
            where === "id"
              ? sql`${select} WHERE l.id = ${value}`
              : sql`${select} WHERE l.code = ${value}`,
        });
      const byId = findBy("id");
      const byCode = findBy("code");
      const findAllLinks = SqlSchema.findAll({
        Request: Schema.Void,
        Result: LinkRowSchema,
        execute: () => sql`${select} ORDER BY l.created_at DESC`,
      });
      const redemptionsOf = findRedemptions(sql);

      return {
        ...inviteLinkRedemptionQueries(sql, wrapStoreError),
        create: (adminId, link) =>
          wrapStoreError(
            Effect.gen(function* () {
              const id = yield* insertLink(sql, adminId, link);
              if (Option.isNone(id)) return Option.none();
              return yield* byId(id.value);
            }),
          ),
        list: wrapStoreError(findAllLinks(undefined)),
        get: (id) => wrapStoreError(byId(id)),
        byCode: (code) => wrapStoreError(byCode(normalizeCode(code))),
        setActive: (id, active) =>
          wrapStoreError(
            Effect.gen(function* () {
              const disabledAt = active ? null : Date.now();
              yield* sql`UPDATE invite_links SET disabled_at = ${disabledAt} WHERE id = ${id}`;
              return yield* byId(id);
            }),
          ),
        redemptions: (id) => wrapStoreError(redemptionsOf(id)),
        redemptionOf: (tenantId) => wrapStoreError(redemptionCodeOf(sql, tenantId)),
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
      const events = yield* ProductEvents;
      yield* events.record({
        name: "invite_redeem",
        invite: result.code,
        tenantId,
        detail: result.approved ? "approved" : "credited",
      });
      if (result.approved) yield* events.milestone(tenantId, "approved", "invite");
    }
    return result;
  });
