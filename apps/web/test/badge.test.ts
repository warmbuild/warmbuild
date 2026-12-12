// The README badge: its SVG, and GET /badge/<owner>/<repo>.svg for public, private and unknown
// repositories.
import { Effect, Layer } from "effect";
import { describe, expect, it } from "vitest";
import { makeApp } from "../src/app.ts";
import { badgeSvg, escapeXml, textWidth } from "../src/badge-svg.ts";
import {
  badgeFor,
  type PoolUsage,
  repositoryOfBadgePath,
  RepositoryUsage,
} from "../src/repository-badge.ts";
import { BASE, testEnv } from "./helpers.ts";

const publicBuilds: PoolUsage = { pool: "open-source", builds: 12, hits: 940, misses: 60 };
const privateBuilds: PoolUsage = { pool: "standard", builds: 30, hits: 900, misses: 100 };

// A usage source that returns every pool it has, private ones included, so the route has to
// leave them out itself. Counts its reads, to see the Worker's cache at work.
const fakeUsage = (byRepository: Record<string, ReadonlyArray<PoolUsage> | undefined>) => {
  const reads: Array<string> = [];
  const layer = Layer.succeed(RepositoryUsage, {
    byPool: (repository) =>
      Effect.sync(() => {
        reads.push(repository);
        return repository in byRepository ? byRepository[repository] : [];
      }),
  });
  return { layer, reads };
};

const usage = fakeUsage({
  "acme/open-app": [publicBuilds],
  "acme/secret-app": [privateBuilds],
  "acme/cached-twice": [publicBuilds],
  "acme/analytics-down": undefined,
});
const app = makeApp(testEnv, { repositoryUsage: usage.layer });

const badge = (path: string) => app.fetch(new Request(`${BASE}${path}`));

const widthOf = (svg: string) => Number(/^<svg[^>]* width="(\d+)"/.exec(svg)?.[1]);

describe("the badge SVG", () => {
  it("escapes its text", () => {
    const svg = badgeSvg({ label: "a<b", message: `"x" & 'y'`, color: "#4c1" });
    expect(svg).not.toContain("a<b");
    expect(svg).toContain("a&lt;b");
    expect(svg).toContain("&quot;x&quot; &amp; &#39;y&#39;");
    expect(escapeXml("<&>")).toBe("&lt;&amp;&gt;");
  });

  it("grows with its text and fits each text into its own box", () => {
    const short = badgeSvg({ label: "warmbuild", message: "9% cached", color: "#4c1" });
    const long = badgeSvg({ label: "warmbuild", message: "no builds yet", color: "#9f9f9f" });
    expect(widthOf(long) - widthOf(short)).toBe(
      textWidth("no builds yet") - textWidth("9% cached"),
    );
    expect(long).toContain(`textLength="${textWidth("no builds yet")}"`);
    expect(textWidth("é✓")).toBe(textWidth("ab"));
  });

  it("says what it shows to screen readers", () => {
    const svg = badgeSvg({ label: "warmbuild", message: "94% cached", color: "#4c1" });
    expect(svg).toContain('aria-label="warmbuild: 94% cached"');
    expect(svg).toContain("<title>warmbuild: 94% cached</title>");
  });
});

describe("the badge's numbers", () => {
  it("shows the share of compile tasks served from the cache, rounded down", () => {
    expect(badgeFor([publicBuilds]).message).toBe("94% cached");
    expect(badgeFor([{ ...publicBuilds, hits: 999, misses: 1 }]).message).toBe("99% cached");
  });

  it("counts open-source builds only", () => {
    expect(badgeFor([privateBuilds]).message).toBe("no builds yet");
    expect(badgeFor([publicBuilds, privateBuilds]).message).toBe("94% cached");
  });

  it("says there are no builds when no compile task asked the cache", () => {
    expect(badgeFor([]).message).toBe("no builds yet");
    expect(badgeFor([{ ...publicBuilds, hits: 0, misses: 0 }]).message).toBe("no builds yet");
  });

  it("reads only names GitHub allows, in lower case", () => {
    expect(repositoryOfBadgePath("/badge/Warmbuild/Bench.svg")).toBe("warmbuild/bench");
    expect(repositoryOfBadgePath("/badge/a-b/c.d_e-f.svg")).toBe("a-b/c.d_e-f");
    expect(repositoryOfBadgePath("/badge/acme/app.svg.svg")).toBe("acme/app.svg");
    expect(repositoryOfBadgePath("/badge/acme/x'%20OR%201=1.svg")).toBeUndefined();
    expect(repositoryOfBadgePath("/badge/acme/x'or'1.svg")).toBeUndefined();
    expect(repositoryOfBadgePath("/badge/-acme/app.svg")).toBeUndefined();
    expect(repositoryOfBadgePath("/badge/acme/...svg")).toBeUndefined();
    expect(repositoryOfBadgePath("/badge/acme/app")).toBeUndefined();
    expect(repositoryOfBadgePath("/badge/acme/app/x.svg")).toBeUndefined();
    expect(repositoryOfBadgePath(`/badge/${"a".repeat(40)}/app.svg`)).toBeUndefined();
  });
});

describe("GET /badge/<owner>/<repo>.svg", () => {
  it("shows a public repository's cached share, cacheable for an hour", async () => {
    const response = await badge("/badge/acme/Open-App.svg");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(response.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(await response.text()).toContain("94% cached");
  });

  it("answers for a private repository exactly as for an unknown one", async () => {
    const secret = await badge("/badge/acme/secret-app.svg");
    const unknown = await badge("/badge/acme/never-built.svg");
    expect(secret.status).toBe(unknown.status);
    expect([...secret.headers]).toEqual([...unknown.headers]);
    const body = await secret.text();
    expect(body).toBe(await unknown.text());
    expect(body).toContain("no builds yet");
  });

  it("reads Analytics once per repository while the cached badge is fresh", async () => {
    await (await badge("/badge/acme/cached-twice.svg")).text();
    const again = await badge("/badge/ACME/cached-twice.svg");
    expect(again.headers.get("cache-control")).toBe("public, max-age=3600");
    expect(again.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(await again.text()).toContain("94% cached");
    expect(usage.reads.filter((repository) => repository === "acme/cached-twice")).toHaveLength(1);
  });

  it("does not keep the placeholder it shows while Analytics cannot be read", async () => {
    const first = await badge("/badge/acme/analytics-down.svg");
    expect(first.headers.get("cache-control")).toBe("public, max-age=300");
    await first.text();
    await (await badge("/badge/acme/analytics-down.svg")).text();
    expect(usage.reads.filter((repository) => repository === "acme/analytics-down")).toHaveLength(
      2,
    );
  });

  it("refuses paths that cannot name a repository", async () => {
    expect((await badge("/badge/acme/x'y.svg")).status).toBe(404);
    expect((await badge("/badge/acme.svg")).status).toBe(404);
  });
});
