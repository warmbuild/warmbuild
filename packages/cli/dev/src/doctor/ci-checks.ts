import { Effect } from "effect";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";
import type { CiFill, CiFillState } from "../ci-fill/ci-fill.ts";
import type { Check } from "./doctor.ts";
import { plural } from "./report.ts";
import type { Surroundings } from "./surroundings.ts";
import { sameXcode, xcodeLabel } from "../ci-fill/xcode-version.ts";

const GIT_TIMEOUT = "10 seconds";
const MANY_CHANGED_FILES = 50;
const HOUR_MS = 3600_000;

const git = (dir: string, args: ReadonlyArray<string>) =>
  Effect.map(outputIfSucceeds("git", ["-C", dir, ...args], { timeout: GIT_TIMEOUT }), (output) =>
    output?.trim(),
  );

const xcodeCheck = (mine: string | undefined, fill: CiFill): Array<Check> => {
  if (!mine) return [];
  if (!sameXcode(mine, fill.xcode)) {
    const check: Check = {
      id: "xcode",
      ok: false,
      detail:
        `This Mac has ${xcodeLabel(mine)}; CI's last fill (job ${fill.id}) used ` +
        `${xcodeLabel(fill.xcode)}. Keys differ between Xcode builds.`,
      fix:
        "Use the same Xcode as CI (xcode-select -s /Applications/<that Xcode>.app, or " +
        `DEVELOPER_DIR=…), or move CI to ${xcodeLabel(mine)}.`,
    };
    return [check];
  }
  return [{ id: "xcode", ok: true, detail: `Same Xcode as CI's last fill (${xcodeLabel(mine)}).` }];
};

const countLines = (text: string | undefined) => (text ?? "").split("\n").filter(Boolean).length;

const fillDistanceCheck = (checkout: string, fill: CiFill, now: number) =>
  Effect.gen(function* () {
    const short = fill.sha.slice(0, 8);
    const branch = fill.ref.replace(/^refs\/heads\//, "");
    const hasCommit = yield* git(checkout, ["cat-file", "-e", `${fill.sha}^{commit}`]);
    if (hasCommit === undefined) {
      return {
        id: "ci",
        ok: false,
        detail: `CI last filled ${branch} at ${short}, which this checkout does not have.`,
        fix: "git fetch",
      } satisfies Check;
    }
    const behindOutput = yield* git(checkout, [
      "rev-list",
      "--count",
      `${fill.sha}..origin/${branch}`,
    ]);
    const behind = Number(behindOutput ?? "0");
    const changedFiles = yield* git(checkout, ["diff", "--name-only", fill.sha, "HEAD"]);
    const changed = countLines(changedFiles);
    const age = Math.round((now - fill.createdAt) / HOUR_MS);
    if (behind > 0) {
      return {
        id: "ci",
        ok: false,
        detail:
          `CI has not built ${branch} since ${short} (${age} h ago); ` +
          `${plural(behind, "newer commit")} on origin/${branch} are not in the cache.`,
        fix:
          `Let CI build ${branch} (push, or re-run the workflow on ${branch}); until then expect ` +
          "misses in what changed.",
      } satisfies Check;
    }
    if (changed > MANY_CHANGED_FILES) {
      return {
        id: "ci",
        ok: false,
        detail:
          `This checkout differs from CI's last fill (${branch} at ${short}) in ${changed} ` +
          "files: what they touch compiles locally.",
        fix:
          `Rebase on origin/${branch} (git fetch && git rebase origin/${branch}) once CI has ` +
          "built it.",
      } satisfies Check;
    }
    return {
      id: "ci",
      ok: true,
      detail:
        `CI filled ${branch} at ${short} ${age} h ago; this checkout differs from it in ` +
        `${plural(changed, "file")}.`,
    } satisfies Check;
  });

const ADD_ACTION_FIX =
  "Add - uses: warmbuild/action@v1 before xcodebuild in the workflow that builds the default " +
  "branch, and push.";

export const ciChecks = (state: CiFillState, around: Surroundings) =>
  Effect.gen(function* () {
    if (state.kind === "unreachable") {
      const detail = `Could not read CI's reports for ${state.repository}: ${state.reason}`;
      return [{ id: "ci", ok: true, skipped: true, detail } satisfies Check];
    }
    if (state.kind === "unfilled") {
      const check: Check = {
        id: "ci",
        ok: false,
        detail:
          `CI has not reported a build of ${state.repository} yet, so there is nothing ` +
          "to hit.",
        fix: ADD_ACTION_FIX,
      };
      return [check];
    }
    if (state.kind !== "filled") return [];
    const xcode = xcodeCheck(state.mine, state.fill);
    if (!around.checkout) return xcode;
    const distance = yield* fillDistanceCheck(around.checkout, state.fill, around.now);
    return [...xcode, distance];
  });
