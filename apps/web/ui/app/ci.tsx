import type { CiReport, FindingView, Insights, JobRow, SelectionView } from "@warmbuild/api";
import { useMemo, useState, type CSSProperties } from "react";

// The CI page: where a repository's CI minutes go, the trend over its jobs, and what to fix.

export const ciDuration = (ms: number) => {
  const s = ms / 1000;
  if (s < 10) return `${s.toFixed(1)} s`;
  if (s < 90) return `${Math.round(s)} s`;
  if (s < 5400) return `${(s / 60).toFixed(s < 600 ? 1 : 0)} min`;
  return `${(s / 3600).toFixed(1)} h`;
};

// The chart's kinds of time, in the order of the categorical palette; the rest folds into Other.
const KINDS = [
  { key: "compile", label: "Compile", parts: ["compile"] },
  { key: "cache", label: "Cache", parts: ["cache"] },
  { key: "assets", label: "Asset catalogs", parts: ["assets"] },
  { key: "link", label: "Link", parts: ["link"] },
  { key: "tests", label: "Tests", parts: ["tests"] },
  { key: "waiting", label: "Waiting", parts: ["waiting"] },
  { key: "other", label: "Other", parts: ["scripts", "other", "outside"] },
] as const;
type Kind = (typeof KINDS)[number]["key"];

const kindsOf = (split: Readonly<Record<string, number>>) =>
  KINDS.map((k) => ({ ...k, ms: k.parts.reduce((a, p) => a + (split[p] ?? 0), 0) }));

const swatch = (key: Kind): CSSProperties => ({ background: `var(--k-${key})` });

const HINTS: Record<Kind, string> = {
  compile: "Swift and C compilation, module builds",
  cache: "Replaying results from the compilation cache",
  assets: "Asset catalogs, storyboards, icons",
  link: "Linking, dSYMs, copying Swift libraries",
  tests: "From the first test to the last",
  waiting: "Simulator boot and launch before the tests, teardown after",
  other: "Build planning, scripts, other build tasks, and job steps outside Xcode",
};

