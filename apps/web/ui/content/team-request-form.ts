// The Team plan request form under the plans, rendered into the landing page at build time.
import { esc } from "./render.ts";
import { SUPPORT_EMAIL } from "./setup.ts";
import {
  TEAM_REQUEST_ACTION,
  TEAM_REQUEST_COPY,
  TEAM_REQUEST_ID,
  TEAM_REQUEST_LIMITS,
  TEAM_SIZE_LABELS,
  TEAM_SIZE_VALUES,
} from "./team-request.ts";

const optional = '<span class="tr-opt">optional</span>';

const sizeOptions = () =>
  `<option value="">Choose one</option>` +
  TEAM_SIZE_VALUES.map(
    (size) => `<option value="${size}">${esc(TEAM_SIZE_LABELS[size])}</option>`,
  ).join("");

const CLOSE_ICON =
  '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" ' +
  'stroke-width="1.5" stroke-linecap="round" aria-hidden="true">' +
  '<path d="M4 4l8 8M12 4l-8 8"/></svg>';

const fieldsHtml = () =>
  `<div class="tr-fields">` +
  `<label class="tr-field tr-wide"><span>Work email</span>` +
  `<input type="email" name="email" required autofocus autocomplete="email" ` +
  `maxlength="${TEAM_REQUEST_LIMITS.email}" placeholder="you@company.com" /></label>` +
  `<label class="tr-field"><span>GitHub organization or repository ${optional}</span>` +
  `<input type="text" name="organization" autocomplete="organization" ` +
  `maxlength="${TEAM_REQUEST_LIMITS.organization}" placeholder="acme or acme/ios-app" /></label>` +
  `<label class="tr-field"><span>Team size ${optional}</span>` +
  `<select name="size">${sizeOptions()}</select></label>` +
  `<label class="tr-field tr-wide"><span>Anything we should know ${optional}</span>` +
  `<textarea name="note" rows="3" maxlength="${TEAM_REQUEST_LIMITS.note}" ` +
  `placeholder="CI volume, runners, Xcode version, when you’d like to start"></textarea></label>` +
  // The honeypot: hidden from people and screen readers, filled in only by bots.
  `<div class="tr-trap" aria-hidden="true"><label>Website ` +
  `<input type="text" name="website" tabindex="-1" autocomplete="off" /></label></div>` +
  `</div>`;

const formHtml = () =>
  `<form class="tr-form" method="post" action="${TEAM_REQUEST_ACTION}" data-team-form>` +
  `<p class="tr-intro">${esc(TEAM_REQUEST_COPY.intro)}</p>` +
  fieldsHtml() +
  `<p class="tr-error" role="alert" data-team-error hidden></p>` +
  `<div class="tr-actions">` +
  `<button class="btn" data-variant="primary" type="submit">` +
  `${esc(TEAM_REQUEST_COPY.submit)}</button>` +
  `<p class="tr-fine">Or write to <a href="mailto:${SUPPORT_EMAIL}">${SUPPORT_EMAIL}</a>.</p>` +
  `</div></form>`;

const doneHtml = () =>
  `<div class="tr-done" data-team-done hidden>` +
  `<p class="tr-done-title">${esc(TEAM_REQUEST_COPY.doneTitle)}</p>` +
  `<p role="status" data-team-done-text></p>` +
  `<a class="btn" data-variant="secondary" href="#pricing" data-team-close>Close</a>` +
  `</div>`;

/**
 * The request form in a dialog. With script the Team button opens it as a modal; without, the
 * button's link targets it and the CSS shows it in place under the plans, as a plain form.
 */
export const teamRequestHtml = () =>
  `<dialog class="team-request" id="${TEAM_REQUEST_ID}" ` +
  `aria-labelledby="${TEAM_REQUEST_ID}-title">` +
  `<div class="tr-in">` +
  `<div class="tr-head"><h3 class="tr-title" id="${TEAM_REQUEST_ID}-title">` +
  `${esc(TEAM_REQUEST_COPY.title)}</h3>` +
  `<a class="tr-close" href="#pricing" aria-label="Close" data-team-close>${CLOSE_ICON}</a></div>` +
  formHtml() +
  doneHtml() +
  `</div></dialog>`;

/** The notices a form post without script comes back to; the Worker or the script unhides one. */
export const teamRequestNoticesHtml = () =>
  `<p class="tr-notice" data-team-notice="sent" role="status" hidden>` +
  `${esc(TEAM_REQUEST_COPY.sentNotice)}</p>` +
  `<p class="tr-notice" data-tone="error" data-team-notice="error" role="alert" hidden>` +
  `${esc(TEAM_REQUEST_COPY.error)} <a href="#${TEAM_REQUEST_ID}">Open the form again</a>.</p>`;
