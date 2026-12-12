import { answer, DAY, empty, NOW } from "./preview-scenario.ts";

let autoApprove = true;

const teamRequests = () =>
  empty
    ? []
    : [
        {
          id: "trq_2",
          createdAt: NOW - 3 * 3_600_000,
          email: "lena@kestrel.app",
          organization: "kestrel-mobile",
          size: "6-20",
          note: "40 PR builds a day on macos-15.",
          page: "/",
          userAgent: "Mozilla/5.0",
        },
        {
          id: "trq_1",
          createdAt: NOW - 2 * DAY,
          email: "ops@acme.io",
          organization: "",
          size: "",
          note: "",
          page: "/",
          userAgent: "Mozilla/5.0",
        },
      ];

export const adminSettingsRoutes = {
  settings: () => answer(() => ({ autoApprove })),
  setSettings: ({ payload }: { payload: { autoApprove: boolean } }) =>
    answer(() => {
      autoApprove = payload.autoApprove;
      return { autoApprove };
    }),
  teamRequests: () => answer(teamRequests),
};
