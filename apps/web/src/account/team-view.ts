import type { Developer } from "@warmbuild/api";
import type { TeamRows } from "../team/team-store.ts";
import type { SubjectStats } from "../usage-stats.ts";

type DeveloperEntry = { -readonly [K in keyof Developer]: Developer[K] } & {
  repositories: Array<string>;
};
type Entries = Map<string, DeveloperEntry>;

const emptyEntry = (userId: string, login: string, avatarUrl: string | null): DeveloperEntry => ({
  userId,
  login,
  avatarUrl,
  access: "former",
  repositories: [],
  accessUntil: null,
  tokens: 0,
  lastUsedAt: null,
  builds: 0,
  lastBuildAt: null,
  hits: 0,
  misses: 0,
  revoked: false,
});

const entryOf = (entries: Entries, userId: string, login: string, avatarUrl: string | null) => {
  const existing = entries.get(userId);
  if (existing) return existing;
  const created = emptyEntry(userId, login, avatarUrl);
  entries.set(userId, created);
  return created;
};

const addAccess = (entries: Entries, access: TeamRows["access"][number]) => {
  const developer = entryOf(entries, access.userId, access.login, access.avatarUrl);
  const hasStandingAccess =
    developer.access === "admin" || developer.access === "member" || developer.access === "github";
  if (!hasStandingAccess) {
    developer.access = access.source;
    developer.accessUntil = access.expiresAt;
  } else if (developer.access === "github" && access.source === "github") {
    developer.accessUntil = null;
  }
  if (access.source === "invite" && developer.access === "invite")
    developer.accessUntil = Math.max(developer.accessUntil ?? 0, access.expiresAt ?? 0);
  if (!developer.repositories.includes(access.repository))
    developer.repositories.push(access.repository);
};

const addToken = (
  entries: Entries,
  token: TeamRows["tokens"][number],
  bySubject: Map<string, SubjectStats>,
) => {
  const developer = entryOf(entries, token.userId, token.login, token.avatarUrl);
  if (token.live) developer.tokens++;
  if (token.lastUsedAt !== null)
    developer.lastUsedAt = Math.max(developer.lastUsedAt ?? 0, token.lastUsedAt);
  const usage = bySubject.get(`token:${token.id}`);
  if (!usage) return;
  developer.builds += usage.builds;
  developer.hits += usage.hits;
  developer.misses += usage.misses;
  developer.lastBuildAt = Math.max(developer.lastBuildAt ?? 0, usage.lastAt);
};

export const teamView = (
  rows: TeamRows,
  subjects: ReadonlyArray<SubjectStats>,
): Array<Developer> => {
  const entries: Entries = new Map();
  for (const member of rows.members)
    entryOf(entries, member.userId, member.login, member.avatarUrl).access = member.role;
  for (const access of rows.access) addAccess(entries, access);
  const bySubject = new Map(subjects.map((stats) => [stats.subject, stats]));
  for (const token of rows.tokens) addToken(entries, token, bySubject);
  for (const blocked of rows.blocked)
    entryOf(entries, blocked.userId, blocked.login, blocked.avatarUrl).revoked = true;
  return [...entries.values()].toSorted(
    (a, b) => (b.lastBuildAt ?? 0) - (a.lastBuildAt ?? 0) || a.login.localeCompare(b.login),
  );
};
