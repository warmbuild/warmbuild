import type { ApiToken, DayStats, Me, Stats, Tenant, TenantSummary, WriteRule } from "@warmbuild/api";
import { StrictMode, useCallback, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { ApiError, call } from "./api.ts";
import { CiInsights } from "./ci.tsx";

const bytes = (n: number) => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1000 && i < units.length - 1) {
    n /= 1000;
    i++;
  }
  return `${n >= 100 || i === 0 ? Math.round(n) : n.toFixed(1)} ${units[i]}`;
};
const duration = (ms: number) => {
  const s = ms / 1000;
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${Math.round(s / 60)} min`;
  return `${(s / 3600).toFixed(1)} h`;
};
const date = (ms: number | null) => (ms === null ? "never" : new Date(ms).toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" }));
const count = (n: number) => Math.round(n).toLocaleString();

const useHash = () => {
  const [hash, setHash] = useState(window.location.hash);
  useEffect(() => {
    const on = () => setHash(window.location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash.replace(/^#\/?/, "").split("/").filter(Boolean);
};

const useLoad = <A,>(load: () => Promise<A>, deps: ReadonlyArray<unknown>) => {
  const [state, setState] = useState<{ data?: A; error?: ApiError }>({});
  const reload = useCallback(() => {
    load().then(
      (data) => setState({ data }),
      (error: ApiError) => setState({ error }),
    );
  }, deps);
  useEffect(reload, [reload]);
  return { ...state, reload };
};

const Pill = ({ status }: { status: string }) => <span className={`pill ${status}`}>{status}</span>;

const Problem = ({ error }: { error: unknown }) => (
  <div className="notice error">{error instanceof Error ? error.message : String(error)}</div>
);

function App() {
  const route = useHash();
  const me = useLoad(() => call((c) => c.account.me()), []);

  if (me.error?.tag === "SignedOut") {
    window.location.href = `/auth/github/login?next=${encodeURIComponent("/app/" + window.location.hash)}`;
    return null;
  }
  if (me.error) return <Shell><Problem error={me.error} /></Shell>;
  if (!me.data) return <Shell><p className="muted">Loading…</p></Shell>;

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
      {installed !== null && (
        <div className="notice ok" style={{ marginBottom: 16 }}>
          The GitHub App is installed.{current?.status === "pending" && " New accounts wait for approval; you can set everything up meanwhile."}
        </div>
      )}
      {body}
    </Shell>
  );
}

function Shell({ me, children }: { me?: Me; children: ReactNode }) {
  const route = useHash();
  return (
    <>
      <header className="wrap bar">
        <a className="logo" href="/"><i></i>Warmbuild</a>
        {me && me.tenants.length > 0 && (
          <select
            aria-label="Account"
            value={route[0] === "t" ? route[1] : route[0] === "admin" ? "" : me.tenants[0]?.id}
            onChange={(e) => (window.location.hash = e.target.value ? `#/t/${e.target.value}` : "#/admin")}
          >
            {me.tenants.map((t) => <option key={t.id} value={t.id}>{t.login}</option>)}
            {me.isAdmin && <option value="">Admin</option>}
          </select>
        )}
        <span className="spacer"></span>
        {me?.isAdmin && <a className="btn small" href="#/admin">Admin</a>}
        {me && <span className="muted small hide-sm">{me.user.login}</span>}
        {me && <a className="btn small" href="/auth/logout">Sign out</a>}
      </header>
      <main className="wrap" style={{ paddingBottom: 48 }}>{children}</main>
    </>
  );
}

function NoTenants({ me }: { me: Me }) {
  return (
    <div className="card">
      <h2>Install the GitHub App</h2>
      <p className="sub">
        Warmbuild works per GitHub account: your user or an organisation. Install the app on the account whose
        repositories build with Xcode. It asks only for metadata, organisation members and your email address.
      </p>
      {me.installUrl ? <a className="btn primary" href={me.installUrl}>Install on GitHub</a> : <p className="muted">The GitHub App is not configured for this stage yet.</p>}
      {me.isAdmin && <p className="small"><a href="#/admin">Go to the admin panel</a></p>}
    </div>
  );
}

