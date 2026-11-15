import { spawnSync } from "node:child_process";
import { appendFileSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { Console, Effect, Layer, Option } from "effect";
import { Command, Flag } from "effect/cli";
import { CredentialSource, httpTransport, Transport } from "../Transport.ts";
import { findXctestrun, forcedOff, keyOf, markdown, plan, testRunnerEnv, testTargets, type Destination, type KeyedTarget } from "./Plan.ts";

// The selected Xcode's version.plist, read synchronously until this command moves to Effect
// (xcode-version.ts has the Effect version).
const xcodeFromPlistSync = (env: NodeJS.ProcessEnv): string | undefined => {
  const developer =
    env.DEVELOPER_DIR ||
    spawnSync("xcode-select", ["-p"], { encoding: "utf8", timeout: 10_000 }).stdout?.trim();
  if (!developer) return undefined;
  const plist = `${developer}/../version.plist`;
  const read = (key: string) =>
    spawnSync("plutil", ["-extract", key, "raw", "-o", "-", plist], {
      encoding: "utf8",
      timeout: 10_000,
    }).stdout?.trim();
  const version = read("CFBundleShortVersionString");
  const build = read("ProductBuildVersion");
  return version && build ? `Xcode ${version} Build version ${build}` : undefined;
};

const DEFAULT_URL = "https://cache.warmbuild.dev";

const run = (cmd: string, args: ReadonlyArray<string>) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout: 60_000, maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : undefined;
};

const plist = (file: string): Record<string, unknown> => {
  const out = run("plutil", ["-convert", "json", "-o", "-", file]);
  if (!out) throw new Error(`plutil could not read ${file}`);
  return JSON.parse(out) as Record<string, unknown>;
};

const parseDestination = (d: string) =>
  Object.fromEntries(
    d
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean)
      .map((p) => [p.slice(0, p.indexOf("=")).trim(), p.slice(p.indexOf("=") + 1).trim()]),
  ) as Record<string, string>;

interface SimDevice {
  readonly udid: string;
  readonly name: string;
  readonly deviceTypeIdentifier?: string;
}

// The Simulator runtime's build and the device type, or the Mac's OS build and architecture.
export const resolveDestination = (destination: string): Destination => {
  const d = parseDestination(destination);
  if (/macos/i.test(d.platform ?? "") && !/catalyst/i.test(d.variant ?? "")) {
    const build = run("sw_vers", ["-buildVersion"])?.trim() ?? "?";
    const arch = d.arch ?? run("uname", ["-m"])?.trim() ?? "?";
    return { description: `macOS ${build} ${arch}`, key: `macos:${build}:${arch}` };
  }
  const devices = JSON.parse(run("xcrun", ["simctl", "list", "-j", "devices"]) ?? "{}") as { devices?: Record<string, ReadonlyArray<SimDevice>> };
  const runtimes = JSON.parse(run("xcrun", ["simctl", "list", "-j", "runtimes"]) ?? "{}") as {
    runtimes?: ReadonlyArray<{ identifier: string; buildversion?: string; version?: string; name?: string; platform?: string }>;
  };
  const entries = Object.entries(devices.devices ?? {}).flatMap(([runtime, list]) => list.map((dev) => ({ runtime, dev })));
  const runtimeOf = (id: string) => (runtimes.runtimes ?? []).find((r) => r.identifier === id);
  let match = d.id ? entries.find((e) => e.dev.udid === d.id) : undefined;
  if (!match && d.name) {
    const named = entries.filter((e) => e.dev.name === d.name && (!d.OS || d.OS === "latest" || runtimeOf(e.runtime)?.version === d.OS));
    match = named.sort((a, b) => (runtimeOf(b.runtime)?.version ?? "").localeCompare(runtimeOf(a.runtime)?.version ?? "", undefined, { numeric: true }))[0];
  }
  if (!match) return { description: destination, key: `as-given:${destination}` };
  const r = runtimeOf(match.runtime);
  const build = r?.buildversion ?? match.runtime;
  return {
    description: `${r?.name ?? match.runtime} (${build}), ${match.dev.name}`,
    key: `simulator:${match.runtime}:${build}:${match.dev.deviceTypeIdentifier ?? match.dev.name}`,
  };
};

const newest = (files: ReadonlyArray<string>) => [...files].sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0];

const keyedTargets = (o: {
  readonly derivedData: Option.Option<string>;
  readonly xctestrun: Option.Option<string>;
  readonly destination: string;
  readonly extra: string;
  readonly workspace: string;
}) => {
  const derivedData = Option.getOrUndefined(o.derivedData);
  const file =
    Option.getOrUndefined(o.xctestrun) ??
    (derivedData
      ? newest(
          findXctestrun(derivedData, (dir) => {
            try {
              return readdirSync(dir);
            } catch {
              return [];
            }
          }),
        )
      : undefined);
  if (!file) throw new Error(derivedData ? `no .xctestrun in ${derivedData}/Build/Products: run xcodebuild build-for-testing first` : "pass --derived-data or --xctestrun");
  const targets = testTargets(plist(file), file, derivedData);
  const inputs = {
    xcode: xcodeFromPlistSync(process.env) ?? run("xcodebuild", ["-version"])?.trim().split("\n").join(" ") ?? "",
    destination: resolveDestination(o.destination),
    env: testRunnerEnv(process.env),
    extra: o.extra,
    workspace: o.workspace,
  };
  const root = derivedData ? `${derivedData}/Build/Products` : file.slice(0, file.lastIndexOf("/"));
  const memo = new Map<string, string>();
  return { file, inputs, targets: targets.map((t) => keyOf(t, inputs, root, memo)) };
};

