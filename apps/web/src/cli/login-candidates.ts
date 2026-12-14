import { ChooseTenant, type CliLogin, Forbidden } from "@warmbuild/api";
import { Effect } from "effect";
import { storeDown } from "../api-access.ts";
import type { Membership } from "../github/memberships.ts";
import type { TeamStore } from "../team/team-store.ts";

type LiveAccess = Effect.Success<ReturnType<TeamStore["Service"]["accessOf"]>>[number];

export interface Candidate {
  readonly id: string;
  readonly login: string;
  readonly role?: "admin" | "member";
  readonly repositories: Array<string>;
  until: number | null;
}

type Candidates = Map<string, Candidate>;

const revokedOnTeamPage = (team: TeamStore["Service"], membership: Membership, userId: string) =>
  membership.role === "admin"
    ? Effect.succeed(false)
    : team.isBlocked(membership.installation.account.id, userId).pipe(Effect.catch(storeDown));

const memberCandidates = (
  team: TeamStore["Service"],
  memberships: ReadonlyArray<Membership>,
  userId: string,
) =>
  Effect.gen(function* () {
    const candidates: Candidates = new Map();
    for (const membership of memberships) {
      const revoked = yield* revokedOnTeamPage(team, membership, userId);
      if (revoked) continue;
      const account = membership.installation.account;
      candidates.set(account.id, {
        id: account.id,
        login: account.login,
        role: membership.role,
        repositories: [],
        until: null,
      });
    }
    return candidates;
  });

const addGrantedRepository = (candidates: Candidates, access: LiveAccess) => {
  if (access.status !== "approved") return;
  if (candidates.get(access.tenantId)?.role) return;
  const candidate = candidates.get(access.tenantId) ?? {
    id: access.tenantId,
    login: access.tenant,
    repositories: [],
    until: 0,
  };
  candidate.repositories.push(access.repository);
  candidate.until =
    candidate.until === null || access.expiresAt === null
      ? null
      : Math.max(candidate.until, access.expiresAt);
  candidates.set(access.tenantId, candidate);
};

export const loginCandidates = (
  team: TeamStore["Service"],
  memberships: ReadonlyArray<Membership>,
  access: ReadonlyArray<LiveAccess>,
  userId: string,
) =>
  Effect.gen(function* () {
    const candidates = yield* memberCandidates(team, memberships, userId);
    for (const grant of access) addGrantedRepository(candidates, grant);
    return [...candidates.values()];
  });

export const chosenCandidate = (all: ReadonlyArray<Candidate>, tenant: string | undefined) => {
  if (tenant)
    return all.find((candidate) => candidate.login.toLowerCase() === tenant.toLowerCase());
  return all.length === 1 ? all[0] : undefined;
};

const loginsOf = (all: ReadonlyArray<Candidate>) => all.map((candidate) => candidate.login);

const notCollaboratorText = (repositories: ReadonlyArray<string> | undefined) => {
  if (!repositories?.length) return "";
  return (
    ` GitHub does not list you as a collaborator on ${repositories.join(", ")}` +
    " of an approved account with the App installed."
  );
};

export const noCandidateError = (payload: typeof CliLogin.Type, all: ReadonlyArray<Candidate>) => {
  if (all.length === 0) {
    return new Forbidden({
      message:
        `no Warmbuild account for you yet.${notCollaboratorText(payload.repositories)}` +
        " Ask an admin of the account for an invite link," +
        " or install the Warmbuild GitHub App on your own account.",
    });
  }
  if (payload.tenant)
    return new Forbidden({
      message: `no access to ${payload.tenant}; you can use: ${loginsOf(all).join(", ")}`,
    });
  return new ChooseTenant({ tenants: loginsOf(all) });
};
