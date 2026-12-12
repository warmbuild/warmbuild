import type { RepositoryWorkflows, SetupPullRequest } from "@warmbuild/api";
import { useState } from "react";
import {
  Button,
  Callout,
  Card,
  GitHubIcon,
  Stack,
  Text,
  useToast,
} from "../../primitives/index.ts";
import { call } from "../api.ts";

const PERMISSIONS_NEEDED = (
  <>
    the <b>Contents</b>, <b>Workflows</b> and <b>Pull requests</b> permissions (read and write)
  </>
);

interface PullRequestProps {
  readonly tenantId: string;
  readonly workflows: RepositoryWorkflows;
}

export function OpenPullRequest({ tenantId, workflows }: PullRequestProps) {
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
