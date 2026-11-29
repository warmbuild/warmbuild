import "../site/site.css";
import "./landing.css";
import "../site/site.ts";
import { track } from "../site/track.ts";
import { playAgentTerminal } from "./agent-terminal.ts";
import { lightFires } from "./fire.ts";
import { burnFlames } from "./flame-burn.ts";
import { prefersReducedMotion } from "./motion.ts";
import { fitDesk, playRace } from "./race.ts";
import { playReveals } from "./reveal.ts";
import { bindSavings } from "./savings.ts";
import { bindSpotlights } from "./spotlight.ts";
import { bindAllTabs } from "./tabs.ts";
import { bindTeamRequest, showTeamRequestNotice } from "./team-request.ts";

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

const race = document.querySelector<HTMLElement>("[data-race]");
if (race) fitDesk(race);
if (!prefersReducedMotion()) {
  burnFlames();
  lightFires();
  if (race) playRace(race);
  const agentTerminal = document.querySelector<HTMLElement>("[data-agent-terminal]");
  if (agentTerminal) playAgentTerminal(agentTerminal);
  playReveals();
}
bindSpotlights();
bindAllTabs();
trackSignUps();
const calculator = document.querySelector<HTMLFormElement>("[data-calc]");
if (calculator) bindSavings(calculator);
showInviteToast();
const teamRequest = document.querySelector<HTMLDialogElement>("dialog.team-request");
if (teamRequest) bindTeamRequest(teamRequest);
showTeamRequestNotice();
