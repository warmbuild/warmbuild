import { clock, comparedText, savedText } from "@warmbuild/api/speedup";
import { Badge, Stack, Text } from "../../primitives/index.ts";
import { jobLabel } from "../ci/jobs.ts";
import { FillCache } from "../ci-setup/fill-cache.tsx";
import type { FillState } from "./first-warm.ts";
import { percent } from "../format.ts";

interface FillStepOptions {
  readonly tenantId: string;
  readonly fill: FillState;
  readonly added: boolean;
  readonly available: boolean;
  readonly repository: string | undefined;
}

const FILL_TITLE = "Push to the default branch";

export function fillStep({ tenantId, fill, added, available, repository }: FillStepOptions) {
  switch (fill.kind) {
    case "waiting":
      return {
        title: (
          <>
            {FILL_TITLE} {added && <Badge tone="neutral">waiting</Badge>}
          </>
        ),
        body: added ? (
          <FillWaiting tenantId={tenantId} repository={repository} />
        ) : (
          <FillExplained available={available} />
        ),
      };
    case "filled":
      return {
        title: (
          <>
            {FILL_TITLE} <Badge tone="success">filled</Badge>
          </>
        ),
        done: true,
        body: "A run on the default branch wrote the cache. The next pull request reads what it compiled.",
      };
    case "warm":
      break;
  }
  return {
    title: (
      <>
        {FILL_TITLE} <Badge tone="success">{firstWarmBadge(fill)}</Badge>
      </>
    ),
    done: true,
    body: firstWarmText(fill),
  };
}

const firstWarmBadge = (fill: Extract<FillState, { kind: "warm" }>) =>
  fill.speedup?.kind === "compared"
    ? `first warm run: ${savedText(fill.speedup)}`
    : "first warm run";

const firstWarmText = (fill: Extract<FillState, { kind: "warm" }>) => {
  const job = `${jobLabel(fill.job)} (${fill.job.workflow} / ${fill.job.job})`;
  const share = percent(fill.job.cacheHits, fill.job.cacheHits + fill.job.cacheMisses);
  if (fill.speedup?.kind === "compared")
    return `Filled. ${job}: ${comparedText(fill.speedup)}, ${share} from the cache.`;
  return `Filled. ${job} took ${clock(fill.job.wallMs)}, ${share} from the cache. No earlier run of this job compiled without the cache, so there is no before to compare with.`;
};

function FillExplained({ available }: { readonly available: boolean }) {
  return (
    <>
      That job writes the cache. Pull requests and Macs read what it compiled, and each job uploads
      a CI report.
      {!available &&
        " Build statistics are not available on this stage; CI reports still appear under CI report."}
    </>
  );
}

function FillWaiting({
  tenantId,
  repository,
}: {
  readonly tenantId: string;
  readonly repository: string | undefined;
}) {
  return (
    <Stack gap={3}>
      <Text size="sm" tone="muted">
        Waiting for a run on the default branch. Pull requests only read, so until then they find
        the cache empty. Merging the setup pull request starts that run.
      </Text>
      {repository && <FillCache tenantId={tenantId} repository={repository} />}
    </Stack>
  );
}
