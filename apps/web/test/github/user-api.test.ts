import { Effect, Redacted } from "effect";
import { describe, expect, it } from "vitest";
import { GitHub } from "../../src/github/github.ts";
import { fakeHttp, pathOf, type Reply, type Sent } from "./fake-http.ts";

const app = { clientId: "Iv1.app", clientSecret: Redacted.make("app-secret") };

const run = <A, E>(
  route: (sent: Sent) => Reply,
  use: (github: GitHub["Service"]) => Effect.Effect<A, E>,
) => {
  const http = fakeHttp(route);
  const program = Effect.flatMap(GitHub, use).pipe(
    Effect.provide(GitHub.live(app)),
    Effect.provide(http.layer),
  );
  return { result: Effect.runPromise(program), sent: http.sent };
};

const failure = <A, E>(
  route: (sent: Sent) => Reply,
  use: (github: GitHub["Service"]) => Effect.Effect<A, E>,
) => run(route, (github) => Effect.flip(use(github))).result;

const installation = (id: number) => ({
  id,
  account: { id: id * 10, login: `org-${id}`, type: id === 1 ? "Organization" : "User" },
});

const owns = (status: number) =>
  run(
    () => ({ status, json: {} }),
    (github) => github.ownsToken("user-token"),
  );

const role = (reply: Reply) =>
  run(
    () => reply,
    (github) => github.orgRole("t", "acme"),
  ).result;

describe("GitHub sign-in calls", () => {
  it("exchanges a code with the app's credentials", async () => {
    const { result, sent } = run(
      () => ({ status: 200, json: { access_token: "user-token" } }),
      (github) => github.exchangeCode("the-code", "https://web.test/callback"),
    );
    expect(await result).toBe("user-token");
    expect(sent[0]?.url).toBe("https://github.com/login/oauth/access_token");
    expect(sent[0]?.headers.accept).toBe("application/json");
    expect(JSON.parse(sent[0]?.body ?? "")).toEqual({
      client_id: "Iv1.app",
      client_secret: "app-secret",
      code: "the-code",
      redirect_uri: "https://web.test/callback",
    });
  });

  it("names GitHub's reason when a code is refused", async () => {
    const error = await failure(
      () => ({ status: 200, json: { error: "bad_verification_code" } }),
      (github) => github.exchangeCode("old-code", "https://web.test/callback"),
    );
    expect(error.message).toBe("code exchange: bad_verification_code");
  });

  it("reads the signed-in user with the user's token", async () => {
    const { result, sent } = run(
      () => ({ status: 200, json: { id: 42, login: "mona", name: null, avatar_url: "https://a" } }),
      (github) => github.user("user-token"),
    );
    expect(await result).toEqual({ id: "42", login: "mona", name: null, avatarUrl: "https://a" });
    expect(sent[0]?.headers.authorization).toBe("Bearer user-token");
    expect(sent[0]?.headers["user-agent"]).toBe("warmbuild");
  });

  it("fails with the path and status when GitHub errs", async () => {
    const error = await failure(
      () => ({ status: 502, text: "bad gateway" }),
      (github) => github.user("t"),
    );
    expect(error).toMatchObject({ _tag: "GitHubError", message: "GitHub /user 502" });
  });

  it("fails when the user is not the shape GitHub documents", async () => {
    const error = await failure(
      () => ({ status: 200, json: { login: 7 } }),
      (github) => github.user("t"),
    );
    expect(error._tag).toBe("GitHubError");
  });

  it("reads installations page by page until a short page", async () => {
    const pages = [Array.from({ length: 100 }, (_, i) => installation(i + 1)), [installation(101)]];
    const { result, sent } = run(
      (request) => {
        const page = Number(new URL(request.url).searchParams.get("page"));
        return { status: 200, json: { installations: pages[page - 1] ?? [] } };
      },
      (github) => github.installations("user-token"),
    );
    const installations = await result;
    expect(installations).toHaveLength(101);
    expect(installations[0]).toEqual({
      id: "1",
      account: { id: "10", login: "org-1", type: "Organization" },
    });
    expect(sent.map(pathOf)).toEqual([
      "/user/installations?per_page=100&page=1",
      "/user/installations?per_page=100&page=2",
    ]);
  });
});

describe("GitHub token ownership", () => {
  it("asks with the app's own credentials", async () => {
    const { result, sent } = owns(200);
    expect(await result).toBe(true);
    expect(sent[0]?.method).toBe("POST");
    expect(pathOf(sent[0]!)).toBe("/applications/Iv1.app/token");
    expect(sent[0]?.headers.authorization).toBe(`Basic ${btoa("Iv1.app:app-secret")}`);
    expect(JSON.parse(sent[0]?.body ?? "")).toEqual({ access_token: "user-token" });
  });

  it("is false for a token GitHub does not know or another app's", async () => {
    expect(await owns(404).result).toBe(false);
    expect(await owns(422).result).toBe(false);
  });

  it("fails on any other status", async () => {
    const error = await failure(
      () => ({ status: 500 }),
      (github) => github.ownsToken("t"),
    );
    expect(error.message).toBe("token check 500");
  });
});

describe("GitHub org role", () => {
  it("is the role of an active membership", async () => {
    expect(await role({ status: 200, json: { state: "active", role: "admin" } })).toBe("admin");
    expect(await role({ status: 200, json: { state: "active", role: "member" } })).toBe("member");
  });

  it("is nothing for a pending, missing or hidden membership", async () => {
    expect(await role({ status: 200, json: { state: "pending", role: "admin" } })).toBeUndefined();
    expect(await role({ status: 404 })).toBeUndefined();
    expect(await role({ status: 403 })).toBeUndefined();
  });

  it("fails on any other status", async () => {
    const error = await failure(
      () => ({ status: 500 }),
      (github) => github.orgRole("t", "acme"),
    );
    expect(error.message).toBe("org membership 500");
  });
});
