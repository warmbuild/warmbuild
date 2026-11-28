// POST /api/team-requests: the Team plan request form, as JSON from the page's script and as a
// plain form post without it.
import { beforeEach, describe, expect, it } from "vitest";
import { makeApp } from "../src/App.ts";
import { TEAM_REQUEST_RECIPIENT, type TeamRequestMailer } from "../src/team-request-email.ts";
import { withTeamRequestNotice } from "../src/team-request-route.ts";
import { accounts, api, BASE, codes, fakeGitHub, signIn, testEnv } from "./helpers.ts";

const PATH = "/api/team-requests";
const points: Array<{ blobs: Array<string> }> = [];
const EVENTS = {
  writeDataPoint: (point: { blobs: Array<string> }) => void points.push(point),
} as unknown as AnalyticsEngineDataset;
const sent: Array<EmailMessageBuilder> = [];
const mailer: TeamRequestMailer = {
  send: async (message) => void sent.push(message),
};
const failingMailer: TeamRequestMailer = {
  send: () => Promise.reject(new Error("E_RECIPIENT_NOT_ALLOWED")),
};

const app = makeApp(
  { ...testEnv, EVENTS, TEAM_REQUEST_EMAIL: mailer },
  { github: fakeGitHub(accounts, codes) },
);

const postJson = (body: unknown, target = app) =>
  target.fetch(
    new Request(`${BASE}${PATH}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        referer: `${BASE}/?utm_source=x`,
        "user-agent": "Mozilla/5.0 (Macintosh)",
      },
      body: JSON.stringify(body),
    }),
  );

const postForm = (fields: Record<string, string>) =>
  app.fetch(
    new Request(`${BASE}${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    }),
  );

const rowsFor = (email: string) =>
  testEnv.DB.prepare("SELECT * FROM team_requests WHERE email = ?").bind(email).all();

beforeEach(() => {
  points.length = 0;
  sent.length = 0;
});

describe("team requests", () => {
  it("stores a JSON request, records the event and emails support", async () => {
    const response = await postJson({
      email: "  lena@kestrel.app ",
      organization: "kestrel-mobile/ios",
      size: "6-20",
      note: "40 PR builds a day.",
      website: "",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    const { results } = await rowsFor("lena@kestrel.app");
    expect(results).toHaveLength(1);
    expect(results[0]).toMatchObject({
      organization: "kestrel-mobile/ios",
      size: "6-20",
      note: "40 PR builds a day.",
      page: "/?utm_source=x",
      user_agent: "Mozilla/5.0 (Macintosh)",
    });
    expect(Object.keys(results[0]!)).not.toContain("ip");
    const events = points.filter((point) => point.blobs[0] === "team_request");
    expect(events).toHaveLength(1);
    expect(events[0]!.blobs[10]).toBe("6-20");
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: TEAM_REQUEST_RECIPIENT, replyTo: "lena@kestrel.app" });
    expect(sent[0]!.text).toContain("kestrel-mobile/ios");
  });

  it("answers a form post with a 303 back to the pricing section", async () => {
    const response = await postForm({
      email: "form@acme.io",
      organization: "",
      size: "",
      note: "",
    });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/?team-request=sent#pricing");
    expect((await rowsFor("form@acme.io")).results).toHaveLength(1);
  });

  it("sends a form post with a bad email back with =error", async () => {
    const response = await postForm({ email: "not an email" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("/?team-request=error#pricing");
  });

  it("rejects an invalid email and stores nothing", async () => {
    for (const email of ["", "lena", "lena@", "lena@kestrel", "a b@c.de", "x@y.z\r\nBcc: a@b.c"]) {
      const response = await postJson({ email });
      expect(response.status, email).toBe(400);
      expect(await response.json()).toMatchObject({ ok: false, error: "InvalidTeamRequest" });
    }
    expect(sent).toHaveLength(0);
    expect(points.filter((point) => point.blobs[0] === "team_request")).toHaveLength(0);
  });

  it("rejects fields over their limits and an unknown size", async () => {
    const tooLong = await postJson({ email: "long@acme.io", note: "x".repeat(2001) });
    expect(tooLong.status).toBe(400);
    const badSize = await postJson({ email: "long@acme.io", size: "a lot" });
    expect(badSize.status).toBe(400);
    expect((await rowsFor("long@acme.io")).results).toHaveLength(0);
  });

  it("drops a honeypot hit silently, with the same success", async () => {
    const json = await postJson({ email: "bot@spam.example", website: "https://spam.example" });
    expect(json.status).toBe(200);
    const form = await postForm({ email: "bot@spam.example", website: "x" });
    expect(form.headers.get("location")).toBe("/?team-request=sent#pricing");
    expect((await rowsFor("bot@spam.example")).results).toHaveLength(0);
    expect(sent).toHaveLength(0);
  });

  it("rejects an oversized body, by Content-Length or by what arrives", async () => {
    const huge = JSON.stringify({ email: "big@acme.io", note: "x".repeat(40_000) });
    const declared = await postJson(JSON.parse(huge));
    expect(declared.status).toBe(413);
    const streamed = await app.fetch(
      new Request(`${BASE}${PATH}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: new Blob([huge]).stream(),
        duplex: "half",
      } as RequestInit),
    );
    expect(streamed.status).toBe(413);
    expect((await rowsFor("big@acme.io")).results).toHaveLength(0);
  });

  it("refuses other methods and body types", async () => {
    expect((await app.fetch(new Request(`${BASE}${PATH}`))).status).toBe(405);
    const text = await app.fetch(
      new Request(`${BASE}${PATH}`, { method: "POST", body: "email=a@b.co" }),
    );
    expect(text.status).toBe(415);
  });

  it("stores the request when the email fails or there is no binding", async () => {
    const failing = makeApp({ ...testEnv, TEAM_REQUEST_EMAIL: failingMailer });
    expect((await postJson({ email: "fail@acme.io" }, failing)).status).toBe(200);
    const unbound = makeApp({ ...testEnv });
    expect((await postJson({ email: "nobinding@acme.io" }, unbound)).status).toBe(200);
    expect((await rowsFor("fail@acme.io")).results).toHaveLength(1);
    expect((await rowsFor("nobinding@acme.io")).results).toHaveLength(1);
  });

  it("lists the latest requests for the site admin only", async () => {
    await postJson({ email: "listed@acme.io", size: "100+" });
    const adminCookie = await signIn(app, "code-admin");
    const asAdmin = await api(app, adminCookie)("GET", "/api/admin/team-requests");
    expect(asAdmin.status).toBe(200);
    expect(asAdmin.body[0]).toMatchObject({ email: "listed@acme.io", size: "100+" });
    const aliceCookie = await signIn(app, "code-alice");
    expect((await api(app, aliceCookie)("GET", "/api/admin/team-requests")).status).toBe(403);
  });

  it("unhides the matching notice on the landing page after a form post", async () => {
    const html =
      '<p data-team-notice="sent" hidden>ok</p><p data-team-notice="error" hidden>no</p>';
    const sentPage = withTeamRequestNotice(
      new Request(`${BASE}/?team-request=sent`),
      new Response(html, { headers: { "content-type": "text/html" } }),
    );
    expect(await sentPage.text()).toBe(
      '<p data-team-notice="sent">ok</p><p data-team-notice="error" hidden>no</p>',
    );
    const plain = withTeamRequestNotice(new Request(`${BASE}/`), new Response(html));
    expect(await plain.text()).toBe(html);
  });
});
