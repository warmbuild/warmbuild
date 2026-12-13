# Architecture

Warmbuild is a remote compilation cache for Xcode 26+. Xcode's compilation caching talks to a
local gRPC service (LLVM's `CASDBService` and `KeyValueDB`) through
`COMPILATION_CACHE_REMOTE_SERVICE_PATH`. Warmbuild's client is that service; it keeps a local tier
and talks to the cache API on Cloudflare.

```
xcodebuild ──gRPC/unix socket──▶ warmbuild client ──HTTPS batches──▶ cache-api Worker ──▶ edge cache
                                  (local tier dir)                     (session auth)      R2, nearest region
                                                                                           R2, other regions
dashboard / admin ──▶ web Worker ──▶ D1 (tenants, tokens, rules, audit)   GitHub App (login, installs)
```

## Packages

| Path               | What                                                                                                                                                                                   |
| ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/api`     | The contract: `CacheApi` (Effect `HttpApi` + `Schema`) and the binary batch format (`protocol.ts`). Server, client and tests share it.                                                 |
| `apps/cli`         | The `warmbuild` command, bundled into `apps/cli/dist/warmbuild.mjs`; its libraries are `packages/cli/*` (core, auth, xcode, cas, crash, selection, typecheck, testcache, report, dev). |
| `apps/action`      | The GitHub Action (`action.yml`, `src/`, the bundled client in `client/`, `test-cache/`, `step-cache/`), published as a copy to `warmbuild/action`.                                    |
| `apps/cache-api`   | The hot-path Worker: session exchange, batch get/put, usage.                                                                                                                           |
| `apps/web`         | The web Worker: GitHub login, dashboard API, webhooks. Serves the site and the dashboard as static assets.                                                                             |
| `apps/site`        | The static pages: landing, docs, guides, CI checkup.                                                                                                                                   |
| `apps/dashboard`   | The dashboard and admin panel at `/app/` (React).                                                                                                                                      |
| `apps/mcp`         | The MCP server for coding agents (docs/mcp.md).                                                                                                                                        |
| `packages/backend` | Worker-side shared code: D1 tenant directory, crypto helpers, GitHub App tokens.                                                                                                       |
| `packages/ui`      | Design tokens, fonts and the React primitives (`@warmbuild/ui`).                                                                                                                       |
| `packages/content` | Page text and data (setup steps, pricing, benchmarks, docs and guide lists, SEO) shared by the site, dashboard, MCP server and web Worker (`@warmbuild/content`).                      |
| `e2e`              | The built client against the cache-api Worker in Miniflare.                                                                                                                            |
| `alchemy.run.ts`   | All infrastructure (Alchemy v2).                                                                                                                                                       |

## Store layout

- Object ids are the sha256 of the object's encoding: reference count, each reference as length +
  id, then the payload (`encodeObject`). Anyone holding the bytes can check them against the id.
- R2 keys: `t/<tenantId>/o/<id>` (objects), `t/<tenantId>/k/<sha256(key)>` (action-cache entries),
  `t/<tenantId>/b/<sha256(key)>` (bundles). Tenants never share keys; there is no cross-tenant
  dedupe.
- Xcode's value is one protobuf message (`value`) that names each output by the digest of Xcode's
  own store and by the 32-byte id this server gave the object; its schema is not public, so the
  client takes every place that reads as such an id field and keeps those that name a stored
  object (`namedObjectIds` in `packages/cli/cas/src/cas-keys.ts`).
- On a remote hit the client fetches the objects the entry names, and what they reference,
  without waiting for Xcode to ask for them one after another.
- **Packing.** The client uploads an object as one byte naming the packing and the object
  compressed with zstd, or as it is when that saves nothing (`packing.ts`, `PutPacked`, R2 key
  `t/<tenantId>/z/<id>`). Compiler outputs about halve. The API cannot check a packed object
  against its id; the client checks every one it reads, after unpacking. Entries of packing
  clients are stored under a hash of their own (`entryKey` in `packages/cli/cas/src/cas-keys.ts`), so a client that does
  not pack never finds an entry whose objects it cannot read.
- **Preload.** When a CI build stops, a session that may write stores the list of the entries the
  build found or wrote, as a list (`GetList`/`PutList`, kind `l`) under a key made of the
  repository, the workflow, the build's name (the job's id, or the Action's `build` input for a
  matrix) and the ref. Those names can be guessed, so the API, not the key, guards a list: it
  stores it under the session's own repository and the key, serves it to sessions of that
  repository only, and denies sessions without one (developers' tokens). The next
  build of that name reads the list when the server starts (its own ref's, else the pull
  request's base branch's, else the default branch's) and fetches every listed entry with its
  objects while Xcode is still planning, so lookups are answered from the runner's disk
  (`preload.ts`).
- Requests are small and many: a Worker waits for at most six store reads at once, so reads go
  six to a request. Three kinds of request have separate limits and never share one: reads a
  compile waits for, the preload's reads, and uploads. The API answers a request when all of its
  operations are done, so a compile's read never waits for an upload or for the preload.
- The API still serves **bundles** (`t/<tenantId>/b/`, an entry with its objects in one read) to
  clients older than the preload; this client neither writes nor reads them. They made a fresh
  runner slower: every object was uploaded and stored twice, and downloaded again in each bundle
  that named it.

## The hot path

`POST /v1/batch` carries up to 128 operations (get/put object, KV entry, bundle) in one binary body
(`protocol.ts`). Per batch the Worker:

1. verifies the session token (HMAC, expiry) and reads the tenant record from an in-isolate cache
   (60 s TTL, one D1 read on a miss): unknown, pending or revoked → 403 `NotApproved`; egress or
   ops quota used up → 429; the kill switch → 503. No D1 otherwise.
2. runs the operations with bounded concurrency. Reads stop adding bodies past 32 MB; the rest
   answer `Deferred` and the client asks again.
3. writes one Analytics Engine row (counters below).

Read order for objects and bundles: auth → Workers Cache API (per colo; key carries the tenant) →
the nearest region bucket → the tenant's other regions. KV entries skip the edge cache (they can be
replaced). The Cache API is a no-op on `*.workers.dev`, so each stage serves the Worker on a custom
domain.

## Hostnames

Set per stage in `alchemy.run.ts` (overridable with `DOMAIN_ZONE`, `CACHE_API_HOSTNAME`,
`WEB_HOSTNAME`). Prod is on the apex, dev on one-level subdomains (the free Universal SSL
certificate covers `warmbuild.dev` and `*.warmbuild.dev` only):

| Stage | Cache API                 | Web                 | MCP                     |
| ----- | ------------------------- | ------------------- | ----------------------- |
| dev   | `cache-dev.warmbuild.dev` | `dev.warmbuild.dev` | `mcp-dev.warmbuild.dev` |
| prod  | `cache.warmbuild.dev`     | `warmbuild.dev`     | `mcp.warmbuild.dev`     |

Other stages have only their `*.workers.dev` URLs.

## Regions

A tenant has an ordered list of store regions (`tenants.regions`, default `["enam"]`). Each region
is one R2 bucket, `warmbuild-store-<region>-<stage>`, bound as `STORE_<REGION>`.

1. **Now:** only ENAM is deployed (GitHub-hosted runners are in the US). Edge cache + batching.
2. **Lazy replication (in place, idle with one region):** a request reads the region on its
   continent first (`request.cf.continent`: NA → ENAM, EU → WEUR, AS → APAC, OC → OC, else the
   tenant's first region), then the others. An object or bundle found in another region is
   returned and copied to the nearest one in `waitUntil`. A bare KV entry is not copied: it may
   name objects that region lacks. Unit-tested in `apps/cache-api/test/expiry.test.ts`.
3. **Write replication (to build):** writes go to the nearest region and are acknowledged there.
   A Cloudflare Queue then copies them to the tenant's other regions with retries, objects and
   bundles first, KV entries last, so a KV entry never lands in a region before its objects.
   To add a region: add it to `regions` in `alchemy.run.ts`, deploy, then add it to a tenant's list.

## Auth

- **CI:** the GitHub Action requests an OIDC token with audience `warmbuild` and exchanges it at
  `POST /v1/session`. The Worker checks issuer, audience, expiry and the RS256 signature against
  GitHub's JWKS (cached in memory for an hour, refetched on an unknown key id). The tenant is the
  `repository_owner_id`. The session token lasts up to 2 hours.
- **Write permission:** a session writes when one of the tenant's write rules matches its
  repository and ref. With no rules: every repository's default branch (looked up through the
  GitHub App installation; `main`/`master` when unknown). Only `push`, `schedule`,
  `workflow_dispatch` and `merge_group` sessions may write: `pull_request_target`, `workflow_run`
  and `issue_comment` run on the default branch's ref but can build a pull request's code, and
  events GitHub adds later start read-only. Everything else is read-only.
- **Humans:** GitHub App login on the web Worker; `warmbuild` CLI with an API token from the
  dashboard (`WARMBUILD_TOKEN`), stored as a sha256 hash, read-only unless created for writing.
  A token's `scope` is `account` (members) or `repositories` (team access, below): the exchange
  then needs a live `repo_access` row of its user on the tenant and no `access_blocks` row, never
  grants write, and puts the repositories in the session (`repositories`), which limits the
  reports routes to them. Cache objects stay per tenant: keys are content hashes, so a
  repository token fetches only results for inputs it already has. The one thing stored under
  guessable names, a build's preload list, is kept per repository by the API (above).

## Client

- **Two tiers.** Every put lands in the local directory first; reads go local → remote. A read-only
  build can read back what it wrote in the same build.
- **Batching.** Each operation is an Effect `Request`; a `RequestResolver` collects concurrent ones
  for 5 ms and sends them in batches of ≤128 ops / 16 MB, at most 16 HTTP requests in flight
  (`Semaphore`).
- **Never break a build.** Per-request timeout, two retries, then a miss or a lost write. Not
  approved / over quota / switched off: the remote tier is off for 5 minutes, the build goes on
  locally. If the client cannot start, the Action outputs no cache flags.
- **Ordering.** A KV entry is uploaded only after every object it names is uploaded; if any upload failed, the entry is not written.
- **Paths.** Cache keys must not depend on where a checkout lives, so the compiler maps the
  checkout to `/tmp/warmbuild/src` (and build products to `/tmp/warmbuild/derived/…`), and the
  Action / `warmbuild run` symlinks `/tmp/warmbuild/src` to the checkout. `#filePath`, `#file` and
  debug info then name real files, so tests that read or write next to their sources work. A stale
  link is replaced; a real directory at that path is never touched. The mapping never depends on
  the link: when it cannot be made (a sandbox that may not write to `/tmp`, another user's folder)
  the build still maps the checkout and hits what CI filled, and only `#filePath` and the debugger
  look in `/tmp/warmbuild/src` (#178). Xcode's own project prefix mapping is off: it maps the project
  to a path that does not exist. One build per machine at a time: two concurrent checkouts on one
  Mac would fight over the link.
- **Xcode 26 and Swift.** The Swift compiler of Xcode 26 (6.2 and 6.3) crashes while it records a
  diagnostic for the cache when a map renames a source file: it looks the batch's files up by
  their mapped names, and dies (`bad_optional_access`) when the batch's first file has a
  diagnostic and another has none. The build fails without the message. Xcode 27's compiler is
  fixed (`lib/Frontend/CachedDiagnostics.cpp`, `addInputsToSourceMgr`). So for Xcode 26
  (`XCODE_VERSION_MAJOR` 2600) Swift gets only the maps that cover no source file (build products
  and the module cache), and its keys depend on where the checkout and DerivedData are: a CI
  runner, which always builds at the same paths, still hits; another worktree or another
  developer's checkout does not, for Swift. Clang keeps every map. The choice is made by the
  xcconfig itself (`packages/cli/xcode/src/flags.ts`), so a Mac that switches Xcodes gets the right one per build.
- **Developers' Macs** ([dev-cache.md](dev-cache.md)). `warmbuild start` without `--socket`
  installs a LaunchAgent that runs `daemon`: the supervised server (read-only unless `--write`),
  `~/.warmbuild/warmbuild.xcconfig` (enabled only while the server answers, emptied when it stops),
  the one linked checkout mapped to `/tmp/warmbuild/src` (as in CI; several would collide when
  Xcode maps paths back), and the last
  build's counters (a burst of cache traffic after 20 s of quiet) for `warmbuild status`.
- **Supervision.** `warmbuild start` launches `supervise`, which restarts a crashed `serve` with
  backoff on the same socket and directory.

## Usage (Analytics Engine)

Dataset `warmbuild_<stage>_usage`, one row per batch, session exchange or build report.
Index: tenant id. Blobs: kind, tenant id, repository, ref, build (`repo/run_id/attempt`), subject,
pool (`open-source` when the OIDC token's `repository_visibility` is `public`, else `standard`;
empty on rows written before the column existed).
Doubles, in order: ops, objectGets, objectHits, objectPuts, kvGets, kvHits, kvPuts, bundleGets,
bundleHits, bundlePuts, r2Reads, r2Writes, edgeHits, bytesIn, bytesOut, hits, misses, durationMs,
denied, invalid. On a batch row, bytesIn is the bytes the store kept, without objects it had
already (rows before 23 November 2026 count every write); on a build row, the client's upload.
Analytics Engine takes at most 20 doubles, so there is no room for a new column.
The README badge (`GET /badge/<owner>/<repo>.svg` on the web Worker,
`apps/web/src/badge/badge.ts`) reads build rows of the `open-source` pool only, hits over
hits plus misses for the last 14 days, and keeps each badge in the Workers cache for an hour. R2 reads per build = sum of `r2Reads` over rows with that build.

## Quotas

`sweepQuotas` (`packages/backend/src/quota-sweep.ts`) reads the usage dataset through Analytics
Engine's SQL API: bytes stored in the last 14 days (storage, batch rows' `bytesIn`: a write of an
object the store has already costs nothing), bytes read and operations since the
start of the month (egress, ops). It writes them to `tenants.usage_*` and sets `over_quota`.
Egress or ops over quota stop the tenant's cache (429), storage stops only its writes. It runs from
a cron trigger on the web Worker and needs an Analytics read token.

## CI report

Where a CI job's minutes go, from files Xcode writes anyway. The Action's post step runs
`warmbuild ci-report` after the cache server stops:

- **Build logs.** Every `Logs/Build/*.xcactivitylog` written since the main step, in DerivedData
  below `$RUNNER_TEMP`, `~/Library/Developer/Xcode/DerivedData` and the checkout (so
  `-derivedDataPath` anywhere there is found). `packages/cli/xcode/src/activity-log.ts` reads the gzipped SLF0 format
  (format 12, Xcode 26) into a flat list of sections; a log Xcode had not finished is read up to
  its last complete task. Each top-level section is a task: its rule (`SwiftCompile`, `Ld`,
  `CompileAssetCatalogVariant`…, the first word of its signature), its target (`in target '…'`),
  its wall-clock time (the `TaskMetrics` attachment) and, for compile tasks, `Cache hit` or
  `Cache miss` (the first line of its text, the same lines xcodebuild prints). `xcodebuild build`
  (unlike `test`) leaves no `.xcactivitylog` behind, only the build log inside a result bundle when
  given `-resultBundlePath`; `get log --type build` has the same tasks, which `packages/cli/report/src/build/summary.ts`
  reads too. A test bundle's build log repeats its `.xcactivitylog` and is counted once.
- **Kinds of work** (`packages/cli/report/src/build/summary.ts`): compile, cache (cache hits, key queries, materializing),
  assets, link, scripts, other. Per kind: task time (parallel tasks each count), wall time (some
  task of the kind ran), sole time (only that kind ran; about what the build saves without it) and
  share (the build's wall time, time shared between kinds split evenly, idle time as other), so
  the shares add up to the build.
  On a build served from the cache the compile kind is mostly Xcode planning the Swift modules
  and scanning dependencies (`SwiftDriver`, `SwiftDriverJobDiscovery`, `ScanDependencies`), which
  no cache spares; the summary says how much of the row that is.
- **Compiler crashes.** A stack dump of `swift-frontend` in a compile task's text
  (`compiler-crash.ts`): the innermost statement it was type-checking, the target, and whether
  the diagnostics cache (`CachingDiagnosticsProcessor`) was on the stack. In that case the compiler
  found an ordinary error or warning and crashed while recording it, so the build failed without
  the message; the finding names the place and how to read it (run that `xcodebuild` once with
  `XCODE_XCCONFIG_FILE` unset). The cause is the one under _Xcode 26 and Swift_ above; the
  finding stays for projects that set such maps themselves.
- **Result bundles.** `xcresulttool get test-results summary|tests` and `get log --type
  action|build` per `.xcresult`: tests with their repetitions (failed then passed is flaky), the wait
  from the end of the build to the first test (Simulator boot, install, launch) and the time after
  the last test. The report must not lengthen the job: all `xcrun` calls share a budget
  (`report-budget`, 90 s), bundles are read newest first, and those that do not fit are skipped and
  named under _Not read_ ("test results skipped: xcresulttool slow"). A Simulator still booting or
  running keeps a small runner's CPUs busy, and the first `xcrun` tool then waits minutes to start;
  `xcrun simctl shutdown all` after the tests avoids that. The Xcode version comes from the selected
  Xcode's `version.plist`, without starting `xcodebuild`.
- **Crashes.** When a test crashed (a failure message says so) or macOS wrote a new crash report,
  the `.ips` files from the result bundle and `~/Library/Logs/DiagnosticReports`, symbolicated on
  the runner with `atos` against DerivedData (`dsymutil` only when a Debug binary's debug map gives
  no lines), tied to the test, with the full text. See [crashes.md](crashes.md).
- **Asset catalogs** in the checkout: image sets, SVG/PDF files and how many have _Preserve Vector
  Data_; and `Assets.car` sizes in the build products.
- **Privacy.** Only rule, target, test and file names (directories cut, long opaque tokens such as
  cache keys replaced by `…`), durations, counts and sizes; for type-checking, a source path within
  the checkout, a line and the declaration name the compiler printed. Never source, command lines, log text or
  environment. At most 256 KB; detail is dropped until it fits.

The report goes to `POST /v1/ci-report` with the job's session (CI sessions only: the repository
comes from the OIDC token, not the report) and lands in D1 `ci_reports`, one row per job, kept 90
days (the web Worker's cron prunes). `packages/api/src/findings/findings.ts` turns a repository's recent
reports into the time split and findings; the job summary uses the same code on the one job. Each
finding states its estimate's assumption:

| Finding                                         | Estimated saving per build                                |
| ----------------------------------------------- | --------------------------------------------------------- |
| Vector images with Preserve Vector Data         | asset sole time × share of vector-preserved images        |
| Targets that miss in otherwise warm builds      | their compile task time × miss rate × compile parallelism |
| Slowest module (≥ 60 s)                         | half its compile time (split in two)                      |
| Slowest tests (≥ 5 s)                           | half their time                                           |
| Flaky tests                                     | the failed attempts' time (retries only, not reruns)      |
| Waiting for the Simulator (≥ 20 s)              | the wait minus 10 s for install and launch                |
| Time after the last test (≥ 30 s)               | that time minus 10 s                                      |
| SDK stat cache built on a fresh runner (≥ 10 s) | its task time                                             |

| Slow type-checking (functions ≥ 500 ms) | each down to 100 ms, times compile parallelism, for builds that recompile them |
| Type-check failures | none (they fail the build) |
| The compiler crashed (instead of reporting an error) | none (it fails the build) |
| A module that recompiles whole (module split) | its compile time × the part's share of lines × share of pull requests spared |

### Type-checking

`packages/cli/typecheck`, `packages/api/src/ci-report/typecheck.ts`.

- **Failures** need nothing: every build log's compile output is scanned for "… in reasonable time"
  errors (`packages/cli/xcode/src/typecheck-notes.ts`), in `.xcactivitylog` section text and in a result bundle's `emittedOutput`.
- **Times** need the compiler's timers. Measured with swiftc 6.4.2 and `-cache-compile-job`: every
  timing flag (`-warn-long-function-bodies`, `-warn-long-expression-type-checking`,
  `-debug-time-function-bodies`, `-debug-time-expression-type-checking`, `-stats-output-dir`) changes
  the cache key; only output paths (`-serialize-diagnostics-path`) do not. So `warmbuild typecheck plan`
  (`packages/cli/typecheck/src/plan.ts`, the Action's main step) turns them on in pull requests only, and only in the targets
  whose Swift files the pull request changed (`packages/cli/typecheck/src/targets.ts`: `Sources/<Target>` or a literal `path:`
  in a Package.swift, XcodeGen `sources:`, an .xcodeproj's synchronized folders or Sources phases).
  Those targets compile without the cache in that job; one with more than `typecheck-max-files` (60)
  unchanged Swift files is left out. The default branch never gets the flags, so its fills keep their
  keys. The xcconfig lines:

  ```
  WARMBUILD_TYPECHECK_FLAGS_NO = -Xfrontend -warn-long-function-bodies=100 -Xfrontend -warn-long-expression-type-checking=100
  WARMBUILD_TYPECHECK_TARGET_FeatureUs = $(WARMBUILD_TYPECHECK_FLAGS_$(SWIFT_TREAT_WARNINGS_AS_ERRORS:default=NO))
  OTHER_SWIFT_FLAGS = $(inherited) $(WARMBUILD_TYPECHECK_TARGET_$(TARGET_NAME:c99extidentifier))
  ```

  Every other target's `OTHER_SWIFT_FLAGS` resolves to its own value. A target whose
  `SWIFT_TREAT_WARNINGS_AS_ERRORS` is not `NO` names an undefined setting and gets nothing; a
  package, project.yml, pbxproj or xcconfig that passes `-warnings-as-errors` itself is left out by
  the plan (the timings are warnings: with warnings as errors, swiftc exits 1).
  `-debug-time-function-bodies` would print instead of warn, but to stderr, which Xcode 26+ does not
  keep for its in-process Swift compiles. Overhead at 100 ms: within run-to-run noise (60 files, 7,440
  lines, 5 runs each); `-debug-time-*` cost 3–8% and 2.3 MB of output.

- **Report.** Each build's entries (`BuildLog.typecheck`, ≤ 100: errors, then slowest) carry the
  path relative to the checkout (a file outside it: its name), line, column, kind, the name the
  compiler printed, which declaration of that name in the file it is (`nth`), and in a pull request
  `changed` (the function's body, found by brace matching, overlaps the diff) and `added` (all of it
  is new). `CiReport.typecheck` says which targets were timed and why none were.
- **Against the base branch.** Before uploading, the post step asks `GET /v1/insights` for
  `typecheck.baselines`: each function's median time in jobs where its code was unchanged. Added time
  is the whole time of new code plus the difference for changed code with a baseline; changed code
  without one is counted as unknown. Annotations: `::error` where the compiler gave up, `::warning` on
  changed functions over `typecheck-warn` (1 s).

### Modules

`packages/api/src/ci-report/modules.ts`, `packages/cli/typecheck (module-local, module-structure)`. A change to any file of a Swift module
misses every compile job of it, and the targets that depend on it miss with it. Xcode compiles a module in batches of
files in a clean build (billet's app target: 7 batches of about 25 files, plus emit-module) and per
file in an incremental one, but each job's cache key covers every source file of the module, since
the other files' declarations are part of what it type-checks. Measured with `swiftc
-cache-compile-job`: a body change in a file nothing uses misses every job, per file and in batch
mode alike.

- **Which module.** Per target over the recent reports: jobs where it missed, pull requests, the cost
  of a miss, the total, and the targets that missed in at least half of the same jobs. The cost is
  `TargetTime.swiftWallMs`, the wall time while any of the target's Swift tasks ran (its batches run
  side by side, so their task time adds up to two or three times more); reports without it scale the
  target's compile task time by the build's compile parallelism.
- **Where to split.** Default-branch jobs add `modules`: for each non-test target with 30 or more
  Swift files (`packages/cli/typecheck/src/targets.ts` decides membership), parts that could move into a package: a folder (up to
  three levels below the module's root) plus every module file it references, directly or not, by type
  name (test selection's reference graph). Parts over 60% or under 4% of the module's lines are
  dropped. Pull request jobs add `changes`, their changed Swift files (from the type-check plan).
- **Advice.** A part spares a pull request that changes the module but none of the part's files.
  Saving per spared pull request: the module's cost per miss × the part's share of its lines. Parts
  are ranked by lines × share of pull requests spared × how much of the part is its own folder, and a
  part sharing 60% of its files with a better one is left out. `warmbuild insights` prints it;
  `--local` reads the parts and the last 300 first-parent commits from the checkout instead (compile
  times still from CI when signed in).

Billet (52 reports, 300 commits): the app target `Billet` missed in 33 of 52 jobs (17 pull
requests), `OurioTests` with it 91% of the time. A miss costs about 34 s (median of the scaled task
time; 33–74 s from planning to the last batch in three runs' logs), not the 2 min its 7 batches add up
to. 216 of 231 Swift commits touched it. Its best cut is `Nooki/Server` with the model files it uses:
30 files, 2,565 of 26,400 lines, untouched by 83% of those commits, about 3–5 s per spared build. Most
other folders reference most of the module, so a split this small is not worth it on its own; what
would pay is a module that most changes leave alone.

### Environment

`packages/api/src/ci-report/environment.ts`. Reports carry `environment`: the runner image (`ImageVersion`,
`ImageOS`; null on self-hosted runners) and the runtimes the tests ran on with their builds (from the
result bundles' `osBuildNumber`). Xcode is `job.xcode`. Older reports give the image version at the
end of `job.runner` and no runtimes.

- **A change** is a value none of the previous 20 jobs had. Images reach a repository's runners over
  days, so jobs alternate between two images, and only the first job on the new one counts. A job
  without tests (no runtimes) changes nothing.
- **What it means.** Every compilation cache key includes the compiler, so a new Xcode build fills
  the cache again. A new image with the same Xcode keeps compiled results; if the hit rate still
  fell by more than 10 points, the summary says something else that keys the cache came with it.
  A new runtime makes test-result cache entries miss (their key includes the runtime build).
- **Where.** `insights.environment` has what the newest jobs ran on (`seen`), the median hit rate of
  the five newest and, newest first, each change with the job's hit rate, the median of the five
  before and how many jobs it took to get back within 10 points. Before uploading, the post step
  compares the job against `seen`. It writes a note at the top of the job summary and a `::notice`,
  and the dashboard's Trend marks the job with a dashed line and lists the changes.

### Cacheability

`packages/api/src/ci-report/cacheability.ts`. With caching on, every cacheable compile task (`SwiftCompile`,
`SwiftEmitModule`, `CompileC`, `PrecompileModule`, the explicit-module PCM and interface builds)
prints `Cache hit` or `Cache miss`. One that prints neither ran without the cache. Per build,
`cacheability` counts both per target and keeps the reasons Xcode gave. Planning puts them on the
build once per target, with `(in target 'X' from project 'Y')` (checked on Xcode 27.2), and clang
prints its own in the task:

| Message                                                                                        | Reason                               | Fix                                                                  |
| ---------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------- |
| `swift compiler caching requires explicit module build (SWIFT_ENABLE_EXPLICIT_MODULES=YES)`    | `SWIFT_ENABLE_EXPLICIT_MODULES = NO` | YES; React Native below 0.87 sets NO on every pod target             |
| `swift compiler caching requires integrated driver`                                            | `SWIFT_USE_INTEGRATED_DRIVER = NO`   | YES                                                                  |
| `swift compiler caching is not supported by toolchain`                                         | a custom toolchain                   | Xcode's                                                              |
| `Compile caching is not supported with implicit modules; enable CLANG_ENABLE_EXPLICIT_MODULES` | `CLANG_ENABLE_EXPLICIT_MODULES = NO` | YES                                                                  |
| `passing incompatible option '<flag>' with '-fcas-include-tree'`                               | the flag                             | remove it from the target's C flags                                  |
| `caching disabled because …` (`-fmodules`, assembler, `AS_SECURE_LOG_FILE`, analyzer)          | that                                 | per case                                                             |
| `Explicit modules is not supported with C_COMPILER_LAUNCHER`                                   | a launcher (ccache)                  | remove it, or `CLANG_ENABLE_EXPLICIT_MODULES_WITH_COMPILER_LAUNCHER` |

Other caching warnings are kept as they are. If no task printed a result and Xcode named no reason,
the build ran without Warmbuild's settings. `scriptTargets` names a target whose compile tasks all
missed after a Run Script phase of its own while the rest of the build hit 80% or more. In 60% of the
last 10 jobs (at least 3), the finding calls that a likely script-generated input. The finding
`uncacheable` (2% of tasks and 10 or more) groups the newest job's reasons. Its saving is those
targets' compile time × the uncached share × parallelism × the job's hit rate. Jobs carry
`cacheable`/`uncacheable` for the dashboard's _Cacheability_ trend.

**Packages.** `packages` comes from `Logs/Package/*.xcactivitylog`: the resolve's wall time, and the
time covered by its `Fetching from`, `Creating working copy` and `Checking out` sections. It also has
the remote pins in the checkout's `Package.resolved` files (else `SourcePackages/workspace-state.json`).
The `package-fetch` finding suggests caching SourcePackages with actions/cache only for remote packages
whose fetching takes 20 s or more (median of at least two jobs). The phase as a whole is not enough: on
billet, with local packages only, "Resolve Package Graph" takes 14 s, most of it listing Simulators.
Measured for the decision not to build a package cache into Warmbuild (swift-collections,
swift-algorithms, Alamofire, TCA): 17 repositories, 365 MB of clones (TCA's history 209 MB), a 395 MB
archive. A cache moves the same bytes from elsewhere, so on a runner with fast access to GitHub it saves
little.

The cache API serves the same data to the CLI, with the cache's Bearer sessions: a CI session reads
only its own repository, an API or CLI token names one of its tenant's with `?repository=`.

| Route                                                        |                                                                                                                               |
| ------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------- |
| `GET /v1/repositories`                                       | repositories with reports, newest first                                                                                       |
| `GET /v1/insights?repository=&limit=`                        | the dashboard's view: jobs, median split, findings, the latest report, test selection (`limit` jobs, default 60, at most 200) |
| `GET /v1/ci-reports/:id`                                     | one job's report (a job's `id` comes from `insights`)                                                                         |
| `GET /v1/tests?repository=&kind=slow\|flaky\|failing&limit=` | tests over the last 60 jobs (`packages/api/src/test-stats.ts`); reports keep each run's slowest, failed and flaky tests only  |

Build logs are read in format 12 (Xcode 26) and 13 (Xcode 27, which follows every section with an
integer). A log the parser stops reading before its end is reported as a problem, not summarised.

The nightly e2e checks the report on the fixture: three build logs, both result bundles, the
deliberately flaky test, the Simulator wait and the 12 vector-preserved images in
`fixtures/ios/App/Assets.xcassets`.

## Release and archive builds

Issue #80: a TestFlight job's `xcodebuild archive` (Release, `generic/platform=iOS`) took 5–6 of
its ~12 minutes. Nothing here has been measured on a Mac yet; what follows is what the client and
the compiler imply, and what `.github/workflows/archive-cache-experiment.yml` measures.

**No client change is needed for the key.** The server stores what Xcode asks it to: the compiler
computes each key from the task's full command line and its inputs (Swift's `cache_key_compute`
test: adding `-DTEST` changes the key; the output and CAS paths do not), so `-O`, `-wmo`,
`-DDEBUG`, `-enable-testing` and `-g` already separate Debug from Release. Warmbuild adds nothing
per configuration: `XCODE_XCCONFIG_FILE` applies to every configuration and action, archive
included, and settings passed on the `xcodebuild` command line still win over it. On a Mac, the
`#include?` line goes into the xcconfig of every configuration (`packages/cli/dev/src/include/project-include.ts`).

What follows from that:

- A Release entry is written only by a Release build in a run that may write. Debug builds and
  pull requests never fill an archive's entries. An archive on tags or `release/*` writes only
  with a write rule for that ref; otherwise a Release build on the default branch has to fill it.
- Whole-module compilation is one `SwiftCompile` per module and architecture, keyed on every file
  of the module. A change anywhere misses the module. Its dependents should hit when the module's
  interface did not change (with explicit modules they read its `.swiftmodule` by content), but
  this is unverified. Unchanged packages and frameworks are where an archive can gain; a one-module
  app gains on re-runs of the same commit only.
- Linking, `dsymutil`, asset catalogs, storyboards, scripts, signing and copying into the
  `.xcarchive` are not compile tasks and run every time.

**Unknowns** (the experiment prints what is needed to settle them):

| Question                                                                                | Why it matters                                                                                                                                                                                                                                                                                                                                                       | How the experiment answers it                                                                              |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| Does a plain `xcodebuild build -configuration Release` give the same keys as `archive`? | Archive sets `ACTION=install` and `DEPLOYMENT_LOCATION=YES`; if any of it reaches a compile command line, a default-branch Release build does not fill archives                                                                                                                                                                                                      | the archive after the Release build: its misses are what only archive compiles                             |
| Do the prefix maps cover archive's paths?                                               | Archive moves intermediates and products under `Intermediates.noindex/ArchiveIntermediates/<scheme>/`. The maps follow `PROJECT_TEMP_DIR`, `BUILT_PRODUCTS_DIR` and `MODULE_CACHE_DIR` by name, but `WARMBUILD_DERIVED_DATA` (`$(OBJROOT)/../..`) then likely names `ArchiveIntermediates`, not the DerivedData folder, so `SourcePackages` would keep its real path | `-showBuildSettings` of each archive, and a second archive with another DerivedData path and checkout path |
| Is `-num-threads` part of a whole-module key?                                           | Xcode passes it from the core count; machines of another size would not share entries                                                                                                                                                                                                                                                                                | each log's `-num-threads` values; compare runner types                                                     |
| How much of a real archive is compile?                                                  | bounds the saving                                                                                                                                                                                                                                                                                                                                                    | not the fixture: a customer's archive log, compile tasks against the rest                                  |

If the second row shows misses, the fix is a DerivedData root that does not depend on the action
(for example a map for `SourcePackages` itself), with a test in `packages/cli/xcode/test/flags.test.ts`.

## Test selection

`packages/cli/selection` (design and measurements in [test-selection.md](test-selection.md)).
`warmbuild tests` builds the reference map from the checkout on every run, so there is no map to
store or keep fresh:

- `packages/cli/selection/src/swift-source.ts` scans a Swift file (comments and strings blanked, brace depth tracked) for its
  top-level declarations and extensions, the capitalised names it mentions, and its test suites
  (XCTest classes with `test…()` methods, Swift Testing types holding `@Test` functions, free
  `@Test` functions).
- `packages/cli/selection/src/select.ts` links each file to the files declaring the types it names, from both the base and the
  changed tree, and selects test files within two links of a changed file, plus the rules
  (run-everything triggers, fixtures, UI tests, always-run suites, a seeded sample).
- `packages/cli/selection/src/project/schemes.ts` reads the test targets `xcodebuild` may name: the named scheme's (XcodeGen
  `schemes:`, a target's own `scheme:`, test plans, or a shared `.xcscheme`), else every test target
  of `project.yml` or `project.pbxproj`. `xcodebuildSelection` keeps only those in `-only-testing`
  (xcodebuild refuses a run naming a target its scheme lacks); package test targets (nearest root
  a `Package.swift`) go to the swift filter only; any other selected target runs everything.
- `packages/cli/selection/src/git/base-commit.ts` finds the base: the merge commit's first parent in a pull-request job (fetching one more
  commit when the checkout is shallow), else the merge base with the default branch.

The Action's main step runs it on pull requests (`select-tests: true`) before starting the cache
server, writes the selection to `$RUNNER_TEMP/warmbuild/selection.json`, and the post step's CI
report carries it (`selection`; ids capped at 3000), with `merged`, the pull requests a push's
commit messages name. The dashboard (`packages/api/src/selection-insights.ts`) counts a miss when a default-branch
job fails a test the job before it did not fail, the test never flaked in the window, and a pull
request merged in between (pushes with no test run pass their `merged` on) skipped it.
`GET /v1/test-hints` answers with suites that failed or flaked in the last ten default-branch jobs;
`warmbuild tests` always runs those.

## Test-result cache

[test-cache.md](test-cache.md) has the design and the measurements. `packages/cli/testcache`:
`packages/cli/testcache/src/products/products.ts` hashes product trees (Mach-O UUID, debug-map times and signature zeroed; App Intents
metadata as canonical JSON; a Metal library with debug info by its strings and sources), `packages/cli/testcache/src/xctestrun-targets.ts`
reads the `.xctestrun`, `packages/cli/testcache/src/keyed-targets.ts` keys each test target and
`packages/cli/testcache/src/plan.ts` decides what to skip, `packages/cli/testcache/src/command.ts` is
`warmbuild test-cache plan|keys`. The Action repository's `apps/action/test-cache/action.yml` (a composite step
running `apps/action/src/test-cache.mjs`) writes the plan to `$RUNNER_TEMP/warmbuild/test-cache.json` and
`WARMBUILD_TEST_CACHE`; the post step's CI report turns it into `testCache` with each target's
status from the result bundles (`TestRun.bundles`). The cache API stores passed targets in D1
`test_results` when it stores the report (`packages/backend/src/test-results.ts`, `trusted` from the session's
`canWrite`), and answers `POST /v1/test-results {keys}` with the newest usable pass per key. The
web Worker's sweep deletes rows after 30 days. `packages/api/src/test-cache-insights.ts` feeds the dashboard card.

## GitHub Action

`apps/action/action.yml` at the repository root (`uses: ./` in this repo; it moves to a public repository at
launch, since other accounts cannot use actions from a private one). A Node action, so it has a
post step:

- **main** starts the supervised client (`warmbuild start`) under `$RUNNER_TEMP/warmbuild`, writes
  the cache settings to an xcconfig and exports `XCODE_XCCONFIG_FILE`, so every later `xcodebuild`
  in the job uses the cache without changes to its command line. An xcconfig the job already set
  is `#include`d. If anything fails, it prints a warning, sets `enabled=false` and changes nothing.
- **post** stops the server (waits up to 120 s for uploads; the build report is sent then),
  writes hits, misses and bytes to the job summary, then runs the CI report (below).
- The client runs from `apps/action/client/warmbuild.mjs`, a committed copy of the bundle
  (`vp run --filter @warmbuild/cli build:action`; CI fails when it is stale).

The nightly `E2E (macOS)` workflow builds `fixtures/ios` (an app and a local Swift package with a
C target, generated with XcodeGen) on two fresh runners against the dev stage: the first fills the
cache, the second must have no misses. The fixture's `BuildStamp.swift` is rewritten with the run
id so the first job writes new entries every night.

## Web Worker

`apps/web` serves the landing page (`/`), the docs (`/docs/`) and guides (built by `apps/site`) and
the dashboard (`/app/`, React, built by `apps/dashboard`) as static assets, which its build merges
into `apps/web/dist`, plus the Worker routes, which run first:

| Route                            | What                                                                                                                                                                                                                                                                                                                       |
| -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /auth/github/login`         | GitHub App user authorisation; the state is signed and tied to a cookie                                                                                                                                                                                                                                                    |
| `GET /auth/github/callback`      | Exchanges the code, reads `/user` and `/user/installations`, stores the user, tenants (new ones `approved` or `pending`, per the _auto-approve_ setting) and memberships (an organisation's members with their org role; a user account's owner as its admin; nobody else, see _Team access_), sets a 7-day session cookie |
| `GET /setup`                     | GitHub's post-install redirect: back through sign-in, so a new installation is linked only when it appears in the user's `/user/installations`                                                                                                                                                                             |
| `POST /github/webhook`           | HMAC-verified. `installation` created → new tenant (approved or pending, per the setting) and the installer's invite claim redeemed; deleted/suspended → installation dropped (status stays the admin's call)                                                                                                              |
| `GET /r/<code>`                  | An invite link (docs/runbook.md, _Invite links_): sets the signed `wb_invite` cookie and goes on to `/?invite=<code>` (or `/app/` when signed in); an unusable link gets a page that still offers sign-up                                                                                                                  |
| `GET /`, `/docs…`, `/install.sh` | Counted (docs/analytics.md), then served from the assets                                                                                                                                                                                                                                                                   |
| `POST /api/e`                    | The pages' beacon: whitelisted event names only, no cookies (docs/analytics.md)                                                                                                                                                                                                                                            |
| `/api/*`                         | `WebApi` (`packages/api/src/web-api/web-api.ts`): account, tokens, write rules, stats, CI reports (repositories, insights), team and invites, admin, CLI login                                                                                                                                                             |

- **Sessions:** HMAC-signed cookie (`HttpOnly`, `SameSite=Lax`, `Secure`), key derived from
  `SESSION_SECRET` with a purpose prefix, so cache and dashboard tokens never verify as each other.
  Every API call that changes something must carry `x-warmbuild: 1`, which a cross-site form
  cannot set.
- **Invite links:** `/r/<code>` sets `wb_invite` (HttpOnly, 7 days, signed with the `invite-link:`
  prefix) naming the code. At sign-in it becomes a claim (`invite_claims`, by GitHub user) and is
  redeemed for the account just installed (the installation id `/setup` passes on) or the one
  account the user administers installed since the visit; the `installation` webhook redeems the
  installer's (`sender`) claim. A redemption (`invite_redemptions`, one per tenant) is a single
  `INSERT … SELECT` that checks the link is enabled, unexpired and under its cap, so concurrent
  redemptions cannot exceed it. It credits the link's amount to `credit_ledger` (integer cents,
  balance = sum), approves a pending tenant (never a revoked one), stores the code on
  `tenants.invite_code` and writes an `invite-link:redeem` audit entry.
- **Signed-in hint:** next to the session, the callback sets `wb_signed_in=1` (not `HttpOnly`, no
  credential in it; cleared on logout). The static pages render the signed-out header and only when
  the hint is present ask `/api/me` and swap in _Dashboard_ and the account menu, so most visitors
  make no API request.
- **UI:** `packages/ui` holds the design tokens (`tokens.css`: gray scale, one accent,
  semantic colours, 4px spacing, light and dark) and one file per primitive (Button, Input, Select,
  Badge, Card, Table, Tabs, Tooltip, Dialog, Toast, CodeBlock, EmptyState, Skeleton, Stat, Meter,
  Chart, Shell). Dashboard pages compose them and carry no CSS of their own; the landing page and the
  docs use the same classes in plain HTML (`apps/site/site/`). The setup instructions on both come
  from `packages/content/src/setup.ts`, rendered into the HTML at build time.
- **GitHub tokens are never stored.** A user token is used during the callback (or a CLI login)
  and then dropped, so expiring user tokens and refresh tokens need no handling. Later checks (team
  access) use the App's own installation tokens.
- **Roles:** an account admin creates write tokens, revokes tokens and edits write rules. Members
  create read-only tokens and see everything else. The site admin (`ADMIN_GITHUB_ID`) acts as admin
  on every tenant. Every admin action is written to `admin_audit`.
- **CLI:** `warmbuild login` runs GitHub's device flow and trades the user token at
  `POST /api/cli/login` for an API token (90 days) for one account the user belongs to: read-only,
  or with `--write` read-write for an admin of the account. On macOS the token goes to the login
  Keychain (generic password, service `warmbuild`, written through `security -i` on stdin), and
  `~/.config/warmbuild/credentials.json` keeps only the account, expiry and cache URL; elsewhere
  that file (mode 600) holds the token too. The client reads it when `WARMBUILD_TOKEN` is unset.
- **Team access** (`migrations/0005_team_access.sql`, `apps/web/src/team/access.ts`): GitHub
  lists an installation in `/user/installations` also to collaborators on one of its repositories,
  so that list makes nobody a member beyond the above. Instead `POST /api/cli/login` takes the
  repositories the Mac builds (`repositories`), and for each, through the owning tenant's
  installation token (approved tenants with the App installed), checks `GET /repos/{repo}` (the
  installation sees it, the owner is the tenant) and `GET /repos/{repo}/collaborators/{login}`
  (204: explicit collaborators, and an organisation's members through base permission or teams;
  not everyone on a public repository). A yes is a `repo_access` row (`source = github`); a
  member-less user then gets a `repositories` token, read-only, 90 days. The cron re-checks rows
  older than a day (100 per run; the login from `GET /user/{id}`, as logins change) and on a no
  revokes the row and, when nothing is left, the user's repository tokens. **Invites:** an admin's
  link (`/app/#/invite/<code>`, the code only in the fragment, kept as sha256) grants a
  `repo_access` row (`source = invite`, a repository or `*`) until the link expires; revoking the
  link revokes the rows and idle tokens. **Team tab:** members, `repo_access` and tokens per
  user, with builds, hits, misses and the last build per token from Analytics Engine
  (`blob6 = token:<id>`, 30 days). _Revoke_ writes `access_blocks` and revokes the user's tokens
  on the tenant; login and the exchange honour it until _Restore_. Account admins cannot be
  revoked there.
- **Cron (every 15 min):** the quota sweep and the team access re-check. **Stats:** build reports from Analytics Engine per day;
  time saved = hits × the tenant's average cost of a miss, measured on builds that were mostly
  misses (200 ms when none exist).
