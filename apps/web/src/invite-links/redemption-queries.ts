import { Effect, Option, Schema } from "effect";
import { SqlClient, SqlSchema } from "effect/sql";
import type { InviteLinks } from "./invite-links.ts";
import { LedgerRow } from "./rows.ts";
import { DAY_MS } from "../sessions.ts";
import type { StoreWrap } from "../store/store.ts";

type RedemptionQueries = Pick<InviteLinks["Service"], "claim" | "claimOf" | "redeem" | "credits">;

const CLAIM_DAYS = 14;

interface Redemption {
  readonly sql: SqlClient.SqlClient;
  readonly tenantId: string;
  readonly linkId: string;
  readonly userId: string;
  readonly now: number;
}

// One statement: SQLite runs it alone, so the count and the insert cannot interleave with another
// redemption. The primary key keeps it to one per tenant.
const insertRedemption = ({ sql, tenantId, linkId, userId, now }: Redemption) =>
  sql<{
    credit_cents: number;
  }>`INSERT INTO invite_redemptions
      (tenant_id, invite_link_id, user_id, credit_cents, created_at)
    SELECT ${tenantId}, l.id, ${userId}, l.credit_cents, ${now} FROM invite_links l
    WHERE l.id = ${linkId} AND l.disabled_at IS NULL
      AND (l.expires_at IS NULL OR l.expires_at > ${now})
      AND (SELECT COUNT(*) FROM invite_redemptions r WHERE r.invite_link_id = l.id)
        < l.max_redemptions
    ON CONFLICT (tenant_id) DO NOTHING RETURNING credit_cents`;

const refusedRedemption = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, tenantId: string) {
  const existing = yield* sql<{ n: number }>`SELECT COUNT(*) AS n FROM invite_redemptions
    WHERE tenant_id = ${tenantId}`;
  const alreadyRedeemed = (existing[0]?.n ?? 0) > 0;
  return { _tag: alreadyRedeemed ? "AlreadyRedeemed" : "Unavailable" } as const;
});

// Each step is idempotent, so a retry finishes a redemption cut short.
const creditAndApprove = ({ sql, tenantId, linkId, userId, now }: Redemption) =>
  Effect.gen(function* () {
    yield* sql`INSERT INTO credit_ledger
        (tenant_id, amount_cents, reason, invite_link_id, note, created_by, created_at)
      SELECT r.tenant_id, r.credit_cents, 'invite', r.invite_link_id, '', 'invite', r.created_at
      FROM invite_redemptions r
      WHERE r.tenant_id = ${tenantId} AND r.credit_cents > 0 ON CONFLICT DO NOTHING`;
    const updated = yield* sql<{ status: string; invite_code: string }>`UPDATE tenants SET
        invite_code = (SELECT l.code FROM invite_links l WHERE l.id = ${linkId}),
        status = CASE WHEN status = 'pending' THEN 'approved' ELSE status END,
        updated_at = ${now}
      WHERE id = ${tenantId} RETURNING status, invite_code`;
    yield* sql`DELETE FROM invite_claims WHERE user_id = ${userId}`;
    return updated;
  });

const redeemLink = (sql: SqlClient.SqlClient, tenantId: string, linkId: string, userId: string) =>
  Effect.gen(function* () {
    const tenants = yield* sql<{
      status: string;
    }>`SELECT status FROM tenants WHERE id = ${tenantId}`;
    if (!tenants[0]) return { _tag: "Unavailable" } as const;
    if (tenants[0].status === "revoked") return { _tag: "Revoked" } as const;
    const redemption = { sql, tenantId, linkId, userId, now: Date.now() };
    const inserted = yield* insertRedemption(redemption);
    if (inserted.length === 0) return yield* refusedRedemption(sql, tenantId);
    const updated = yield* creditAndApprove(redemption);
    return {
      _tag: "Redeemed",
      code: updated[0]?.invite_code ?? "",
      creditCents: inserted[0]!.credit_cents,
      approved: tenants[0].status === "pending" && updated[0]?.status === "approved",
    } as const;
  });

const ledgerView = (rows: ReadonlyArray<typeof LedgerRow.Type>) => ({
  balanceCents: rows.reduce((balance, row) => balance + row.amount_cents, 0),
  entries: rows.map((row) => ({
    id: row.id,
    amountCents: row.amount_cents,
    reason: row.reason,
    inviteCode: row.code,
    note: row.note,
    createdAt: row.created_at,
    expiresAt: row.expires_at,
  })),
});

const upsertClaim = Effect.fnUntraced(function* (
  sql: SqlClient.SqlClient,
  userId: string,
  linkId: string,
  visitedAt: number,
) {
  yield* sql`INSERT INTO invite_claims (user_id, invite_link_id, claimed_at)
    VALUES (${userId}, ${linkId}, ${visitedAt})
    ON CONFLICT (user_id) DO UPDATE SET invite_link_id = excluded.invite_link_id,
      claimed_at = excluded.claimed_at`;
});

const recentClaimOf = Effect.fnUntraced(function* (sql: SqlClient.SqlClient, userId: string) {
  const claimedAfter = Date.now() - CLAIM_DAYS * DAY_MS;
  const rows = yield* sql<{
    invite_link_id: string;
    claimed_at: number;
  }>`SELECT invite_link_id, claimed_at FROM invite_claims
    WHERE user_id = ${userId} AND claimed_at > ${claimedAfter}`;
  return Option.fromNullishOr(rows[0]).pipe(
    Option.map((claim) => ({ linkId: claim.invite_link_id, visitedAt: claim.claimed_at })),
  );
});

const findLedger = (sql: SqlClient.SqlClient) =>
  SqlSchema.findAll({
    Request: Schema.String,
    Result: LedgerRow,
    execute: (id) => sql`SELECT c.id, c.amount_cents, c.reason, l.code, c.note, c.created_at,
        c.expires_at
      FROM credit_ledger c LEFT JOIN invite_links l ON l.id = c.invite_link_id
      WHERE c.tenant_id = ${id} ORDER BY c.created_at DESC, c.id DESC`,
  });

export const inviteLinkRedemptionQueries = (
  sql: SqlClient.SqlClient,
  wrap: StoreWrap,
): RedemptionQueries => {
  const ledgerOf = findLedger(sql);
  return {
    claim: (userId, linkId, visitedAt) => wrap(upsertClaim(sql, userId, linkId, visitedAt)),
    claimOf: (userId) => wrap(recentClaimOf(sql, userId)),
    redeem: (tenantId, linkId, userId) => wrap(redeemLink(sql, tenantId, linkId, userId)),
    credits: (tenantId) => wrap(Effect.map(ledgerOf(tenantId), ledgerView)),
  };
};
