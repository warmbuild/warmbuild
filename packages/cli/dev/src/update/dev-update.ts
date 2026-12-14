import { Console, Effect } from "effect";
import { currentDevPaths, type DevPaths } from "../dev.ts";
import { daemonReady, readRunningHash, runningPid } from "../daemon/state.ts";
import { programHash } from "../program-install.ts";
import { EXIT_OK } from "@warmbuild/core/process/exit-codes";
import { update } from "./update.ts";
import { pollUntil } from "../poll-until.ts";
import { NIX_UPDATE_ADVICE } from "./nix-store.ts";

const UPDATE_SWITCH_MS = 10 * 60_000;

const runsProgram = Effect.fnUntraced(function* (paths: DevPaths, hash: string) {
  const runningHash = yield* readRunningHash(paths);
  if (runningHash !== hash) return false;
  return yield* daemonReady(paths, hash);
});

export const devUpdate = Effect.fn("devUpdate")(function* (
  options: { readonly waitMs?: number; readonly program?: string } = {},
) {
  const paths = yield* currentDevPaths;
  const result = yield* update(paths, { program: options.program });
  if (result.kind === "nix") {
    yield* Console.log(
      `Warmbuild ${result.version} comes from Nix (${result.program}): ${NIX_UPDATE_ADVICE}.`,
    );
    return EXIT_OK;
  }
  if (result.kind === "current") {
    yield* Console.log(`Warmbuild ${result.version} is the latest release.`);
    return EXIT_OK;
  }
  yield* Console.log(
    `Installed warmbuild ${result.to} (was ${result.from}; sha256 ${result.sha256}).`,
  );
  const pid = yield* runningPid(paths);
  if (pid === undefined) {
    yield* Console.log(
      "The cache is not running; warmbuild start (in your repository) starts it on the new " +
        "version.",
    );
    return EXIT_OK;
  }
  yield* Console.log("The cache restarts on it as soon as no build is running…");
  const hash = yield* programHash(paths);
  const ok = yield* pollUntil(options.waitMs ?? UPDATE_SWITCH_MS, runsProgram(paths, hash));
  yield* Console.log(
    ok
      ? `The cache runs ${result.to}.`
      : "A build is still running; the cache switches when it ends (warmbuild status shows the " +
          "version).",
  );
  return EXIT_OK;
});