function TenantView({ me, tenantId, tab, rest }: { me: Me; tenantId: string; tab: string; rest: ReadonlyArray<string> }) {
  const tenant = useLoad(() => call((c) => c.account.tenant({ params: { tenantId } })), [tenantId]);
  const summary: TenantSummary | undefined = me.tenants.find((t) => t.id === tenantId);
  const role = me.isAdmin ? "admin" : (summary?.role ?? "member");
  if (tenant.error) return <Problem error={tenant.error} />;
  if (!tenant.data) return <p className="muted">Loading…</p>;
  const t = tenant.data;
  const tabs = [["overview", "Overview"], ["ci", "CI report"], ["tokens", "API tokens"], ["rules", "Write rules"]] as const;
  return (
    <div className="grid">
      <div className="row" style={{ marginTop: 8 }}>
        <h1 style={{ margin: 0, fontSize: 24, letterSpacing: "-0.02em" }}>{t.login}</h1>
        <Pill status={t.status} />
        {!t.installed && <span className="pill revoked">app not installed</span>}
      </div>
      {t.status === "pending" && (
        <div className="notice">
          Waiting for approval. Until then the cache answers “not approved” and builds run without it. Nothing fails.
        </div>
      )}
      {t.status === "revoked" && <div className="notice error">This account’s access is revoked. Builds run without the cache.</div>}
      {t.overQuota && <div className="notice error">The {t.overQuota} quota is used up{t.overQuota === "storage" ? ": reads continue, writes stop" : ": the cache is paused"} until usage drops.</div>}
      <nav className="tabs">
        {tabs.map(([key, label]) => (
          <a key={key} className={tab === key ? "on" : ""} href={`#/t/${tenantId}/${key}`}>{label}</a>
        ))}
      </nav>
      {tab === "ci" ? <CiTab tenantId={tenantId} repository={rest.length === 2 ? rest.map(decodeURIComponent).join("/") : undefined} /> : tab === "tokens" ? <Tokens tenantId={tenantId} role={role} /> : tab === "rules" ? <Rules tenantId={tenantId} role={role} /> : <Overview tenant={t} actionRef={me.actionRef} />}
    </div>
  );
}

function CiTab({ tenantId, repository }: { tenantId: string; repository: string | undefined }) {
  const repos = useLoad(() => call((c) => c.account.repositories({ params: { tenantId } })), [tenantId]);
  const chosen = repository ?? repos.data?.[0]?.repository;
  const insights = useLoad(
    () => (chosen ? call((c) => c.account.insights({ params: { tenantId }, query: { repository: chosen } })) : Promise.resolve(undefined)),
    [tenantId, chosen],
  );
  if (repos.error) return <Problem error={repos.error} />;
  if (!repos.data) return <p className="muted">Loading…</p>;
  if (repos.data.length === 0) {
    return (
      <div className="card">
        <h2>Where your CI minutes go</h2>
        <p className="sub" style={{ margin: 0 }}>
          After each job, the Action reads Xcode’s build logs and result bundles and uploads a summary: task names, target
          names, durations, counts and sizes, never source code or logs. Reports appear here after the first job finishes.
        </p>
      </div>
    );
  }
  return (
    <div className="grid">
      <div className="row">
        <label className="small muted" htmlFor="ci-repo">Repository</label>
        <select id="ci-repo" value={chosen} onChange={(e) => (window.location.hash = `#/t/${tenantId}/ci/${e.target.value.split("/").map(encodeURIComponent).join("/")}`)}>
          {repos.data.map((r) => <option key={r.repository} value={r.repository}>{r.repository} ({r.reports})</option>)}
        </select>
      </div>
      {insights.error ? <Problem error={insights.error} /> : insights.data ? <CiInsights key={chosen} insights={insights.data} /> : <p className="muted">Loading…</p>}
    </div>
  );
}

