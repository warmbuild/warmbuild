# Working on Warmbuild

## Secrets

- Every secret lives in the Proton Pass vault **Warmbuild**. Agents have read-only access and never
  write to it: no new items, no edits.
- Never generate a secret that has to persist (signing keys, webhook secrets, tokens for services).
  The owner creates it in the vault, and the code reads it from there. Values that only live for one
  request or one test may be random.
- `.env.pass` holds `pass://Warmbuild/<item>/<field>` references and nothing else. Run anything that
  needs them through `pp run --env-file .env.pass -- <command>`, with `PROTON_PASS_AGENT_REASON` set
  to a short reason.
- Never print, log or commit a secret value. To check one, print only its length or format.

| Item         | Fields                                                                              | Used by                                                                      |
| ------------ | ----------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `Cloudflare` | `ACCOUNT_ID`, `API_TOKEN`                                                           | Alchemy deploys (Warmbuild-only token), Analytics reads for quotas and stats |
| `Session`    | `SECRET`                                                                            | cache and dashboard session signing                                          |
| `GitHub App` | `APP_ID`, `APP_SLUG`, `CLIENT_ID`, `CLIENT_SECRET`, `PRIVATE_KEY`, `WEBHOOK_SECRET` | the dev GitHub App: login, installations, default branches                   |

## Cloudflare

- Every resource is named `warmbuild-…`. Never touch a resource without that prefix, and never
  change a DNS record outside the `warmbuild.dev` zone.
- Prod secrets live in the owner's vault **Warmbuild Release** and in the GitHub environment `prod`;
  agents read neither. Prod deploys run in the _Deploy prod_ workflow, or on the owner's Mac with
  `pp run --env-file .env.release.pass -- pnpm exec alchemy deploy --stage prod --no-input --yes`
  (`.env.release.pass` holds only references to that vault). Agents deploy the `dev` stage only. Run `alchemy plan` first, then
  `alchemy deploy --stage dev --no-input --yes`. `prod` is deployed by the owner.
- Before a deploy, build the static files: `vp run --filter @warmbuild/web build` (it builds
  `apps/site` and `apps/dashboard` and merges them into `apps/web/dist`). Run Alchemy with
  `vp exec alchemy …` (`vp run` hides most environment variables from the script).

## Repository

- Layout by role: `apps/` is what gets shipped or deployed (`cli`, `action`, the Workers `web`,
  `cache-api` and `mcp`, and the `site` and `dashboard` the web Worker serves); `packages/` holds
  libraries (`api`, the protocol; `cli/*`, the CLI's libraries; `backend`, `ui`, `content`);
  `e2e/` runs the built CLI against the Workers. MIT: `apps/cli`, `apps/action`, `packages/api`,
  `packages/cli/*`; everything else is FSL. MIT code never depends on FSL code.
- One branch and PR per change, Conventional Commits, squash-merge once CI is green. Never
  force-push `main`.
- CI runs on ubuntu. The macOS e2e runs nightly and on manual dispatch only.
- The toolchain is Vite+ (`vp`), configured in the root `vite.config.ts` (format, lint with type
  checking, test projects); pnpm stays the package manager. There is no separate `tsc` step:
  `vp check` type-checks every file. Before a PR: `vp check`, `vp run build`, `vp test`. Without a
  global `vp`, prefix with `pnpm exec`.
- Node.js and pnpm come from `flake.nix` (`nix develop`, or direnv's `use flake`), pinned by
  `flake.lock`; CI runs the same builds (`.github/actions/nix-toolchain`), and the single binary
  embeds nodejs.org's build of that version. To move them: `nix flake update`, then set
  `packageManager` to the flake's pnpm (`nix eval --raw .#pnpm.version`) and run `pnpm install`.
- After changing `apps/cli` or `packages/cli`, run `vp run --filter @warmbuild/cli build:action` and commit
  `apps/action/client` (CI checks it).

## Code style

Readability comes first: a module reads top to bottom as a list of small, named steps.

1. One function, one job. A long function is split into named steps; no helper closures declared
   in the middle of a loop.
2. One statement per line. No comma operator, no side effects inside conditions or expressions, no
   `while (…) for (…) if (…)` one-liners, no `continue` behind a ternary. Prefer early returns and
   small, named guard functions.
3. Thresholds and limits are named constants whose names say what they limit.
4. Code explains itself through names and small functions; comments are rare. Write one only
   for what the code cannot say: a workaround and its cause, a hidden invariant, or code that
   looks wrong on purpose. No doc comments that restate a name, no section banners, no history.
5. Lines are at most 100 characters. Prefer data pipelines (effect's `Array`, `Record`, `Order`,
   `Array.groupBy`, …) over hand-rolled `Map` spreading such as `[...(m.get(k) ?? []), x]`.
6. Names say what things are: no `o`, `t`, `p`, or `fs` for something that is not a file system.
   Options objects get descriptive field names.
7. Files are kebab-case (`grpc-server.ts`; `unicorn/filename-case`).
8. A file has at most 250 non-blank lines (`max-lines`). Split by job into sibling modules, not
   into a `utils` file.
9. A folder holds at most 15 files (`scripts/check-folder-size.sh`, run in CI). Group files into
   feature folders (`doctor/`, `checkup/`), and drop the prefix the folder now says
   (`doctor/checks.ts`, not `doctor/doctor-checks.ts`). Tests mirror their source folders.

### Effect in the CLI (`apps/cli`, `packages/cli`)

- Side effects go through Effect services: `FileSystem` and `Path` for files, `ChildProcess` (via
  `src/process/run-command.ts`) for processes, `HttpClient` for the network, `Config` for environment
  variables (`src/environment-variables.ts`), `Console` for the CLI's output and `Effect.log*` for
  diagnostics.
- Expected failures are tagged errors in the error channel (`Schema.TaggedError`), never
  thrown. Unexpected ones are defects.
- JSON from files, processes and HTTP is decoded with `Schema`.
- Public effectful functions are `Effect.fn("name")(function* …)` so they show up in traces, except
  on the cache server's per-request paths (`GrpcServer`, `Cas`, `LocalStore`), where the span would
  cost every compile.
- Resources (servers, clients, child processes, signal handlers) are acquired with
  `Effect.acquireRelease` in a `Scope`.
- Pure functions stay plain functions: parsing, formatting and planning need no Effect.
