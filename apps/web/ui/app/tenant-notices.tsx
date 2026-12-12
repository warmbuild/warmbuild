import type { Me, Tenant } from "@warmbuild/api";
import { Callout, EmptyState, GitHubIcon, LinkButton, Stack } from "../primitives/index.ts";

export function UnknownAccount({ me }: { readonly me: Me }) {
  const first = me.tenants[0];
  return (
    <EmptyState
      icon="inbox"
      level={2}
      title="No such account"
      description="This link points to an account that does not exist or that you are not a member of. An admin of the account can invite you from its Team page."
      action={
        first && (
          <LinkButton variant="primary" href={`#/t/${first.id}`}>
            Open {first.login}
          </LinkButton>
        )
      }
    />
  );
}

function AppMissing({
  login,
  installUrl,
}: {
  readonly login: string;
  readonly installUrl: string | null;
}) {
  return (
    <Callout tone="warning">
      <Stack direction="row" gap={3} justify="between" align="center" wrap>
        <span>
          <b>The GitHub App is not installed on {login}.</b> Set up CI, teammates’ access through
          GitHub and filling the cache need it.
        </span>
        {installUrl && (
          <LinkButton size="sm" href={installUrl}>
            <GitHubIcon />
            Install on GitHub
          </LinkButton>
        )}
      </Stack>
    </Callout>
  );
}

export function TenantNotices({
  tenant,
  installUrl,
}: {
  readonly tenant: Tenant;
  readonly installUrl: string | null;
}) {
  return (
    <>
      {tenant.status === "pending" && (
        <Callout tone="warning">
          <b>Waiting for approval.</b> Until then the cache answers “not approved” and builds run
          without it. Nothing fails.
        </Callout>
      )}
      {!tenant.installed && tenant.status !== "revoked" && (
        <AppMissing login={tenant.login} installUrl={installUrl} />
      )}
      {tenant.status === "revoked" && (
        <Callout tone="error">
          This account’s access is revoked. Builds run without the cache.
        </Callout>
      )}
      {tenant.overQuota && (
        <Callout tone="error">
          The {tenant.overQuota} quota is used up
          {tenant.overQuota === "storage"
            ? ": reads continue, writes stop"
            : ": the cache is paused"}{" "}
          until usage drops.
        </Callout>
      )}
    </>
  );
}
