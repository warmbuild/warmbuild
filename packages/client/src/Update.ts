import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { DevPaths } from "./Dev.ts";
import { VERSION } from "./Version.ts";

// Self-update: the newest published release of the Action repository, checked the way install.sh
// checks it (the bundle against the SHA-256 published beside it), installed over
// ~/.warmbuild/bin/warmbuild.mjs. The daemon notices the new bundle and restarts on it between builds.

export const RELEASES = process.env.WARMBUILD_RELEASES_URL ?? "https://github.com/mikitahimpel/warmbuild-action/releases";
export const CHECK_EVERY_MS = 24 * 3600_000;

export const parseVersion = (v: string) => {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(v.trim());
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : undefined;
};
// > 0 when a is newer than b.
export const compareVersions = (a: string, b: string) => {
  const x = parseVersion(a);
  const y = parseVersion(b);
  if (!x || !y) return 0;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
  return 0;
};

type Fetch = typeof fetch;

// The newest release's version: GitHub redirects /releases/latest to /releases/tag/vX.Y.Z.
export const latestVersion = async (fetchImpl: Fetch = fetch, releases = RELEASES): Promise<string> => {
  const r = await fetchImpl(`${releases}/latest`, { redirect: "manual", signal: AbortSignal.timeout(30_000), headers: { "user-agent": "warmbuild-cli" } });
  const location = r.headers.get("location") ?? "";
  const tag = /\/tag\/(v?\d+\.\d+\.\d+)$/.exec(location)?.[1];
  if (!tag) throw new Error(`could not read the latest release (${r.status})`);
  return tag.replace(/^v/, "");
};

const download = async (fetchImpl: Fetch, url: string) => {
  const r = await fetchImpl(url, { signal: AbortSignal.timeout(120_000), headers: { "user-agent": "warmbuild-cli" } });
  if (!r.ok) throw new Error(`could not download ${url} (${r.status})`);
  return Buffer.from(await r.arrayBuffer());
};

export interface UpdateState {
  readonly checkedAt: number;
  readonly latest?: string;
  readonly error?: string;
}
export const updateStatePath = (paths: DevPaths) => join(paths.home, "update.json");
export const readUpdateState = (paths: DevPaths): UpdateState | undefined => {
  try {
    return JSON.parse(readFileSync(updateStatePath(paths), "utf8")) as UpdateState;
  } catch {
    return undefined;
  }
};
const writeState = (paths: DevPaths, state: UpdateState) => {
  mkdirSync(paths.home, { recursive: true });
  writeFileSync(updateStatePath(paths), JSON.stringify(state));
};

export type UpdateResult =
  | { readonly kind: "current"; readonly version: string; readonly latest: string }
  | { readonly kind: "installed"; readonly from: string; readonly to: string; readonly sha256: string };

// Installs the latest release when it is newer than `current`. Throws on a download or checksum
// failure and then changes nothing.
export const update = async (paths: DevPaths, options: { readonly current?: string; readonly fetch?: Fetch; readonly releases?: string; readonly now?: number } = {}): Promise<UpdateResult> => {
  const fetchImpl = options.fetch ?? fetch;
  const releases = options.releases ?? RELEASES;
  const current = options.current ?? VERSION;
  const now = options.now ?? Date.now();
  try {
    const latest = await latestVersion(fetchImpl, releases);
    if (compareVersions(latest, current) <= 0) {
      writeState(paths, { checkedAt: now, latest });
      return { kind: "current", version: current, latest };
    }
    const base = `${releases}/download/v${latest}`;
    const sums = (await download(fetchImpl, `${base}/warmbuild.mjs.sha256`)).toString("utf8");
    const expected = sums.trim().split(/\s+/)[0] ?? "";
    if (!/^[0-9a-f]{64}$/.test(expected)) throw new Error("the published checksum is not a SHA-256");
    const bundle = await download(fetchImpl, `${base}/warmbuild.mjs`);
    const actual = createHash("sha256").update(bundle).digest("hex");
    if (actual !== expected) throw new Error(`checksum mismatch for warmbuild.mjs ${latest} (expected ${expected}, got ${actual}); nothing was installed`);
    // Atomic: the running daemon keeps the file it loaded until it restarts.
    mkdirSync(dirname(paths.bundle), { recursive: true });
    const temp = `${paths.bundle}.${process.pid}.update`;
    writeFileSync(temp, bundle, { mode: 0o644 });
    renameSync(temp, paths.bundle);
    writeState(paths, { checkedAt: now, latest });
    return { kind: "installed", from: current, to: latest, sha256: actual };
  } catch (e) {
    writeState(paths, { checkedAt: now, error: e instanceof Error ? e.message : String(e) });
    throw e;
  }
};

// The daemon's once-a-day check.
export const updateDue = (paths: DevPaths, now = Date.now()) => {
  const state = readUpdateState(paths);
  if (!state || state.checkedAt > now) return true;
  // A failed check (offline, GitHub down) is tried again after an hour.
  return now - state.checkedAt >= (state.error ? 3600_000 : CHECK_EVERY_MS);
};
