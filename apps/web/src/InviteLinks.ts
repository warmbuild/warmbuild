import type { Credits, InviteLink } from "@warmbuild/api";
import { randomToken } from "@warmbuild/backend/crypto";
import { Context, Effect, Layer, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import { markMilestone, recordEvent } from "@warmbuild/backend/Events";
import { WebEnv } from "./env.ts";
import { Store, StoreError } from "./Store.ts";

// Codes in /r/<code>: lower case, 3 to 40 of a-z, 0-9 and -, not starting with -.
export const CODE = /^[a-z0-9][a-z0-9-]{2,39}$/;
export const normalizeCode = (code: string) => code.trim().toLowerCase();
// A claim or a visit redeems automatically only for an account installed after it (with a day of
// slack); older accounts redeem from the dashboard, by choice.
export const AUTO_REDEEM_SLACK_MS = 86_400_000;
const CLAIM_DAYS = 14;

// Eight characters without look-alikes (no 0/o, 1/l/i).
const ALPHABET = "abcdefghjkmnpqrstuvwxyz23456789";
export const generateCode = () =>
  [...crypto.getRandomValues(new Uint8Array(8))].map((b) => ALPHABET[b % ALPHABET.length]).join("");

const LinkRow = Schema.Struct({
  id: Schema.String,
  code: Schema.String,
  label: Schema.String,
  credit_cents: Schema.Number,
  max_redemptions: Schema.Number,
  created_by: Schema.String,
  created_at: Schema.Number,
  expires_at: Schema.NullOr(Schema.Number),
  disabled_at: Schema.NullOr(Schema.Number),
  redemptions: Schema.Number,
});
export type LinkRow = typeof LinkRow.Type;

const RedemptionRow = Schema.Struct({
  tenant_id: Schema.String,
  login: Schema.String,
  status: Schema.Literals(["pending", "approved", "revoked"]),
  user_id: Schema.String,
  user_login: Schema.NullOr(Schema.String),
  credit_cents: Schema.Number,
  created_at: Schema.Number,
});

const LedgerRow = Schema.Struct({
  id: Schema.Number,
  amount_cents: Schema.Number,
  reason: Schema.String,
  code: Schema.NullOr(Schema.String),
  note: Schema.String,
  created_at: Schema.Number,
  expires_at: Schema.NullOr(Schema.Number),
});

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
  // The tenant redeemed a link before (this one or another).
  | { readonly _tag: "AlreadyRedeemed" }
  // Disabled, expired, used up or unknown.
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
    // Remembers that a signed-in user came through a link, for the installation webhook.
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
    // Credits the tenant once and approves it if it is pending; the link's cap holds under concurrency.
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
      const wrap = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        effect.pipe(Effect.mapError((cause) => new StoreError({ cause })));
      const select = sql`SELECT l.*, (SELECT COUNT(*) FROM invite_redemptions r WHERE r.invite_link_id = l.id) AS redemptions FROM invite_links l`;
      const findBy = (where: "id" | "code") =>
        SqlSchema.findOneOption({
          Request: Schema.String,
          Result: LinkRow,
          execute: (v) =>
            where === "id" ? sql`${select} WHERE l.id = ${v}` : sql`${select} WHERE l.code = ${v}`,
        });
      const byId = findBy("id");
      const byCode = findBy("code");

      return {
        create: (adminId, link) =>
          wrap(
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
        list: wrap(
          SqlSchema.findAll({
            Request: Schema.Void,
            Result: LinkRow,
            execute: () => sql`${select} ORDER BY l.created_at DESC`,
          })(undefined),
        ),
        get: (id) => wrap(byId(id)),
        byCode: (code) => wrap(byCode(normalizeCode(code))),
        setActive: (id, active) =>
          wrap(
            sql`UPDATE invite_links SET disabled_at = ${active ? null : Date.now()} WHERE id = ${id}`.pipe(
              Effect.andThen(byId(id)),
            ),
          ),
        redemptions: (id) =>
          wrap(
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
          wrap(
            sql<{
              code: string;
            }>`SELECT l.code FROM invite_redemptions r JOIN invite_links l ON l.id = r.invite_link_id WHERE r.tenant_id = ${tenantId}`.pipe(
              Effect.map((rows) => Option.fromNullishOr(rows[0])),
            ),
          ),
        claim: (userId, linkId, visitedAt) =>
          wrap(
            sql`INSERT INTO invite_claims (user_id, invite_link_id, claimed_at) VALUES (${userId}, ${linkId}, ${visitedAt})
                ON CONFLICT (user_id) DO UPDATE SET invite_link_id = excluded.invite_link_id, claimed_at = excluded.claimed_at`.pipe(
              Effect.asVoid,
            ),
          ),
        claimOf: (userId) =>
          wrap(
            sql<{
              invite_link_id: string;
              claimed_at: number;
            }>`SELECT invite_link_id, claimed_at FROM invite_claims WHERE user_id = ${userId} AND claimed_at > ${Date.now() - CLAIM_DAYS * 86_400_000}`.pipe(
              Effect.map((rows) =>
                Option.fromNullishOr(rows[0]).pipe(
                  Option.map((r) => ({ linkId: r.invite_link_id, visitedAt: r.claimed_at })),
                ),
              ),
            ),
          ),
        redeem: (tenantId, linkId, userId) =>
          wrap(
            Effect.gen(function* () {
              const tenants = yield* sql<{
                status: string;
              }>`SELECT status FROM tenants WHERE id = ${tenantId}`;
              if (!tenants[0]) return { _tag: "Unavailable" } as const;
              if (tenants[0].status === "revoked") return { _tag: "Revoked" } as const;
              const now = Date.now();
              // One statement: SQLite runs it alone, so the count and the insert cannot interleave
              // with another redemption. The primary key keeps it to one per tenant.
              const inserted = yield* sql<{
                credit_cents: number;
              }>`INSERT INTO invite_redemptions (tenant_id, invite_link_id, user_id, credit_cents, created_at)
                SELECT ${tenantId}, l.id, ${userId}, l.credit_cents, ${now} FROM invite_links l
                WHERE l.id = ${linkId} AND l.disabled_at IS NULL AND (l.expires_at IS NULL OR l.expires_at > ${now})
                  AND (SELECT COUNT(*) FROM invite_redemptions r WHERE r.invite_link_id = l.id) < l.max_redemptions
                ON CONFLICT (tenant_id) DO NOTHING RETURNING credit_cents`;
              if (inserted.length === 0) {
                const existing = yield* sql<{
                  n: number;
                }>`SELECT COUNT(*) AS n FROM invite_redemptions WHERE tenant_id = ${tenantId}`;
                return {
                  _tag: (existing[0]?.n ?? 0) > 0 ? "AlreadyRedeemed" : "Unavailable",
                } as const;
              }
              // Each step below is idempotent, so a retry finishes a redemption cut short.
              yield* sql`INSERT INTO credit_ledger (tenant_id, amount_cents, reason, invite_link_id, note, created_by, created_at)
                SELECT r.tenant_id, r.credit_cents, 'invite', r.invite_link_id, '', 'invite', r.created_at FROM invite_redemptions r
                WHERE r.tenant_id = ${tenantId} AND r.credit_cents > 0 ON CONFLICT DO NOTHING`;
              const updated = yield* sql<{ status: string; invite_code: string }>`UPDATE tenants SET
                  invite_code = (SELECT l.code FROM invite_links l WHERE l.id = ${linkId}),
                  status = CASE WHEN status = 'pending' THEN 'approved' ELSE status END,
                  updated_at = ${now}
                WHERE id = ${tenantId} RETURNING status, invite_code`;
              yield* sql`DELETE FROM invite_claims WHERE user_id = ${userId}`;
              return {
                _tag: "Redeemed",
                code: updated[0]?.invite_code ?? "",
                creditCents: inserted[0]!.credit_cents,
                approved: tenants[0].status === "pending" && updated[0]?.status === "approved",
              } as const;
            }),
          ),
        credits: (tenantId) =>
          wrap(
            SqlSchema.findAll({
              Request: Schema.String,
              Result: LedgerRow,
              execute: (id) =>
                sql`SELECT c.id, c.amount_cents, c.reason, l.code, c.note, c.created_at, c.expires_at FROM credit_ledger c
                    LEFT JOIN invite_links l ON l.id = c.invite_link_id WHERE c.tenant_id = ${id} ORDER BY c.created_at DESC, c.id DESC`,
            })(tenantId).pipe(
              Effect.map((rows) => ({
                balanceCents: rows.reduce((s, r) => s + r.amount_cents, 0),
                entries: rows.map((r) => ({
                  id: r.id,
                  amountCents: r.amount_cents,
                  reason: r.reason,
                  inviteCode: r.code,
                  note: r.note,
                  createdAt: r.created_at,
                  expiresAt: r.expires_at,
                })),
              })),
            ),
          ),
      };
    }),
  );
}

// Redeems an invite link for a tenant and writes the audit entry.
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
