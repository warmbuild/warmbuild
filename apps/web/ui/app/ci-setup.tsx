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
import { Fragment, type ReactNode, useMemo, useState } from "react";
import {
  Badge,
  Button,
  Callout,
  Card,
  CodeBlock,
  CopyButton,
  EmptyState,
  GitHubIcon,
  Input,
  LinkButton,
  Select,
  SkeletonCard,
  Stack,
  Text,
  Textarea,
  type Tone,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { FillCache } from "./fill-cache.tsx";
import { Problem, useLoad } from "./hooks.tsx";

// The "Set up CI" tab: Warmbuild reads a repository's workflows (read-only, as the GitHub App)
// and shows the exact change that adds the Action to each job that builds with Xcode on macOS.
// The user copies it into GitHub's editor and commits it on a new branch as a pull request, so
// the App needs no write access. Where the App may not read the files, a pasted workflow gets
// the same plan, made in this browser.

const STATUS: Record<JobStatus, { readonly label: string; readonly tone: Tone }> = {
  add: { label: "Step added", tone: "accent" },
  "set-up": { label: "Already set up", tone: "success" },
  calls: { label: "Permission for a called workflow", tone: "accent" },
  "remote-call": { label: "Calls another repository", tone: "neutral" },
  manual: { label: "Change by hand", tone: "warning" },
};

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

const githubUrl = (repository: string, action: "edit" | "new", branch: string, path = "") =>
  `https://github.com/${encodePath(repository)}/${action}/${encodePath(branch)}/${encodePath(path)}`;

const repositoryHash = (tenantId: string, repository: string) =>
  `#/t/${tenantId}/setup/${encodePath(repository)}`;

// Notes mark code with backticks, as the docs do.
const withCode = (text: string): ReactNode =>
  text
    .split("`")
    .map((part, index) =>
      index % 2 === 1 ? <code key={index}>{part}</code> : <Fragment key={index}>{part}</Fragment>,
    );

export function CiSetup({
  tenantId,
  role,
  actionRef,
  repository,
}: {
  readonly tenantId: string;
  readonly role: "admin" | "member";
  readonly actionRef: string;
  readonly repository: string | undefined;
}) {
  return (
    <Stack gap={6}>
      <Card
        title="Set up CI"
        description="Choose a repository. Warmbuild reads its workflows on the default branch and shows the change that adds the Action to every job that builds with Xcode on macOS. You review it, paste it into GitHub's editor, and open the pull request yourself: the GitHub App only reads."
      >
        {role === "admin" ? (
          <RepositorySelect tenantId={tenantId} value={repository} />
        ) : (
          <RepositoryInput tenantId={tenantId} value={repository} />
        )}
      </Card>
      {repository && (
        <RepositoryPlan
          key={repository}
          tenantId={tenantId}
          repository={repository}
          actionRef={actionRef}
        />
      )}
      {repository && (
        <Card
          title="Fill the cache"
          description="Once the Action is on the default branch, a run there writes the cache and every pull request after it reads what it compiled. A push does it; this does it now."
        >
          <FillCache key={repository} tenantId={tenantId} repository={repository} />
        </Card>
      )}
    </Stack>
  );
}

function RepositorySelect({
  tenantId,
  value,
}: {
  readonly tenantId: string;
  readonly value: string | undefined;
}) {
  const repositories = useLoad(
    () => call((c) => c.account.githubRepositories({ params: { tenantId } })),
    [tenantId],
  );
  if (repositories.error) {
    return <Problem error={repositories.error} onRetry={repositories.reload} />;
  }
  if (!repositories.data) return <SkeletonCard rows={1} label="Loading repositories" />;
  if (repositories.data.length === 0) {
    return <Text tone="muted">The GitHub App sees no repositories of this account yet.</Text>;
  }
  const options = repositories.data.map((r) => ({
    value: r.fullName,
    label: r.private ? `${r.fullName} (private)` : r.fullName,
  }));
  const chosen =
    repositories.data.find((r) => r.fullName.toLowerCase() === value?.toLowerCase())?.fullName ??
    "";
  return (
    <Select
      width={420}
      label="Repository"
      value={chosen}
      onChange={(e) => (window.location.hash = repositoryHash(tenantId, e.target.value))}
      options={[{ value: "", label: "Choose a repository" }, ...options]}
    />
  );
}

// Members name the repository: listing all of the account's repositories is for its admins.
function RepositoryInput({
  tenantId,
  value,
}: {
  readonly tenantId: string;
  readonly value: string | undefined;
}) {
  const [name, setName] = useState(value ?? "");
  const submit = (event: { preventDefault(): void }) => {
    event.preventDefault();
    if (name.trim()) window.location.hash = repositoryHash(tenantId, name.trim());
  };
  return (
    <form onSubmit={submit}>
      <Stack direction="row" gap={2} align="end" wrap>
        <Input
          width={320}
          label="Repository"
          placeholder="owner/name"
          mono
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <Button type="submit">Read its workflows</Button>
      </Stack>
    </form>
  );
}

function RepositoryPlan({
  tenantId,
  repository,
  actionRef,
}: {
  readonly tenantId: string;
  readonly repository: string;
  readonly actionRef: string;
}) {
  const workflows = useLoad(
    () => call((c) => c.account.workflows({ params: { tenantId }, query: { repository } })),
    [tenantId, repository],
  );
  if (workflows.error) return <Problem error={workflows.error} onRetry={workflows.reload} />;
  if (!workflows.data) return <SkeletonCard rows={4} label="Reading the workflows" />;
  if (!workflows.data.readable) {
    return <PastedPlan workflows={workflows.data} actionRef={actionRef} />;
  }
  return <Plans workflows={workflows.data} files={workflows.data.files} actionRef={actionRef} />;
}

function PastedPlan({
  workflows,
  actionRef,
}: {
  readonly workflows: RepositoryWorkflows;
  readonly actionRef: string;
}) {
  const [path, setPath] = useState(NEW_WORKFLOW_PATH);
  const [text, setText] = useState("");
  const files = useMemo(() => (text.trim() ? [{ path, text }] : []), [path, text]);
  return (
    <Stack gap={6}>
      <Card
        title="Paste the workflow"
        description="The GitHub App may not read the files of this private repository: it asks only for metadata, organisation members and email addresses. Paste the workflow that runs xcodebuild; the plan is made in this browser and nothing is uploaded."
      >
        <Stack gap={3}>
          <Input
            width={420}
            label="Path in the repository"
            mono
            value={path}
            onChange={(e) => setPath(e.target.value)}
          />
          <Textarea
            label="Workflow file"
            mono
            spellCheck={false}
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
        </Stack>
      </Card>
      {files.length > 0 && <Plans workflows={workflows} files={files} actionRef={actionRef} />}
    </Stack>
  );
}

function Plans({
  workflows,
  files,
  actionRef,
}: {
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
            {withCode(note)}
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
              {withCode(note)}
            </Text>
          ))}
        </Stack>
      ))}
    </Stack>
  );
}
