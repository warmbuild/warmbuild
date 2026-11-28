// The Team plan's button and the request form as the built landing page renders them.
import { describe, expect, it } from "vitest";
import { llmsTxt, renderLanding } from "../ui/content/landing.ts";
import { PLANS } from "../ui/content/pricing.ts";
import {
  TEAM_REQUEST_ACTION,
  TEAM_REQUEST_ID,
  TEAM_REQUEST_LIMITS,
  TEAM_SIZE_VALUES,
} from "../ui/content/team-request.ts";
import landing from "../ui/index.html?raw";

const page = renderLanding(landing);

const teamCard = () => {
  const start = page.indexOf('id="plan-team"');
  return page.slice(start, page.indexOf("</li>", page.indexOf("<a ", start)));
};

const dialog = () => {
  const start = page.indexOf(`<dialog class="team-request" id="${TEAM_REQUEST_ID}"`);
  expect(start).toBeGreaterThan(-1);
  return page.slice(start, page.indexOf("</dialog>", start));
};

describe("Team plan request", () => {
  it("the Team button opens the request form instead of the free sign-up", () => {
    const team = PLANS.find((plan) => plan.id === "team")!;
    expect(team.cta.label).toBe("Request Team plan");
    expect(team.cta.href).not.toBe("/app/");
    const card = teamCard();
    expect(card).toContain(`href="#${TEAM_REQUEST_ID}" data-team-open`);
    expect(card).toContain(">Request Team plan</a>");
    expect(card).not.toContain('href="/app/"');
  });

  it("the free plans still go to the sign-up", () => {
    const others = PLANS.filter((plan) => plan.id !== "team");
    expect(others.map((plan) => plan.cta.href)).toEqual(others.map(() => "/app/"));
  });

  it("is a plain form that posts without script", () => {
    const form = dialog();
    expect(form).toContain(`method="post" action="${TEAM_REQUEST_ACTION}"`);
    expect(form).toMatch(/<input type="email" name="email" required/);
    for (const name of ["organization", "size", "note", "website"]) {
      expect(form).toContain(`name="${name}"`);
    }
    expect(form).toContain('class="tr-trap" aria-hidden="true"');
    expect(form).toContain("within one working day");
  });

  it("holds the fields to the Worker's limits and size choices", () => {
    const form = dialog();
    expect(form).toContain(
      `name="email" required autofocus autocomplete="email" ` +
        `maxlength="${TEAM_REQUEST_LIMITS.email}"`,
    );
    expect(form).toContain(`maxlength="${TEAM_REQUEST_LIMITS.organization}"`);
    expect(form).toContain(`maxlength="${TEAM_REQUEST_LIMITS.note}"`);
    const values = [...form.matchAll(/<option value="([^"]*)"/g)].map((match) => match[1]);
    expect(values).toEqual(["", ...TEAM_SIZE_VALUES]);
  });

  it("has the notices a form post comes back to, hidden until then", () => {
    expect(page).toContain('data-team-notice="sent" role="status" hidden');
    expect(page).toContain('data-team-notice="error" role="alert" hidden');
  });

  it("tells agents how to get the Team plan", () => {
    expect(llmsTxt()).toContain("request it with the form under the plans");
  });
});
