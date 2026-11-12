import { type Crash, crashSignature, MAX_CRASHES } from "@warmbuild/api/Crashes";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { crashText, exceptionOf, type Ips, parseIps, reasonOf, scrub, threadLabel, topFrames } from "./Ips.ts";
import { type Run, symbolicate } from "./Symbolicate.ts";

// The crashes of a job's tests: crash reports (.ips) attached to failed tests in the result bundles,
// and those macOS wrote to ~/Library/Logs/DiagnosticReports since the job started (Simulator apps,
// test hosts and runners). A job with no failed test that crashed and no new report does nothing
// more than list one directory.

interface TestNode {
  readonly nodeType?: string;
  readonly name?: string;
  readonly nodeIdentifier?: string;
  readonly result?: string;
  readonly children?: ReadonlyArray<TestNode>;
}

export interface BundleTests {
  readonly path: string;
  readonly tests?: { readonly testNodes?: ReadonlyArray<TestNode> } | undefined;
}

export interface CrashOptions {
  readonly since: number;
  readonly bundles: ReadonlyArray<BundleTests>;
  // Build/Products directories of the job's DerivedData.
  readonly products: ReadonlyArray<string>;
  readonly tmp: string;
  readonly xcrun: Run;
  readonly diagnosticReports?: ReadonlyArray<string>;
  readonly now?: () => number;
}

export interface CrashResult {
  readonly crashes: Array<Crash>;
  readonly problems: Array<string>;
}

const CRASH_MESSAGE = /crash|unexpected exit|lost connection to the test/i;

// A failed test that crashed: its id as -only-testing takes it (target/class/method), the id
// xcresulttool takes (class/method()), and its failure messages.
interface CrashedTest {
  readonly id: string;
  readonly nodeIdentifier: string;
  readonly messages: ReadonlyArray<string>;
}

export const crashedTests = (nodes: ReadonlyArray<TestNode>): Array<CrashedTest> => {
  const out: Array<CrashedTest> = [];
  const walk = (ns: ReadonlyArray<TestNode>, bundle: string) => {
    for (const n of ns) {
      if (n.nodeType === "Unit test bundle" || n.nodeType === "UI test bundle") walk(n.children ?? [], n.name ?? "");
      else if (n.nodeType === "Test Case") {
        const messages: Array<string> = [];
        const collect = (cs: ReadonlyArray<TestNode>) => {
          for (const c of cs) {
            if (c.nodeType === "Failure Message" && c.name) messages.push(c.name);
            collect(c.children ?? []);
          }
        };
        collect(n.children ?? []);
        if (n.result !== "Passed" && messages.some((m) => CRASH_MESSAGE.test(m))) {
          const nodeIdentifier = n.nodeIdentifier ?? n.name ?? "";
          out.push({ id: `${bundle ? `${bundle}/` : ""}${nodeIdentifier.replace(/\(\)$/, "")}`.slice(0, 300), nodeIdentifier, messages });
        }
      } else walk(n.children ?? [], bundle);
    }
  };
  walk(nodes, "");
  return out;
};

const mtime = (p: string) => {
  try {
    return statSync(p).mtimeMs;
  } catch {
    return 0;
  }
};

const readIps = (path: string): Ips | null => {
  try {
    return parseIps(readFileSync(path, "utf8"));
  } catch {
    return null;
  }
};

// A process the job ran: an app in a Simulator, a build product, a test runner.
const fromJob = (ips: Ips) => {
  const path = ips.body.procPath ?? "";
  const name = ips.body.procName ?? "";
  return /\/CoreSimulator\/Devices\//.test(path) || /\/Build\/Products\//.test(path) || /\/DerivedData\//.test(path) || /^xctest/.test(name);
};

// What `xcresulttool export attachments` wrote: per test, its files.
interface Attachment {
  readonly exportedFileName?: string;
  readonly suggestedHumanReadableName?: string;
}
interface Manifest {
  readonly testIdentifier?: string;
  readonly attachments?: ReadonlyArray<Attachment>;
}

const exportedReports = (dir: string): Array<{ testIdentifier: string | undefined; file: string }> => {
  let manifest: ReadonlyArray<Manifest> = [];
  try {
    manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as ReadonlyArray<Manifest>;
  } catch {
    // Without a manifest, any crash report in the directory, tied to no test.
    try {
      return readdirSync(dir)
        .filter((f) => f.endsWith(".ips"))
        .map((f) => ({ testIdentifier: undefined, file: join(dir, f) }));
    } catch {
      return [];
    }
  }
  return (Array.isArray(manifest) ? manifest : []).flatMap((m: Manifest) =>
    (m.attachments ?? [])
      .filter((a: Attachment) => a.exportedFileName && /\.ips$/i.test(a.suggestedHumanReadableName ?? a.exportedFileName))
      .map((a: Attachment) => ({ testIdentifier: m.testIdentifier, file: join(dir, a.exportedFileName!) })),
  );
};

