# Warmbuild

A hosted remote compilation cache for Xcode 26+. Xcode's compilation cache (LLVM CAS and action
cache over gRPC) talks to a small client on the build machine, which keeps a local tier and
shares results through Cloudflare. A fresh CI runner then builds from what earlier builds compiled.

## Use it

1. Sign in at the dashboard and install the Warmbuild GitHub App on your account or organisation.
   New accounts are approved right away unless the admin switched that off; until approval builds
   run as before, without the cache.
2. Add one line before `xcodebuild`:

```yaml
permissions:
  id-token: write # the Action signs in with GitHub's OIDC token
  contents: read
jobs:
  build:
    runs-on: macos-26
    steps:
      - uses: actions/checkout@v5
      - uses: warmbuild/action@v1
      - run: xcodebuild build -scheme App -destination 'generic/platform=iOS Simulator'
```

The Action starts the client and exports `XCODE_XCCONFIG_FILE`, so `xcodebuild` itself stays
unchanged. Pushes to each repository's default branch write; everything else only reads (change
this under _Write rules_). If anything goes wrong, the build runs without the cache. Hits, misses
and bytes appear in the job summary.

After each job the Action also reports where its minutes went (compile, cache, asset catalogs,
link, tests, waiting for the Simulator) with findings and an estimated saving for each, in the job
summary and per repository on the dashboard's _CI report_ tab. See
[docs/architecture.md](docs/architecture.md#ci-report).

On pull requests the summary also names where Swift is slow to type-check and what the pull
request added against the base branch, and every job reports where the compiler gave up on an
expression; see [docs/architecture.md](docs/architecture.md#type-checking). A job on a new Xcode,
runner image or Simulator runtime says so and what it means for the caches; the dashboard marks it
on the trend ([docs/architecture.md](docs/architecture.md#environment)). The report also counts
compile tasks that could not use the cache, naming the target, the setting or flag and the fix, and
it says when fetching Swift packages takes long enough to be worth caching
([docs/architecture.md](docs/architecture.md#cacheability)).

With `select-tests: true`, pull requests run only the tests their change can reach (the default
branch runs everything), and `warmbuild tests --changed` does the same for a local diff. Add
`select-tests-incremental: true` and each later push of a pull request is compared with the last
push whose tests passed, not with the merge base (off by default; it falls back to the merge base
whenever it cannot compare). See [docs/test-selection.md](docs/test-selection.md).

On a developer's Mac, local builds read what CI filled (read-only):

```sh
cd your-app && curl -fsSL https://warmbuild.dev/install.sh | sh   # then: warmbuild status
```

See [docs/dev-cache.md](docs/dev-cache.md), also for the agent skill in `skills/warmbuild`.

## Develop

The toolchain is [Vite+](https://viteplus.dev) (`vp`: Vite, Vitest, Oxlint, Oxfmt, tsdown and its
task runner), configured in `vite.config.ts`; pnpm stays the package manager. Node.js and pnpm
come from the flake: `nix develop` (or direnv with `use flake`) puts them and, after the install,
`vp` on the PATH.

```sh
nix develop
pnpm install
vp check                               # format, lint and type-check (TypeScript Go)
vp run build                           # site and dashboard (vp build), CLI bundle (vp pack), cached
vp test                                # every package's tests (build first: e2e runs the bundle);
                                       # Workers in workerd, the client against the Worker in Miniflare
vp run --filter '@warmbuild/*' --cache test  # only packages whose inputs changed (what CI runs)
vp exec alchemy dev                    # cache-api on :8787, web on :8788
vp -C apps/dashboard dev               # dashboard at /app/ with hot reload, proxied to :8788
vp -C apps/site dev                    # landing, docs, guides and checkup, the same way
```

`vp run` runs a script in dependency order across packages (`-r`, `--filter`) and, with `--cache`,
replays it when its inputs have not changed. It passes only a few environment variables (`PATH`,
`HOME`, `CI`, `*_TOKEN`, …) to the script, so run commands that need secrets with `vp exec`.

The macOS e2e (`.github/workflows/e2e-macos.yml`) builds `fixtures/ios` against the dev stage
on Blacksmith macOS runners, nightly when main changed and on manual dispatch.

| Doc                                          |                                                                                          |
| -------------------------------------------- | ---------------------------------------------------------------------------------------- |
| [docs/architecture.md](docs/architecture.md) | packages, store layout, bundles, expiry, auth, regions, web                              |
| [docs/runbook.md](docs/runbook.md)           | deploy, kill switch, approve tenants, invite links, rotate secrets, prod                 |
| [docs/analytics.md](docs/analytics.md)       | first-party product analytics: events, the Growth page                                   |
| [docs/costs.md](docs/costs.md)               | what a build costs and what the quotas bound                                             |
| [docs/crashes.md](docs/crashes.md)           | crashes during CI tests: collected, symbolicated on the runner, grouped on the dashboard |
| [docs/dev-cache.md](docs/dev-cache.md)       | the cache on developers' Macs: setup, worktrees, status, prewarm, agents                 |
| [AGENTS.md](AGENTS.md)                       | rules for agents: secrets, Cloudflare, repository                                        |

## License

The CLI (`apps/cli` and its libraries in `packages/cli`), its API contract (`packages/api`) and
the GitHub Action (`apps/action`) are [MIT](apps/cli/LICENSE). Everything else, including the hosted service,
is under the [Functional Source License](LICENSE.md) (FSL-1.1-ALv2): use, modify and self-host it
freely, except to offer a competing service; each version becomes Apache-2.0 two years after
release.