function Overview({ tenant, actionRef }: { tenant: Tenant; actionRef: string }) {
  const stats = useLoad(() => call((c) => c.account.stats({ params: { tenantId: tenant.id } })), [tenant.id]);
  return (
    <div className="grid">
      <div className="card">
        <h2>Add one line to your workflow</h2>
        <p className="sub">Put the step before <code>xcodebuild</code>. The job needs <code>id-token: write</code> to sign in.</p>
        <pre><code>{`permissions:
  id-token: write
  contents: read
steps:
  - uses: actions/checkout@v5
  - uses: ${actionRef}
  - run: xcodebuild build -scheme App -destination 'generic/platform=iOS Simulator'`}</code></pre>
        <p className="small muted" style={{ marginBottom: 0 }}>
          By default, pushes to each repository’s default branch write to the cache and everything else only reads.
          Change that under Write rules.
        </p>
      </div>
      {stats.error ? <Problem error={stats.error} /> : stats.data ? <StatsView stats={stats.data} /> : <p className="muted">Loading stats…</p>}
      <Usage tenant={tenant} />
    </div>
  );
}

function StatsView({ stats }: { stats: Stats }) {
  if (!stats.available) return <div className="card"><h2>Builds</h2><p className="sub" style={{ margin: 0 }}>Build statistics are not available on this stage yet.</p></div>;
  const total = stats.days.reduce(
    (a, d) => ({ builds: a.builds + d.builds, hits: a.hits + d.hits, misses: a.misses + d.misses, down: a.down + d.bytesDown }),
    { builds: 0, hits: 0, misses: 0, down: 0 },
  );
  const rate = total.hits + total.misses > 0 ? total.hits / (total.hits + total.misses) : 0;
  return (
    <div className="grid">
      <div className="tiles">
        <Tile label="Builds, last 30 days" value={count(total.builds)} />
        <Tile label="Cache hit rate" value={total.hits + total.misses > 0 ? `${Math.round(rate * 100)}%` : "–"} />
        <Tile label="Downloaded" value={bytes(total.down)} />
        <Tile label="Time saved (estimate)" value={duration(stats.timeSavedMs)} />
      </div>
      <div className="card">
        <h2>Builds per day</h2>
        <p className="sub">Hover a day for its hits and misses.</p>
        {stats.days.length === 0 ? <p className="muted small" style={{ margin: 0 }}>No builds yet.</p> : <DayChart days={stats.days} />}
      </div>
    </div>
  );
}

function DayChart({ days }: { days: ReadonlyArray<DayStats> }) {
  const max = Math.max(1, ...days.map((d) => d.builds));
  return (
    <>
      <div className="chart" role="img" aria-label="Builds per day">
        {days.map((d) => (
          <div key={d.day} className="col">
            <span style={{ height: `${(d.builds / max) * 100}%` }}></span>
            <div className="tip">
              {d.day}: {count(d.builds)} builds · {count(d.hits)} hits · {count(d.misses)} misses
            </div>
          </div>
        ))}
      </div>
      <div className="axis"><span>{days[0]?.day}</span><span>max {count(max)}</span><span>{days.at(-1)?.day}</span></div>
      <details style={{ marginTop: 12 }}>
        <summary className="small muted">Table</summary>
        <table>
          <thead><tr><th>Day</th><th className="num">Builds</th><th className="num">Hits</th><th className="num">Misses</th><th className="num">Downloaded</th></tr></thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.day}><td>{d.day}</td><td className="num">{count(d.builds)}</td><td className="num">{count(d.hits)}</td><td className="num">{count(d.misses)}</td><td className="num">{bytes(d.bytesDown)}</td></tr>
            ))}
          </tbody>
        </table>
      </details>
    </>
  );
}

const Tile = ({ label, value }: { label: string; value: string }) => (
  <div className="tile"><div className="label">{label}</div><div className="value">{value}</div></div>
);

