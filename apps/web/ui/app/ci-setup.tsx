import type { RepositoryWorkflows, SetupPullRequest } from "@warmbuild/api";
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
  useToast,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { FillCache } from "./fill-cache.tsx";
import { Problem, useLoad } from "./hooks.tsx";

// The "Set up CI" tab: Warmbuild reads a repository's workflows (as the GitHub App) and shows the
// exact change that adds the Action to each job that builds with Xcode on macOS. With the App's
// Contents, Workflows and Pull requests permissions, an admin has Warmbuild open the pull request;
// otherwise the user copies the change into GitHub's editor and opens it. Where the App may not
// read the files, a pasted workflow gets the same plan, made in this browser.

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
        description="Choose a repository. Warmbuild reads its workflows on the default branch and shows the change that adds the Action to every job that builds with Xcode on macOS. You review it; Warmbuild opens the pull request, or you paste the change into GitHub's editor."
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
    return <PastedPlan tenantId={tenantId} workflows={workflows.data} actionRef={actionRef} />;
  }
  return (
    <Plans
      tenantId={tenantId}
      workflows={workflows.data}
      files={workflows.data.files}
      actionRef={actionRef}
    />
  );
}

function PastedPlan({
  tenantId,
  workflows,
  actionRef,
}: {
  readonly tenantId: string;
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
        description="The GitHub App may not read the files of this private repository: the account has not granted it the Contents permission. Paste the workflow that runs xcodebuild; the plan is made in this browser and nothing is uploaded."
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
      {files.length > 0 && (
        <Plans tenantId={tenantId} workflows={workflows} files={files} actionRef={actionRef} />
      )}
    </Stack>
  );
}

function Plans({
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

const PERMISSIONS_NEEDED = (
  <>
    the <b>Contents</b>, <b>Workflows</b> and <b>Pull requests</b> permissions (read and write)
  </>
);

interface PullRequestProps {
  readonly tenantId: string;
  readonly workflows: RepositoryWorkflows;
}

function OpenPullRequest({ tenantId, workflows }: PullRequestProps) {
  if (workflows.canOpenPullRequest) {
    return <OpenPullRequestCard tenantId={tenantId} workflows={workflows} />;
  }
  const why =
    workflows.pullRequestBlocked === "role" ? (
      <>An admin of the account can have Warmbuild open this pull request.</>
    ) : (
      <>
        Warmbuild can open this pull request for you once the GitHub App has {PERMISSIONS_NEEDED}.
      </>
    );
  return (
    <Text size="sm" tone="muted">
      {why} Until then, commit the change below in GitHub's editor.
    </Text>
  );
}

function OpenPullRequestCard({ tenantId, workflows }: PullRequestProps) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [opened, setOpened] = useState<SetupPullRequest>();
  const open = async () => {
    setBusy(true);
    try {
      const payload = { repository: workflows.repository };
      setOpened(
        await call((c) => c.account.openSetupPullRequest({ params: { tenantId }, payload })),
      );
    } catch (e) {
      toast(e instanceof Error ? e.message : String(e), "error");
    } finally {
      setBusy(false);
    }
  };
  if (opened) return <PullRequestOpened workflows={workflows} opened={opened} />;
  return (
    <Card
      title="Open the pull request"
      description={`Warmbuild commits the change below to a new branch and opens a pull request into ${workflows.defaultBranch}. You review and merge it.`}
    >
      <div>
        <Button variant="primary" disabled={busy} onClick={() => void open()}>
          <GitHubIcon />
          Open the pull request
        </Button>
      </div>
    </Card>
  );
}

function PullRequestOpened({
  workflows,
  opened,
}: {
  readonly workflows: RepositoryWorkflows;
  readonly opened: SetupPullRequest;
}) {
  return (
    <Callout tone="success">
      <Stack gap={2}>
        <span>
          Opened{" "}
          <a href={opened.url} target="_blank" rel="noreferrer">
            pull request #{opened.number}
          </a>{" "}
          from <code>{opened.branch}</code>.
        </span>
        <span>
          Its own run only reads the cache, which is still empty, so its summary shows no hits.
          After the merge, the push to <code>{workflows.defaultBranch}</code> fills the cache, and
          the pull requests after it read what it compiled.
        </span>
      </Stack>
    </Callout>
  );
}
