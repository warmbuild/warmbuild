# The Warmbuild cache on a developer's Mac

Local Xcode builds read the compiled modules CI wrote on the default branch: a compilation whose key
CI already produced is fetched instead of compiled. Laptops only read; CI writes.

Needs: Xcode 26+, Node 20+, git, and a GitHub account that belongs to an approved Warmbuild account
(the user or organisation that installed the Warmbuild GitHub App).

## Set up (once)

```sh
curl -fsSL https://warmbuild-dev.mikitahimpel.com/install.sh | sh         # ~/.warmbuild/bin/warmbuild; needs macOS and Node 20+
echo 'export PATH="$HOME/.warmbuild/bin:$PATH"' >> ~/.zshrc
echo 'export XCODE_XCCONFIG_FILE="$HOME/.warmbuild/warmbuild.xcconfig"' >> ~/.zshrc
exec zsh
warmbuild login                  # GitHub device code; the token goes to the Keychain
cd ~/src/your-app                # the repository root
warmbuild start                  # LaunchAgent + xcconfig + link for this checkout
```

Then quit and reopen Xcode once.

The installer downloads `warmbuild.mjs` from a pinned release of
[mikitahimpel/warmbuild-action](https://github.com/mikitahimpel/warmbuild-action/releases), checks
it against the `warmbuild.mjs.sha256` published beside it, and writes `~/.warmbuild/bin/warmbuild`.
It needs no sudo and changes no shell profile unless you add `| sh -s -- --add-to-path`. A copy is
`install.sh` in the Action repository. Without Node 20+ or on another OS it stops with a message and
installs nothing.

`login` prints `Open https://github.com/login/device and enter the code XXXX-XXXX`, then
`Signed in to <account>. The token is in the macOS Keychain (service warmbuild) (read-only, until …)`.
With several accounts it asks for `--tenant <account>`.

`start` prints:

```
Warmbuild is on (read-only).
Account: <account>
Checkout: /Users/you/src/your-app (as /tmp/warmbuild/src, like CI)
xcconfig: /Users/you/.warmbuild/warmbuild.xcconfig
…
```

## What `start` sets up

- `~/.warmbuild/bin/warmbuild`: a wrapper that runs `warmbuild.mjs` with an absolute node path
  (written by the installer, refreshed by `start`).
- A LaunchAgent (`~/Library/LaunchAgents/com.warmbuild.cache.plist`) runs the cache server on
  `~/.warmbuild/warmbuild.sock`, restarts it when it crashes and starts it at login. It also runs
  `launchctl setenv XCODE_XCCONFIG_FILE ~/.warmbuild/warmbuild.xcconfig` at every login, which is
  how the Xcode app (started from the Dock or Finder) picks the settings up.
- `~/.warmbuild/warmbuild.xcconfig`: the same settings the GitHub Action exports, including the
  same prefix maps (checkout → `/tmp/warmbuild/src`, derived data →
  `/tmp/warmbuild/derived/{temp,products,root}`). It points at the server only while the server
  answers; when the server stops, the file is emptied and builds run as plain local builds.
- `/tmp/warmbuild/src`: a symlink to the checkout, so `#filePath` and the debugger find real files.

`xcodebuild` reads the xcconfig through `XCODE_XCCONFIG_FILE` in the shell. For a one-off without
the shell profile: `XCODE_XCCONFIG_FILE=~/.warmbuild/warmbuild.xcconfig xcodebuild …`. If you
already had your own `XCODE_XCCONFIG_FILE`, add `#include "/Users/you/.warmbuild/warmbuild.xcconfig"`
to it instead.

## Worktrees and several repositories

One checkout at a time is mapped to `/tmp/warmbuild/src`, exactly as on CI: the one
`/tmp/warmbuild/src` links to, set by the last `start`, `link` or `run`. Builds in that checkout use
CI's keys. Builds in any other checkout still work and still use this Mac's cache, but their paths
are not rewritten, so they do not share keys with CI. `warmbuild status` shows the mapped checkout.

When you switch to another worktree or repository, run `warmbuild link` there first. For the Xcode
app you can add a scheme pre-action (Edit Scheme → Build → Pre-actions, "Provide build settings
from" your app target):

```sh
cd "$SRCROOT" && "$HOME/.warmbuild/bin/warmbuild" link
```

Why only one: Xcode also uses the maps backwards, to turn `/tmp/warmbuild/src/…` in diagnostics,
dependency files and replayed outputs into real paths. With several checkouts mapped to the same
root, the first one wins, and warnings and errors point at files in the wrong worktree. Two builds
in different checkouts at the same time also need the link in two places; build one at a time, or
use `warmbuild run -- xcodebuild …` for the second.

A checkout path with a space cannot be mapped (Xcode's prefix maps are space-separated); such
builds still work, only without CI's keys. `warmbuild status` lists them.

## Check it works

```sh
xcodebuild -scheme App -destination 'generic/platform=iOS Simulator' clean build
warmbuild status
```

The format (illustrative numbers; yours depend on the project and on what CI built):

```
Warmbuild: on (read-only), pid 4242
Account: acme (token until 2/10/2027)
Source root: /tmp/warmbuild/src → /Users/you/src/your-app
Mapped checkout: /Users/you/src/your-app
Last build (12 s ago): hits 1840 (1795 from Warmbuild, 45 local), misses 31, hit rate 98%, down 412.6 MB, up 0.0 MB
```

`warmbuild status --json` prints the same for scripts; the exit code is 0 when the cache is on.

Reading the numbers: a hit is a compilation whose result came from this Mac's cache or from
Warmbuild; a miss was compiled. How many hits a build gets depends on how much of it CI built with
the same keys. Misses come from keys that differ from CI's:

- **Another Xcode.** `xcodebuild -version` must match the CI runner's.
- **Another configuration or destination.** CI's fill job builds e.g. `Debug` for
  `generic/platform=iOS Simulator`; the Xcode app builds for the selected simulator's architecture.
  Fill the configurations and destinations developers use (a second `xcodebuild` in the fill job).
- **The checkout is not mapped.** `Mapped checkout` must name it; run `warmbuild link` there.
- **CI has not built `main` since the change**, or the account is not approved yet (`Account:`
  line, and `failed requests` on the last build).

## Everyday commands

| Command | |
| --- | --- |
| `warmbuild status` | on or off, account, mapped checkouts, the last build's hits, misses and MB |
| `warmbuild link` | map this checkout (one at a time) and point `/tmp/warmbuild/src` here |
| `warmbuild stop` | turn it off: unloads the LaunchAgent, empties the xcconfig; builds run plain |
| `warmbuild start` | turn it on again (also after updating) |
| `warmbuild run -- xcodebuild …` | one build with its own short-lived server, no LaunchAgent |
| `warmbuild login --write` | account admins only: a token that may upload; then `warmbuild start --write` |

Update: run the install line again, then `warmbuild start`. Remove: `warmbuild stop`,
`rm -rf ~/.warmbuild`, `security delete-generic-password -s warmbuild`.

## CI reports from the command line

The same data as the dashboard's *CI report* tab, read with the login token (read-only, your
account's repositories only). The repository defaults to this checkout's GitHub `origin`; pass
`--repo owner/name` elsewhere. Reports hold names, durations, counts and sizes, never source or logs.

| Command | Prints |
| --- | --- |
| `warmbuild builds [--branch main] [--limit 20]` | recent CI jobs: duration, cache hits, misses and rate, test results |
| `warmbuild report [--job <id>]` | one job (default: the newest): time per category, targets by compile time with cache hits and misses, slowest tasks and tests |
| `warmbuild findings` | the dashboard's findings, with the estimated time per job |
| `warmbuild tests --slow\|--flaky\|--failing [--limit 20]` | the slowest tests (median and max), tests that failed and then passed on a retry, or tests that failed every run of a job, over the last 60 jobs |
| `warmbuild why-miss <target> [--jobs 10]` | the target's hits and misses in recent jobs, and which of Xcode, runner, ref, event and commit differ from the last job where it had no misses |

Every command takes `--json`. Shapes (fields may be added, never renamed or removed):

- `builds`: an array of jobs: `id`, `createdAt` (ms), `workflow`, `job`, `runId`, `runAttempt`,
  `ref`, `sha`, `event`, `pr`, `wallMs`, `split` (category → ms), `cacheHits`, `cacheMisses`,
  `passed`, `failed`, `flaky`.
- `report`: `{id, repository, createdAt, report, view}`. `report` is the full stored report;
  `view` is what the text shows: `job`, `wallMs`, `cache`, `categories`, `targets[]` (`name`,
  `compileMs`, `taskMs`, `cacheHits`, `cacheMisses`), `slowTasks[]`, `slowTests[]`, `tests[]`.
- `findings`: `{repository, jobs, split, findings[]}`, each finding with `kind`, `title`, `detail`,
  `fix`, `saveMs` (or `null`), `items[]` (`name`, `value`).
- `tests --slow|--flaky|--failing`: an array of tests: `id` (target/class/method), `jobs`, `runs`,
  `failures`, `flakyJobs`, `failedJobs`, `medianMs`, `maxMs`, `lastAt`, `lastResult`, `lastPr`.
  Reports keep each run's slowest, failed and flaky tests only, so `jobs` counts the jobs that
  recorded the test.
- `why-miss`: `{target, jobs[], lastFullHit, changed[]}`; `jobs[]` has `id`, `createdAt`, `sha`,
  `ref`, `event`, `xcode`, `runner`, `hits`, `misses`; `changed[]` has `field`, `from`, `to`.

Cache keys are hashes, so `why-miss` cannot name the input that changed inside a key; it shows
which recorded circumstances of the jobs differ. A failed request prints `warmbuild: <reason>` on
stderr and exits 1.

## Never fails a build

- Server down or stopped: the xcconfig is empty, Xcode builds without the cache.
- Not signed in, token expired or revoked, account not approved, Warmbuild off or unreachable: the
  server answers from this Mac's own cache only, and asks Warmbuild again after 5 minutes.
- Something odd: `warmbuild stop`, build, and send `~/.warmbuild/warmbuild.log`.

## AI coding agents

The Action repository ships a skill that tells agents (Claude Code, Codex, Cursor) to check the
cache, build with it, read hits and misses, and fall back to a plain build:

```sh
# Claude Code, for you: ~/.claude/skills; for one repository: .claude/skills
mkdir -p ~/.claude/skills/warmbuild
curl -fsSL https://raw.githubusercontent.com/mikitahimpel/warmbuild-action/v1/skills/warmbuild/SKILL.md \
  -o ~/.claude/skills/warmbuild/SKILL.md
```

Other agents: paste
[`skills/warmbuild/AGENTS-snippet.md`](https://github.com/mikitahimpel/warmbuild-action/blob/v1/skills/warmbuild/AGENTS-snippet.md)
into the repository's `AGENTS.md`.

## Security

- The token is a Warmbuild API token for one account, read-only by default, valid 90 days. It is
  stored only in the login Keychain (generic password, service `warmbuild`) and passed to
  `security` on stdin, never in argv, a file or a log. Revoke it on the dashboard (*Tokens*).
- `login` needs membership of the account (the GitHub App installation); a write token needs an
  admin of it. The server refuses uploads from read-only tokens, and the client does not try
  without `--write`.
