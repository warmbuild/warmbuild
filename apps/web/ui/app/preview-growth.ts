import { inviteLinks } from "./preview-invite-links.ts";
import { answer, DAY, empty, NOW } from "./preview-scenario.ts";

type FunnelStep = "visits" | "installScripts" | "signIns" | "installs" | "activated";
type GrowthDay = { day: string } & Record<FunnelStep, number>;

const growthDays = (dayCount: number): Array<GrowthDay> =>
  Array.from({ length: dayCount }, (_, i) => {
    const visits = empty ? 0 : 40 + ((i * 37) % 60);
    return {
      day: new Date(NOW - (dayCount - 1 - i) * DAY).toISOString().slice(0, 10),
      visits,
      installScripts: Math.round(visits / 6),
      signIns: Math.round(visits / 15),
      installs: Math.round(visits / 30),
      activated: i % 4 === 0 ? 1 : 0,
    };
  });

const inviteLinkGrowth = () =>
  inviteLinks.map((link, i) => ({
    code: link.code,
    label: link.label,
    status: link.status,
    visits: 30 - i * 9,
    redemptions: Math.max(0, 6 - i * 3),
    totalRedemptions: link.redemptions,
    maxRedemptions: link.maxRedemptions,
  }));

const growth = (dayCount: number) => {
  const daily = growthDays(dayCount);
  const sum = (step: FunnelStep) => daily.reduce((total, day) => total + day[step], 0);
  return {
    days: dayCount,
    eventsAvailable: true,
    usageAvailable: true,
    funnel: {
      visits: sum("visits"),
      installScripts: sum("installScripts"),
      signIns: sum("signIns"),
      installs: sum("installs"),
      approved: sum("installs"),
      ciSessions: Math.round(sum("installs") * 0.7),
      activated: sum("activated"),
      warmPullRequests: Math.round(sum("activated") / 2),
    },
    events: empty
      ? {}
      : {
          page_view: sum("visits"),
          install_script: sum("installScripts"),
          "sign_in:new": sum("signIns"),
          "sign_in:returning": 41,
          cli_login: 12,
          mcp_sign_in: 3,
          install_copy: 77,
        },
    daily,
    referrers: empty
      ? []
      : [
          { host: "news.ycombinator.com", visits: 420 },
          { host: "github.com", visits: 133 },
          { host: "iosdevweekly.com", visits: 87 },
        ],
    campaigns: empty
      ? []
      : [
          { source: "newsletter", medium: "email", campaign: "launch", visits: 91 },
          { source: "twitter", medium: "", campaign: "", visits: 40 },
        ],
    invites: inviteLinkGrowth(),
    weeklyActive: Array.from({ length: 12 }, (_, i) => ({
      week: new Date(NOW - (11 - i) * 7 * DAY).toISOString().slice(0, 10),
      tenants: empty ? 0 : 3 + i * 2,
    })),
    retention: { week2: { cohort: 14, retained: 9 }, week4: { cohort: 9, retained: 5 } },
    warmRepositories: empty ? 0 : 11,
  };
};

export const growthRoutes = {
  growth: ({ query }: { query: { days?: string } }) =>
    answer(() => growth(Number(query.days ?? "30"))),
};
