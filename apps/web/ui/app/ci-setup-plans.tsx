import type { RepositoryWorkflows } from "@warmbuild/api";
import {
  changes,
  type JobStatus,
  NEW_WORKFLOW_PATH,
  newWorkflow,
  planWorkflows,
  type WorkflowFile,
  type WorkflowPlan,
} from "@warmbuild/api/workflow-setup";
import { Fragment, type ReactNode, useMemo } from "react";
import {
  Badge,
  Callout,
  Card,
  CodeBlock,
  CopyButton,
  EmptyState,
  GitHubIcon,
  LinkButton,
  Stack,
  Text,
  type Tone,
} from "../primitives/index.ts";
import { githubUrl } from "./ci-setup-links.ts";
import { OpenPullRequest } from "./ci-setup-pull-request.tsx";

const STATUS: Record<JobStatus, { readonly label: string; readonly tone: Tone }> = {
  add: { label: "Step added", tone: "accent" },
  "set-up": { label: "Already set up", tone: "success" },
  calls: { label: "Permission for a called workflow", tone: "accent" },
  "remote-call": { label: "Calls another repository", tone: "neutral" },
  manual: { label: "Change by hand", tone: "warning" },
};

const withBacktickCode = (text: string): ReactNode =>
  text
    .split("`")
    .map((part, index) =>
      index % 2 === 1 ? <code key={index}>{part}</code> : <Fragment key={index}>{part}</Fragment>,
    );

export function Plans({
  tenantId,
  workflows,
  files,
  actionRef,
}: {
  readonly tenantId: string;
  readonly workflows: RepositoryWorkflows;
  readonly files: ReadonlyArray<WorkflowFile>;
  readonly actionRef: string;
}) {
  const plans = useMemo(() => planWorkflows(files, { actionRef }), [files, actionRef]);
  const broken = plans.filter((plan) => plan.error !== undefined);
  const relevant = plans.filter((plan) => plan.jobs.length > 0);
  return (
    <Stack gap={6}>
      {broken.map((plan) => (
        <Callout key={plan.path} tone="warning">
          <code>{plan.path}</code> is not valid YAML: {plan.error}
        </Callout>
      ))}
      {workflows.readable && plans.some(changes) && (
        <OpenPullRequest tenantId={tenantId} workflows={workflows} />
      )}
      {relevant.length === 0 ? (
        <NoXcodeJob workflows={workflows} files={files} actionRef={actionRef} />
      ) : (
        relevant.map((plan) => <PlanCard key={plan.path} plan={plan} workflows={workflows} />)
      )}
    </Stack>
  );
}

function NoXcodeJob({
  workflows,
  files,
  actionRef,
}: {
  readonly workflows: RepositoryWorkflows;
  readonly files: ReadonlyArray<WorkflowFile>;
  readonly actionRef: string;
}) {
  const template = newWorkflow({ actionRef, defaultBranch: workflows.defaultBranch });
  const createUrl = `${githubUrl(workflows.repository, "new", workflows.defaultBranch)}?filename=${encodeURIComponent(NEW_WORKFLOW_PATH)}&value=${encodeURIComponent(template)}`;
  const checked =
    files.length === 0
      ? "The repository has no workflows yet."
      : `None of its ${files.length} workflow files runs xcodebuild or fastlane on macOS.`;
  return (
    <EmptyState
      icon="inbox"
      level={2}
      title="No job builds with Xcode"
      description={`${checked} Create one from the template: GitHub's editor opens with it filled in, and you change the scheme before you commit.`}
      action={
        <Stack direction="row" gap={2} wrap>
          <LinkButton variant="primary" href={createUrl} target="_blank" rel="noreferrer">
            <GitHubIcon />
            Create the workflow on GitHub
          </LinkButton>
          <CopyButton text={template} label="Copy the template" />
        </Stack>
      }
    />
  );
}

function PlanCard({
  plan,
  workflows,
}: {
  readonly plan: WorkflowPlan;
  readonly workflows: RepositoryWorkflows;
}) {
  const changed = changes(plan);
  return (
    <Card
      title={<code>{plan.path}</code>}
      description={
        changed
          ? "The added lines are marked. Nothing else in the file changes."
          : "Nothing to change in this file."
      }
      actions={changed && <CopyButton text={plan.patch} label="Copy as a patch (git apply)" />}
    >
      <Stack gap={4}>
        <JobList plan={plan} />
        {plan.notes.map((note) => (
          <Text key={note} size="sm" tone="muted">
            {withBacktickCode(note)}
          </Text>
        ))}
        {changed && (
          <>
            <CodeBlock
              name={plan.path}
              code={plan.text}
              added={plan.added}
              copyLabel="Copy the changed file"
            />
            <Stack direction="row" gap={3} align="center" wrap>
              <LinkButton
                variant="primary"
                href={githubUrl(workflows.repository, "edit", workflows.defaultBranch, plan.path)}
                target="_blank"
                rel="noreferrer"
              >
                <GitHubIcon />
                Open in GitHub's editor
              </LinkButton>
              <Text size="sm" tone="muted">
                Copy the changed file, select everything in the editor and paste. Then{" "}
                <b>Commit changes…</b> →{" "}
                <b>Create a new branch for this commit and start a pull request</b>.
              </Text>
            </Stack>
          </>
        )}
      </Stack>
    </Card>
  );
}

function JobList({ plan }: { readonly plan: WorkflowPlan }) {
  return (
    <Stack gap={3}>
      {plan.jobs.map((job) => (
        <Stack key={job.job} gap={1}>
          <Stack direction="row" gap={2} align="center" wrap>
            <code>{job.job}</code>
            <Badge tone={STATUS[job.status].tone}>{STATUS[job.status].label}</Badge>
          </Stack>
          {job.notes.map((note) => (
            <Text key={note} size="sm" tone="muted">
              {withBacktickCode(note)}
            </Text>
          ))}
        </Stack>
      ))}
    </Stack>
  );
}