// "2026-11-12 17:50:15.0071 +0000", the reports' time format.
export const reportTime = (ips: Ips) => {
  const m = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(\.\d+)? ([+-]\d\d)(\d\d)$/.exec(ips.body.captureTime ?? ips.header.timestamp ?? "");
  return m ? Date.parse(`${m[1]}T${m[2]}${(m[3] ?? "").slice(0, 4)}${m[4]}:${m[5]}`) : 0;
};

export const collectCrashes = (o: CrashOptions): CrashResult => {
  try {
    return collectIn(o);
  } finally {
    // Exported attachments (screen recordings too) and linked dSYMs.
    rmSync(o.tmp, { recursive: true, force: true });
  }
};

const collectIn = (o: CrashOptions): CrashResult => {
  const problems: Array<string> = [];
  const crashed = o.bundles.flatMap((b) => crashedTests(b.tests?.testNodes ?? []).map((t) => ({ ...t, bundle: b.path })));
  const dirs = o.diagnosticReports ?? [join(homedir(), "Library/Logs/DiagnosticReports")];
  const recent = dirs.flatMap((d) => {
    try {
      return readdirSync(d)
        .filter((f) => f.endsWith(".ips"))
        .map((f) => join(d, f))
        .filter((f) => mtime(f) >= o.since);
    } catch {
      return [];
    }
  });
  // Green runs end here.
  if (crashed.length === 0 && recent.length === 0) return { crashes: [], problems };

  // By incident id: the result bundle's copy (tied to a test) wins over the same report on disk.
  const found = new Map<string, { ips: Ips; test: string | null; source: Crash["source"] }>();
  const keyOf = (ips: Ips, fallback: string) => ips.header.incident_id ?? fallback;

  if (crashed.length > 0) mkdirSync(o.tmp, { recursive: true });
  let exported = 0;
  for (const t of crashed.slice(0, MAX_CRASHES)) {
    const out = join(o.tmp, `attachments-${exported++}`);
    mkdirSync(out, { recursive: true });
    const exportArgs = ["xcresulttool", "export", "attachments", "--path", t.bundle, "--output-path", out];
    // Only this test's attachments; an xcresulttool without --test-id exports the failures'.
    const ok = o.xcrun([...exportArgs, "--test-id", t.nodeIdentifier]) ?? o.xcrun([...exportArgs, "--only-failures"]);
    if (ok === undefined) {
      problems.push(`crash reports of ${t.id}: xcresulttool could not export them`);
      continue;
    }
    for (const r of exportedReports(out)) {
      const ips = readIps(r.file);
      if (ips) found.set(keyOf(ips, r.file), { ips, test: t.id, source: "result bundle" });
    }
  }
  for (const file of recent) {
    const ips = readIps(file);
    if (!ips || !fromJob(ips) || found.has(keyOf(ips, file))) continue;
    // The failed test whose message names the process, or the only one that crashed.
    const names = [ips.body.bundleInfo?.CFBundleIdentifier, ips.body.procName, ips.header.bundleID].filter((n): n is string => !!n);
    const test = crashed.find((t) => t.messages.some((m) => names.some((n) => m.includes(n)))) ?? (crashed.length === 1 ? crashed[0] : undefined);
    found.set(keyOf(ips, file), { ips, test: test?.id ?? null, source: "DiagnosticReports" });
  }
  if (found.size === 0) return { crashes: [], problems };

  const all = [...found.values()].sort((a, b) => reportTime(a.ips) - reportTime(b.ips)).slice(0, MAX_CRASHES);
  const symbols = symbolicate(
    all.map((c) => c.ips),
    { products: o.products, tmp: o.tmp, xcrun: o.xcrun, ...(o.now ? { now: o.now } : {}) },
  );
  const crashes = all.map((c, i): Crash => {
    const b = c.ips.body;
    const { lookup, status, note } = symbols.reports[i]!;
    const frames = topFrames(b, lookup);
    const exception = exceptionOf(b);
    return {
      process: scrub(b.procName ?? c.ips.header.name ?? "?", 300),
      bundleId: scrub(b.bundleInfo?.CFBundleIdentifier ?? c.ips.header.bundleID ?? "", 300),
      version: scrub(`${b.bundleInfo?.CFBundleShortVersionString ?? ""}${b.bundleInfo?.CFBundleVersion ? ` (${b.bundleInfo.CFBundleVersion})` : ""}`, 300),
      at: reportTime(c.ips),
      exception: scrub(exception, 300),
      reason: reasonOf(b),
      thread: threadLabel(b),
      frames,
      test: c.test,
      signature: crashSignature(exception, frames),
      source: c.source,
      symbolication: { status, ms: symbols.ms, dsymutil: symbols.dsymutil, note: note.slice(0, 300) },
      text: crashText(c.ips, lookup, c.test),
    };
  });
  return { crashes, problems };
};
