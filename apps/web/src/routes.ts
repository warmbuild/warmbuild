import type { Effect } from "effect";
import type { WebEnv } from "./env.ts";
import type { GitHub } from "./github/github.ts";
import type { InviteLinks } from "./invite-links/invite-links.ts";
import type { Store } from "./store/store.ts";

export const DASHBOARD = "/app/";

export type Run = <A, E>(
  effect: Effect.Effect<A, E, GitHub | Store | InviteLinks | WebEnv>,
) => Promise<A>;

// A path on this site only. Browsers read `/\host` and `/<tab>/host` as `//host`, so the value is
// parsed the way they parse it and must stay on the origin it was resolved against.
export const NEXT_BASE = "https://next.invalid";

export const safeNext = (next: string | null) => {
  // oxlint-disable-next-line no-control-regex -- rejecting control characters is the point
  if (!next || !next.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(next)) return DASHBOARD;
  try {
    const url = new URL(next, NEXT_BASE);
    return url.origin === NEXT_BASE ? url.pathname + url.search + url.hash : DASHBOARD;
  } catch {
    return DASHBOARD;
  }
};
