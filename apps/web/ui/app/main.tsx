import type { Me, TenantSummary } from "@warmbuild/api";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  AppShell,
  Avatar,
  Badge,
  Callout,
  EmptyState,
  GitHubIcon,
  HideOnMobile,
  LinkButton,
  Menu,
  PageHeader,
  Select,
  SkeletonCard,
  Stack,
  TabLinks,
  TenantStatus,
  Text,
  ThemeToggle,
  ToastProvider,
} from "../primitives/index.ts";
import { Admin } from "./admin.tsx";
import { call } from "./api.ts";
import { Problem, useHash, useLoad } from "./hooks.tsx";
import { CiInsights } from "./ci.tsx";
import { CiSetup } from "./ci-setup.tsx";
import { CrashPage } from "./crashes.tsx";
import { InviteOffer, InviteWaiting } from "./invites.tsx";
import { Overview } from "./overview.tsx";
import { Rules, Tokens } from "./settings.tsx";
import { RedeemInvite, Team } from "./team.tsx";

const PENDING_HASH = "warmbuild-pending-hash";

// After the sign-in: back to the invite the visitor came for.
const restorePendingHash = () => {
  try {
    const hash = window.sessionStorage.getItem(PENDING_HASH);
    if (!hash) return;
    window.sessionStorage.removeItem(PENDING_HASH);
    if (hash.startsWith("#/invite/") && !window.location.hash) window.location.hash = hash;
  } catch {
    // No storage: nothing was kept.
  }
};

// An invite code stays in this tab (sessionStorage) across the sign-in: in `next` it would
// reach the server's request log, which the fragment keeps it out of.
const goToSignIn = () => {
  let hash = window.location.hash;
  if (hash.startsWith("#/invite/")) {
    try {
      window.sessionStorage.setItem(PENDING_HASH, hash);
      hash = "";
    } catch {
      // No storage (a private window): the code travels in `next` as before.
    }
  }
  window.location.href = `/auth/github/login?next=${encodeURIComponent("/app/" + hash)}`;
};

function App() {
  const route = useHash();
  const me = useLoad(() => call((c) => c.account.me()), []);

  if (me.error?.tag === "SignedOut") {
    goToSignIn();
    return null;
  }
  if (me.error)
    return (
      <Shell>
        <Problem error={me.error} onRetry={me.reload} />
      </Shell>
    );
  if (!me.data)
    return (
      <Shell>
        <SkeletonCard rows={4} label="Loading your account" />
      </Shell>
    );

  restorePendingHash();
  const data = me.data;
  const installed = new URLSearchParams(window.location.search).get("installed");
  const [section, id, tab, ...rest] = route;
  let body: ReactNode;
  let current: TenantSummary | undefined;
  if (section === "invite" && id) body = <RedeemInvite code={id} />;
  else if (section === "admin" && data.isAdmin) body = <Admin tab={id ?? "tenants"} />;
  else {
    const tenant =
      data.tenants.find((t) => t.id === id) ??
      (section === "t" && id && data.isAdmin ? undefined : data.tenants[0]);
    current = tenant;
    const tenantId = tenant?.id ?? (section === "t" ? id : undefined);
    body = tenantId ? (
      <TenantView
        key={tenantId}
        me={data}
        tenantId={tenantId}
        tab={tab ?? "overview"}
        rest={rest}
      />
    ) : (
      <NoTenants me={data} />
    );
  }
  return (
    <Shell me={data}>
      <Stack gap={6}>
        {installed !== null && (
          <Callout tone="success">
            The GitHub App is installed.
            {current?.status === "pending" &&
              " New accounts wait for approval; you can set everything up meanwhile."}
            {current && (
              <>
                {" "}
                Next: <a href={`#/t/${current.id}/setup`}>set up CI</a>, and Warmbuild shows the
                change for your workflow.
              </>
            )}
          </Callout>
        )}
        {body}
      </Stack>
    </Shell>
  );
}

