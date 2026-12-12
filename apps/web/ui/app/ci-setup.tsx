import type { RepositoryWorkflows } from "@warmbuild/api";
import { NEW_WORKFLOW_PATH } from "@warmbuild/api/workflow-setup";
import { useMemo, useState } from "react";
import {
  Button,
  Card,
  Input,
  Select,
  SkeletonCard,
  Stack,
  Text,
  Textarea,
} from "../primitives/index.ts";
import { call } from "./api.ts";
import { repositoryHash } from "./ci-setup-links.ts";
import { Plans } from "./ci-setup-plans.tsx";
import { FillCache } from "./fill-cache.tsx";
import { Problem, useLoad } from "./hooks.tsx";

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
          <AdminRepositorySelect tenantId={tenantId} value={repository} />
        ) : (
          <MemberRepositoryInput tenantId={tenantId} value={repository} />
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

function AdminRepositorySelect({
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

function MemberRepositoryInput({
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
