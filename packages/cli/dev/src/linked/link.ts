import { Console, Effect } from "effect";
import { assignSlots } from "./worktree-slots.ts";
import { currentDevPaths, type DevPaths } from "../dev.ts";
import { linkRepo } from "./repos.ts";
import { scanLinked, writeLinked } from "./worktrees.ts";
import { writeXcconfig, xcconfigEnabled } from "../dev-xcconfig.ts";
import { EXIT_ERROR, EXIT_OK } from "@warmbuild/core/process/exit-codes";
import { linkSourceRoot, SOURCE_ROOT } from "@warmbuild/xcode/flags";

export const linkHere = (paths: DevPaths, dir: string) =>
  Effect.gen(function* () {
    const repo = yield* linkRepo(paths, dir);
    if (!repo) return undefined;
    const link = yield* linkSourceRoot(repo.checkout);
    if (!link.linked) {
      yield* Console.log(
        `warmbuild: could not link ${SOURCE_ROOT} (${link.reason}); #filePath and the ` +
          "debugger will not find sources",
      );
    }
    if (/\s/.test(repo.checkout)) {
      yield* Console.log(
        `warmbuild: ${repo.checkout} has a space in its path; Xcode's prefix maps cannot hold ` +
          "it, so its keys will not match CI",
      );
    }
    return repo;
  });

export const devLink = Effect.fn("devLink")(function* (dir: string) {
  const paths = yield* currentDevPaths;
  const repo = yield* linkHere(paths, dir);
  if (!repo) {
    yield* Console.log(`warmbuild: ${dir} is not in a git checkout`);
    return EXIT_ERROR;
  }
  const enabled = yield* xcconfigEnabled(paths);
  if (enabled) {
    const linked = yield* scanLinked(paths);
    yield* writeLinked(paths, linked);
    const slots = yield* assignSlots(paths, linked.worktrees);
    yield* writeXcconfig(paths, true, linked.projects, slots);
  }
  yield* Console.log(`${SOURCE_ROOT} → ${repo.checkout}`);
  return EXIT_OK;
});