const common = {
  derivedData: Flag.String("derived-data").pipe(Flag.withDescription("The -derivedDataPath of build-for-testing"), Flag.optional),
  xctestrun: Flag.String("xctestrun").pipe(Flag.withDescription("The .xctestrun file (default: the newest in the derived data)"), Flag.optional),
  destination: Flag.String("destination").pipe(Flag.withDescription("The -destination the tests run on, e.g. id=<udid>"), Flag.withDefault("")),
  workspace: Flag.String("workspace").pipe(
    Flag.withDescription("The checkout (default $GITHUB_WORKSPACE or the current directory)"),
    Flag.withDefault(process.env.GITHUB_WORKSPACE || process.cwd()),
  ),
  extra: Flag.String("extra-key").pipe(Flag.withDescription("Anything else that changes the results, made part of every key"), Flag.withDefault("")),
};

const keysCommand = Command.make("keys", { ...common, json: Flag.Boolean("json").pipe(Flag.withDefault(false)) }, (o) =>
  Effect.sync(() => {
    const { file, inputs, targets } = keyedTargets(o);
    const view = { xctestrun: file, inputs, targets: targets.map((t: KeyedTarget) => ({ target: t.name, configuration: t.configuration, key: t.key, products: t.productHashes })) };
    if (o.json) console.log(JSON.stringify(view, null, 2));
    else for (const t of view.targets) console.log(`${t.key}  ${t.target}${t.configuration ? ` (${t.configuration})` : ""}`);
  }),
).pipe(Command.withDescription("Print each test target's test-result cache key, and the hash of every product it holds"));

const append = (file: string | undefined, text: string) => {
  if (file) appendFileSync(file, text);
};

const readEvent = () => {
  try {
    return process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : null;
  } catch {
    return null;
  }
};

const planCommand = Command.make(
  "plan",
  {
    ...common,
    args: Flag.String("args").pipe(Flag.withDescription("The -only-testing / -skip-testing arguments the tests would run with"), Flag.withDefault("")),
    off: Flag.Boolean("off").pipe(Flag.withDescription("Run every target (results are still recorded)"), Flag.withDefault(false)),
    url: Flag.String("url").pipe(Flag.withDescription("Cache API URL"), Flag.optional),
    out: Flag.String("out").pipe(Flag.withDescription("Write the plan as JSON here, for the post step"), Flag.optional),
    summary: Flag.String("summary").pipe(Flag.withDescription("Append a Markdown summary to this file"), Flag.optional),
  },
  (o) =>
    Effect.gen(function* () {
      const { targets } = keyedTargets(o);
      const off = o.off ? "cache-tests is false" : forcedOff(readEvent());
      const url = Option.getOrUndefined(o.url) || process.env.WARMBUILD_URL || DEFAULT_URL;
      const found = off
        ? []
        : yield* Effect.gen(function* () {
            return yield* (yield* Transport).testResults(targets.map((t) => t.key));
          }).pipe(
            Effect.provide(httpTransport(url).pipe(Layer.provide(CredentialSource.fromEnv))),
            Effect.timeout("30 seconds"),
            Effect.catch((e) =>
              Effect.sync(() => void process.stderr.write(`warmbuild: no earlier test results (${"message" in e ? e.message : String(e)}); every target runs\n`)).pipe(Effect.as([])),
            ),
          );
      const p = plan(targets, o.args, found, off);
      if (Option.isSome(o.out)) writeFileSync(o.out.value, JSON.stringify(p));
      append(Option.getOrUndefined(o.summary), markdown(p, process.env.GITHUB_REPOSITORY ?? ""));
      for (const t of p.targets) {
        const from = t.reused;
        yield* Effect.sync(() =>
          process.stderr.write(
            `warmbuild: ${t.target}${t.configuration ? ` (${t.configuration})` : ""}: ${from ? `reused from run ${from.runId} (commit ${from.sha.slice(0, 7)})` : t.scope === "partial" ? "runs some tests" : "runs"}\n`,
          ),
        );
      }
      yield* Console.log(JSON.stringify({ tests: p.tests, args: p.args }));
    }),
).pipe(Command.withDescription("Between build-for-testing and test-without-building: leave out the test targets that passed before with the same products"));

export const testCacheCommand = Command.make("test-cache").pipe(
  Command.withDescription("The test-result cache: skip test targets whose products passed before"),
  Command.withSubcommands([planCommand, keysCommand]),
);
