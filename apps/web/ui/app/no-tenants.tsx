import type { Me } from "@warmbuild/api";
import { EmptyState, GitHubIcon, LinkButton, PageHeader, Text } from "../primitives/index.ts";
import { InviteWaiting } from "./invites/invites.tsx";

export function NoTenants({ me }: { readonly me: Me }) {
  return (
    <div>
      <PageHeader
        title={`Welcome, ${me.user.login}`}
        description="Connect a GitHub account to start caching its Xcode builds."
      />
      {me.invite && <InviteWaiting invite={me.invite} />}
      <EmptyState
        icon="inbox"
        level={2}
        title="Install the GitHub App"
        description="Warmbuild works per GitHub account: your user or an organisation. Install the app on the account whose repositories build with Xcode. It asks only for metadata, organisation members and your email address."
        action={
          <>
            {me.installUrl ? (
              <LinkButton variant="primary" href={me.installUrl}>
                <GitHubIcon />
                Install on GitHub
              </LinkButton>
            ) : (
              <Text tone="muted">The GitHub App is not configured for this stage yet.</Text>
            )}
            {me.isAdmin && <LinkButton href="#/admin">Open the admin panel</LinkButton>}
          </>
        }
      />
    </div>
  );
}
