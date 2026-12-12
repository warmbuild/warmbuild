import type { CiReport } from "@warmbuild/api/ci-report/ci-report";
import { Console, Effect } from "effect";
import type { Uploaded } from "@warmbuild/crash/summary";
import { inGitHubActions } from "@warmbuild/core/environment-variables";
import { HISTORY_JOBS } from "@warmbuild/report/report-history";
import { environmentNotice, type History } from "@warmbuild/report/report-summary";
import { Transport } from "@warmbuild/cas/transport/transport";

// Workflow commands take one line, with % escaped.
const workflowCommandText = (text: string) => text.replace(/%/g, "%25").replace(/\r?\n/g, " ");

export const announceEnvironmentChange = (report: CiReport, history: History | null) =>
  Effect.gen(function* () {
    const notice = environmentNotice(report, history);
    if (!notice) return;
    const line = (yield* inGitHubActions)
      ? `::notice title=Warmbuild - environment changed::${workflowCommandText(notice)}`
      : `warmbuild: ${notice}`;
    yield* Console.log(line);
  });

export const uploadReport = (report: CiReport, cacheUrl: string) =>
  Effect.gen(function* () {
    const transport = yield* Transport;
    yield* transport.ciReport(report);
    yield* Console.log("warmbuild: CI report uploaded");
    if (!report.crashes?.length) return undefined;
    const uploaded: Uploaded = {
      insights: yield* transport.insights(undefined, HISTORY_JOBS),
      tenantId: yield* transport.tenantId,
      cacheUrl,
    };
    return uploaded;
  });
