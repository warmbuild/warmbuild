import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { describe, expect, it } from "@effect/vitest";
import { ConfigProvider, Console, Effect, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { afterAll, beforeAll } from "vitest";
import { readCredentials, SecretStore } from "../src/credentials.ts";
import { login, tenantOwningCheckouts, tenantQuestion } from "../src/login.ts";
import { plainStyle, richStyle } from "@warmbuild/core/terminal/output";

const body = (req: IncomingMessage) =>
  new Promise<string>((r) => {
    let s = "";
    req.on("data", (c) => (s += c));
    req.on("end", () => r(s));
  });

let base: string;
let polls = 0;
const seen: Array<unknown> = [];
const deviceCodeClientIds: Array<string | null> = [];

const answer = async (req: IncomingMessage, res: ServerResponse) => {
  const json = (status: number, v: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(v));
  };
  const text = await body(req);
  if (req.url === "/api/cli/config")
    return json(200, { githubClientId: "Iv1.cli", cacheUrl: "https://cache.test" });
  if (req.url === "/login/device/code") {
    deviceCodeClientIds.push(new URLSearchParams(text).get("client_id"));
    return json(200, {
      device_code: "dev-1",
      user_code: "ABCD-1234",
      verification_uri: "https://github.com/login/device",
      interval: 0,
      expires_in: 60,
    });
  }
  if (req.url === "/login/oauth/access_token") {
    polls++;
    return json(
      200,
      polls < 3
        ? { error: "authorization_pending" }
        : { access_token: "ghu_user", refresh_token: "ghr_ignored", expires_in: 28800 },
    );
  }
  if (req.url === "/api/cli/login") {
    const payload = JSON.parse(text) as { githubToken: string; tenant?: string };
    seen.push(payload);
    if (!payload.tenant) return json(409, { _tag: "ChooseTenant", tenants: ["acme", "me"] });
    return json(200, {
      token: "wbt_cli",
      tenant: payload.tenant,
      expiresAt: Date.now() + 86_400_000,
    });
  }
  json(404, {});
};

const server = createServer((req, res) => void answer(req, res));

let credentialsFile: string;

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  credentialsFile = join(mkdtempSync(join(tmpdir(), "wb-login-")), "credentials.json");
});

afterAll(() => {
  server.close();
});

// These tests must not touch the Mac's Keychain.
const services = () =>
  Layer.mergeAll(SecretStore.file, FetchHttpClient.layer).pipe(
    Layer.provideMerge(
      ConfigProvider.layer(
        ConfigProvider.fromEnvRecord({ WARMBUILD_CREDENTIALS: credentialsFile }),
      ),
    ),
    Layer.provideMerge(NodeServices.layer),
  );

const capture = (lines: Array<string>) =>
  Effect.provideService(Console.Console, {
    ...globalThis.console,
    log: (...args: Array<unknown>) => void lines.push(args.join(" ")),
  });

