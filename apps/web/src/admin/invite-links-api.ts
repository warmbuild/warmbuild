import { Invalid, type NewInviteLink, NotFound } from "@warmbuild/api";
import { Effect, Option } from "effect";
import { requireAdmin, storeDown } from "../api-access.ts";
import { DAY_MS } from "../sessions.ts";
import { CODE, type InviteLinks, linkView, normalizeCode } from "../invite-links/invite-links.ts";
import type { Store } from "../store/store.ts";

interface LinkParams {
  readonly params: { readonly linkId: string };
}

export const adminInviteLinkHandlers = (
  publicUrl: string,
  store: Store["Service"],
  links: InviteLinks["Service"],
) => {
  const view = (link: Parameters<typeof linkView>[0]) => linkView(link, publicUrl);

  const list = () =>
    Effect.gen(function* () {
      yield* requireAdmin;
      const rows = yield* links.list.pipe(Effect.catch(storeDown));
      return rows.map(view);
    });

  const create = ({ payload }: { readonly payload: typeof NewInviteLink.Type }) =>
    Effect.gen(function* () {
      const admin = yield* requireAdmin;
      const code = normalizeCode(payload.code);
      if (code && !CODE.test(code))
        return yield* new Invalid({
          message: "a code is 3–40 letters, digits and dashes, starting with a letter or digit",
        });
      const created = yield* links
        .create(admin.userId, {
          code,
          label: payload.label.trim(),
          creditCents: payload.creditCents,
          maxRedemptions: payload.maxRedemptions,
          expiresAt:
            payload.expiresInDays === null ? null : Date.now() + payload.expiresInDays * DAY_MS,
        })
        .pipe(Effect.catch(storeDown));
      if (Option.isNone(created))
        return yield* new Invalid({ message: `the code ${code} is taken` });
      yield* store
        .audit({
          adminId: admin.userId,
          action: "invite-link:create",
          tenantId: null,
          detail: {
            code: created.value.code,
            creditCents: payload.creditCents,
            maxRedemptions: payload.maxRedemptions,
          },
        })
        .pipe(Effect.catch(storeDown));
      return view(created.value);
    });

  const setActive = ({
    params,
    payload,
  }: LinkParams & { readonly payload: { readonly active: boolean } }) =>
    Effect.gen(function* () {
      const admin = yield* requireAdmin;
      const link = yield* links
        .setActive(params.linkId, payload.active)
        .pipe(Effect.catch(storeDown));
      if (Option.isNone(link)) return yield* new NotFound({ message: "no such invite link" });
      yield* store
        .audit({
          adminId: admin.userId,
          action: payload.active ? "invite-link:enable" : "invite-link:disable",
          tenantId: null,
          detail: { code: link.value.code },
        })
        .pipe(Effect.catch(storeDown));
      return view(link.value);
    });

  const redemptions = ({ params }: LinkParams) =>
    Effect.gen(function* () {
      yield* requireAdmin;
      const link = yield* links.get(params.linkId).pipe(Effect.catch(storeDown));
      if (Option.isNone(link)) return yield* new NotFound({ message: "no such invite link" });
      const rows = yield* links.redemptions(params.linkId).pipe(Effect.catch(storeDown));
      return rows.map((row) => ({
        tenantId: row.tenant_id,
        login: row.login,
        status: row.status,
        userId: row.user_id,
        userLogin: row.user_login,
        creditCents: row.credit_cents,
        createdAt: row.created_at,
      }));
    });

  return { list, create, setActive, redemptions };
};
