// /checkup/: reads a repository's GitHub Actions runs from the browser and shows the checkup.
// The optional token lives in the form field and this module's call only: never stored, never put
// in the address, sent only to GitHub.
import "../site/site.css";
import "../guides/guides.css";
import "./checkup.css";
import "../site/site.ts";
import { ciCheckup } from "@warmbuild/api/ci-checkup";
import {
  CheckupError,
  fetchCheckupData,
  parseRepository,
  type CheckupFailure,
} from "@warmbuild/api/ci-checkup-fetch";
import { BENCHMARKS } from "../content/benchmarks.ts";
import { failureHtml, loadingHtml, reportHtml } from "./render.ts";

// About 30 runs: 1 + 2 + 10 + 30 requests, within the 60 an hour GitHub allows without a token.
const FETCH_LIMITS = { runs: 30, workflows: 10, runPages: 2 } as const;
const REPO_PARAM = "repo";

const SPEEDUPS = BENCHMARKS.map((bench) => ({ project: bench.project, ...bench.speedup }));

const form = document.querySelector<HTMLFormElement>("[data-checkup-form]");
const result = document.querySelector<HTMLElement>("[data-checkup-result]");
const repoField = document.querySelector<HTMLInputElement>("#checkup-repo");
const tokenField = document.querySelector<HTMLInputElement>("#checkup-token");
const submit = form?.querySelector<HTMLButtonElement>("button[type=submit]");

const show = (html: string) => {
  if (result) result.innerHTML = html;
};

/** The address names the repository, so a checkup can be shared; never the token. */
const rememberRepository = (repository: string) => {
  history.replaceState(null, "", `${location.pathname}?${REPO_PARAM}=${repository}`);
};

const failureOf = (error: unknown): CheckupFailure =>
  error instanceof CheckupError ? error.failure : { reason: "github", status: 0 };

const runCheckup = async (input: string) => {
  const repository = parseRepository(input);
  if (repository === undefined) return show(failureHtml({ reason: "invalid" }, input));
  rememberRepository(repository);
  show(loadingHtml(repository));
  if (submit) submit.disabled = true;
  const token = tokenField?.value.trim() || undefined;
  try {
    const data = await fetchCheckupData(repository, {
      ...FETCH_LIMITS,
      ...(token ? { token } : {}),
    });
    const report = ciCheckup({ ...data, benchmarks: SPEEDUPS });
    if (report === undefined) return show(failureHtml({ reason: "no-macos" }, data.repository));
    show(reportHtml(report, data.rateRemaining));
  } catch (error) {
    show(failureHtml(failureOf(error), repository));
  } finally {
    if (submit) submit.disabled = false;
  }
};

form?.addEventListener("submit", (event) => {
  event.preventDefault();
  void runCheckup(repoField?.value ?? "");
});

const shared = new URLSearchParams(location.search).get(REPO_PARAM);
if (shared && repoField) {
  repoField.value = shared;
  void runCheckup(shared);
}
