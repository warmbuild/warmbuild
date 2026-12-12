#!/usr/bin/env node
// Replays test selection over a repository's history with a static map (which test files can reach
// which source files through the types they name), to estimate how many tests pull requests would
// run and how often the default branch would catch what they skipped. See docs/test-selection.md.
//
//   node scripts/selection-replay.mjs --repo <checkout> --tests <dir>[,<dir>] --sources <dir>[,<dir>]
//     [--commits 50] [--branch origin/main] [--max-files 40] [--depth N] [--ignore <regex>[,<regex>]]
//     [--failures failures.json] [--out rows.json]
//
// failures.json: [{ "since": "<last commit the test passed at>", "sha": "<first commit it failed at>",
//                   "test": "<function name>" }]
// A failure counts as caught when any commit after `since` up to `sha` selected the test's file.
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .reduce(
      (acc, a, i, all) => (a.startsWith("--") ? [...acc, [a.slice(2), all[i + 1]]] : acc),
      [],
    ),
);
const repo = args.repo;
const testDirs = (args.tests ?? "").split(",").filter(Boolean);
const sourceDirs = (args.sources ?? "").split(",").filter(Boolean);
const commits = Number(args.commits ?? 50);
const branch = args.branch ?? "origin/main";
const maxFiles = Number(args["max-files"] ?? 40);
const depth = args.depth === undefined ? Infinity : Number(args.depth);
const ignore = (args.ignore ?? "")
  .split(",")
  .filter(Boolean)
  .map((r) => new RegExp(r));
if (!repo || testDirs.length === 0 || sourceDirs.length === 0) {
  console.error("usage: selection-replay.mjs --repo <dir> --tests <dirs> --sources <dirs>");
  process.exit(2);
}

const git = (...a) =>
  execFileSync("git", ["-C", repo, ...a], { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 });

// Changes that can alter any test: project and package manifests, build settings, CI, toolchain.
const RUN_ALL = [
  /(^|\/)project\.yml$/,
  /(^|\/)Package\.(swift|resolved)$/,
  /\.xcconfig$/,
  /\.pbxproj$/,
  /^\.github\/workflows\//,
  /^\.xcode-version$/,
  /\.xctestplan$/,
  /\.entitlements$/,
  /Info\.plist$/,
];

const stripSwift = (text) =>
  text
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/\/\/.*$/gm, " ")
    .replace(/"""[\s\S]*?"""/g, '""')
    .replace(/"(?:[^"\\\n]|\\.)*"/g, '""');

