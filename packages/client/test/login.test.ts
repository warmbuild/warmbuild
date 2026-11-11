import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { login, readCredentials } from "../src/Login.ts";

const body = (req: IncomingMessage) => new Promise<string>((r) => {
  let s = "";
  req.on("data", (c) => (s += c));
  req.on("end", () => r(s));
});

let base: string;
let polls = 0;
const seen: Array<unknown> = [];
const server = createServer(async (req, res) => {
  const json = (status: number, v: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(v));
  };
  const text = await body(req);
  if (req.url === "/api/cli/config") return json(200, { githubClientId: "Iv1.cli", cacheUrl: "https://cache.test" });
  if (req.url === "/login/device/code") {
    expect(new URLSearchParams(text).get("client_id")).toBe("Iv1.cli");
    return json(200, { device_code: "dev-1", user_code: "ABCD-1234", verification_uri: "https://github.com/login/device", interval: 0, expires_in: 60 });
  }
  if (req.url === "/login/oauth/access_token") {
    polls++;
    return json(200, polls < 3 ? { error: "authorization_pending" } : { access_token: "ghu_user", refresh_token: "ghr_ignored", expires_in: 28800 });
  }
  if (req.url === "/api/cli/login") {
    const payload = JSON.parse(text) as { githubToken: string; tenant?: string };
    seen.push(payload);
    if (!payload.tenant) return json(409, { _tag: "ChooseTenant", tenants: ["acme", "me"] });
    return json(200, { token: "wbt_cli", tenant: payload.tenant, expiresAt: Date.now() + 86_400_000 });
  }
  json(404, {});
});

beforeAll(async () => {
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.WARMBUILD_CREDENTIALS = join(mkdtempSync(join(tmpdir(), "wb-login-")), "credentials.json");
});
afterAll(() => {
  server.close();
  delete process.env.WARMBUILD_CREDENTIALS;
});

describe("warmbuild login", () => {
  it("asks for the account when there are several", async () => {
    await expect(login({ web: base, github: base, print: () => {}, minIntervalMs: 5 })).rejects.toThrow(/--tenant with one of: acme, me/);
    expect(readCredentials()).toBeUndefined();
  });

  it("runs the device flow and stores the token privately", async () => {
    polls = 0;
    const lines: Array<string> = [];
    await login({ web: base, github: base, tenant: "acme", print: (l) => lines.push(l), minIntervalMs: 5 });
    expect(lines[0]).toContain("ABCD-1234");
    expect(polls).toBe(3);
    expect(seen.at(-1)).toEqual({ githubToken: "ghu_user", tenant: "acme" });
    const path = process.env.WARMBUILD_CREDENTIALS!;
    expect(readCredentials()).toMatchObject({ token: "wbt_cli", tenant: "acme", cacheUrl: "https://cache.test" });
    expect(statSync(path).mode & 0o777).toBe(0o600);
    expect(readFileSync(path, "utf8")).not.toContain("ghu_user");
  });
});
