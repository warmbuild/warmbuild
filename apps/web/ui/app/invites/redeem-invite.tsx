import { useState } from "react";
import {
  Button,
  Card,
  CodeBlock,
  LinkButton,
  PageHeader,
  SkeletonCard,
  Stack,
  Text,
} from "../../primitives/index.ts";
import { call } from "../api.ts";
import { date } from "../format.ts";
import { Problem, useLoad } from "../hooks.tsx";

export function RedeemInvite({ code }: { readonly code: string }) {
  // Opening the link changes nothing: the invite is taken up on a click, so a link someone sends
  // cannot attach this GitHub account to their account unseen.
  const [accepted, setAccepted] = useState(false);
  if (!accepted) {
    return (
      <Stack gap={4}>
        <PageHeader
          title="Invite link"
          description="Accepting gives you read-only access to an account’s build cache. Its admins then see your GitHub login on their team page."
        />
        <div>
          <Button variant="primary" onClick={() => setAccepted(true)}>
            Accept the invite
          </Button>
        </div>
      </Stack>
    );
  }
  return <RedeemedInvite code={code} />;
}

function RedeemedInvite({ code }: { readonly code: string }) {
  const result = useLoad(() => call((c) => c.account.redeemInvite({ payload: { code } })), [code]);
  if (result.error) {
    return (
      <Stack gap={4}>
        <PageHeader title="Invite link" />
        <Problem error={result.error} />
      </Stack>
    );
  }
  if (!result.data) return <SkeletonCard rows={2} label="Opening the invite" />;
  const r = result.data;
  return (
    <Stack gap={6}>
      <PageHeader
        title={`You can use ${r.tenant}’s build cache`}
        description={`Read-only, for ${r.repository === "*" ? `all of ${r.tenant}’s repositories` : r.repository}, until ${date(r.expiresAt)}.`}
      />
      <Card
        title="Set up your Mac"
        description="In your checkout of the repository, run this once. It installs the warmbuild CLI, signs you in with the same GitHub account and starts the cache."
      >
        <Stack gap={3}>
          <CodeBlock name="Terminal" code={`curl -fsSL ${r.webUrl}/install.sh | sh`} />
          <Text size="sm" tone="muted">
            Already installed? Run <code>warmbuild login</code>, then <code>warmbuild status</code>.
          </Text>
          <div>
            <LinkButton href="/docs/" size="sm">
              Read the docs
            </LinkButton>
          </div>
        </Stack>
      </Card>
    </Stack>
  );
}
