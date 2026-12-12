import type { CiReport } from "@warmbuild/api/CiReport";
import { Console, Effect } from "effect";
import { githubRepository, githubServerUrl } from "@warmbuild/core/environment-variables";
import { listedTests } from "./failed-tests-summary.ts";
import { defaultBranchOf } from "./report-inputs.ts";
import type { History } from "./report-summary.ts";
import { Transport } from "@warmbuild/cas/transport";

// What the post step asks the API before it stores this job's report: the repository's earlier
// jobs, and which of this job's failed tests failed on the default branch too. Each question may
// fail on its own; the summary then goes without that part.

// Earlier jobs give this many reports to compare with.
export const HISTORY_JOBS = 60;
// Each answer holds up the end of the job, which ran its steps already, by at most this.
const HISTORY_TIMEOUT = "20 seconds";

const errorMessage = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

// The answer, or null with a line saying why there is none.
const answerOrNull = <A, E, R>(missing: string, question: Effect.Effect<A, E, R>) =>
  question.pipe(
    Effect.timeout(HISTORY_TIMEOUT),
    Effect.catch((error) =>
      Console.log(`warmbuild: ${missing} (${errorMessage(error)})`).pipe(Effect.as(null)),
    ),
  );

// The type-check times of the same functions unchanged, what the jobs ran on, and how long they
// took.
const earlierJobs = Effect.gen(function* () {
  const insights = yield* (yield* Transport).insights(undefined, HISTORY_JOBS);
  return {
    typecheckBaselines: insights.typecheck?.baselines ?? [],
    environment: insights.environment ?? null,
    jobs: insights.jobs,
  };
});

// Only a job with failed or flaky tests asks.
const branchFailures = (report: CiReport) =>
  Effect.gen(function* () {
    if (listedTests(report).length === 0) return null;
    const branch = yield* defaultBranchOf();
    return yield* (yield* Transport).branchFailures(undefined, branch);
  });

const repositoryUrl = Effect.gen(function* () {
  const server = yield* githubServerUrl;
  const repository = yield* githubRepository;
  return server && repository ? `${server}/${repository}` : null;
});

export const readHistory = Effect.fn("readHistory")(function* (report: CiReport) {
  const [earlier, failures] = yield* Effect.all(
    [
      answerOrNull("no earlier jobs to compare with", earlierJobs),
      answerOrNull("no default-branch failures to compare with", branchFailures(report)),
    ],
    { concurrency: "unbounded" },
  );
  if (!earlier && !failures) return null;
  const history: History = {
    typecheckBaselines: earlier?.typecheckBaselines ?? null,
    environment: earlier?.environment ?? null,
    earlierJobs: earlier?.jobs ?? null,
    branchFailures: failures,
    repositoryUrl: yield* repositoryUrl,
  };
  return history;
});