function Shell({ me, children }: { readonly me?: Me; readonly children: ReactNode }) {
  const route = useHash();
  const onAdmin = route[0] === "admin";
  const nav = me && me.tenants.length > 0 && (
    <Select
      label="Account"
      hideLabel
      size="sm"
      value={
        route[0] === "t" ? (route[1] ?? "") : route[0] === "admin" ? "" : (me.tenants[0]?.id ?? "")
      }
      onChange={(e) =>
        (window.location.hash = e.target.value ? `#/t/${e.target.value}` : "#/admin")
      }
      options={[
        ...me.tenants.map((t) => ({ value: t.id, label: t.login })),
        ...(me.isAdmin ? [{ value: "", label: "Admin" }] : []),
      ]}
    />
  );
  const actions = (
    <Stack direction="row" gap={1}>
      <HideOnMobile>
        <Stack direction="row" gap={1}>
          {me?.isAdmin && (
            <LinkButton
              variant="ghost"
              size="sm"
              href="#/admin"
              aria-current={onAdmin ? "page" : undefined}
            >
              Admin
            </LinkButton>
          )}
          <LinkButton variant="ghost" size="sm" href="/docs/">
            Docs
          </LinkButton>
        </Stack>
      </HideOnMobile>
      <ThemeToggle />
      {me && (
        <Menu
          label={`Account menu for ${me.user.login}`}
          trigger={<Avatar src={me.user.avatarUrl} login={me.user.login} />}
          heading={
            <>
              Signed in as<b>{me.user.login}</b>
            </>
          }
        >
          {me.isAdmin && (
            <a href="#/admin" aria-current={onAdmin ? "page" : undefined}>
              Admin
            </a>
          )}
          <a href="/docs/">Docs</a>
          <a href="/">Home</a>
          <hr />
          <a href="/auth/logout">Sign out</a>
        </Menu>
      )}
    </Stack>
  );
  return (
    <AppShell nav={nav} actions={actions}>
      {children}
    </AppShell>
  );
}

