import type { Checkup } from "@warmbuild/api/checkup/checkup";
import type { CheckupFailure } from "@warmbuild/api/checkup/fetch";
import { CATEGORY_LABELS } from "@warmbuild/api/checkup/step-category";
import { atLeastOne, count, duration, escapeHtml, hours, percent, usd } from "./figures.ts";
import { warmbuildHtml } from "./warmbuild-estimate.ts";

type Report = NonNullable<Checkup>;

const SHORT_WINDOW_DAYS = 7;
const MIN_BAR_PERCENT = 0.5;

const stat = (label: string, value: string, detail: string) =>
  `<div class="checkup-stat"><p class="label">${label}</p><b>${value}</b>` +
  `<span>${detail}</span></div>`;

const minutesStat = (report: Report) =>
  stat(
    "macOS minutes a week",
    count(report.minutes.perWeek),
    `${hours(report.minutes.perWeek)} hours of runner time; ${report.minutes.perRun} min a run`,
  );

const costStat = (report: Report) => {
  const cost = report.minutes.costPerWeekUsd;
  if (cost > 0) {
    return stat(
      "Cost a week",
      usd(cost),
      `at GitHub’s per-minute prices, ${usd(cost * 52)} a year`,
    );
  }
  if (!report.isPrivate) {
    return stat("Cost a week", "Free", "public repository: the minutes are time spent waiting");
  }
  return stat("Cost a week", usd(0), "on runners GitHub does not bill");
};

const feedbackStat = (report: Report) => {
  const feedback = report.pullRequests;
  if (feedback === undefined) return stat("Pull request feedback", "–", "no pull request runs");
  return stat(
    "Pull request feedback",
    duration(feedback.medianSec),
    `median; p90 ${duration(feedback.p90Sec)}, over ${feedback.runs} attempts`,
  );
};

const rerunStat = (report: Report) =>
  stat(
    "Runs re-attempted",
    percent(report.reruns.share),
    `${report.reruns.reattempted} of ${report.reruns.runs} runs; ` +
      `${percent(report.failures.rate)} of macOS jobs failed`,
  );

const paceNote = (report: Report) => {
  const { pace } = report;
  const workflows = report.workflows.map((name) => `<b>${escapeHtml(name)}</b>`).join(", ");
  const short =
    pace.days < SHORT_WINDOW_DAYS
      ? ` Those runs cover only ${pace.days} days, so a week is projected from them.`
      : "";
  return (
    `<p class="note">${workflows}: ${pace.runs} runs over ${pace.days} days ` +
    `(${pace.runsPerWeek} a week); minutes, steps and failures from the newest ${report.runs}.` +
    `${short}</p>`
  );
};

const selfHostedNote = (report: Report) => {
  const selfHosted = report.minutes.runners.find((runner) => runner.kind === "self-hosted");
  if (selfHosted === undefined || selfHosted.minutes === 0) return "";
  return (
    `<p class="note">${count(selfHosted.minutes)} of the measured minutes ran on self-hosted or ` +
    `third-party runners, which GitHub does not bill; they are in the minutes, not in the cost.</p>`
  );
};

const categoryRow = (entry: Report["categories"][number]) =>
  `<li><span class="checkup-bar-label">${entry.label}</span>` +
  `<span class="checkup-bar" aria-hidden="true">` +
  `<i style="width:${Math.max(entry.share * 100, MIN_BAR_PERCENT)}%"></i></span>` +
  `<span class="checkup-bar-value">${atLeastOne(entry.seconds, percent(entry.share), "%")} · ` +
  `${atLeastOne(entry.seconds, `${count(entry.minutesPerWeek)} min`, " min")}</span></li>`;

const categories = (report: Report) => {
  const sorted = report.categories.toSorted((left, right) => right.share - left.share);
  return (
    `<h3>Where the time goes</h3>` +
    `<p class="note">Share of step time, and minutes a week.</p>` +
    `<ul class="checkup-bars">${sorted.map(categoryRow).join("")}</ul>`
  );
};

const stepRow = (step: Report["slowestSteps"][number]) =>
  `<tr><td>${escapeHtml(step.name)}</td>` +
  `<td data-narrow-hide>${CATEGORY_LABELS[step.category]}</td>` +
  `<td data-align="right" data-num>${step.runs}</td>` +
  `<td data-align="right" data-num>${duration(step.medianSec)}</td>` +
  `<td data-align="right" data-num>${duration(step.p90Sec)}</td></tr>`;