function SplitBar({ split, total }: { split: Readonly<Record<string, number>>; total: number }) {
  const kinds = kindsOf(split).filter((k) => k.ms > 0);
  return (
    <>
      <div className="stack" role="img" aria-label="Median job time by kind of work">
        {kinds.map((k) => (
          <span key={k.key} style={{ ...swatch(k.key), flexGrow: k.ms }} title={`${k.label}: ${ciDuration(k.ms)}`}></span>
        ))}
      </div>
      <table className="legend">
        <tbody>
          {kindsOf(split).map((k) => (
            <tr key={k.key}>
              <td><i style={swatch(k.key)}></i>{k.label}</td>
              <td className="muted small hide-sm">{HINTS[k.key]}</td>
              <td className="num">{ciDuration(k.ms)}</td>
              <td className="num muted">{total > 0 ? `${Math.round((k.ms / total) * 100)}%` : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

const jobLabel = (j: JobRow) => (j.pr !== null ? `PR #${j.pr}` : j.ref.replace(/^refs\/heads\//, ""));

function Trend({ jobs, repository }: { jobs: ReadonlyArray<JobRow>; repository: string }) {
  const ordered = [...jobs].reverse();
  const max = Math.max(1, ...ordered.map((j) => j.wallMs));
  return (
    <>
      <div className="chart trend" role="img" aria-label="Job time by kind of work, oldest to newest">
        {ordered.map((j) => {
          const kinds = kindsOf(j.split).filter((k) => k.ms > 0);
          const sum = kinds.reduce((a, k) => a + k.ms, 0) || 1;
          return (
            <a key={j.id} className="col" href={`https://github.com/${repository}/actions/runs/${j.runId}`} target="_blank" rel="noreferrer">
              <div className="bars" style={{ height: `${(j.wallMs / max) * 100}%` }}>
                {kinds.map((k) => (
                  <span key={k.key} style={{ ...swatch(k.key), flexGrow: k.ms / sum }}></span>
                ))}
              </div>
              <div className="tip">
                <b>{jobLabel(j)}</b> · {j.job} · {new Date(j.createdAt).toLocaleString()}
                <br />
                {ciDuration(j.wallMs)} · {kinds.map((k) => `${k.label} ${ciDuration(k.ms)}`).join(" · ")}
              </div>
            </a>
          );
        })}
      </div>
      <div className="axis">
        <span>{ordered[0] ? new Date(ordered[0].createdAt).toLocaleDateString() : ""}</span>
        <span>max {ciDuration(max)}</span>
        <span>{ordered.at(-1) ? new Date(ordered.at(-1)!.createdAt).toLocaleDateString() : ""}</span>
      </div>
    </>
  );
}

function Finding({ f }: { f: FindingView }) {
  return (
    <div className="finding">
      <div className="row" style={{ justifyContent: "space-between", alignItems: "baseline" }}>
        <h3>{f.title}</h3>
        {f.saveMs !== null && f.saveMs > 0 && <span className="save">save ~{ciDuration(f.saveMs)} per build</span>}
      </div>
      <p>{f.detail}</p>
      <p className="fix"><b>Fix:</b> {f.fix}</p>
      {f.items.length > 0 && (
        <table>
          <tbody>
            {f.items.map((i) => (
              <tr key={i.name}><td><code>{i.name}</code></td><td className="num">{i.value}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

function Latest({ report }: { report: CiReport }) {
  const targets = report.builds
    .flatMap((b) => b.targets)
    .reduce((m, t) => {
      const e = m.get(t.name) ?? { compileMs: 0, hits: 0, misses: 0 };
      m.set(t.name, { compileMs: e.compileMs + t.compileMs, hits: e.hits + t.cacheHits, misses: e.misses + t.cacheMisses });
      return m;
    }, new Map<string, { compileMs: number; hits: number; misses: number }>());
  const slowTargets = [...targets].sort((a, b) => b[1].compileMs - a[1].compileMs).slice(0, 10);
  const tasks = report.builds.flatMap((b) => b.slowTasks).sort((a, b) => b.ms - a.ms).slice(0, 10);
  const tests = report.tests.flatMap((t) => t.cases).sort((a, b) => b.ms - a.ms).slice(0, 10);
  return (
    <div className="card">
      <h2>Latest job</h2>
      <p className="sub">
        {report.job.workflow} / {report.job.job}, {report.job.pr !== null ? `PR #${report.job.pr}` : report.job.ref}, {report.job.xcode || "Xcode ?"}
        {report.problems.length > 0 && ` · ${report.problems.length} file${report.problems.length === 1 ? "" : "s"} could not be read`}
      </p>
      <div className="cols">
        <div>
          <h3>Targets by compile time</h3>
          <table>
            <thead><tr><th>Target</th><th className="num">Task time</th><th className="num">Cache</th></tr></thead>
            <tbody>
              {slowTargets.map(([name, t]) => (
                <tr key={name}><td>{name}</td><td className="num">{ciDuration(t.compileMs)}</td><td className="num">{t.hits + t.misses > 0 ? `${t.hits}/${t.hits + t.misses}` : "–"}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <div>
          <h3>Slowest tasks</h3>
          <table>
            <tbody>
              {tasks.map((t, i) => (
                <tr key={i}><td><span className="muted small">{t.rule}</span> {t.item}</td><td className="num">{ciDuration(t.ms)}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        {tests.length > 0 && (
          <div>
            <h3>Slowest tests</h3>
            <table>
              <tbody>
                {tests.map((t) => (
                  <tr key={t.id}><td><code>{t.id}</code>{t.failures > 0 && <span className="pill pending" style={{ marginLeft: 6 }}>{t.result === "Passed" ? "flaky" : "failed"}</span>}</td><td className="num">{ciDuration(t.ms)}</td></tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

const median = (xs: ReadonlyArray<number>) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

function TestSelection({ s, repository }: { s: SelectionView; repository: string }) {
  return (
    <div className="card">
      <h2>Test selection</h2>
      <p className="sub">
        Pull requests run the tests their change can reach; the default branch runs everything. A miss is a default-branch failure in a test that a pull request merged since the job before skipped.
      </p>
      <div className="tiles">
        <div className="tile"><div className="label">Pull-request jobs</div><div className="value">{s.jobs}</div></div>
        <div className="tile"><div className="label">Median tests run</div><div className="value">{s.ranAll === s.jobs ? "all" : `${Math.round(s.medianShare * 100)}%`}</div></div>
        <div className="tile"><div className="label">Test time saved</div><div className="value">{s.savedMs > 0 ? `~${ciDuration(s.savedMs)}` : "–"}</div></div>
        <div className="tile"><div className="label">Misses</div><div className="value">{s.misses.length} of {s.checkedFailures}</div></div>
      </div>
      <p className="small muted">
        Median {s.medianSelected} of {s.medianTotal} tests per job; {s.ranAll} of {s.jobs} ran everything (a manifest, a resource or many files changed). Saved time is estimated from jobs that ran everything: about {ciDuration(s.savedMsPerJob)} per job.
      </p>
      {s.misses.length > 0 && (
        <table>
          <thead><tr><th>Failed test</th><th>Skipped by</th><th>Failed on</th></tr></thead>
          <tbody>
            {s.misses.map((m) => (
              <tr key={`${m.test}-${m.pr}-${m.runId}`}>
                <td><code>{m.test}</code></td>
                <td><a href={`https://github.com/${repository}/pull/${m.pr}`}>#{m.pr}</a></td>
                <td><a href={`https://github.com/${repository}/actions/runs/${m.runId}`}>{m.sha.slice(0, 7)}</a> · {new Date(m.at).toLocaleDateString()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}

export function CiInsights({ insights }: { insights: Insights }) {
  const jobNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const j of insights.jobs) counts.set(`${j.workflow} / ${j.job}`, (counts.get(`${j.workflow} / ${j.job}`) ?? 0) + 1);
    return [...counts].sort((a, b) => b[1] - a[1]).map(([n]) => n);
  }, [insights]);
  const [job, setJob] = useState("");
  const jobs = job ? insights.jobs.filter((j) => `${j.workflow} / ${j.job}` === job) : insights.jobs;
  const split: Record<string, number> = {};
  for (const k of ["compile", "cache", "assets", "link", "scripts", "other", "tests", "waiting", "outside"]) split[k] = median(jobs.map((j) => j.split[k] ?? 0));
  const total = Object.values(split).reduce((a, b) => a + b, 0);
  const saving = insights.findings.reduce((a, f) => a + (f.saveMs ?? 0), 0);
  const hits = jobs.reduce((a, j) => a + j.cacheHits, 0);
  const misses = jobs.reduce((a, j) => a + j.cacheMisses, 0);

  if (insights.jobs.length === 0) return <div className="card"><h2>No CI reports yet</h2><p className="sub" style={{ margin: 0 }}>The Action uploads one when a job that uses it finishes.</p></div>;
  return (
    <div className="grid">
      {jobNames.length > 1 && (
        <div className="row">
          <label className="small muted" htmlFor="ci-job">Job</label>
          <select id="ci-job" value={job} onChange={(e) => setJob(e.target.value)}>
            <option value="">All jobs</option>
            {jobNames.map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
      )}
      <div className="tiles">
        <div className="tile"><div className="label">Median job</div><div className="value">{ciDuration(median(jobs.map((j) => j.wallMs)))}</div></div>
        <div className="tile"><div className="label">Jobs reported</div><div className="value">{jobs.length}</div></div>
        <div className="tile"><div className="label">Compilation cache hits</div><div className="value">{hits + misses > 0 ? `${Math.round((hits / (hits + misses)) * 100)}%` : "–"}</div></div>
        <div className="tile"><div className="label">Findings could save</div><div className="value">{saving > 0 ? `~${ciDuration(saving)}` : "–"}</div></div>
      </div>
      <div className="card">
        <h2>Where the minutes go</h2>
        <p className="sub">Median per job over the last {jobs.length} job{jobs.length === 1 ? "" : "s"}. Build time that several kinds of work share is split between them.</p>
        <SplitBar split={split} total={total} />
      </div>
      <div className="card">
        <h2>Trend</h2>
        <p className="sub">Each column is one job, oldest to newest; hover for its split, click to open the run.</p>
        <Trend jobs={jobs} repository={insights.repository} />
        <details style={{ marginTop: 12 }}>
          <summary className="small muted">Table</summary>
          <table>
            <thead><tr><th>Job</th><th>Ref</th><th className="num">Time</th><th className="num">Compile</th><th className="num">Tests</th><th className="num">Waiting</th><th className="num">Cache</th><th className="num">Tests passed/failed/flaky</th></tr></thead>
            <tbody>
              {jobs.map((j) => (
                <tr key={j.id}>
                  <td>{new Date(j.createdAt).toLocaleString()}</td>
                  <td>{jobLabel(j)}</td>
                  <td className="num">{ciDuration(j.wallMs)}</td>
                  <td className="num">{ciDuration(j.split.compile ?? 0)}</td>
                  <td className="num">{ciDuration(j.split.tests ?? 0)}</td>
                  <td className="num">{ciDuration(j.split.waiting ?? 0)}</td>
                  <td className="num">{j.cacheHits + j.cacheMisses > 0 ? `${Math.round((j.cacheHits / (j.cacheHits + j.cacheMisses)) * 100)}%` : "–"}</td>
                  <td className="num">{j.passed}/{j.failed}/{j.flaky}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      </div>
      <div className="card">
        <h2>Findings</h2>
        <p className="sub">From the recent jobs of every workflow in this repository, biggest saving first. Each estimate says what it assumes.</p>
        {insights.findings.length === 0 ? <p className="muted small" style={{ margin: 0 }}>Nothing stands out yet.</p> : insights.findings.map((f) => <Finding key={f.kind} f={f} />)}
      </div>
      {insights.selection && <TestSelection s={insights.selection} repository={insights.repository} />}
      {insights.latest && <Latest report={insights.latest} />}
    </div>
  );
}
