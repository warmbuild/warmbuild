import { describe, expect, it } from "@effect/vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { normalized } from "@warmbuild/testcache/products/mach-o-normalization";
import { contentOf, treeHash } from "@warmbuild/testcache/products/products";
import { fat, machO, onDisk } from "./fixtures.ts";

const metalLibrary = (workspace: string, mount: string, noise: string) =>
  Buffer.from(
    `MTLB\0\0NAME\0splats\0HASH \0${noise.repeat(32).slice(0, 32)}\0${workspace}/App/Splats.metal\0` +
      `/private/var/run/com.apple.security.cryptexd/mnt/com.apple.MobileAsset.MetalToolchain-v27.2.47.0.${mount}/Metal.xctoolchain/usr/metal\0` +
      `BZh91AY&SY${noise.repeat(40)}ENDT`,
    "latin1",
  );

describe("product hashes", () => {
  it("ignore the UUID, the debug map's object times and the signature, nothing else", () => {
    const a = machO({ uuid: 1, osoTime: 1_700_000_000, fnAddress: 0x1000, signature: 7 });
    const b = machO({ uuid: 2, osoTime: 1_700_000_999, fnAddress: 0x1000, signature: 9 });
    const c = machO({ uuid: 1, osoTime: 1_700_000_000, fnAddress: 0x2000, signature: 7 });
    expect(normalized(a).equals(normalized(b))).toBe(true);
    expect(normalized(a).equals(normalized(c))).toBe(false);
    expect(normalized(fat(a)).equals(normalized(fat(b)))).toBe(true);
    expect(normalized(fat(a)).equals(normalized(fat(c)))).toBe(false);
    expect(a.readUInt8(32 + 8)).toBe(1);
    const text = Buffer.from("not a binary");
    expect(normalized(text)).toBe(text);
  });

  it("hash a tree by paths, executable bits and contents, leaving out the skipped directories", async () => {
    const root = mkdtempSync(join(tmpdir(), "wb-tree-"));
    const app = join(root, "App.app");
    mkdirSync(join(app, "PlugIns", "AppTests.xctest"), { recursive: true });
    mkdirSync(join(app, "PlugIns", "OtherTests.xctest"), { recursive: true });
    writeFileSync(join(app, "App"), machO({ uuid: 1, osoTime: 1, fnAddress: 1, signature: 1 }), {
      mode: 0o755,
    });
    writeFileSync(join(app, "PlugIns", "AppTests.xctest", "AppTests"), "own");
    writeFileSync(join(app, "PlugIns", "OtherTests.xctest", "OtherTests"), "other v1");
    const skip = (r: string) => r === "PlugIns/OtherTests.xctest";
    const first = (await onDisk(treeHash(app, { skip }))).hash;
    writeFileSync(join(app, "PlugIns", "OtherTests.xctest", "OtherTests"), "other v2");
    writeFileSync(join(app, "App"), machO({ uuid: 5, osoTime: 99, fnAddress: 1, signature: 3 }), {
      mode: 0o755,
    });
    expect((await onDisk(treeHash(app, { skip }))).hash).toBe(first);
    writeFileSync(join(app, "PlugIns", "AppTests.xctest", "AppTests"), "own v2");
    expect((await onDisk(treeHash(app, { skip }))).hash).not.toBe(first);
    expect((await onDisk(treeHash(app, { skip }))).files.map(([p]) => p)).toEqual([
      "App",
      "PlugIns/AppTests.xctest/AppTests",
    ]);
  });
});

describe("tool outputs that differ between clean builds", () => {
  it("App Intents metadata: the same sets in another order hash the same", async () => {
    const a = Buffer.from(
      JSON.stringify({ actions: { Set: { types: [{ primitive: 1 }, { array: 2 }] } } }),
    );
    const b = Buffer.from(
      JSON.stringify({ actions: { Set: { types: [{ array: 2 }, { primitive: 1 }] } } }),
    );
    const c = Buffer.from(
      JSON.stringify({ actions: { Set: { types: [{ array: 3 }, { primitive: 1 }] } } }),
    );
    const path = "App.app/Metadata.appintents/extract.actionsdata";
    const content = (data: Buffer) => onDisk(contentOf(path, data));
    expect((await content(a)).equals(await content(b))).toBe(true);
    expect((await content(a)).equals(await content(c))).toBe(false);
  });

  it("a Metal library with debug info: keyed by its strings and sources, not the toolchain's mount", async () => {
    const ws = mkdtempSync(join(tmpdir(), "wb-ws-"));
    mkdirSync(join(ws, "App"), { recursive: true });
    writeFileSync(join(ws, "App", "Splats.metal"), "kernel void splats() {}");
    const metal = (data: Buffer) => onDisk(contentOf("App.app/default.metallib", data, ws));
    const a = await metal(metalLibrary(ws, "OrqnTH", "x"));
    expect(a.equals(await metal(metalLibrary(ws, "3XudXv", "y")))).toBe(true);
    writeFileSync(join(ws, "App", "Splats.metal"), "kernel void splats() { /* v2 */ }");
    expect(a.equals(await metal(metalLibrary(ws, "OrqnTH", "x")))).toBe(false);
    const release = Buffer.from("MTLB\0\0NAME\0splats\0bitcode", "latin1");
    expect((await metal(release)).equals(release)).toBe(true);
  });
});
