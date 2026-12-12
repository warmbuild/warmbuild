import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const COMMITTER = {
  GIT_AUTHOR_NAME: "t",
  GIT_AUTHOR_EMAIL: "t@t",
  GIT_COMMITTER_NAME: "t",
  GIT_COMMITTER_EMAIL: "t@t",
};

const git = (repo: string, ...args: Array<string>) =>
  execFileSync("git", ["-C", repo, ...args], {
    encoding: "utf8",
    env: { ...process.env, ...COMMITTER },
  });

export const writeFiles = (repo: string, files: Record<string, string>) => {
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, p)), { recursive: true });
    writeFileSync(join(repo, p), text);
  }
};

const commitAll = (repo: string, message: string) => {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
};

export const pullRequestRepo = (base: Record<string, string>, head: Record<string, string>) => {
  const repo = mkdtempSync(join(tmpdir(), "wb-typecheck-"));
  git(repo, "init", "-q", "-b", "main");
  writeFiles(repo, base);
  commitAll(repo, "base");
  git(repo, "checkout", "-q", "-b", "feature");
  writeFiles(repo, head);
  commitAll(repo, "change");
  git(repo, "checkout", "-q", "main");
  git(repo, "commit", "-q", "--allow-empty", "-m", "main moves on");
  git(repo, "merge", "-q", "--no-ff", "-m", "merge", "feature");
  return repo;
};