describe("warmbuild login", () => {
  it.live("asks for the account when there are several and no git checkout", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        login({ web: base, github: base, minIntervalMs: 5 }).pipe(capture([])),
      );
      expect(error.message).toMatch(/--tenant with one of: acme, me/);
      expect(yield* readCredentials()).toBeUndefined();
    }).pipe(Effect.provide(services())),
  );

  it.live("asks which account after the GitHub sign-in, so the code is entered once", () =>
    Effect.gen(function* () {
      polls = 0;
      const offered: Array<ReadonlyArray<string>> = [];
      const lines: Array<string> = [];
      yield* login({
        web: base,
        github: base,
        minIntervalMs: 5,
        chooseTenant: (tenants) => {
          offered.push(tenants);
          return Effect.succeed("me");
        },
      }).pipe(capture(lines));
      expect(offered).toEqual([["acme", "me"]]);
      expect(lines.filter((line) => line.includes("ABCD-1234"))).toHaveLength(1);
      expect(seen.at(-1)).toEqual({ githubToken: "ghu_user", tenant: "me" });
      expect(yield* readCredentials()).toMatchObject({ tenant: "me" });
    }).pipe(Effect.provide(services())),
  );

  it.live("does not sign in to an account the server did not offer", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        login({
          web: base,
          github: base,
          minIntervalMs: 5,
          chooseTenant: () => Effect.succeed("someone-else"),
        }).pipe(capture([])),
      );
      expect(error.message).toMatch(/--tenant with one of: acme, me/);
    }).pipe(Effect.provide(services())),
  );

  const signInFrom = (repositories: ReadonlyArray<string>, lines: Array<string> = []) =>
    login({
      web: base,
      github: base,
      minIntervalMs: 5,
      repositories,
      chooseTenant: () => Effect.die("the account question must not be asked"),
    }).pipe(capture(lines));

  it.live("picks the one account that owns the checkout's origin", () =>
    Effect.gen(function* () {
      const lines: Array<string> = [];
      yield* signInFrom(["Acme/app", "someone/fork"], lines);
      expect(lines).toContain("Using the account acme: it owns Acme/app.");
      expect(seen.at(-1)).toMatchObject({ tenant: "acme" });
      expect(yield* readCredentials()).toMatchObject({ tenant: "acme" });
    }).pipe(Effect.provide(services())),
  );

  it.live("still asks when no offered account owns a checkout", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        login({ web: base, github: base, minIntervalMs: 5, repositories: ["someone/app"] }).pipe(
          capture([]),
        ),
      );
      expect(error.message).toMatch(/--tenant with one of: acme, me/);
    }).pipe(Effect.provide(services())),
  );

  it.live("still asks when the checkouts belong to several offered accounts", () =>
    Effect.gen(function* () {
      const offered: Array<ReadonlyArray<string>> = [];
      yield* login({
        web: base,
        github: base,
        minIntervalMs: 5,
        repositories: ["acme/app", "me/tools"],
        chooseTenant: (tenants) => {
          offered.push(tenants);
          return Effect.succeed("me");
        },
      }).pipe(capture([]));
      expect(offered).toEqual([["acme", "me"]]);
    }).pipe(Effect.provide(services())),
  );

  it.live("lets --tenant win over the checkout's owner", () =>
    Effect.gen(function* () {
      const posted = seen.length;
      yield* login({
        web: base,
        github: base,
        tenant: "me",
        minIntervalMs: 5,
        repositories: ["acme/app"],
      }).pipe(capture([]));
      expect(seen.slice(posted)).toEqual([
        { githubToken: "ghu_user", tenant: "me", repositories: ["acme/app"] },
      ]);
    }).pipe(Effect.provide(services())),
  );

  it.live("runs the device flow and stores the token privately", () =>
    Effect.gen(function* () {
      polls = 0;
      const lines: Array<string> = [];
      yield* login({ web: base, github: base, tenant: "acme", minIntervalMs: 5 }).pipe(
        capture(lines),
      );
      expect(lines[0]).toContain("ABCD-1234");
      expect(lines[1]).toContain("Signed in to acme. The token is in " + credentialsFile);
      expect(polls).toBe(3);
      expect(seen.at(-1)).toEqual({ githubToken: "ghu_user", tenant: "acme" });
      expect(yield* readCredentials()).toMatchObject({
        token: "wbt_cli",
        tenant: "acme",
        cacheUrl: "https://cache.test",
      });
      expect(statSync(credentialsFile).mode & 0o777).toBe(0o600);
      expect(readFileSync(credentialsFile, "utf8")).not.toContain("ghu_user");
      expect(new Set(deviceCodeClientIds)).toEqual(new Set(["Iv1.cli"]));
    }).pipe(Effect.provide(services())),
  );
});

describe("the account that owns the checkouts", () => {
  it("is the one offered account owning a repository, compared without case", () => {
    expect(tenantOwningCheckouts(["acme", "me"], ["ACME/app"])).toEqual({
      tenant: "acme",
      repository: "ACME/app",
    });
    expect(tenantOwningCheckouts(["acme", "me"], ["acme/app", "acme/site"])?.tenant).toBe("acme");
  });

  it("is none when no repository, no owner or several owners are offered", () => {
    expect(tenantOwningCheckouts(["acme", "me"], [])).toBeUndefined();
    expect(tenantOwningCheckouts(["acme", "me"], ["someone/app"])).toBeUndefined();
    expect(tenantOwningCheckouts(["acme", "me"], ["acme/app", "me/tools"])).toBeUndefined();
  });
});

describe("the account question", () => {
  it("numbers the accounts, aligned, and asks which one", () => {
    expect(tenantQuestion(["acme", "me"], plainStyle)).toBe(
      "You have access to several accounts:\n  1. acme\n  2. me\nWhich one? ",
    );
    const many = Array.from({ length: 10 }, (_, index) => `t${index}`);
    expect(tenantQuestion(many, plainStyle).split("\n").slice(1, 3)).toEqual([
      "   1. t0",
      "   2. t1",
    ]);
    expect(tenantQuestion(["acme"], richStyle("256"))).toContain("\x1b[1m\x1b[38;5;166m1.");
  });
});
