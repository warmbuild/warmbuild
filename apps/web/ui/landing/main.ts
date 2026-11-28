import "../site/site.css";
import "./landing.css";
import "../site/site.ts";
import { track } from "../site/track.ts";
import { playBenchRaces } from "./bench-race.ts";
import { playBuildGraph } from "./build-graph.ts";
import { prefersReducedMotion } from "./motion.ts";
import { bindPromptView } from "./prompt-view.ts";
import { playRequestFlow } from "./request-flow.ts";
import { bindSavings } from "./savings.ts";
import { playStatCounts } from "./stat-count.ts";
import { bindAllTabs } from "./tabs.ts";
import { playTestGraph } from "./test-graph.ts";
import { bindTeamRequest, showTeamRequestNotice } from "./team-request.ts";
import { bindTyping } from "./type-command.ts";
import { playWorktrees } from "./worktrees.ts";

/**
 * The diagrams' markup is their finished, static frame: what shows without script, without motion
 * and before this runs. Each story starts from that frame and only changes colours and transforms.
 */
const playDiagrams = () => {
  const diagrams: ReadonlyArray<readonly [string, (root: HTMLElement) => void]> = [
    ["[data-graph]", playBuildGraph],
    ["[data-flow]", playRequestFlow],
    ["[data-tg]", playTestGraph],
    ["[data-trees]", playWorktrees],
  ];
  for (const [selector, play] of diagrams) {
    const root = document.querySelector<HTMLElement>(selector);
    if (root) play(root);
  }
};

const trackSignUps = () => {
  for (const link of document.querySelectorAll<HTMLAnchorElement>('a[href="/app/"]')) {
    link.addEventListener("click", () => track("cta_click"));
  }
};

/**
 * Arrived through an invite link (/r/<code> redirects here with ?invite=). A toast, not a banner,
 * so the first screen doesn't move.
 */
const showInviteToast = () => {
  const code = new URLSearchParams(location.search).get("invite");
  if (!code) return;
  const toast = document.createElement("p");
  toast.className = "invite-toast";
  toast.setAttribute("role", "status");
  toast.textContent =
    "Invite applied: sign in and install the GitHub App, and your account is ready.";
  document.body.append(toast);
  history.replaceState(null, "", location.pathname + location.hash);
};

/**
 * The figures and the install box: each starts from its finished markup, as the diagrams do. The
 * counting figures hold their finished width, measured once the display font is in.
 */
const playFigures = () => {
  const install = document.querySelector(".install");
  if (install) bindTyping(install);
  void document.fonts.ready.then(() => {
    playBenchRaces();
    playStatCounts();
  });
};

if (!prefersReducedMotion()) {
  playDiagrams();
  playFigures();
}
bindAllTabs();
const installBox = document.querySelector(".install");
if (installBox) bindPromptView(installBox);
trackSignUps();
const calculator = document.querySelector<HTMLFormElement>("[data-calc]");
if (calculator) bindSavings(calculator);
showInviteToast();
const teamRequest = document.querySelector<HTMLDialogElement>("dialog.team-request");
if (teamRequest) bindTeamRequest(teamRequest);
showTeamRequestNotice();
