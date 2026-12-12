import { NodeServices } from "@effect/platform-node";
import { Effect, type FileSystem } from "effect";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TestResult } from "@warmbuild/api";
import { keyOf, type KeyInputs } from "@warmbuild/testcache/test-key";
import { testTargets } from "@warmbuild/testcache/xctestrun-targets";

const LC_SYMTAB = 0x2;
const LC_UUID = 0x1b;
const LC_CODE_SIGNATURE = 0x1d;
const N_OSO = 0x66;
const N_SECT_EXTERNAL = 0x0f;

export interface MachOParts {
  readonly uuid: number;
  readonly osoTime: number;
  readonly fnAddress: number;
  readonly signature: number;
}

export const machO = (parts: MachOParts) => {
  const header = 32;
  const uuid = 24;
  const symtab = 24;
  const sig = 16;
  const symoff = header + uuid + symtab + sig;
  const sigoff = symoff + 32;
  const b = Buffer.alloc(sigoff + 16);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(3, 16);
  b.writeUInt32LE(uuid + symtab + sig, 20);
  let at = header;
  b.writeUInt32LE(LC_UUID, at);
  b.writeUInt32LE(uuid, at + 4);
  b.fill(parts.uuid, at + 8, at + 24);
  at += uuid;
  b.writeUInt32LE(LC_SYMTAB, at);
  b.writeUInt32LE(symtab, at + 4);
  b.writeUInt32LE(symoff, at + 8);
  b.writeUInt32LE(2, at + 12);
  at += symtab;
  b.writeUInt32LE(LC_CODE_SIGNATURE, at);
  b.writeUInt32LE(sig, at + 4);
  b.writeUInt32LE(sigoff, at + 8);
  b.writeUInt32LE(16, at + 12);
  b.writeUInt8(N_OSO, symoff + 4);
  b.writeBigUInt64LE(BigInt(parts.osoTime), symoff + 8);
  b.writeUInt8(N_SECT_EXTERNAL, symoff + 16 + 4);
  b.writeBigUInt64LE(BigInt(parts.fnAddress), symoff + 16 + 8);
  b.fill(parts.signature, sigoff, sigoff + 16);
  return b;
};

export const fat = (slice: Buffer) => {
  const head = Buffer.alloc(8 + 20);
  head.writeUInt32BE(0xcafebabe, 0);
  head.writeUInt32BE(1, 4);
  head.writeUInt32BE(28, 8 + 8);
  head.writeUInt32BE(slice.length, 8 + 12);
  return Buffer.concat([head, slice]);
};

export const onDisk = <A, E>(effect: Effect.Effect<A, E, FileSystem.FileSystem>) =>
  Effect.runPromise(effect.pipe(Effect.provide(NodeServices.layer)));

const xctestrunOf = (root: string) => ({
  __xctestrun_metadata__: { FormatVersion: 2 },
  TestConfigurations: [
    {
      Name: "Test Scheme Action",
      TestTargets: [
        {
          BlueprintName: "AppTests",
          TestBundlePath: "__TESTHOST__/PlugIns/AppTests.xctest",
          TestHostPath: "__TESTROOT__/Debug-iphonesimulator/App.app",
          DependentProductPaths: [
            "__TESTROOT__/Debug-iphonesimulator/App.app",
            "__TESTROOT__/Debug-iphonesimulator/App.app/PlugIns/AppTests.xctest",
          ],
          IsUITestBundle: false,
          TestingEnvironmentVariables: {
            __XCODE_BUILT_PRODUCTS_DIR_PATHS: "__TESTROOT__/Debug-iphonesimulator",
            LOG: `${root}/x`,
            DYLD_INSERT_LIBRARIES:
              "/var/run/com.apple.security.cryptexd/mnt/com.apple.iPhoneOS.SimulatorRuntime-v24.2.8117.0.lOV3OJ/Library/libMainThreadChecker.dylib",
          },
        },
        {
          BlueprintName: "AppUITests",
          TestBundlePath: "__TESTHOST__/PlugIns/AppUITests.xctest",
          TestHostPath: "__TESTROOT__/Debug-iphonesimulator/AppUITests-Runner.app",
          UITargetAppPath: "__TESTROOT__/Debug-iphonesimulator/App.app",
          DependentProductPaths: [
            "__TESTROOT__/Debug-iphonesimulator/App.app",
            "__TESTROOT__/Debug-iphonesimulator/AppUITests-Runner.app",
            "__TESTROOT__/Debug-iphonesimulator/AppUITests-Runner.app/PlugIns/AppUITests.xctest",
          ],
          IsUITestBundle: true,
        },
      ],
    },
  ],
});

export const products = () => {
  const dd = mkdtempSync(join(tmpdir(), "wb-dd-"));
  const root = join(dd, "Build", "Products");
  const sim = join(root, "Debug-iphonesimulator");
  const file = (path: string, text: string) => {
    mkdirSync(dirname(join(sim, path)), { recursive: true });
    writeFileSync(join(sim, path), text);
  };
  file("App.app/App", "app v1");
  file("App.app/PlugIns/AppTests.xctest/AppTests", "unit tests v1");
  file("AppUITests-Runner.app/AppUITests-Runner", "runner");
  file("AppUITests-Runner.app/PlugIns/AppUITests.xctest/AppUITests", "ui tests v1");
  const xctestrun = xctestrunOf(root);
  return {
    dd,
    root,
    file,
    xctestrun,
    xctestrunFile: join(root, "App_iphonesimulator27.2-arm64.xctestrun"),
  };
};

export type Products = ReturnType<typeof products>;

export const inputs: KeyInputs = {
  xcode: "Xcode 27.2 Build version 27B52",
  destination: {
    description: "iOS 27.2 (24A1), iPhone 17",
    key: "simulator:iOS-27-2:24A1:iPhone-17",
  },
  env: {},
  extra: "",
};

const keyedTargets = (p: Products, i: KeyInputs = inputs) =>
  onDisk(
    Effect.forEach(testTargets(p.xctestrun, p.xctestrunFile, p.dd), (t) => keyOf(t, i, p.root)),
  );

export const keys = async (p: Products, i: KeyInputs = inputs) =>
  Object.fromEntries((await keyedTargets(p, i)).map((t) => [t.name, t.key]));

export const keyedFixture = async () => {
  const p = products();
  return { p, targets: await keyedTargets(p) };
};

export const found = (key: string, target: string): TestResult => ({
  key,
  target,
  runId: "77",
  runAttempt: 1,
  sha: "abcdef1234",
  ref: "refs/heads/main",
  at: 1,
  tests: 40,
  durationMs: 600_000,
});
