import { spawnSync } from "node:child_process";
import { homedir } from "node:os";
import { Effect, Layer } from "effect";
import { readAccount } from "./Credentials.ts";
import { bundleHash, type DevPaths, readLastBuild, readRunningHash, readSeenBuilds, runningPid, scanLinked, type SeenBuild, summarize, xcconfigEnabled } from "./Dev.ts";
import { cacheOverrides, harmfulOverrides, includePlans, packageDependencies, packagesNote, planDone } from "./ProjectInclude.ts";
import { runOnNode } from "./run-on-node.ts";
import { selftest as selftestEffect } from "./Selftest.ts";

const selftest = (socket: string, timeoutMs?: number) => runOnNode(selftestEffect(socket, timeoutMs));
import { githubRepository } from "./selection/Git.ts";
import { CredentialSource, httpTransport, Transport } from "./Transport.ts";
import { compareVersions, latestVersion } from "./Update.ts";
import { VERSION } from "./Version.ts";
import { projectsOf, repoOf } from "./Worktrees.ts";

// Why a build's hit rate is low, one check per known cause, each with the exact fix. `warmbuild
// doctor` prints them all; `warmbuild status` prints the first failing one when the last build hit
// little.

export interface Check {
  readonly id: string;
  readonly ok: boolean;
  // What was found.
  readonly detail: string;
  // The command or change that fixes it (failing checks only).
  readonly fix?: string;
  // Not checked (offline, no CI data): neither ok nor failing.
  readonly skipped?: boolean;
}

const git = (dir: string, args: ReadonlyArray<string>) => {
  const r = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 10_000 });
  return r.status === 0 ? r.stdout.trim() : undefined;
};

const under = (path: string, dir: string) => path === dir || path.startsWith(`${dir}/`);
export const inTmp = (path: string) => under(path, "/tmp") || under(path, "/private/tmp") || /^\/private\/var\/folders\//.test(path) || /^\/var\/folders\//.test(path);

const tilde = (p: string) => {
  const home = homedir();
  return home && p.startsWith(`${home}/`) ? `~${p.slice(home.length)}` : p;
};

// "Xcode 26.1 Build version 17B55" (or the plist form) → the build version when there is one, else
// the marketing version.
export const xcodeBuild = (text: string) => /Build version\s+(\S+)/i.exec(text)?.[1] ?? /(\d+[A-Z]\d+[a-z]?)\b/.exec(text)?.[1] ?? /Xcode\s+([\d.]+)/i.exec(text)?.[1];
export const xcodeLabel = (text: string) => {
  const version = /Xcode\s+([\d.]+)/i.exec(text)?.[1];
  const build = xcodeBuild(text);
  return [version && `Xcode ${version}`, build && build !== version ? `(${build})` : undefined].filter(Boolean).join(" ") || text.trim();
};

