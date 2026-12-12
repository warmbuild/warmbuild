import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-dev-")));

export const git = (cwd: string, ...args: Array<string>) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args],
    { cwd, stdio: "ignore" },
  );

export const repoWithWorktrees = () => {
  const dir = temp();
  const main = join(dir, "app");
  mkdirSync(join(main, "ios"), { recursive: true });
  git(main, "init");
  git(main, "commit", "--allow-empty", "-m", "init");
  git(main, "worktree", "add", "-b", "feature", join(dir, "app-feature"));
  git(main, "worktree", "add", "-b", "nested", join(main, ".worktrees", "nested"));
  return { dir, main };
};