// Top-level declarations only: nested names (CodingKeys, State, Event) repeat across files, and
// extensions count only for types the repository declares (not View or EnvironmentValues).
const MODIFIERS = String.raw`^(?:(?:public|internal|private|fileprivate|open|final|indirect|nonisolated|@\w+(?:\([^)\n]*\))?)\s+)*`;
const DECL = new RegExp(
  MODIFIERS + String.raw`(?:class|struct|enum|protocol|actor|typealias)\s+([A-Z]\w*)`,
  "gm",
);
const EXT = new RegExp(MODIFIERS + String.raw`extension\s+([A-Z]\w*)`, "gm");
const REF = /\b[A-Z]\w+\b/g;
const TESTS = /@Test\b|\bfunc\s+test\w*\s*\(/g;

// The map at one commit: every Swift file below the source and test directories, what it declares
// or extends, and which files it names.
const mapAt = (sha) => {
  const files = git("ls-tree", "-r", "--name-only", sha, "--", ...sourceDirs, ...testDirs)
    .split("\n")
    .filter((f) => f.endsWith(".swift"));
  const text = new Map();
  // One `git cat-file --batch` for all files.
  const batch = execFileSync("git", ["-C", repo, "cat-file", "--batch"], {
    input: files.map((f) => `${sha}:${f}`).join("\n") + "\n",
    maxBuffer: 512 * 1024 * 1024,
  });
  let at = 0;
  for (const f of files) {
    const nl = batch.indexOf(10, at);
    const header = batch.toString("utf8", at, nl).split(" ");
    const size = Number(header[2]);
    text.set(f, stripSwift(batch.toString("utf8", nl + 1, nl + 1 + size)));
    at = nl + 1 + size + 1;
  }
  const owners = new Map();
  for (const [f, t] of text) {
    for (const m of t.matchAll(DECL)) owners.set(m[1], [...(owners.get(m[1]) ?? []), f]);
  }
  for (const [f, t] of text)
    for (const m of t.matchAll(EXT))
      if (owners.has(m[1])) owners.set(m[1], [...owners.get(m[1]), f]);
  const edges = new Map();
  for (const [f, t] of text) {
    const out = new Set();
    for (const m of t.matchAll(REF))
      for (const o of owners.get(m[0]) ?? []) if (o !== f) out.add(o);
    edges.set(f, out);
  }
  const isTest = (f) => testDirs.some((d) => f.startsWith(`${d}/`));
  const tests = [...text.keys()]
    .filter(isTest)
    .map((f) => ({ file: f, count: (text.get(f).match(TESTS) ?? []).length }))
    .filter((t) => t.count > 0);
  const reach = new Map();
  for (const t of tests) {
    const seen = new Set([t.file]);
    let frontier = [t.file];
    for (let hop = 0; hop < depth && frontier.length; hop++) {
      const next = [];
      for (const f of frontier) {
        for (const n of edges.get(f) ?? []) {
          if (seen.has(n)) continue;
          seen.add(n);
          next.push(n);
        }
      }
      frontier = next;
    }
    reach.set(t.file, seen);
  }
  return { tests, reach, text };
};

const select = (map, all_) => {
  const changed = all_.filter((f) => !ignore.some((r) => r.test(f)));
  const inScope = changed.filter(
    (f) =>
      sourceDirs.some((d) => f.startsWith(`${d}/`)) ||
      testDirs.some((d) => f.startsWith(`${d}/`)) ||
      RUN_ALL.some((r) => r.test(f)),
  );
  if (inScope.length === 0) return { reason: "no app or test change", files: [] };
  const all = RUN_ALL.find((r) => changed.some((f) => r.test(f)));
  if (all)
    return {
      reason: `run all: ${changed.find((f) => all.test(f))}`,
      files: map.tests.map((t) => t.file),
    };
  if (changed.length > maxFiles)
    return {
      reason: `run all: ${changed.length} files changed`,
      files: map.tests.map((t) => t.file),
    };
  // A resource below a test directory (a fixture, a reference image) is an input of that directory's
  // tests only; any other resource may reach every test.
  const testDirOf = (f) => testDirs.find((d) => f.startsWith(`${d}/`));
  const resources = inScope.filter((f) => !f.endsWith(".swift"));
  const shared = resources.find((f) => !testDirOf(f));
  if (shared) return { reason: `run all: resource ${shared}`, files: map.tests.map((t) => t.file) };
  const dirs = new Set(resources.map(testDirOf));
  const swift = new Set(inScope);
  return {
    reason: "map",
    files: map.tests
      .filter(
        (t) => dirs.has(testDirOf(t.file)) || [...map.reach.get(t.file)].some((f) => swift.has(f)),
      )
      .map((t) => t.file),
  };
};

const shas = git("rev-list", "--first-parent", `--max-count=${commits}`, branch).trim().split("\n");
const rows = [];
for (const sha of shas) {
  const parent = git("rev-parse", `${sha}^1`).trim();
  const changed = git("diff", "--name-only", parent, sha).trim().split("\n").filter(Boolean);
  const map = mapAt(parent);
  const total = map.tests.reduce((a, t) => a + t.count, 0);
  const s = select(map, changed);
  const selected = map.tests
    .filter((t) => s.files.includes(t.file))
    .reduce((a, t) => a + t.count, 0);
  const subject = git("log", "-1", "--format=%s", sha).trim();
  rows.push({
    sha: sha.slice(0, 10),
    subject: subject.slice(0, 80),
    changed: changed.length,
    reason: s.reason,
    selected,
    total,
    files: s.files,
  });
  console.log(
    `${sha.slice(0, 10)} ${String(changed.length).padStart(3)} files  ${String(selected).padStart(4)}/${total} tests  ${s.reason}`,
  );
}

const relevant = rows.filter((r) => r.reason !== "no app or test change");
const byMap = relevant.filter((r) => r.reason === "map");
const share = (r) => (r.total ? r.selected / r.total : 0);
const sorted = relevant.map(share).sort((a, b) => a - b);
console.log("");
console.log(
  `commits: ${rows.length}, touching the app or tests: ${relevant.length}, selected by the map: ${byMap.length}, run all: ${relevant.length - byMap.length}`,
);
console.log(
  `tests run per relevant commit: median ${Math.round((sorted[Math.floor(sorted.length / 2)] ?? 0) * 100)}%, mean ${Math.round((sorted.reduce((a, b) => a + b, 0) / Math.max(1, sorted.length)) * 100)}%`,
);

if (args.failures) {
  const failures = JSON.parse(readFileSync(args.failures, "utf8"));
  let missed = 0;
  for (const f of failures) {
    const window = git("rev-list", "--first-parent", `${f.since}..${f.sha}`)
      .trim()
      .split("\n")
      .map((s) => s.slice(0, 10));
    const map = mapAt(f.sha);
    const file = map.tests.find((t) =>
      new RegExp(String.raw`\bfunc\s+${f.test}\s*\(`).test(map.text.get(t.file)),
    )?.file;
    const checked = window.map((sha) => rows.find((r) => r.sha === sha));
    if (!file || checked.some((r) => !r)) {
      console.log(
        `failure ${f.sha.slice(0, 10)} ${f.test}: ${file ? "window outside the replayed commits" : "test not found"}`,
      );
      continue;
    }
    const caught = checked.filter((r) => r.files.includes(file)).map((r) => r.sha);
    if (caught.length === 0) missed++;
    console.log(
      `failure ${f.sha.slice(0, 10)} ${f.test} (${file}), ${window.length} commits: ${caught.length ? `selected at ${caught.join(" ")}` : "SKIPPED (selection miss)"}`,
    );
  }
  console.log(`failures: ${failures.length}, selection misses: ${missed}`);
}
if (args.out) writeFileSync(args.out, JSON.stringify(rows, null, 1));
