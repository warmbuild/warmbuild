import { Clock, Effect } from "effect";
import { exists } from "@warmbuild/core/files";
import { plainStyle } from "@warmbuild/core/terminal/output";
import type { DevPaths } from "../dev.ts";
import type { Check } from "../doctor/doctor.ts";
import { resultText } from "./lines.ts";
import { type PrewarmProjectStatus, prewarmStatus } from "./status.ts";

const CHECK_ID = "prewarm";

const missingCheck = (project: PrewarmProjectStatus): Check => ({
  id: CHECK_ID,
  ok: false,
  detail: `Prewarm: ${project.checkout} no longer exists, so it is never prewarmed.`,
  fix: `warmbuild prewarm remove ${project.checkout}`,
});

const failedCheck = (project: PrewarmProjectStatus, text: string): Check => ({
  id: CHECK_ID,
  ok: false,
  detail: `Prewarm of ${project.checkout}: ${text}. The next try is in tomorrow's window.`,
  fix: `warmbuild prewarm run --force ${project.checkout}   (the log is ${project.log})`,
});

const projectCheck = (now: number) => (project: PrewarmProjectStatus) =>
  Effect.gen(function* () {
    const present = yield* exists(project.checkout);
    if (!present) return missingCheck(project);
    const text = resultText(project, { now, home: "", style: plainStyle });
    if (project.lastRun?.outcome === "failed") return failedCheck(project, text);
    const check: Check = {
      id: CHECK_ID,
      ok: true,
      detail: `Prewarm of ${project.checkout}: ${text}.`,
    };
    return check;
  });

export const prewarmChecks = Effect.fn("prewarmChecks")(function* (paths: DevPaths) {
  const status = yield* prewarmStatus(paths);
  if (!status) return [];
  const now = yield* Clock.currentTimeMillis;
  return yield* Effect.forEach(status.projects, projectCheck(now));
});