const slowest = (report: Report) =>
  `<h3>The ${report.slowestSteps.length} slowest steps</h3>` +
  `<div class="card"><div class="tbl-wrap"><table class="tbl">` +
  `<caption class="sr-only">Slowest steps by median duration</caption>` +
  `<thead><tr><th scope="col">Step</th><th scope="col" data-narrow-hide>Kind</th>` +
  `<th scope="col" data-align="right">Runs</th><th scope="col" data-align="right">Median</th>` +
  `<th scope="col" data-align="right">p90</th></tr></thead>` +
  `<tbody>${report.slowestSteps.map(stepRow).join("")}</tbody></table></div></div>`;

const pullRequests = (report: Report) => {
  const feedback = report.pullRequests;
  const body =
    feedback === undefined
      ? "None of these runs came from a pull request."
      : `A pull request waits ${duration(feedback.medianSec)} for its slowest macOS job ` +
        `(median), and ${duration(feedback.p90Sec)} one time in ten, from the job being ` +
        `queued to its result, over ${feedback.runs} attempts.`;
  return `<h3>Time to feedback on pull requests</h3><p>${body}</p>`;
};

const failureRow = (entry: Report["failures"]["byCategory"][number]) =>
  `<tr><td>${entry.label}</td><td data-align="right" data-num>${entry.failed}</td>` +
  `<td data-align="right" data-num>${entry.ran}</td>` +
  `<td data-align="right" data-num>${percent(entry.rate)}</td></tr>`;

const failureTable = (report: Report) => {
  if (report.failures.byCategory.length === 0) return "<p>No step failed in these runs.</p>";
  return (
    `<div class="card"><div class="tbl-wrap"><table class="tbl">` +
    `<caption class="sr-only">Failed steps by kind</caption>` +
    `<thead><tr><th scope="col">Kind of step</th><th scope="col" data-align="right">Failed</th>` +
    `<th scope="col" data-align="right">Ran</th><th scope="col" data-align="right">Rate</th>` +
    `</tr></thead><tbody>${report.failures.byCategory.map(failureRow).join("")}</tbody>` +
    `</table></div></div>`
  );
};

const failures = (report: Report) =>
  `<h3>Re-runs and failures</h3>` +
  `<p>${report.reruns.reattempted} of ${report.reruns.runs} runs were re-attempted ` +
  `(${percent(report.reruns.share)}); ${report.failures.failedJobs} of ` +
  `${report.failures.jobs} macOS jobs failed (${percent(report.failures.rate)}). ` +
  `Each attempt’s minutes are in the totals above.</p>` +
  failureTable(report);

const shareLink = (report: Report) => {
  const path = `/checkup/?repo=${encodeURIComponent(report.repository).replace("%2F", "/")}`;
  return `<p class="note">Link to this checkup: <a href="${path}">${escapeHtml(path)}</a></p>`;
};

export const reportHtml = (report: Report, rateRemaining?: number, change = "") =>
  `<section class="checkup-report" aria-labelledby="report-title">` +
  `<h2 id="report-title"><a href="https://github.com/${escapeHtml(report.repository)}/actions" ` +
  `rel="noopener">${escapeHtml(report.repository)}</a></h2>` +
  paceNote(report) +
  `<div class="checkup-stats">${minutesStat(report)}${costStat(report)}${feedbackStat(report)}` +
  `${rerunStat(report)}</div>` +
  selfHostedNote(report) +
  categories(report) +
  slowest(report) +
  pullRequests(report) +
  failures(report) +
  warmbuildHtml(report) +
  change +
  shareLink(report) +
  (rateRemaining === undefined
    ? ""
    : `<p class="note">GitHub allows ${rateRemaining} more requests from here this hour.</p>`) +
  `</section>`;

export const loadingHtml = (repository: string) =>
  `<p class="checkup-status" role="status">Reading the GitHub Actions runs of ` +
  `<b>${escapeHtml(repository)}</b>…</p>`;

const resetClock = (resetAt: string | undefined) =>
  resetAt === undefined
    ? "within the hour"
    : `at ${new Date(resetAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;

const failureText = (failure: CheckupFailure, repository: string) => {
  const name = `<b>${escapeHtml(repository)}</b>`;
  switch (failure.reason) {
    case "invalid":
      return "Type a repository as owner/name, for example Alamofire/Alamofire.";
    case "not-found":
      return (
        `GitHub has no public repository ${name}. For a private one, add a token below ` +
        `the field.`
      );
    case "rate-limited":
      return (
        `GitHub’s limit of 60 requests an hour without a token is used up for your network; a ` +
        `checkup takes about 45. It resets ${resetClock(failure.resetAt)}, or add a token below ` +
        `the field.`
      );
    case "no-macos":
      return `None of ${name}’s recent workflow runs had a job on macOS.`;
    case "github":
      return `GitHub answered ${failure.status}. Try again in a minute.`;
  }
};

export const failureHtml = (failure: CheckupFailure, repository: string) =>
  `<p class="checkup-status" role="alert" data-tone="error">` +
  `${failureText(failure, repository)}</p>`;