const localXcode = () => {
  const r = spawnSync("xcodebuild", ["-version"], { encoding: "utf8", timeout: 20_000, stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? r.stdout.trim().split("\n").join(" ") : undefined;
};

const xcodeDerivedData = () => {
  const r = spawnSync("defaults", ["read", "com.apple.dt.Xcode", "IDECustomDerivedDataLocation"], { encoding: "utf8", timeout: 5_000, stdio: ["ignore", "pipe", "ignore"] });
  return r.status === 0 ? r.stdout.trim() || undefined : undefined;
};

export interface DoctorInput {
  readonly paths: DevPaths;
  readonly cwd: string;
  // Asks Warmbuild and GitHub (CI's last fill, the latest release). Off: the local checks only.
  readonly network: boolean;
  readonly env?: NodeJS.ProcessEnv;
  // Seams for tests.
  readonly answers?: (socket: string) => Promise<boolean>;
  readonly xcode?: () => string | undefined;
  readonly xcodeDerivedData?: () => string | undefined;
  readonly latest?: () => Promise<string>;
  readonly ci?: (repository: string) => Promise<CiFill | undefined>;
  // null: not signed in.
  readonly account?: { readonly tenant: string; readonly expiresAt: number } | null;
}

// The newest CI job that wrote the cache: a push to the default branch.
export interface CiFill {
  readonly id: number;
  readonly sha: string;
  readonly ref: string;
  readonly createdAt: number;
  readonly xcode: string;
}

export const ciFill = async (repository: string): Promise<CiFill | undefined> => {
  const base = process.env.WARMBUILD_URL || readAccount()?.cacheUrl || "https://cache.warmbuild.dev";
  const work = Effect.gen(function* () {
    const transport = yield* Transport;
    const insights = yield* transport.insights(repository, 30);
    const job = insights.jobs.find((j) => j.event === "push") ?? insights.jobs[0];
    if (!job) return undefined;
    const stored = yield* transport.ciReportById(job.id);
    return { id: job.id, sha: job.sha, ref: job.ref, createdAt: job.createdAt, xcode: stored.report.job.xcode };
  });
  return Effect.runPromise(work.pipe(Effect.provide(httpTransport(base).pipe(Layer.provide(CredentialSource.fromEnv))), Effect.timeout("20 seconds")));
};

export const diagnose = async (input: DoctorInput): Promise<Array<Check>> => {
  const { paths, env = process.env } = input;
  const checks: Array<Check> = [];
  const add = (c: Check) => checks.push(c);

  // The server and its version.
  const pid = runningPid(paths);
  const answers = input.answers ?? ((socket: string) => selftest(socket, 5000));
  const serving = pid !== undefined && xcconfigEnabled(paths) && (await answers(paths.socket));
  if (!serving)
    add({
      id: "server",
      ok: false,
      detail: pid === undefined ? "The cache server is not running: builds run without the cache." : "The cache server runs but does not answer.",
      fix: "warmbuild start   (in your repository; the log is ~/.warmbuild/warmbuild.log)",
    });
  else if (readRunningHash(paths) !== bundleHash(paths))
    add({ id: "server", ok: false, detail: "The cache server runs an older version than the one installed.", fix: "warmbuild start   (or wait: it restarts on the new version between builds)" });
  else add({ id: "server", ok: true, detail: `The cache server runs (pid ${pid}), version ${VERSION}.` });

  if (input.network) {
    try {
      const latest = await (input.latest ?? latestVersion)();
      if (compareVersions(latest, VERSION) > 0) add({ id: "version", ok: false, detail: `Warmbuild ${VERSION} is installed; ${latest} is out.`, fix: "warmbuild update" });
      else add({ id: "version", ok: true, detail: `Warmbuild ${VERSION} is the latest release.` });
    } catch (e) {
      add({ id: "version", ok: true, skipped: true, detail: `Could not check the latest release: ${e instanceof Error ? e.message : String(e)}` });
    }
  }

  // The account.
  const account = input.account !== undefined ? (input.account ?? undefined) : readAccount();
  if (!account) add({ id: "account", ok: false, detail: "Not signed in: builds use only this Mac's cache, nothing from CI.", fix: "warmbuild login" });
  else if (account.expiresAt < Date.now()) add({ id: "account", ok: false, detail: `The token for ${account.tenant} expired on ${new Date(account.expiresAt).toLocaleDateString()}.`, fix: "warmbuild login" });
  else add({ id: "account", ok: true, detail: `Signed in to ${account.tenant} (token until ${new Date(account.expiresAt).toLocaleDateString()}).` });
  const last = readLastBuild(paths);
  const summary = last ? summarize(last.counters) : undefined;
  if (summary && summary.httpFailures > 0)
    add({
      id: "requests",
      ok: false,
      detail: `${summary.httpFailures} requests to Warmbuild failed in the last build (account not approved, offline, or Warmbuild down).`,
      fix: "Look at ~/.warmbuild/warmbuild.log; if it says the account is not approved, ask for approval on the dashboard.",
    });

  // Did builds use the Warmbuild xcconfig?
  const repo = repoOf(input.cwd);
  const linked = scanLinked(paths);
  const checkout = repo?.checkout;
  const includes = checkout ? includePlans(checkout) : [];
  const projectIncludes = includes.length > 0 && includes.every(planDone);
  const shellEnv = env.XCODE_XCCONFIG_FILE === paths.xcconfig;
  const packages = checkout && projectIncludes ? packageDependencies(checkout) : [];
  const harmful = checkout && projectIncludes ? harmfulOverrides(cacheOverrides(checkout)) : [];
  const seen = readSeenBuilds(paths).filter((b) => b.endedAt !== undefined);
  const recent = (b: SeenBuild) => Date.now() - (b.endedAt ?? b.startedAt) < 7 * 86_400_000;
  const lastHere = checkout ? [...seen].reverse().find((b) => recent(b) && b.worktree === checkout) : undefined;
  const unasked = [...seen].reverse().find((b) => recent(b) && b.asked === false && b.xcconfigEnv === false);
  if (checkout && !linked.worktrees.includes(checkout))
    add({ id: "linked", ok: false, detail: `${tilde(checkout)} is not linked, so its paths are not mapped like CI's.`, fix: `cd ${tilde(checkout)} && warmbuild start` });
  else if (checkout) {
    // A project the xcconfig has no WARMBUILD_ROOT_ for keeps its real paths in every cache key.
    const mine = projectsOf(checkout);
    const unmapped = [...mine].filter(([name, dir]) => linked.projects.get(name) !== dir).map(([name]) => name);
    if (unmapped.length)
      add({
        id: "mapped",
        ok: false,
        detail: `${unmapped.join(", ")} ${unmapped.length === 1 ? "is" : "are"} not mapped to /tmp/warmbuild/src here (${unmapped.some((n) => linked.conflicts.includes(n)) ? "the linked worktrees disagree on where the project is" : "not where the linked worktrees have it"}): their keys hold this checkout's path, and nothing from CI hits.`,
        fix: "warmbuild status lists the projects; check out the default branch in the other worktrees, or warmbuild start in this one",
      });
    else if (mine.size) add({ id: "mapped", ok: true, detail: `Every project here maps to /tmp/warmbuild/src (${[...mine.keys()].join(", ")}).` });
  }
  if (unasked && !(unasked.worktree && unasked.worktree === checkout && projectIncludes))
    add({
      id: "xcconfig",
      ok: false,
      detail: `The xcodebuild in ${tilde(unasked.worktree ?? "?")} at ${new Date(unasked.startedAt).toLocaleTimeString()} did not use the Warmbuild xcconfig (no XCODE_XCCONFIG_FILE in its environment, and it asked the cache nothing).`,
      fix: projectIncludes
        ? "Its project includes Warmbuild now; build again."
        : `warmbuild start --add-include   (in that repository; commit the line) — or run xcodebuild with XCODE_XCCONFIG_FILE="${paths.xcconfig}"`,
    });
  else if (checkout && !projectIncludes && !shellEnv)
    add({
      id: "xcconfig",
      ok: false,
      detail: "xcodebuild in this shell does not use Warmbuild: XCODE_XCCONFIG_FILE is not set here and the project does not include it.",
      fix: `warmbuild start --add-include   (adds #include? "warmbuild.local.xcconfig" to the project; commit it) — or: export XCODE_XCCONFIG_FILE="${paths.xcconfig}"`,
    });
  else if (checkout && projectIncludes && !shellEnv && packages.length)
    // The include covers the project's own targets; Swift package targets never read it.
    add({
      id: "xcconfig",
      ok: false,
      detail: `The project includes the Warmbuild xcconfig, but only its own targets read it. ${packagesNote(packages, paths.xcconfig)} XCODE_XCCONFIG_FILE is not set in this shell.`,
      fix: `export XCODE_XCCONFIG_FILE="${paths.xcconfig}"   (in ~/.zshrc; the Xcode app gets it from launchd)`,
    });
  else if (checkout && projectIncludes && lastHere?.xcconfigEnv === false && packages.length)
    add({
      id: "xcconfig",
      ok: false,
      detail: `The last xcodebuild here (${new Date(lastHere.startedAt).toLocaleTimeString()}) ran without XCODE_XCCONFIG_FILE: the project's own targets used the cache, its Swift packages (${packages.join(", ")}) did not.`,
      fix: `Build with XCODE_XCCONFIG_FILE="${paths.xcconfig}" (this shell has it now).`,
    });
  else if (checkout && projectIncludes && !shellEnv && harmful.length)
    add({
      id: "xcconfig",
      ok: false,
      detail: `${harmful.map((o) => `${o.file} sets ${o.names.join(", ")}`).join("; ")} for the project or its targets, which wins over the include.`,
      fix: `Remove those settings, or export XCODE_XCCONFIG_FILE="${paths.xcconfig}" (it wins over them)`,
    });
  else
    add({
      id: "xcconfig",
      ok: true,
      detail: shellEnv
        ? "XCODE_XCCONFIG_FILE points at the Warmbuild xcconfig in this shell."
        : "The project includes the Warmbuild xcconfig, and it has no Swift packages the include would miss.",
    });

  // DerivedData and worktrees under /tmp: Swift compilations never hit there.
  const tmpBuilds = seen.filter((b) => recent(b) && b.derivedData && inTmp(b.derivedData));
  const custom = (input.xcodeDerivedData ?? xcodeDerivedData)();
  const tmpWorktrees = linked.worktrees.filter(inTmp);
  if (tmpBuilds.length) {
    const b = tmpBuilds.at(-1)!;
    add({
      id: "derived-data",
      ok: false,
      detail: `xcodebuild ran with -derivedDataPath ${b.derivedData} (under /tmp): compilations that use the project's C modules, and the Swift code importing them, never hit there.`,
      fix: "Drop -derivedDataPath (Xcode's default works) or use a folder in your home directory, e.g. -derivedDataPath ~/Library/Developer/Xcode/DerivedData/<name>",
    });
  } else if (custom && inTmp(custom)) {
    add({ id: "derived-data", ok: false, detail: `Xcode keeps DerivedData in ${custom} (under /tmp).`, fix: "Xcode > Settings > Locations > Derived Data: Default" });
  } else if (tmpWorktrees.length) {
    add({
      id: "derived-data",
      ok: false,
      detail: `${tmpWorktrees.length} linked worktree${tmpWorktrees.length === 1 ? " is" : "s are"} under /tmp (${tilde(tmpWorktrees[0]!)}): Swift compilations there miss.`,
      fix: "Make worktrees in your home directory (git worktree add ~/src/<name> …).",
    });
  } else add({ id: "derived-data", ok: true, detail: "No DerivedData or worktree under /tmp." });

  // CI: its Xcode and the commit it last filled.
  const repository = checkout ? githubRepository(checkout) : undefined;
  if (input.network && repository && account) {
    let fill: CiFill | undefined;
    let failed: string | undefined;
    try {
      fill = await (input.ci ?? ciFill)(repository);
    } catch (e) {
      failed = e instanceof Error ? e.message : String(e);
    }
    if (failed) add({ id: "ci", ok: true, skipped: true, detail: `Could not read CI's reports for ${repository}: ${failed}` });
    else if (!fill)
      add({
        id: "ci",
        ok: false,
        detail: `CI has not reported a build of ${repository} yet, so there is nothing to hit.`,
        fix: "Add - uses: warmbuild/action@v1 before xcodebuild in the workflow that builds the default branch, and push.",
      });
    else {
      const mine = (input.xcode ?? localXcode)();
      if (mine && fill.xcode && xcodeBuild(mine) !== xcodeBuild(fill.xcode))
        add({
          id: "xcode",
          ok: false,
          detail: `This Mac has ${xcodeLabel(mine)}; CI's last fill (job ${fill.id}) used ${xcodeLabel(fill.xcode)}. Keys differ between Xcode builds.`,
          fix: `Use the same Xcode as CI (xcode-select -s /Applications/<that Xcode>.app, or DEVELOPER_DIR=…), or move CI to ${xcodeLabel(mine)}.`,
        });
      else if (mine) add({ id: "xcode", ok: true, detail: `Same Xcode as CI's last fill (${xcodeLabel(mine)}).` });
      const short = fill.sha.slice(0, 8);
      const branch = fill.ref.replace(/^refs\/heads\//, "");
      if (checkout && git(checkout, ["cat-file", "-e", `${fill.sha}^{commit}`]) === undefined)
        add({ id: "ci", ok: false, detail: `CI last filled ${branch} at ${short}, which this checkout does not have.`, fix: "git fetch" });
      else if (checkout) {
        const behind = Number(git(checkout, ["rev-list", "--count", `${fill.sha}..origin/${branch}`]) ?? "0");
        const changed = Number(git(checkout, ["diff", "--name-only", fill.sha, "HEAD"])?.split("\n").filter(Boolean).length ?? 0);
        const age = Math.round((Date.now() - fill.createdAt) / 3600_000);
        if (behind > 0)
          add({
            id: "ci",
            ok: false,
            detail: `CI has not built ${branch} since ${short} (${age} h ago); ${behind} newer commit${behind === 1 ? "" : "s"} on origin/${branch} are not in the cache.`,
            fix: `Let CI build ${branch} (push, or re-run the workflow on ${branch}); until then expect misses in what changed.`,
          });
        else if (changed > 50)
          add({
            id: "ci",
            ok: false,
            detail: `This checkout differs from CI's last fill (${branch} at ${short}) in ${changed} files: what they touch compiles locally.`,
            fix: `Rebase on origin/${branch} (git fetch && git rebase origin/${branch}) once CI has built it.`,
          });
        else add({ id: "ci", ok: true, detail: `CI filled ${branch} at ${short} ${age} h ago; this checkout differs from it in ${changed} file${changed === 1 ? "" : "s"}.` });
      }
    }
  }
  return checks;
};

export const formatChecks = (checks: ReadonlyArray<Check>) => {
  const lines: Array<string> = [];
  for (const c of checks) {
    lines.push(`${c.skipped ? "?" : c.ok ? "ok" : "!!"}  ${c.detail}`);
    if (!c.ok && c.fix) lines.push(`    fix: ${c.fix}`);
  }
  const failing = checks.filter((c) => !c.ok).length;
  lines.push("", failing ? `${failing} problem${failing === 1 ? "" : "s"} found.` : "No problems found.");
  return lines;
};

// The order `status` picks the one cause to name: what stops the cache before what lowers hits.
const PRIORITY = ["server", "account", "requests", "xcconfig", "linked", "derived-data", "xcode", "ci", "version"];
export const firstProblem = (checks: ReadonlyArray<Check>) =>
  checks.filter((c) => !c.ok && !c.skipped).sort((a, b) => PRIORITY.indexOf(a.id) - PRIORITY.indexOf(b.id))[0];

// A build worth explaining: enough lookups, under half of them hits.
export const lowHitRate = (hits: number, misses: number) => hits + misses >= 20 && hits / (hits + misses) < 0.5;
