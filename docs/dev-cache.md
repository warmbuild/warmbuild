# The Warmbuild cache on a developer's Mac

Local Xcode builds read the compiled modules CI wrote on the default branch: a compilation whose key
CI already produced is fetched instead of compiled. Laptops only read; CI writes.

Needs: macOS, Xcode 26+, git, and GitHub access to a repository of an approved Warmbuild account
(the user or organisation that installed the Warmbuild GitHub App), or an invite link from its
admin. See [For a team](#for-a-team). No Node.js: the CLI is one binary.

**Swift compile tasks hit what CI compiled only on Xcode 27.** Xcode 26's Swift compiler crashes on
remapped source paths, so its Swift keys hold the checkout and DerivedData paths, which differ
between a CI runner and a Mac: on Xcode 26 a Mac hits CI's Clang modules, and its own earlier
Swift compiles at the same paths ([Worktrees](#worktrees-and-several-repositories)).

## Set up (once)

In your repository:

```sh
cd ~/src/your-app
curl -fsSL https://warmbuild.dev/install.sh | sh
```

That one command:

1. downloads the binary for this Mac, `warmbuild-darwin-arm64.gz` (Apple silicon, also from a
   shell under Rosetta) or `warmbuild-darwin-x64.gz` (Intel), from a pinned release of
   [warmbuild/action](https://github.com/warmbuild/action/releases), checks it against the
   `.sha256` published beside it, and writes it to `~/.warmbuild/bin/warmbuild` (no sudo; a
   mismatch installs nothing). The binary carries its own Node.js runtime (a Node single
   executable application), so the Mac needs none;
2. links `~/.local/bin/warmbuild` to it: the folder for user commands that most shells (and
   Claude Code's installer) already put on PATH, so agents find `warmbuild` with no setup. Only when
   that folder is not on PATH, it offers to add it in `~/.zshrc` (`~/.bash_profile` for bash).
   Without a terminal (an agent, a script) it only prints the line; `| sh -s -- --add-to-path` adds
   it without asking, `--no-modify-path` never does;
3. signs you in with a GitHub device code when there is no token yet (in a terminal; otherwise it
   prints `warmbuild login`);
4. runs `warmbuild start` when it runs inside a git repository: the LaunchAgent, which also starts
   the cache at every login, `XCODE_XCCONFIG_FILE` for Xcode and for new shells (see below), and
   the link for every worktree of this repository. Outside one it prints
   `cd <your repository> && warmbuild start`.

Run it again to update: it replaces the CLI and restarts the cache on the new version (from any
directory, once the cache is set up). A copy is `install.sh` in the Action repository.

`login` prints `Open https://github.com/login/device and enter the code XXXX-XXXX`, then
`✓ Signed in to <account>. The token is in the macOS Keychain (service warmbuild) (read-only, until …)`;
in a terminal a spinner shows `Waiting for GitHub…` meanwhile.
With several accounts it uses the one that owns the repository: the `origin` of the current
checkout and of the repositories `start` linked (`Using the account <account>: it owns
<owner>/<repository>.`). When none of them, or more than one, owns them, it asks which account in a
terminal, and otherwise fails with `pass --tenant with one of: …`. `--tenant <account>` always
wins.

`start` asks once, in a terminal:

```
Add export XCODE_XCCONFIG_FILE="/Users/you/.warmbuild/warmbuild.xcconfig" to ~/.zshrc, so xcodebuild in new shells uses the cache? [Y/n]
```

and prints:

```
● Warmbuild is on (read-only).

  Account     <account>
  Repository  /Users/you/src/your-app
              and its 12 other worktrees, each as /tmp/warmbuild/src like CI
  Projects    App (ios)
              AppKit (Packages/AppKit)
  xcconfig    /Users/you/.warmbuild/warmbuild.xcconfig

  ✓ xcodebuild: new shells use the cache (added to ~/.zshrc).
  ! In this shell:
      export XCODE_XCCONFIG_FILE="/Users/you/.warmbuild/warmbuild.xcconfig"
  ! Xcode was opened before Warmbuild started: quit and reopen it once, so its builds use the cache.
  ✓ CI has filled the cache for acme/app with Xcode 27.2 (17C52), as this Mac has (main at 0123abcd, 3 h ago, its own hit rate 97%).
```

In a terminal the state is coloured, secondary text is dimmed and a spinner runs while `start`
waits for the cache server. Piped, in CI, with `NO_COLOR` or `TERM=dumb` the CLI prints this same
text without colour or animation.

- **The profile line.** Xcode gets `XCODE_XCCONFIG_FILE` from launchd (below); a shell gets its
  environment from the terminal app, so `xcodebuild` in a shell needs the line in the login shell's
  profile (`~/.zshrc`, or `~/.bash_profile` for bash). `start` never edits it without a yes:
  `--add-to-profile` adds it without asking, `--no-modify-profile` (and any `start` without a
  terminal, or `--quiet`) only prints it. A profile that already sets `XCODE_XCCONFIG_FILE` to
  anything is left alone. `install.sh` passes the answer it got for PATH: `--add-to-path` adds
  both, `--no-modify-path` neither.
- **Reopen Xcode** is said only when Xcode is open and its environment lacks the variable, and
  only once for that Xcode.
- **CI's fill.** The last line says whether CI has reported a build of this repository, with which
  Xcode, and whether that is this Mac's Xcode (the same check as `warmbuild doctor`, at most a few
  seconds). If CI has not filled it: builds compile locally until it does; the GitHub Action
  `warmbuild/action@v1` fills it on a push to the default branch, built with the same Xcode version
  as the Macs (another Xcode version never hits). It also says when it cannot tell: not signed in,
  offline, or a repository without a GitHub `origin`.

## For a team

Nobody needs an invitation or has to remember the CLI.

**Access follows GitHub.** `warmbuild login` sends the GitHub repositories this Mac builds (the
current checkout's `origin` and every linked repository's). For each one whose account installed
the Warmbuild GitHub App and is approved, Warmbuild asks GitHub, as the App, whether you are a
collaborator: a direct collaborator, or on an organisation's repository also a member who reaches
it through the base permission or a team. If you are, the token reads the cache of those
repositories (read-only: CI alone writes). GitHub is asked again every day, so access removed on
GitHub closes the cache within a day; the token then stops at its next session (at most 2 hours).
Everyone being able to read a _public_ repository does not count: only collaborators. Members of
the account (organisation members, the owner of a personal account) read the whole account as
before.

`login` prints which repositories the token reads, e.g. `Signed in to acme (read-only, for
acme/app, until 2/10/2027)`.

**Invite links** for people without GitHub access to the repository (contractors): an account admin
creates one on the dashboard (_Team_ tab: a repository or `*` for all, a note, 7–90 days). The
person opens it, signs in with GitHub, and runs the install line the page shows. Access ends when
the link expires or the admin revokes it; revoking ends it for everyone who used the link. The
link's code is shown once and kept only as a hash.

**The Team tab** lists who used the cache: access (admin, member, GitHub access, invite), the last
build, builds and hit rate per developer over 30 days, and when their token was last used. _Revoke_
ends a developer's tokens and keeps them out of the account, whatever GitHub says, until an admin
restores them.

**`warmbuild init`**, once, by whoever owns the repository, then commit what it changed:

1. the optional include (`#include? "warmbuild.local.xcconfig"`, see
   [How builds read the xcconfig](#how-builds-read-the-xcconfig)), so on Macs with Warmbuild the
   project's own targets use the cache without an environment variable (Swift package targets still
   need `XCODE_XCCONFIG_FILE`);
2. a build step named _Warmbuild_ in the app target (XcodeGen: `preBuildScripts` in `project.yml`;
   a plain project: a script phase, first in the app target). On a Mac without Warmbuild each
   build shows one Xcode warning:

   ```
   warning: Builds can reuse CI's compiled code: curl -fsSL https://warmbuild.dev/install.sh | sh
   ```

   It only checks the build setting `WARMBUILD_INSTALLED`, which Warmbuild's xcconfigs set on every
   Mac that has it (running or stopped). It reads no file, downloads and runs nothing, never fails
   the build, costs a few milliseconds of `/bin/sh`, and is silent where Warmbuild is installed and
   on CI (`$CI`). It always runs (no "will be run during every build" warning).

`warmbuild start` adds both when it adds the include line. XcodeGen: run `xcodegen` afterwards.

**`warmbuild invite`** prints a message for the team chat: the install line and what it does (also
on the _Team_ tab).

**Homebrew**, e.g. in the team's `Brewfile`:

```ruby
tap "warmbuild/tap"
brew "warmbuild"
```

`brew bundle` installs it; then, once in the repository, `warmbuild login && warmbuild start`.
The formula runs the bundle `warmbuild.mjs` on Homebrew's `node`, not the binary. Warmbuild keeps
its own copy in `~/.warmbuild` and updates it daily; `brew upgrade` updates Homebrew's. The
`warmbuild` command runs whichever was installed last, so neither downgrades the other.

### In a Nix flake

A repository that pins its tools in a `flake.nix` pins Warmbuild there too, so every Mac runs the
same version (Apple silicon; Nixpkgs no longer supports Intel Macs, which keep the install line).
Each release of `warmbuild/action` from 1.14.3 carries a flake whose package is that release's
binary:

```nix
{
  inputs.warmbuild.url = "github:warmbuild/action/v1";
  inputs.warmbuild.inputs.nixpkgs.follows = "nixpkgs";

  outputs = { nixpkgs, warmbuild, ... }: {
    devShells.aarch64-darwin.default = nixpkgs.legacyPackages.aarch64-darwin.mkShell {
      packages = [ warmbuild.packages.aarch64-darwin.warmbuild ];
    };
  };
}
```

`flake.lock` holds the exact release; `github:warmbuild/action/v1.15.0` names one outright. Then,
once per Mac, in the dev shell in the repository: `warmbuild login && warmbuild start`.

- `start` points `~/.warmbuild/bin/warmbuild`, which the LaunchAgent runs, at the store path it ran
  from. Nothing updates it but the flake: after `nix flake update warmbuild`, run `warmbuild start`
  again in the dev shell, and the cache restarts on the new version.
- The cache runs from that store path, so keep it from garbage collection (nix-direnv keeps the dev
  shell's). If it was collected, `warmbuild start` in the dev shell sets it up again.

**Coding agents** set it up from the repository's `AGENTS.md` or `CLAUDE.md`: paste
[`skills/warmbuild/AGENTS-snippet.md`](https://github.com/warmbuild/action/blob/v1/skills/warmbuild/AGENTS-snippet.md).
It tells them to install when `warmbuild` is missing, hand the GitHub sign-in code to you, build
with the cache and fall back to a plain build.

## What `start` sets up

- `~/.warmbuild/bin/warmbuild`: the binary (written by the installer, refreshed by `start` and
  self-update). Started from npm, npx or Homebrew instead, `start` writes there a wrapper that runs
  `~/.warmbuild/bin/warmbuild.mjs` with an absolute node path. Started from the Nix store, it
  writes a wrapper that runs the store path `start` ran from, and copies nothing.
- A LaunchAgent (`~/Library/LaunchAgents/com.warmbuild.cache.plist`) runs the cache server on
  `~/.warmbuild/warmbuild.sock`, restarts it when it crashes and starts it at login. It also runs
  `launchctl setenv XCODE_XCCONFIG_FILE ~/.warmbuild/warmbuild.xcconfig` at every login, which is
  how the Xcode app (started from the Dock or Finder) picks the settings up.
- `~/.warmbuild/warmbuild.xcconfig`: the same settings the GitHub Action exports, including the
  same prefix maps (checkout → `/tmp/warmbuild/src`, derived data →
  `/tmp/warmbuild/derived/{temp,products,root}`). It points at the server only while the server
  answers; when the server stops, the file is emptied and builds run as plain local builds.
- Xcode's on-disk cache stays in each DerivedData folder (`CompilationCache.noindex`, where Xcode
  keeps it without Warmbuild); the server's store in `~/.warmbuild/store` is shared by all of them.

### The local tier's size

The server's store in `~/.warmbuild/store` is capped at 10 GiB. Once an hour, or sooner after a
large fill, the server removes the least recently used files until the store is at 80% of the cap.
Files used in the last 10 minutes stay, so a running build keeps what it just wrote or fetched; a
file removed under a build is a local miss, which Warmbuild's cache answers.

- Another cap: `{ "maxSize": "20G" }` in `~/.warmbuild/config.json` (read when the daemon
  starts), `WARMBUILD_MAX_SIZE` for a CI server, or `serve --max-size`. Sizes are `20G`, `512MiB`,
  `10 GB` or bytes.
- `warmbuild gc [--max-size 5G] [--json]` sweeps now, also while the server runs.
- With less than 10 GiB free on the disk the sweep shrinks the store further, the server log warns,
  and `warmbuild status` prints a warning. The usual cause is DerivedData of old worktrees, which
  Warmbuild never deletes: remove the ones you no longer build.

### What each worktree's DerivedData costs

Xcode asks the server for each cached object over gRPC. The server answers inline for payloads up
to 1 MiB, and with a file in `~/.warmbuild/store/out/` for larger ones when Xcode sets
`write_to_disk` (Xcode 27 does). Either way Xcode keeps its own copy in the worktree's
`CompilationCache.noindex`: it copies a handed-off file into a `leaf.*.v1` file of its cache (a
new inode) and deletes ours. A clone or a hardlink of a kept copy therefore saves nothing, and the
server writes a plain file.

Measured on an M-series Mac with Xcode 27.2, `fixtures/ios`, Debug for the simulator, store warm
from worktree A, worktree B built with empty DerivedData (#77):

| B's DerivedData                                   | Apparent size | Of which `CompilationCache.noindex` |
| ------------------------------------------------- | ------------: | ----------------------------------: |
| Its own CAS (Warmbuild's setting)                 |       431 MiB |                             269 MiB |
| One `COMPILATION_CACHE_CAS_PATH` for both (trial) |       161 MiB |                    shared (289 MiB) |

The rest of B (131 MiB `SDKExplicitPrecompiledModules`, 17 MiB `ModuleCache.noindex`, the
products) is Xcode's per-DerivedData work and does not come from the cache. A shared CAS path
would remove the largest per-worktree cost, but Xcode then answers a worktree's lookups from what
another worktree fetched, out of the server's sight (`dev-xcconfig.ts`), so `status` could not
count them.

`start` stops a running server of another version first (and anything it left behind), then waits
for the new one to say it is ready, however long a busy Mac takes. If it gives up while the server
is still starting, the server turns the cache on by itself once it answers.

- `/tmp/warmbuild/src`: a symlink to a checkout, so `#filePath` and the debugger find real files.
  It points at the checkout of the newest `xcodebuild` the daemon saw start (or of the last
  `start` or `link`); cache keys do not depend on it.

## How builds read the xcconfig

Two ways, with the same settings. `XCODE_XCCONFIG_FILE` reaches every target; the include line
reaches only the project's own targets. A project that builds Swift packages (local ones, as in a
modular app, or remote ones) needs `XCODE_XCCONFIG_FILE` for them, include or not.

|                                        | The project's own targets | Swift package targets | Project or target settings with the same names |
| -------------------------------------- | ------------------------- | --------------------- | ---------------------------------------------- |
| `XCODE_XCCONFIG_FILE`                  | yes                       | yes                   | lose to it                                     |
| `#include? "warmbuild.local.xcconfig"` | yes                       | no                    | win over it                                    |

The Xcode app always has `XCODE_XCCONFIG_FILE` (the LaunchAgent sets it through `launchctl setenv`;
an Xcode that was open before is named once by `start`, to reopen). For `xcodebuild`, `start` offers
the line in the shell's profile unless the project includes the xcconfig and has no Swift packages.
`warmbuild start` and `warmbuild doctor` say which case a project is.

**One line in the project.** `start` offers, in a terminal, to add this to the project's own
xcconfig; `warmbuild start --add-include` adds it without asking:

```
#include? "warmbuild.local.xcconfig"
```

- XcodeGen: the line goes into the xcconfigs named under `configFiles` in `project.yml`. Without
  `configFiles`, `start` creates `Warmbuild.xcconfig` beside `project.yml` with the line and names it
  under `configFiles` for every configuration (run `xcodegen` once afterwards).
- A plain `.xcodeproj`: the line goes into the xcconfig its project configurations are based on.
  Without one, `start` prints how to set one (Project > Info > Configurations); it does not edit
  `project.pbxproj`.
- Commit the change. Xcode reads an `#include` path literally, relative to the including file, so
  the line cannot name your home directory. Instead `start` and the daemon write
  `warmbuild.local.xcconfig` beside each including file, in every worktree of the linked
  repositories (new ones within seconds), containing
  `#include? "/Users/you/.warmbuild/warmbuild.xcconfig"`. Git ignores it (`.git/info/exclude`).
- Both includes are optional (`#include?`): a Mac without Warmbuild, a fresh clone or CI builds
  exactly as before, and the GitHub Action keeps using `XCODE_XCCONFIG_FILE`.
- Xcode builds each Swift package's targets in a project of its own, which never reads the app
  project's base xcconfig, so the include gives them nothing: they build with Xcode's local cache
  only and miss everything CI compiled, and the app targets that import them miss too. Measured on
  a modular app (seven projects, six of them local packages): 33% hits with the include alone,
  95% with `XCODE_XCCONFIG_FILE`.
- The include sits at the lowest level of the project's settings: a project or target setting with
  the same name (`COMPILATION_CACHE_*`, `*_PREFIX_MAPPING*`) wins over it. Another
  `COMPILATION_CACHE_CAS_PATH` only moves Xcode's on-disk copy; `start` and `doctor` name the
  others, which cost hits.
- Declining the question once is remembered per repository (`noInclude` in `~/.warmbuild/config.json`).

**`XCODE_XCCONFIG_FILE`.** Every target, without a repository change: the line `start` adds to
`~/.zshrc` after asking (shells opened before that do not have it; `start` prints the `export` for
the current one), or per build `XCODE_XCCONFIG_FILE=~/.warmbuild/warmbuild.xcconfig xcodebuild …`.
The LaunchAgent sets it for the Xcode app (`launchctl setenv`) at every login. If you already had
your own `XCODE_XCCONFIG_FILE`, add `#include "/Users/you/.warmbuild/warmbuild.xcconfig"` to it.

## Worktrees and several repositories

`start` (or `link`) in any checkout of a repository maps all its worktrees, including ones created
later: every build maps its own checkout to `/tmp/warmbuild/src`, as CI maps its workspace, so a
build in any worktree, at any path, with any DerivedData folder, gets CI's keys for the files it
has not changed. Several worktrees can build at the same time. Run `start` once per repository;
`warmbuild status` lists the repositories, their projects and each worktree's last build.

How: the xcconfig is the same file for every build, so it cannot name a checkout. It lists each
project of the linked repositories by name and how far it sits below the checkout root (from
`project.yml`, `.xcodeproj` and `Package.swift` files, also generated ones git ignores), and Xcode
works the checkout out per build: `$(SRCROOT)/../..` for a project in `apps/ios`. Each build sees
only its own checkout in the maps, which matters because Xcode also uses them backwards (to turn
`/tmp/warmbuild/src/…` in diagnostics and replayed outputs into real paths). The daemon looks for
new worktrees and projects every few seconds.

DerivedData maps cover the project's own folder (Xcode's default under
`~/Library/Developer/Xcode/DerivedData`, or any `-derivedDataPath`) and Xcode's shared module cache.

Limits:

- One project name at different places (a package moved on a newer branch, or an `App` in two
  repositories at different depths): the place most worktrees have wins, and worktrees with the
  other one miss for that project. With as many worktrees on each side, the name is not mapped;
  `status` lists it. Its builds work, without CI's keys.
- A checkout path with a space cannot be mapped (Xcode's prefix maps are space-separated).
- With Xcode 26, Swift compiles hit only from the same checkout path and DerivedData folder: its
  compiler crashes on mapped source paths, so they are not mapped
  ([architecture.md](architecture.md), _Xcode 26 and Swift_). Xcode 27 shares across worktrees.
- Keep worktrees and DerivedData out of `/tmp` (also `/private/tmp`): there, compilations that use a
  C module of the project (and the Swift code importing it) miss, 10–20 of 218 in the fixture
  app on Xcode 27.1. A folder in your home directory, or Xcode's default DerivedData, hits.
- Xcode 26 puts the DerivedData path into Swift keys despite the maps: Swift compilations hit only
  when DerivedData is at the same path as on CI (Clang modules hit anywhere). Xcode 27 does not.
- `#filePath` is `/tmp/warmbuild/src/…` in every worktree (it has to be, for CI's compiled code to
  be reused), and that link points at one checkout at a time. Tests that read or write files next
  to their sources through `#filePath` use the checkout the link points at; when two worktrees run
  such tests at the same time, run `warmbuild link` before each, or give those tests another way
  to find their files (an environment variable, or `Bundle` resources).

## Check it works

```sh
warmbuild run -- xcodebuild -scheme App -destination 'generic/platform=iOS Simulator' clean build
```

It starts xcodebuild without the shell's `XCODE_XCCONFIG_FILE`, which would outrank its own
settings and send the build to the daemon instead, and says so in one line. It ends with one line
on stderr (so an `xcbeautify` pipe on stdout keeps it):

```
warmbuild: 1,840 of 1,871 compile tasks from the cache, about −4 min (estimate)
```

The time is an **estimate**, made the way the dashboard makes it: each hit is a compile task that
did not run, priced at what a miss costs in a cold build (one with more than four misses per hit:
its duration over its misses). The CLI prices it with this Mac's last 20 cold builds
(`cold-builds.json` beside the cache's store), 200 ms a task before the first. Without hits there is no
time; under a second, the count alone.

After a plain `xcodebuild` (or a build in the Xcode app), `warmbuild status` shows the same line
for the last build. The format (illustrative numbers; yours depend on the project and on what CI
built):

```
● Warmbuild 1.11.0: on (read-only), pid 4242

  Account      acme (token until 2/10/2027)
  Source root  /tmp/warmbuild/src → /Users/you/src/your-app
               for #filePath and the debugger; keys do not depend on it
  Projects     App (ios)
               AppKit (Packages/AppKit)
  Last build   12 s ago, all worktrees
               hits 1840 (1795 from Warmbuild, 45 local), misses 31, hit rate 98%
               down 412.6 MB, up 0.0 MB, failed requests 2 (network 2)
  Saved        1,840 of 1,871 compile tasks from the cache, about −4 min (estimate)
               why a target missed: warmbuild why-miss <target> compares it with the CI jobs that built it
  Worktrees    13, 2 built since the cache started
               ~/src/your-app: 12 s ago, hits 1840, misses 31, hit rate 98%
               ~/src/your-app-feature: 6 min ago, hits 1702, misses 169, hit rate 91%
  Local tier   6.2 GB in ~/.warmbuild/store (measured 4 min ago); last GC 40 min ago
               cap 10 GiB, disk 84 GiB free (warmbuild gc shrinks it now)
  DerivedData  48.1 GB in 13 worktrees
               ~/src/your-app: 6.3 GB
               ~/src/your-app-feature: 5.9 GB
               …
```

- **Failed requests** are counted by reason: `network` (offline, timed out), `token` (not signed
  in, token expired or revoked: `warmbuild login`), `key` (the server rejected a key or body),
  `account` (not approved yet, quota used up, Warmbuild switched off) and `server` (an error
  answer). A failed request is a miss from Warmbuild; the build goes on with this Mac's cache.
- **Local tier** is the server's store, shared by every worktree. **DerivedData** is each
  worktree's DerivedData: Xcode's default folders whose project is in the worktree, and any
  `-derivedDataPath` the daemon saw its builds use (a folder two worktrees share counts for both).
  The daemon measures both with `du` every 10 minutes, in the background, so `status` stays quick;
  they show once it has measured.
- **Last GC** is the last sweep of the local tier (see below), by the server or by
  `warmbuild gc`; the line after it shows the cap that sweep kept and the disk's free space.

`warmbuild status --json` prints the same for scripts and coding agents; the exit code is 0 when
the cache is on, 1 when it is off. The JSON is a stable interface: `schemaVersion` (now `1`) is
raised only when a field is renamed, removed or changes meaning; new fields can appear in any
release. Fields (times in Unix ms):

| Field                                   |                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `schemaVersion`                         | `1`                                                                                                                                                                                                                                                                                                                                                    |
| `generatedAt`                           | when the report was made; every "… ago" in the text is relative to it                                                                                                                                                                                                                                                                                  |
| `running`, `server`, `pid`              | the cache serves builds (daemon running, xcconfig pointing at it); `server` is `answers`, `slow` (running, but it did not answer within 2 s: a busy Mac), `starting` or `off`; the daemon's pid (from its pid file, or launchd's while it boots), or `null` when off                                                                                   |
| `version`, `mode`, `xcconfig`           | the CLI version, `read-only` or `read-write`, the xcconfig's path                                                                                                                                                                                                                                                                                      |
| `account`, `tokenExpiresAt`             | the signed-in account and its token's expiry, or `null`                                                                                                                                                                                                                                                                                                |
| `sourceRoot`                            | where `/tmp/warmbuild/src` points, or `null`                                                                                                                                                                                                                                                                                                           |
| `checkouts`, `unmappable`               | every mapped worktree; worktrees with a space in their path (not mapped)                                                                                                                                                                                                                                                                               |
| `repositories`, `projects`, `conflicts` | linked repositories; project name → folder below the checkout root (`""` for the root); names at two places in as many worktrees each (not mapped)                                                                                                                                                                                                     |
| `worktrees[]`                           | `path`, `counted` (has its own socket), `lastBuild` (`startedAt`, `endedAt`, `hits`, `misses`, `hitRate`) or `null`, `disk` (`bytes`, `derivedData[]`: its DerivedData at the last measurement) or `null`                                                                                                                                              |
| `lastBuild`                             | all worktrees together: `startedAt`, `endedAt`, `hits`, `misses`, `hitRate` (0–1), `remoteHits`, `localHits`, `mbDown`, `mbUp`, `httpFailures`, `failedRequests` (`network`, `token`, `key`, `account`, `server`), `estimatedSavedMs` (the estimate above; `null` without hits); or `null`                                                             |
| `localTier`                             | `path`, `bytes` and `measuredAt` (`null` before the first measurement), `lastGcAt` and `maxBytes` (the last sweep and its cap; `null` before the first), `freeBytes` on its disk now, `lowDisk` (below 10 GiB free)                                                                                                                                    |
| `diagnosis`                             | `{id, detail, fix}` (see below) or `null`                                                                                                                                                                                                                                                                                                              |
| `prewarm`                               | `null` without a registered prewarm; else `window`, `inWindow`, `nextWindowAt`, `heldBack` (`{at, reason}`: why the window's prewarm waits) or `null`, `running` (`{pid, checkout, startedAt}`) or `null`, `projects[]` (`checkout`, `ref`, `command`, `log`, `lastRun`, `lastSuccess`, `checked`; see [Prewarm](#prewarm-a-warm-cache-every-morning)) |

### Scripts and coding agents

- `warmbuild wait [--timeout 900]` blocks until the cache serves builds, so
  `warmbuild wait && xcodebuild …` builds with it. It prints one line and exits 0 when ready, 124
  when it is still not ready after `--timeout` seconds, and 1 at once when the cache is off (no
  daemon runs and no LaunchAgent will start one: `warmbuild start`).
- `warmbuild start --quiet` and `warmbuild stop --quiet` print one line: `Warmbuild: on
  (read-only)`, `Warmbuild: starting, not ready yet (see …)`, `Warmbuild: off, the cache server did
  not start (see …)`, or `Warmbuild: off`. A quiet `start` never asks; it adds the include line only
  with `--add-include`, the profile line only with `--add-to-profile`.

Exit codes, the same for every command:

| Code |                                                                                                                                                                   |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0    | done; for `status` and `wait`: the cache serves builds                                                                                                            |
| 1    | failed; for `status`: the cache is off                                                                                                                            |
| 2    | wrong command line: unknown command or flag, missing argument, flags that clash                                                                                   |
| 124  | gave up waiting: `wait --timeout`, a `start` whose server is still starting after 15 minutes, a CI job's server that did not answer or finish its uploads in time |

`warmbuild run -- …` exits with the build's own code.

When the cache is off, or this checkout's last build (else the last one overall) had at least 20
lookups and fewer than half hit, `status` adds the likely cause and its fix (`diagnosis` in the
JSON):

```
  ! Why: xcodebuild ran with -derivedDataPath /tmp/dd (under /tmp): compilations that use the project's C modules, and the Swift code importing them, never hit there.
    fix: Drop -derivedDataPath (Xcode's default works) or use a folder in your home directory, …
    (warmbuild doctor runs every check)
```

## Prewarm: a warm cache every morning

A Mac's first build of the day misses what changed overnight. The daemon can fill the local tier
before you sit down: each registered project says _what_ to build, Warmbuild decides _when_.

```sh
cd ~/src/your-app
warmbuild prewarm add -- ./scripts/prewarm.sh            # any command; --ref origin/main by default
warmbuild prewarm list                                   # the window, each project's last result
warmbuild prewarm run [--force] [<checkout>]             # now, outside the window
warmbuild prewarm remove [<checkout>]
```

- **One command per checkout.** `add` in the same checkout replaces it. The command runs in the
  checkout with the `PATH` of the shell that added it (launchd gives the daemon a bare one), with
  `XCODE_XCCONFIG_FILE` pointing at the cache, and with `WARMBUILD_PREWARM=1`,
  `WARMBUILD_PREWARM_REF` and `WARMBUILD_PREWARM_SHA` (the commit it prewarms) set. It should build
  what developers build (the Debug app, a Release archive) and leave the checkout as it found it;
  a dedicated worktree updated to `$WARMBUILD_PREWARM_SHA` keeps your own checkout untouched.
- **When.** Once a day in a window, `05:00-09:00` local time unless `~/.warmbuild/config.json` says
  otherwise (`{ "prewarmWindow": "04:00-07:00" }`; a window may run past midnight). The daemon (the
  LaunchAgent `warmbuild start` set up; no extra job) looks every minute and starts a project only
  when the Mac is idle: on mains power, no `xcodebuild` and no compiler running, no build using the
  cache in the last 20 s, and the 5-minute load average under 0.5 per core. One project at a time;
  the next waits until the Mac is idle again. A Mac asleep through the window prewarms the next day.
- **Only when the ref moved.** The daemon fetches the ref's remote (`origin/main` fetches
  `origin`) and runs the command only when the ref points elsewhere than at the last successful
  prewarm. Each project is looked at once per window: a failed prewarm waits for the next day
  (or `warmbuild prewarm run`). After a prewarm, the local tier is swept to its cap, as
  `warmbuild gc` does.
- **Results.** `warmbuild status` shows a _Prewarm_ field (`prewarm` in `--json`): the window,
  what holds the prewarm back, and each project's last result. `warmbuild doctor` warns about a
  failed prewarm with the command that retries it. Each run's output goes to
  `~/.warmbuild/prewarm/logs/<checkout>-<hash>.log`; the run before it is `….previous.log`.
- `prewarm run` ignores the window and the load: it refuses only while another `xcodebuild` runs,
  and skips a project whose ref has not moved. `--force` runs regardless. Two prewarms never run at
  once. A prewarm gives up after 3 hours.

Measured on a large iOS app: a Debug build of its dev client took 456 s with a cold cache, and
279 s end to end in a fresh worktree after a prewarm, with a hit rate of 96%.

## Why a build misses: `warmbuild doctor`

Runs every check and prints `✓`, `!` (needs action) or `✗` (the cache is off) with the fix for
each, a command on a line of its own; `–` is a check it could not run. In a terminal each check
resolves in place behind a spinner. Exit 1 when something is wrong; `--offline` skips Warmbuild
and GitHub, `--json` for scripts:

| Check                                                                                                                                                                     | Fix it prints                                                             |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| The server is not running, or runs an older version than the one installed                                                                                                | `warmbuild start`                                                         |
| The cache is starting                                                                                                                                                     | `warmbuild wait`                                                          |
| A newer release is out                                                                                                                                                    | `warmbuild update`                                                        |
| launchd gives apps no `XCODE_XCCONFIG_FILE` (the daemon sets it again every minute), or the open Xcode was started before it                                              | `warmbuild start`, or quit and reopen Xcode                               |
| Not signed in, or the token expired                                                                                                                                       | `warmbuild login`                                                         |
| Requests to Warmbuild failed in the last build (account not approved, offline; `status` counts them by reason)                                                            | read `~/.warmbuild/warmbuild.log`                                         |
| A recent `xcodebuild` did not use the xcconfig (no `XCODE_XCCONFIG_FILE`, no include, no cache traffic), or this shell and project have neither                           | `warmbuild start --add-include`, or export `XCODE_XCCONFIG_FILE`          |
| The project includes the xcconfig but builds Swift packages, and this shell (or the last build here) has no `XCODE_XCCONFIG_FILE`                                         | export `XCODE_XCCONFIG_FILE`                                              |
| A project in this checkout is not mapped to `/tmp/warmbuild/src` (the linked worktrees disagree on where it is)                                                           | `warmbuild status`; check out the default branch in the other worktrees   |
| This checkout is not linked                                                                                                                                               | `warmbuild start` there                                                   |
| DerivedData under `/tmp` or `/private/tmp` (a seen `-derivedDataPath`, or the Xcode app's Locations setting), or a worktree there                                         | Xcode's default DerivedData, or a folder in your home directory           |
| This Mac's Xcode differs from the one in CI's last fill (by build version)                                                                                                | the same Xcode as CI (`xcode-select -s …`), or move CI                    |
| A prewarm failed, or its checkout is gone                                                                                                                                 | `warmbuild prewarm run --force <checkout>`, or `warmbuild prewarm remove` |
| CI has not reported a build, has not built the default branch since newer commits, the fill commit is not fetched, or this checkout differs from it in more than 50 files | add the Action / let CI build / `git fetch` / rebase                      |

The daemon records each `xcodebuild` it sees (`~/.warmbuild/builds-seen.json`): its worktree,
`-derivedDataPath`, whether `XCODE_XCCONFIG_FILE` was in its environment, and whether its worktree
asked the cache anything while it ran. The CI checks read the newest push job's report with the
login token.

## Updates

The daemon checks the latest release of the Action repository once a day (after a failed check,
again an hour later). When it is newer, it downloads this Mac's binary
(`warmbuild-darwin-<arm64|x64>.gz`; an install that runs on node downloads `warmbuild.mjs`),
checks it against the published `.sha256` exactly as `install.sh` does, replaces
`~/.warmbuild/bin/warmbuild` (or `warmbuild.mjs`) and restarts itself on it once no build is running: no `xcodebuild` and no compiler process, and no
cache traffic for 20 s. A build is never cut off; the restart takes a few seconds, during which a
starting build runs without the cache. It never installs an older version.

- `warmbuild update`: the same, now; it waits for the restart.
- Installed from Nix, the version is the flake's: no daily check, and `warmbuild update` only says
  so ([In a Nix flake](#in-a-nix-flake)).
- Turn the daily check off: `{ "autoUpdate": false }` in `~/.warmbuild/config.json`.
- The install line still works as an update too.

Each linked worktree talks to the server on a socket of its own (`~/.warmbuild/s/<n>.sock`, named
in the xcconfig by checkout), which is how `status` counts each worktree's last build. It counts
what the server answered: a compilation Xcode finds in that DerivedData folder's own cache (a clean
rebuild in the same folder) is not asked for and not counted. `xcodebuild`'s own count is the
`Cache hit` and `Cache miss` lines in its output. Past 64 worktrees, the rest count only in the
total.

Reading the numbers: a hit is a compilation whose result came from this Mac's cache or from
Warmbuild; a miss was compiled. How many hits a build gets depends on how much of it CI built with
the same keys. Misses come from keys that differ from CI's:

- **Another Xcode.** `xcodebuild -version` must match the CI runner's.
- **Another configuration or destination.** CI's fill job builds e.g. `Debug` for
  `generic/platform=iOS Simulator`; the Xcode app builds for the selected simulator's architecture.
  Fill the configurations and destinations developers use (a second `xcodebuild` in the fill job).
- **The checkout is not mapped.** Its repository must be linked (`warmbuild start` there once) and
  its project must be in `Projects`; a name listed as not mapped is at two places in as many worktrees.
- **DerivedData or the worktree under `/tmp`.** Use a folder in your home directory or Xcode's
  default DerivedData.
- **CI has not built `main` since the change**, or the account is not approved yet (`Account`
  field, and `failed requests` on the last build).

## Everyday commands

| Command                            |                                                                                                                                                             |
| ---------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `warmbuild status`                 | on or off, version, account, linked repositories and projects, the last build's hits, misses and MB, each worktree's last build, and why a build hit little |
| `warmbuild wait [--timeout 900]`   | block until the cache serves builds (exit 0; 124 on timeout; 1 when it is off)                                                                              |
| `warmbuild doctor`                 | every check for a low hit rate, each with its fix                                                                                                           |
| `warmbuild update`                 | install the latest release now; the cache restarts on it between builds                                                                                     |
| `warmbuild start --add-include`    | add `#include? "warmbuild.local.xcconfig"` to this project without asking (its own targets; packages need `XCODE_XCCONFIG_FILE`)                            |
| `warmbuild start --add-to-profile` | add `export XCODE_XCCONFIG_FILE=…` to the shell's profile without asking (`--no-modify-profile`: never, only print it)                                      |
| `warmbuild link`                   | link this repository too (all its worktrees) and point `/tmp/warmbuild/src` here                                                                            |
| `warmbuild stop [--quiet]`         | turn it off: unloads the LaunchAgent, empties the xcconfig; builds run plain                                                                                |
| `warmbuild start [--quiet]`        | turn it on again (also after updating)                                                                                                                      |
| `warmbuild run -- xcodebuild …`    | one build with its own short-lived server, no LaunchAgent; ends with the compile tasks from the cache and the time saved (an estimate)                      |
| `warmbuild login --write`          | account admins only: a token that may upload; then `warmbuild start --write`                                                                                |
| `warmbuild init`                   | once per repository: the include line and the _Warmbuild_ build step, to commit                                                                             |
| `warmbuild invite`                 | a message for the team chat: the install line and what it does                                                                                              |
| `warmbuild prewarm add -- <cmd>`   | prewarm this checkout every morning when the Mac is idle and its ref moved (see [Prewarm](#prewarm-a-warm-cache-every-morning))                             |

Update: automatic (see _Updates_), or `warmbuild update`. Remove: `warmbuild stop`,
`rm -rf ~/.warmbuild`, `security delete-generic-password -s warmbuild`.

## CI reports from the command line

The same data as the dashboard's _CI report_ tab, read with the login token (read-only, your
account's repositories only). The repository defaults to this checkout's GitHub `origin`; pass
`--repo owner/name` elsewhere. Reports hold names, durations, counts and sizes, never source or logs.

| Command                                                   | Prints                                                                                                                                                                                                                                                                          |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `warmbuild builds [--branch main] [--limit 20]`           | recent CI jobs: duration, cache hits, misses and rate, test results                                                                                                                                                                                                             |
| `warmbuild report [--job <id>]`                           | one job (default: the newest): time per category, targets by compile time with cache hits and misses, slowest tasks and tests                                                                                                                                                   |
| `warmbuild findings`                                      | the dashboard's findings, with the estimated time per job                                                                                                                                                                                                                       |
| `warmbuild tests --slow\|--flaky\|--failing [--limit 20]` | the slowest tests (median and max), tests that passed on a retry or failed in some jobs and passed in others (as the dashboard counts flaky tests), or tests that failed every run of a job, over the last 60 jobs                                                              |
| `warmbuild why-miss [<target>] [--jobs 10]`               | the target's hits and misses in recent jobs, and which of Xcode, runner, ref, event and commit differ from the last job where it had no misses; without a target, the newest job's target whose misses cost the most compile time                                               |
| `warmbuild insights [--local] [--commits 300]`            | the modules that recompile most (misses, pull requests, minutes, what recompiles with them) and the parts of a big module that could move into a package, with the share of pull requests (or, with `--local`, commits of this checkout) each would spare and the time it saves |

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
- `why-miss`: `{target, jobs[], lastFullHit, changed[], candidates[]}` (`candidates`: the newest
  job's missing targets, costliest first, each `name`, `hits`, `misses`, `compileMs`); `jobs[]` has `id`, `createdAt`, `sha`,
  `ref`, `event`, `xcode`, `runner`, `hits`, `misses`; `changed[]` has `field`, `from`, `to`.
- `insights`: `{repository, modules, local?}`. `modules` is `{modules[], advice[]}` or `null`:
  `modules[]` has `target`, `jobs`, `missJobs`, `prs`, `compileMs`, `totalMs`, `pulls[]` (`target`,
  `share`); `advice[]` (and `local[]`) has `target`, `root`, `fileCount`, `lines`, `changes`,
  `touched`, `compileMs`, `splits[]` (`folder`, `files[]`, `fileCount`, `lines`, `pulledIn`,
  `usedBy[]`, `spared`, `sparedShare`, `saveMs`).

Cache keys are hashes, so `why-miss` cannot name the input that changed inside a key; it shows
which recorded circumstances of the jobs differ. A failed request prints `warmbuild: <reason>` on
stderr and exits 1; a wrong command line exits 2.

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
curl -fsSL https://raw.githubusercontent.com/warmbuild/action/v1/skills/warmbuild/SKILL.md \
  -o ~/.claude/skills/warmbuild/SKILL.md
```

Other agents: paste
[`skills/warmbuild/AGENTS-snippet.md`](https://github.com/warmbuild/action/blob/v1/skills/warmbuild/AGENTS-snippet.md)
into the repository's `AGENTS.md`.

## Security

- The token is a Warmbuild API token for one account, read-only by default, valid 90 days. It is
  stored only in the login Keychain (generic password, service `warmbuild`) and passed to
  `security` on stdin, never in argv, a file or a log. Revoke it on the dashboard (_Tokens_).
- `login` needs membership of the account (the GitHub App installation), collaborator access on
  GitHub to one of its repositories (checked by the App, daily), or an invite link; a write token
  needs an admin of the account. Tokens from GitHub access or an invite read only, and their CI
  reports (`warmbuild builds`, `report`, …) cover only those repositories. The cache itself is
  keyed by content hashes per account, so such a token can fetch a compilation result only for
  inputs it already has. The server refuses uploads from read-only tokens, and the client does not try
  without `--write`.
