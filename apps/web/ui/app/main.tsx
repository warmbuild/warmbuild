import type { Me, TenantSummary } from "@warmbuild/api";
import { StrictMode, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import {
  AppShell,
  Avatar,
  Badge,
  Callout,
  Card,
  EmptyState,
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
import { Overview } from "./overview.tsx";
import { Rules, Tokens } from "./settings.tsx";

function App() {
  const route = useHash();
  const me = useLoad(() => call((c) => c.account.me()), []);

  if (me.error?.tag === "SignedOut") {
    window.location.href = `/auth/github/login?next=${encodeURIComponent("/app/" + window.location.hash)}`;
    return null;
  }
  if (me.error) return <Shell><Problem error={me.error} /></Shell>;
  if (!me.data) return <Shell><SkeletonCard rows={4} label="Loading your account" /></Shell>;

  const data = me.data;
  const installed = new URLSearchParams(window.location.search).get("installed");
  const [section, id, tab, ...rest] = route;
  let body: ReactNode;
  let current: TenantSummary | undefined;
  if (section === "admin" && data.isAdmin) body = <Admin tab={id ?? "tenants"} />;
  else {
    const tenant = data.tenants.find((t) => t.id === id) ?? (section === "t" && id && data.isAdmin ? undefined : data.tenants[0]);
    current = tenant;
    const tenantId = tenant?.id ?? (section === "t" ? id : undefined);
    body = tenantId ? <TenantView key={tenantId} me={data} tenantId={tenantId} tab={tab ?? "overview"} rest={rest} /> : <NoTenants me={data} />;
  }
  return (
    <Shell me={data}>
      <Stack gap={6}>
        {installed !== null && (
          <Callout tone="success">
            The GitHub App is installed.{current?.status === "pending" && " New accounts wait for approval; you can set everything up meanwhile."}
          </Callout>
        )}
        {body}
      </Stack>
    </Shell>
  );
}

function Shell({ me, children }: { readonly me?: Me; readonly children: ReactNode }) {
  const route = useHash();
  const nav = me && me.tenants.length > 0 && (
    <Select
        width={180}
      label="Account"
      hideLabel
      size="sm"
      value={route[0] === "t" ? (route[1] ?? "") : route[0] === "admin" ? "" : (me.tenants[0]?.id ?? "")}
      onChange={(e) => (window.location.hash = e.target.value ? `#/t/${e.target.value}` : "#/admin")}
      options={[...me.tenants.map((t) => ({ value: t.id, label: t.login })), ...(me.isAdmin ? [{ value: "", label: "Admin" }] : [])]}
    />
  );
  const actions = (
    <Stack direction="row" gap={1}>
      {me?.isAdmin && <LinkButton variant="ghost" size="sm" href="#/admin">Admin</LinkButton>}
      <LinkButton variant="ghost" size="sm" href="/docs/">Docs</LinkButton>
      <ThemeToggle />
      {me && (
        <Menu label={`Account menu for ${me.user.login}`} trigger={<Avatar src={me.user.avatarUrl} login={me.user.login} />} heading={`Signed in as ${me.user.login}`}>
          <a href="/">Home</a>
          <a href="/docs/">Docs</a>
          <a href="/auth/logout">Sign out</a>
        </Menu>
      )}
    </Stack>
  );
  return <AppShell nav={nav} actions={actions}>{children}</AppShell>;
}

function NoTenants({ me }: { readonly me: Me }) {
  return (
    <Card title="Install the GitHub App">
      <EmptyState
        title="No account yet"
        description="Warmbuild works per GitHub account: your user or an organisation. Install the app on the account whose repositories build with Xcode. It asks only for metadata, organisation members and your email address."
        action={me.installUrl ? <LinkButton variant="primary" href={me.installUrl}>Install on GitHub</LinkButton> : <Text tone="muted">The GitHub App is not configured for this stage yet.</Text>}
      />
      {me.isAdmin && <Text size="sm"><a className="link" href="#/admin">Go to the admin panel</a></Text>}
    </Card>
  );
}

const TABS = [
  ["overview", "Overview"],
  ["ci", "CI report"],
  ["tokens", "API tokens"],
  ["rules", "Write rules"],
] as const;

function TenantView({ me, tenantId, tab, rest }: { readonly me: Me; readonly tenantId: string; readonly tab: string; readonly rest: ReadonlyArray<string> }) {
  const tenant = useLoad(() => call((c) => c.account.tenant({ params: { tenantId } })), [tenantId]);
  const summary = me.tenants.find((t) => t.id === tenantId);
  const role = me.isAdmin ? "admin" : (summary?.role ?? "member");
  if (tenant.error) return <Problem error={tenant.error} />;
  if (!tenant.data) return <SkeletonCard rows={3} />;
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
            </>
          }
        />
        <TabLinks label="Account sections" current={tab} items={TABS.map(([id, label]) => ({ id, label, href: `#/t/${tenantId}/${id}` }))} />
      </div>
      {t.status === "pending" && (
        <Callout tone="warning">
          <b>Waiting for approval.</b> Until then the cache answers “not approved” and builds run without it. Nothing fails.
        </Callout>
      )}
      {t.status === "revoked" && <Callout tone="error">This account’s access is revoked. Builds run without the cache.</Callout>}
      {t.overQuota && (
        <Callout tone="error">
          The {t.overQuota} quota is used up{t.overQuota === "storage" ? ": reads continue, writes stop" : ": the cache is paused"} until usage drops.
        </Callout>
      )}
      {tab === "ci" ? (
        <CiTab tenantId={tenantId} repository={rest.length === 2 ? rest.map(decodeURIComponent).join("/") : undefined} />
      ) : tab === "tokens" ? (
        <Tokens tenantId={tenantId} role={role} />
      ) : tab === "rules" ? (
        <Rules tenantId={tenantId} role={role} />
      ) : (
        <Overview tenant={t} actionRef={me.actionRef} />
      )}
    </Stack>
  );
}

function CiTab({ tenantId, repository }: { readonly tenantId: string; readonly repository: string | undefined }) {
  const repos = useLoad(() => call((c) => c.account.repositories({ params: { tenantId } })), [tenantId]);
  const chosen = repository ?? repos.data?.[0]?.repository;
  const insights = useLoad(
    () => (chosen ? call((c) => c.account.insights({ params: { tenantId }, query: { repository: chosen } })) : Promise.resolve(undefined)),
    [tenantId, chosen],
  );
  if (repos.error) return <Problem error={repos.error} />;
  if (!repos.data) return <SkeletonCard rows={4} />;
  if (repos.data.length === 0) {
    return (
      <EmptyState
        title="No CI reports yet"
        description="After each job, the Action reads Xcode’s build logs and result bundles and uploads a summary: task names, target names, durations, counts and sizes, never source code or logs. Reports appear here after the first job finishes."
        action={<LinkButton href="/docs/#ci" size="sm">Set up the Action</LinkButton>}
      />
    );
  }
  return (
    <Stack gap={6}>
      <Select
          width={360}
          label="Repository"
          size="sm"
          value={chosen}
          onChange={(e) => (window.location.hash = `#/t/${tenantId}/ci/${e.target.value.split("/").map(encodeURIComponent).join("/")}`)}
          options={repos.data.map((r) => ({ value: r.repository, label: `${r.repository} (${r.reports} reports)` }))}
        />
      {insights.error ? <Problem error={insights.error} /> : insights.data ? <CiInsights key={chosen} insights={insights.data} /> : <SkeletonCard rows={5} />}
    </Stack>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ToastProvider>
      <App />
    </ToastProvider>
  </StrictMode>,
);