function Usage({ tenant }: { tenant: Tenant }) {
  const rows = [
    ["Storage (written, 14 days)", tenant.usage.storageBytes, tenant.quotas.storageBytes, bytes],
    ["Downloads this month", tenant.usage.egressBytes, tenant.quotas.egressBytes, bytes],
    ["Operations this month", tenant.usage.ops, tenant.quotas.ops, count],
  ] as const;
  return (
    <div className="card">
      <h2>Quotas</h2>
      <p className="sub">{tenant.usageSweptAt ? `Updated ${new Date(tenant.usageSweptAt).toLocaleString()}.` : "Usage has not been measured yet."}</p>
      <table>
        <tbody>
          {rows.map(([label, used, quota, fmt]) => (
            <tr key={label}><td>{label}</td><td className="num">{fmt(used)} of {fmt(quota)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Tokens({ tenantId, role }: { tenantId: string; role: "admin" | "member" }) {
  const tokens = useLoad(() => call((c) => c.account.tokens({ params: { tenantId } })), [tenantId]);
  const [name, setName] = useState("");
  const [canWrite, setCanWrite] = useState(false);
  const [days, setDays] = useState("90");
  const [created, setCreated] = useState<string>();
  const [error, setError] = useState<unknown>();
  const create = async () => {
    setError(undefined);
    try {
      const r = await call((c) =>
        c.account.createToken({ params: { tenantId }, payload: { name: name.trim(), canWrite, expiresInDays: days === "never" ? null : Number(days) } }),
      );
      setCreated(r.token);
      setName("");
      tokens.reload();
    } catch (e) {
      setError(e);
    }
  };
  const revoke = async (t: ApiToken) => {
    if (!window.confirm(`Revoke “${t.name}”? Anything using it stops reading the cache.`)) return;
    try {
      await call((c) => c.account.revokeToken({ params: { tenantId, tokenId: t.id } }));
      tokens.reload();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="grid">
      <div className="card">
        <h2>New API token</h2>
        <p className="sub">
          For Macs and runners without GitHub OIDC: set <code>WARMBUILD_TOKEN</code>, or run <code>warmbuild login</code>.
          Tokens read only unless an account admin creates them with write access.
        </p>
        <div className="row">
          <input aria-label="Token name" placeholder="Name, e.g. my laptop" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
          <select aria-label="Expires" value={days} onChange={(e) => setDays(e.target.value)}>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
            <option value="365">1 year</option>
            <option value="never">No expiry</option>
          </select>
          {role === "admin" && (
            <label className="row small"><input type="checkbox" checked={canWrite} onChange={(e) => setCanWrite(e.target.checked)} /> can write</label>
          )}
          <button className="btn primary" disabled={!name.trim()} onClick={create}>Create</button>
        </div>
        {created && (
          <div style={{ marginTop: 14 }}>
            <p className="small" style={{ margin: "0 0 6px" }}>Copy it now. Warmbuild keeps only its hash and can’t show it again.</p>
            <div className="secret">{created}</div>
          </div>
        )}
        {error !== undefined && <div style={{ marginTop: 12 }}><Problem error={error} /></div>}
      </div>
      <div className="card">
        <h2>Active tokens</h2>
        {tokens.error ? <Problem error={tokens.error} /> : !tokens.data ? <p className="muted">Loading…</p> : tokens.data.length === 0 ? (
          <p className="muted small" style={{ margin: 0 }}>No tokens yet.</p>
        ) : (
          <table>
            <thead><tr><th>Name</th><th>Access</th><th className="hide-sm">Created by</th><th className="hide-sm">Last used</th><th>Expires</th><th></th></tr></thead>
            <tbody>
              {tokens.data.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td>{t.canWrite ? "read + write" : "read"}</td>
                  <td className="hide-sm">{t.createdBy}</td>
                  <td className="hide-sm">{date(t.lastUsedAt)}</td>
                  <td>{t.expiresAt ? date(t.expiresAt) : "never"}</td>
                  <td className="num">{role === "admin" && <button className="btn small danger" onClick={() => revoke(t)}>Revoke</button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function Rules({ tenantId, role }: { tenantId: string; role: "admin" | "member" }) {
  const rules = useLoad(() => call((c) => c.account.rules({ params: { tenantId } })), [tenantId]);
  const [draft, setDraft] = useState<Array<WriteRule>>();
  const [message, setMessage] = useState<{ ok: boolean; text: string }>();
  useEffect(() => {
    if (rules.data) setDraft([...rules.data.rules]);
  }, [rules.data]);
  if (rules.error) return <Problem error={rules.error} />;
  if (!draft) return <p className="muted">Loading…</p>;
  const editable = role === "admin";
  const set = (i: number, patch: Partial<WriteRule>) => setDraft(draft.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const save = async () => {
    try {
      await call((c) => c.account.setRules({ params: { tenantId }, payload: { rules: draft.map((r) => ({ repository: r.repository.trim(), ref: r.ref.trim() })) } }));
      setMessage({ ok: true, text: "Saved. The cache applies new rules within a minute." });
      rules.reload();
    } catch (e) {
      setMessage({ ok: false, text: e instanceof Error ? e.message : String(e) });
    }
  };
  return (
    <div className="card">
      <h2>Who writes to the cache</h2>
      <p className="sub">
        A CI run writes when a rule matches its repository and ref; every other run only reads. Pull requests never
        write. <code>@default</code> means the repository’s default branch, and <code>*</code> matches anything.
        With no rules, each repository’s default branch writes.
      </p>
      {draft.length === 0 && <p className="small muted">No rules: the default applies (<code>*</code> on <code>@default</code>).</p>}
      {draft.map((r, i) => (
        <div key={i} className="row" style={{ marginBottom: 8 }}>
          <input aria-label="Repository" value={r.repository} disabled={!editable} onChange={(e) => set(i, { repository: e.target.value })} placeholder="owner/repo or owner/*" />
          <input aria-label="Ref" value={r.ref} disabled={!editable} onChange={(e) => set(i, { ref: e.target.value })} placeholder="@default or refs/heads/release/*" />
          {editable && <button className="btn small" onClick={() => setDraft(draft.filter((_, j) => j !== i))}>Remove</button>}
        </div>
      ))}
      {editable ? (
        <div className="row" style={{ marginTop: 12 }}>
          <button className="btn" onClick={() => setDraft([...draft, { repository: "*", ref: "@default" }])}>Add rule</button>
          <button className="btn primary" onClick={save}>Save</button>
        </div>
      ) : (
        <p className="small muted">Only an admin of the account can change these.</p>
      )}
      {message && <div className={`notice ${message.ok ? "ok" : "error"}`} style={{ marginTop: 12 }}>{message.text}</div>}
    </div>
  );
}

const GB = 1e9;

function Admin({ tab }: { tab: string }) {
  return (
    <div className="grid">
      <h1 style={{ margin: "8px 0 0", fontSize: 24 }}>Admin</h1>
      <nav className="tabs">
        <a className={tab === "tenants" ? "on" : ""} href="#/admin/tenants">Accounts</a>
        <a className={tab === "audit" ? "on" : ""} href="#/admin/audit">Audit log</a>
      </nav>
      {tab === "audit" ? <Audit /> : <AdminTenants />}
    </div>
  );
}

function AdminTenants() {
  const tenants = useLoad(() => call((c) => c.admin.tenants()), []);
  const [editing, setEditing] = useState<string>();
  const [error, setError] = useState<unknown>();
  const act = async (f: () => Promise<unknown>) => {
    setError(undefined);
    try {
      await f();
      tenants.reload();
    } catch (e) {
      setError(e);
    }
  };
  if (tenants.error) return <Problem error={tenants.error} />;
  if (!tenants.data) return <p className="muted">Loading…</p>;
  return (
    <div className="card">
      {error !== undefined && <div style={{ marginBottom: 12 }}><Problem error={error} /></div>}
      <table>
        <thead><tr><th>Account</th><th>Status</th><th className="num hide-sm">Members</th><th className="hide-sm">Usage this month</th><th></th></tr></thead>
        <tbody>
          {tenants.data.map((t) => (
            <tr key={t.id}>
              <td>
                <a href={`#/t/${t.id}`}>{t.login}</a>
                <div className="small muted">{t.accountType}{t.installed ? "" : " · not installed"}{t.overQuota ? ` · over ${t.overQuota}` : ""}</div>
                {editing === t.id && <QuotaForm tenant={t} onDone={() => { setEditing(undefined); tenants.reload(); }} />}
              </td>
              <td><Pill status={t.status} /></td>
              <td className="num hide-sm">{t.members}</td>
              <td className="hide-sm small">{bytes(t.usage.egressBytes)} / {bytes(t.quotas.egressBytes)}</td>
              <td className="num">
                <div className="row" style={{ justifyContent: "flex-end" }}>
                  {t.status !== "approved" && (
                    <button className="btn small primary" onClick={() => act(() => call((c) => c.admin.setStatus({ params: { tenantId: t.id }, payload: { status: "approved" } })))}>Approve</button>
                  )}
                  {t.status === "approved" && (
                    <button
                      className="btn small danger"
                      onClick={() => window.confirm(`Revoke ${t.login}? Its builds continue without the cache.`) && act(() => call((c) => c.admin.setStatus({ params: { tenantId: t.id }, payload: { status: "revoked" } })))}
                    >
                      Revoke
                    </button>
                  )}
                  <button className="btn small" onClick={() => setEditing(editing === t.id ? undefined : t.id)}>Quotas</button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {tenants.data.length === 0 && <p className="muted small">No accounts have installed the app yet.</p>}
    </div>
  );
}

function QuotaForm({ tenant, onDone }: { tenant: Tenant; onDone: () => void }) {
  const [storage, setStorage] = useState(String(tenant.quotas.storageBytes / GB));
  const [egress, setEgress] = useState(String(tenant.quotas.egressBytes / GB));
  const [ops, setOps] = useState(String(tenant.quotas.ops / 1e6));
  const [error, setError] = useState<unknown>();
  const save = async () => {
    try {
      await call((c) =>
        c.admin.setQuotas({ params: { tenantId: tenant.id }, payload: { storageBytes: Number(storage) * GB, egressBytes: Number(egress) * GB, ops: Math.round(Number(ops) * 1e6) } }),
      );
      onDone();
    } catch (e) {
      setError(e);
    }
  };
  return (
    <div className="row small" style={{ marginTop: 8 }}>
      <label>Storage GB <input style={{ width: 80 }} value={storage} onChange={(e) => setStorage(e.target.value)} /></label>
      <label>Egress GB/month <input style={{ width: 80 }} value={egress} onChange={(e) => setEgress(e.target.value)} /></label>
      <label>Ops M/month <input style={{ width: 70 }} value={ops} onChange={(e) => setOps(e.target.value)} /></label>
      <button className="btn small primary" onClick={save}>Save</button>
      {error !== undefined && <Problem error={error} />}
    </div>
  );
}

function Audit() {
  const audit = useLoad(() => call((c) => c.admin.audit()), []);
  if (audit.error) return <Problem error={audit.error} />;
  if (!audit.data) return <p className="muted">Loading…</p>;
  return (
    <div className="card">
      <table>
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th className="hide-sm">Detail</th></tr></thead>
        <tbody>
          {audit.data.map((e) => (
            <tr key={e.id}>
              <td className="small">{new Date(e.at).toLocaleString()}</td>
              <td>{e.adminId}</td>
              <td>{e.action}{e.tenantId ? <span className="muted"> · {e.tenantId}</span> : null}</td>
              <td className="hide-sm small muted"><code>{e.detail}</code></td>
            </tr>
          ))}
        </tbody>
      </table>
      {audit.data.length === 0 && <p className="muted small">Nothing yet.</p>}
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