function NoTenants({ me }: { readonly me: Me }) {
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

const TABS = [
  ["overview", "Overview"],
  ["setup", "Set up CI"],
  ["ci", "CI report"],
  ["team", "Team"],
  ["tokens", "API tokens"],
  ["rules", "Write rules"],
] as const;

function TenantView({
  me,
  tenantId,
  tab,
  rest,
}: {
  readonly me: Me;
  readonly tenantId: string;
  readonly tab: string;
  readonly rest: ReadonlyArray<string>;
}) {
  const tenant = useLoad(() => call((c) => c.account.tenant({ params: { tenantId } })), [tenantId]);
  const summary = me.tenants.find((t) => t.id === tenantId);
  const role = me.isAdmin ? "admin" : (summary?.role ?? "member");
  if (tenant.error?.tag === "NotFound") return <UnknownAccount me={me} />;
  if (tenant.error) return <Problem error={tenant.error} onRetry={tenant.reload} />;
  if (!tenant.data) return <SkeletonCard rows={3} label="Loading the account" />;
  const t = tenant.data;
  return (
    <Stack gap={6}>
      <div>
        <PageHeader
          title={t.login}
          badges={
            <>
              <TenantStatus status={t.status} />
              {!t.installed && <Badge tone="error">App not installed</Badge>}
              {t.accountType === "User" && <Badge>Personal</Badge>}
            </>
          }
        />
        <TabLinks
          label="Account sections"
          current={tab}
          items={TABS.map(([id, label]) => ({ id, label, href: `#/t/${tenantId}/${id}` }))}
        />
      </div>
      {me.invite && role === "admin" && !t.inviteCode && t.status !== "revoked" && (
        <InviteOffer invite={me.invite} tenant={t} onRedeemed={tenant.reload} />
      )}
      {t.status === "pending" && (
        <Callout tone="warning">
          <b>Waiting for approval.</b> Until then the cache answers “not approved” and builds run
          without it. Nothing fails.
        </Callout>
      )}
      {!t.installed && t.status !== "revoked" && (
        <AppMissing login={t.login} installUrl={me.installUrl} />
      )}
      {t.status === "revoked" && (
        <Callout tone="error">
          This account’s access is revoked. Builds run without the cache.
        </Callout>
      )}
      {t.overQuota && (
        <Callout tone="error">
          The {t.overQuota} quota is used up
          {t.overQuota === "storage"
            ? ": reads continue, writes stop"
            : ": the cache is paused"}{" "}
          until usage drops.
        </Callout>
      )}
      {tab === "ci" ? (
        rest.length === 5 && rest[2] === "crash" ? (
          <CrashPage
            tenantId={tenantId}
            repository={rest.slice(0, 2).map(decodeURIComponent).join("/")}
            reportId={Number(rest[3])}
            index={Number(rest[4])}
          />
        ) : (
          <CiTab
            tenantId={tenantId}
            repository={
              rest.length >= 2 ? rest.slice(0, 2).map(decodeURIComponent).join("/") : undefined
            }
          />
        )
      ) : tab === "setup" ? (
        <CiSetup
          tenantId={tenantId}
          role={role}
          actionRef={me.actionRef}
          repository={
            rest.length >= 2 ? rest.slice(0, 2).map(decodeURIComponent).join("/") : undefined
          }
        />
      ) : tab === "team" ? (
        <Team tenantId={tenantId} tenantLogin={t.login} role={role} />
      ) : tab === "tokens" ? (
        <Tokens tenantId={tenantId} role={role} />
      ) : tab === "rules" ? (
        <Rules tenantId={tenantId} role={role} />
      ) : (
        <Overview tenant={t} actionRef={me.actionRef} installUrl={me.installUrl} />
      )}
    </Stack>
  );
}

// A link to an account that does not exist or that this user is not a member of. Retrying cannot
// help, so the page offers the accounts the user has instead.
function UnknownAccount({ me }: { readonly me: Me }) {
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

// The App was uninstalled from the account on GitHub. Without it Warmbuild cannot read the
// account's repositories, so Set up CI, teammates' GitHub access and the cache fill stop working.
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

function CiTab({
  tenantId,
  repository,
}: {
  readonly tenantId: string;
  readonly repository: string | undefined;
}) {
  const repos = useLoad(
    () => call((c) => c.account.repositories({ params: { tenantId } })),
    [tenantId],
  );
  const chosen = repository ?? repos.data?.[0]?.repository;
  const insights = useLoad(
    () =>
      chosen
        ? call((c) => c.account.insights({ params: { tenantId }, query: { repository: chosen } }))
        : Promise.resolve(undefined),
    [tenantId, chosen],
  );
  if (repos.error) return <Problem error={repos.error} onRetry={repos.reload} />;
  if (!repos.data) return <SkeletonCard rows={4} label="Loading repositories" />;
  if (repos.data.length === 0) {
    return (
      <EmptyState
        icon="chart"
        level={2}
        title="No CI reports yet"
        description="After each job, the Action reads Xcode’s build logs and result bundles and uploads a summary: task names, target names, durations, counts and sizes, never source code or logs. Reports appear here after the first job finishes."
        action={
          <LinkButton href="/docs/ci/" size="sm">
            Set up the Action
          </LinkButton>
        }
      />
    );
  }
  const picker = (
    <Select
      width={320}
      label="Repository"
      size="sm"
      value={chosen}
      onChange={(e) =>
        (window.location.hash = `#/t/${tenantId}/ci/${e.target.value.split("/").map(encodeURIComponent).join("/")}`)
      }
      options={repos.data.map((r) => ({
        value: r.repository,
        label: `${r.repository} (${r.reports} reports)`,
      }))}
    />
  );
  if (insights.error)
    return (
      <Stack gap={6}>
        {picker}
        <Problem error={insights.error} onRetry={insights.reload} />
      </Stack>
    );
  if (!insights.data)
    return (
      <Stack gap={6}>
        {picker}
        <SkeletonCard rows={5} label="Loading the CI report" />
      </Stack>
    );
  return <CiInsights key={chosen} insights={insights.data} filters={picker} tenantId={tenantId} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
);
