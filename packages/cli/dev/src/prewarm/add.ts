import { Clock, Console, Effect, Schema } from "effect";
import { searchPath } from "@warmbuild/core/environment-variables";
import { exists } from "@warmbuild/core/files";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";
import { agentPlistPath, type DevPaths } from "../dev.ts";
import { readConfig } from "../dev-config.ts";
import { gitCheckout } from "../linked/repos.ts";
import { commandText, type PrewarmProject, saveProject } from "./registry.ts";
import { windowOrDefault, windowText } from "./window.ts";

const GIT_TIMEOUT = "10 seconds";
const FALLBACK_REF = "HEAD";

export class PrewarmSetupError extends Schema.TaggedError<PrewarmSetupError>()(
  "PrewarmSetupError",
  { message: Schema.String },
) {}

export interface AddRequest {
  readonly dir: string;
  readonly ref: string | undefined;
  readonly command: ReadonlyArray<string>;
}

const git = (checkout: string, args: ReadonlyArray<string>) =>
  Effect.map(
    outputIfSucceeds("git", ["-C", checkout, ...args], { timeout: GIT_TIMEOUT }),
    (output) => output?.trim() || undefined,
  );

// origin/HEAD names the remote's default branch once a clone or `git remote set-head` set it.
const defaultRef = (checkout: string) =>
  Effect.gen(function* () {
    const originHead = yield* git(checkout, [
      "symbolic-ref",
      "--short",
      "refs/remotes/origin/HEAD",
    ]);
    return originHead ?? FALLBACK_REF;
  });

const verifiedRef = (checkout: string, ref: string) =>
  Effect.gen(function* () {
    const sha = yield* git(checkout, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
    if (sha) return ref;
    const message = `${ref} is not a commit in ${checkout} (git fetch, or pass --ref)`;
    return yield* new PrewarmSetupError({ message });
  });

const checkoutOf = (dir: string) =>
  Effect.gen(function* () {
    const checkout = yield* gitCheckout(dir);
    if (checkout) return checkout;
    const message = `${dir} is not in a git checkout: run prewarm add in the project's checkout`;
    return yield* new PrewarmSetupError({ message });
  });

const confirmation = (paths: DevPaths, project: PrewarmProject, replaced: boolean) =>
  Effect.gen(function* () {
    const config = yield* readConfig(paths);
    const window = windowText(windowOrDefault(config.prewarmWindow));
    const verb = replaced ? "now prewarms" : "prewarms";
    yield* Console.log(
      `warmbuild: ${verb} ${project.checkout} daily ${window} when the Mac is idle and ` +
        `${project.ref} moved:`,
    );
    yield* Console.log(`  $ ${commandText(project.command)}`);
    yield* Console.log("  now: warmbuild prewarm run; results: warmbuild status");
  });

const daemonNotice = Effect.gen(function* () {
  const plist = yield* agentPlistPath;
  const installed = yield* exists(plist);
  if (installed) return;
  yield* Console.log("  the cache is not set up on this Mac yet: warmbuild start");
});

export const addProject = Effect.fn("addProject")(function* (paths: DevPaths, request: AddRequest) {
  const checkout = yield* checkoutOf(request.dir);
  const ref = yield* verifiedRef(checkout, request.ref ?? (yield* defaultRef(checkout)));
  const now = yield* Clock.currentTimeMillis;
  const project: PrewarmProject = {
    checkout,
    ref,
    command: request.command,
    path: (yield* searchPath) ?? "",
    addedAt: now,
  };
  const replaced = yield* saveProject(paths, project);
  yield* confirmation(paths, project, replaced);
  yield* daemonNotice;
});
