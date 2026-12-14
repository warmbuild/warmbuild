import { Effect, type Redacted } from "effect";
import { beforeAll, describe, expect, it } from "vitest";
import { pathOf } from "./fake-http.ts";
import { appSession, generateAppKey, INSTALLATION, TOKEN_PATH } from "./app-session.ts";

let privateKey: Redacted.Redacted;

beforeAll(async () => {
  privateKey = await generateAppKey();
});

const answer = (status: number, json?: unknown) => appSession(privateKey, () => ({ status, json }));

const dispatch = (status: number) => {
  const { run, sent } = answer(status);
  const outcome = run((app) =>
    app.dispatchWorkflow(INSTALLATION, "acme/app", ".github/workflows/ci.yml", "main"),
  );
  return { outcome, sent };
};

describe("GitHub App installation calls", () => {
  it("authorises as the installation and reuses its token", async () => {
    const repo = { full_name: "acme/app", private: true, default_branch: "main", owner: { id: 9 } };
    const { run, sent } = answer(200, repo);
    const found = await run((app) =>
      Effect.zip(
        app.repository(INSTALLATION, "acme/app"),
        app.repository(INSTALLATION, "acme/app"),
      ),
    );
    expect(found[0]).toEqual({
      fullName: "acme/app",
      ownerId: "9",
      private: true,
      defaultBranch: "main",
    });
    expect(sent.filter((s) => pathOf(s) === TOKEN_PATH)).toHaveLength(1);
    expect(sent.at(-1)?.headers.authorization).toBe("Bearer installation-token");
  });

  it("signs the token request with an app JWT", async () => {
    const { run, sent } = answer(404);
    await run((app) => app.repository(INSTALLATION, "acme/gone"));
    const tokenRequest = sent.find((s) => pathOf(s) === TOKEN_PATH);
    expect(tokenRequest?.method).toBe("POST");
    expect(tokenRequest?.headers.authorization).toMatch(/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/);
  });

  it("reads a missing or hidden repository as none", async () => {
    expect(await answer(404).run((app) => app.repository(INSTALLATION, "a/b"))).toBeUndefined();
    expect(await answer(403).run((app) => app.repository(INSTALLATION, "a/b"))).toBeUndefined();
  });

  it("fails with the call and status on anything else", async () => {
    const error = await answer(500).fails((app) => app.repository(INSTALLATION, "a/b"));
    expect(error).toMatchObject({ _tag: "GitHubError", message: "GitHub /repos 500" });
  });

  it("fails when GitHub will not issue an installation token", async () => {
    const refused = appSession(privateKey, () => ({ status: 401 }), { issueTokens: false });
    const error = await refused.fails((app) => app.repositories(INSTALLATION));
    expect(error).toMatchObject({ _tag: "GitHubError", message: "installation token 401" });
  });

  it("checks collaborators by status", async () => {
    const check = (status: number) =>
      answer(status).run((app) => app.isCollaborator(INSTALLATION, "acme/app", "mona"));
    expect(await check(204)).toBe(true);
    expect(await check(404)).toBe(false);
    const error = await answer(200).fails((app) =>
      app.isCollaborator(INSTALLATION, "acme/app", "mona"),
    );
    expect(error.message).toBe("GitHub collaborator check 200");
  });

  it("dispatches a workflow by its file name", async () => {
    const started = dispatch(204);
    expect(await started.outcome).toBe("started");
    expect(pathOf(started.sent.at(-1)!)).toBe(
      "/repos/acme/app/actions/workflows/ci.yml/dispatches",
    );
    expect(JSON.parse(started.sent.at(-1)?.body ?? "")).toEqual({ ref: "main" });
    expect(await dispatch(422).outcome).toBe("no-trigger");
    expect(await dispatch(403).outcome).toBe("refused");
    expect(await dispatch(404).outcome).toBe("refused");
  });

  it("reads permissions as the app, not the installation", async () => {
    const { run, sent } = answer(200, { permissions: { contents: "write" } });
    expect(await run((app) => app.permissions(INSTALLATION))).toEqual({ contents: "write" });
    expect(sent.some((s) => pathOf(s) === TOKEN_PATH)).toBe(false);
    expect(sent[0]?.headers.authorization).not.toBe("Bearer installation-token");
  });

  it("keeps only active workflows", async () => {
    const workflows = [
      { name: "CI", path: ".github/workflows/ci.yml", state: "active" },
      { name: "Old", path: ".github/workflows/old.yml", state: "disabled_manually" },
    ];
    const { run } = answer(200, { workflows });
    expect(await run((app) => app.actionsWorkflows(INSTALLATION, "acme/app"))).toEqual([
      { name: "CI", path: ".github/workflows/ci.yml" },
    ]);
  });
});
