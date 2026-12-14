import { Effect } from "effect";
import { xcodeXcconfigFile } from "@warmbuild/core/environment-variables";
import { repoOf } from "@warmbuild/xcode/worktrees";
import { cacheOverrides, harmfulOverrides } from "../include/cache-overrides.ts";
import { runningPid } from "../daemon/state.ts";
import { type DevPaths, userHome } from "../dev.ts";
import type { DoctorInput } from "./doctor.ts";
import { includePlans, planDone } from "../include/plans.ts";
import { type Linked, linkedWorktrees } from "../linked/worktrees.ts";
import { readSeenBuilds, type SeenBuild } from "../builds/seen-builds.ts";
import { packageDependencies } from "../include/swift-packages.ts";

const RECENT_MS = 7 * 86_400_000;

export interface Surroundings {
  readonly paths: DevPaths;
  readonly now: number;
  readonly tilde: (path: string) => string;
  readonly checkout: string | undefined;
  readonly linked: Linked;
  readonly projectIncludes: boolean;
  readonly shellEnv: boolean;
  readonly packages: ReadonlyArray<string>;
  readonly harmful: ReturnType<typeof harmfulOverrides>;
  readonly recentSeen: ReadonlyArray<SeenBuild>;
}

const tildeIn = (home: string) => (path: string) =>
  home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

const recentBuilds = (seen: ReadonlyArray<SeenBuild>, now: number) =>
  seen.filter(
    (build) => build.endedAt !== undefined && now - (build.endedAt ?? build.startedAt) < RECENT_MS,
  );

export const surroundingsOf = Effect.fn("surroundingsOf")(function* (
  input: DoctorInput,
  now: number,
) {
  const { paths } = input;
  const repo = yield* repoOf(input.cwd);
  const checkout = repo?.checkout;
  const daemonPid = yield* runningPid(paths);
  const linked = yield* linkedWorktrees(paths, daemonPid !== undefined);
  const plans = checkout ? yield* includePlans(checkout) : [];
  const projectIncludes = plans.length > 0 && plans.every(planDone);
  const inspectIncludes = checkout !== undefined && projectIncludes;
  const packages = inspectIncludes ? yield* packageDependencies(checkout) : [];
  const overrides = inspectIncludes ? yield* cacheOverrides(checkout) : [];
  const seen = yield* readSeenBuilds(paths);
  const homeDirectory = yield* userHome;
  const shellXcconfig = yield* xcodeXcconfigFile;
  const surroundings: Surroundings = {
    paths,
    now,
    tilde: tildeIn(homeDirectory),
    checkout,
    linked,
    projectIncludes,
    shellEnv: shellXcconfig === paths.xcconfig,
    packages,
    harmful: harmfulOverrides(overrides),
    recentSeen: recentBuilds(seen, now),
  };
  return surroundings;
});
