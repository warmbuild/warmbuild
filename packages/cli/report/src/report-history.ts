import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import { Console, Effect } from "effect";
import { githubRepository, githubServerUrl } from "@warmbuild/core/environment-variables";
import { listedTests } from "./failed-tests-summary.ts";
import { defaultBranchOf } from "./report-inputs.ts";
import type { History } from "./report-summary.ts";
import { Transport } from "@warmbuild/cas/transport/transport";

export const HISTORY_JOBS = 60;
const HISTORY_TIMEOUT = "20 seconds";

const errorMessage = (error: unknown) =>
  typeof error === "object" && error !== null && "message" in error
    ? String(error.message)
    : String(error);

const announceMissing = (missing: string, error: unknown) =>
  Effect.as(Console.log(`warmbuild: ${missing} (${errorMessage(error)})`), null);

const answerOrNull = <A, E, R>(missing: string, question: Effect.Effect<A, E, R>) =>
  question.pipe(
    Effect.timeout(HISTORY_TIMEOUT),
    Effect.catch((error) => announceMissing(missing, error)),
  );

const earlierJobs = Effect.gen(function* () {
  const transport = yield* Transport;
  const insights = yield* transport.insights(undefined, HISTORY_JOBS);
  return {
    typecheckBaselines: insights.typecheck?.baselines ?? [],
    environment: insights.environment ?? null,
    jobs: insights.jobs,
  };
});

const branchFailures = (report: CiReport) =>
  Effect.gen(function* () {
    if (listedTests(report).length === 0) return null;
    const branch = yield* defaultBranchOf();
    const transport = yield* Transport;
    return yield* transport.branchFailures(undefined, branch);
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
  const url = yield* repositoryUrl;
  const history: History = {
    typecheckBaselines: earlier?.typecheckBaselines ?? null,
    environment: earlier?.environment ?? null,
    earlierJobs: earlier?.jobs ?? null,
    branchFailures: failures,
    repositoryUrl: url,
  };
  return history;
});
