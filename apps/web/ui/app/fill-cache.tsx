import type { CacheFill, CacheFillResult, FillWorkflow } from "@warmbuild/api";
import { useState } from "react";
import {
  Button,
  Callout,
  LinkButton,
  SkeletonCard,
  Stack,
  Text,
  useToast,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { Problem, useLoad } from "./hooks.tsx";

// "Fill the cache now": starts the repository's Warmbuild workflows on its default branch, so a
// run that may write fills the cache before the next pull request. The GitHub App needs the
// Actions permission (read and write) for it; without it, or for a member, this says how to
// start the workflow on GitHub instead.

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

const fileNameOf = (path: string) => path.split("/").at(-1) ?? path;

// GitHub's page of one workflow, with its "Run workflow" button.
const workflowUrl = (repository: string, workflow: FillWorkflow) =>
  `https://github.com/${encodePath(repository)}/actions/workflows/${encodeURIComponent(fileNameOf(workflow.path))}`;

const actionsUrl = (repository: string) => `https://github.com/${encodePath(repository)}/actions`;

export function FillCache({
  tenantId,
  repository,
}: {
  readonly tenantId: string;
  readonly repository: string;
}) {
  const fill = useLoad(
    () => call((c) => c.account.cacheFill({ params: { tenantId }, query: { repository } })),
    [tenantId, repository],
  );
  if (fill.error) return <Problem error={fill.error} onRetry={fill.reload} />;
  if (!fill.data) return <SkeletonCard rows={1} label="Checking what can fill the cache" />;
  if (fill.data.workflows.length === 0) return <NoWorkflow fill={fill.data} />;
  if (!fill.data.canDispatch) return <ByHand fill={fill.data} />;
  return <FillButton tenantId={tenantId} fill={fill.data} />;
}

function NoWorkflow({ fill }: { readonly fill: CacheFill }) {
  return (
    <Text size="sm" tone="muted">
      No workflow on <code>{fill.defaultBranch}</code> runs the Action yet. Merge the setup pull
      request: its push to <code>{fill.defaultBranch}</code> fills the cache.
    </Text>
  );
}

function WorkflowLinks({ fill }: { readonly fill: CacheFill }) {
  return (
    <Stack direction="row" gap={2} wrap>
      {fill.workflows.map((workflow) => (
        <LinkButton
          key={workflow.path}
          size="sm"
          href={workflowUrl(fill.repository, workflow)}
          target="_blank"
          rel="noreferrer"
        >
          Run {workflow.name} on GitHub
        </LinkButton>
      ))}
    </Stack>
  );
}

function ByHand({ fill }: { readonly fill: CacheFill }) {
  const why =
    fill.blocked === "role" ? (
      <>Only an admin of the account can start workflows from here.</>
    ) : (
      <>
        Warmbuild may not start workflows: the GitHub App needs the <b>Actions</b> permission (read
        and write), which the account has not granted yet.
      </>
    );
  return (
    <Stack gap={3}>
      <Text size="sm" tone="muted">
        {why} Start the workflow on GitHub instead: <b>Run workflow</b> on{" "}
        <code>{fill.defaultBranch}</code>. A push to <code>{fill.defaultBranch}</code> fills the
        cache too.
      </Text>
      <WorkflowLinks fill={fill} />
    </Stack>
  );
}

function FillResult({
  fill,
  result,
}: {
  readonly fill: CacheFill;
  readonly result: CacheFillResult;
}) {
  return (
    <Stack gap={2}>
      {result.started.length > 0 && (
        <Callout tone="success">
          Started {result.started.map((workflow) => workflow.name).join(", ")} on{" "}
          <code>{fill.defaultBranch}</code>. The run writes the cache; the next pull request reads
          it.{" "}
          <a href={actionsUrl(fill.repository)} target="_blank" rel="noreferrer">
            Follow it on GitHub
          </a>
          .
        </Callout>
      )}
      {result.withoutTrigger.length > 0 && (
        <Callout tone="warning">
          {result.withoutTrigger.map((workflow) => workflow.name).join(", ")} on{" "}
          <code>{fill.defaultBranch}</code> has no <code>workflow_dispatch</code> trigger yet. Merge
          the setup pull request, which adds it, or add it to <code>on:</code> by hand.
        </Callout>
      )}
    </Stack>
  );
}

function FillButton({ tenantId, fill }: { readonly tenantId: string; readonly fill: CacheFill }) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CacheFillResult>();
  const start = async () => {
    setBusy(true);
    try {
      setResult(
        await call((c) =>
          c.account.fillCache({ params: { tenantId }, payload: { repository: fill.repository } }),
        ),
      );
    } catch (e) {
      toast(message(e), "error");
    } finally {
      setBusy(false);
    }
  };
  return (
    <Stack gap={3}>
      <Stack direction="row" gap={3} align="center" wrap>
        <Button size="sm" variant="primary" disabled={busy} onClick={() => void start()}>
          Fill the cache now
        </Button>
        <Text size="sm" tone="muted">
          Starts {fill.workflows.map((workflow) => workflow.name).join(", ")} on{" "}
          <code>{fill.defaultBranch}</code>, a run that may write the cache.
        </Text>
      </Stack>
      {result && <FillResult fill={fill} result={result} />}
    </Stack>
  );
}
