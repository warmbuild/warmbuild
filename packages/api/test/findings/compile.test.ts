import { describe, expect, it } from "@effect/vitest";
import type { AssetCatalog } from "../../src/ci-report/ci-report.ts";
import { assets } from "../../src/findings/compile.ts";
import { build, report } from "./reports.ts";

const assetTime = (soleMs: number) => ({
  assets: { tasks: 2, taskMs: soleMs * 3, wallMs: soleMs, soleMs, shareMs: soleMs },
});

const catalog = (path: string, vectorPreserved: number, bytes: number): AssetCatalog => ({
  path,
  images: 100,
  svg: vectorPreserved,
  pdf: 0,
  vectorPreserved,
  bytes,
});

describe("assets", () => {
  it("estimates the saving from vector images by their share of the catalogs", () => {
    const withVectors = report({
      builds: [build({ categories: assetTime(60_000) })],
      catalogs: [catalog("App/Assets.xcassets", 40, 4e6), catalog("Kit/Icons.xcassets", 10, 1e6)],
      cars: [{ product: "App.app", bytes: 12e6 }],
    });
    expect(assets([withVectors])).toMatchInlineSnapshot(`
      [
        {
          "detail": "Asset catalog tasks take 3.0 min of task time per build; for 60 s nothing else runs. 50 of 200 images are SVG or PDF with Preserve Vector Data, which actool renders at every size and scale. The largest Assets.car is 12.0 MB.",
          "fix": "Turn off Preserve Vector Data where the image is only shown at one size, or ship those images as PNG (or text, e.g. emoji flags). The saving assumes asset time scales with the share of vector images.",
          "items": [
            {
              "name": "App/Assets.xcassets",
              "value": "100 images, 40 vector-preserved, 4.0 MB",
            },
            {
              "name": "Kit/Icons.xcassets",
              "value": "100 images, 10 vector-preserved, 1.0 MB",
            },
          ],
          "kind": "assets",
          "saveMs": 15000,
          "title": "50 vector images with Preserve Vector Data slow the asset catalogs",
        },
      ]
    `);
  });

  it("flags a large Assets.car without vector images", () => {
    const large = report({
      builds: [build({ categories: assetTime(1_000) })],
      catalogs: [catalog("App/Assets.xcassets", 0, 4e6)],
      cars: [{ product: "App.app", bytes: 25e6 }],
    });
    expect(assets([large])).toMatchInlineSnapshot(`
      [
        {
          "detail": "Asset catalog tasks take 3.0 s of task time per build; for 1.0 s nothing else runs. The largest Assets.car is 25.0 MB.",
          "fix": "Move rarely changing images into a separate catalog or a resource bundle so they are not recompiled with every change.",
          "items": [
            {
              "name": "App/Assets.xcassets",
              "value": "100 images, 0 vector-preserved, 4.0 MB",
            },
          ],
          "kind": "assets",
          "saveMs": null,
          "title": "Asset catalogs hold up the build",
        },
      ]
    `);
  });

  it("says nothing when the catalogs are small and quick", () => {
    const quick = report({
      builds: [build({ categories: assetTime(1_000) })],
      catalogs: [catalog("App/Assets.xcassets", 0, 1e6)],
      cars: [{ product: "App.app", bytes: 2e6 }],
    });
    const fewVectors = report({
      builds: [build({ categories: assetTime(1_000) })],
      catalogs: [catalog("App/Assets.xcassets", 1, 1e6)],
    });
    expect(assets([quick])).toEqual([]);
    expect(assets([fewVectors])).toEqual([]);
  });
});
