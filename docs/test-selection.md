# Test selection

Issue #16. A pull request, and a coding agent running tests on a Mac, runs only the tests its change
can reach. The default branch keeps running everything and catches what selection skipped. Opt-in
per repository. Version 1 is built (`warmbuild tests`, the Action's `select-tests` input, the
dashboard's _Test selection_ card); `scripts/selection-replay.mjs` measures it on a repository's
history. How it is built: [architecture.md](architecture.md#test-selection).

## What has to hold

- **Finer than targets.** A typical iOS app keeps all unit tests in one test target and all UI
  tests in another. Per-target hashing (what `xcodebuild` and most CI caches can do) selects
  everything on almost every change, so the unit of selection is the test (or test file).
- **Never silently wrong.** Selection can skip a test that would have failed. The default branch
  runs everything, so such a miss is always found, one push later; the product's job is to make
  that measurable, rare, and cheap to trace back to the pull request.
- **No source leaves the runner.** The map holds file paths, test identifiers and hashes; never
  source text. Same rule as the CI report.

## The map

A map from each test to the source files it can reach, built on the default branch.

### Version 1: static references, test-file granularity

Built from the checkout alone, on Linux or macOS, in seconds:

1. Every Swift file below the configured source and test directories.
2. Top-level declarations per file (`class`, `struct`, `enum`, `protocol`, `actor`,
   `typealias`, plus `extension`s of types the repository declares). Nested names
   (`CodingKeys`, `State`, `Event`) and extensions of SDK types (`View`, `EnvironmentValues`) are
   left out: in the measured repository they linked every file to every other.
3. An edge from file A to file B when A names a type B declares or extends.
4. A test file reaches every file within N edges.

A production build would read the index store Xcode already writes (`Index.noindex/DataStore`,
which knows real symbol references, including members and free functions) instead of matching
identifiers. The replay below uses the identifier version; it over-approximates references (any
capitalised token that matches a declared type) and misses calls to free functions and to members
of SDK types extended in the repository.

### Version 2: coverage

Per-test line coverage from LLVM profile counters, built on the default branch on a schedule
(nightly, or every N runs):

- **Unit tests.** A test bundle injected through `XCTestObservation` (XCTest) and a Swift Testing
  trait resets the counters before each test (`__llvm_profile_reset_counters`) and writes them
  after (`__llvm_profile_write_file` to a per-test path). `llvm-cov export -summary-only` turns each
  profile into the set of files with any executed line.
- **UI tests.** The counters live in the app process. A small dylib inserted into the app with
  `DYLD_INSERT_LIBRARIES` (Simulator only) listens for a Darwin notification that the UI test
  bundle posts before and after each test, and resets / writes the app's counters.
- Cost: a coverage build of the app and one full run, off the critical path. Reachability through
  data (a JSON fixture, an asset, a string key) is still invisible, which is why resources fall
  back to broad rules below.

Version 1 ships first because it needs no instrumentation and works for unit tests on day one; the
replay says how far it gets. Version 2 is the only way to select UI tests at all: a UI test names
accessibility identifiers, not types, so static references from a UI test file reach nothing.

## Selection on a pull request

Given the diff against the merge base and the map from the newest default-branch build at or
before the merge base:

1. **Run everything** when a project file, `Package.resolved`, an `.xcconfig`, a test plan,
   entitlements, `Info.plist`, the toolchain pin or a workflow that runs tests changes; when more
   than X project files change (default 40; files no project builds from do not count); when a
   non-Swift file outside a test directory changes (assets, models, strings, JSON) that a project
   builds from; or when the map is older than D days or missing. Three of
   these are read instead of taken as a whole:
   - An XcodeGen `project.yml` whose change stays inside target blocks runs the tests of the
     changed targets and of their dependents.
   - A `Package.swift` runs the tests of its package, of the packages that depend on it by path
     (`.package(path:)`, transitively) and of the apps whose project (`project.yml`,
     `project.pbxproj`) names the package's folder. It still runs everything when the manifest is
     added or removed, is the repository's root, changes an external dependency
     (`.package(url:)`), or when an app with tests has no project file to read.
   - A workflow counts only when it runs tests: `xcodebuild … test` or `test-without-building`,
     `swift test`, or the Warmbuild action. A workflow that archives, exports or builds
     (`testflight.yml`) selects like any other non-Swift file outside the project: no tests.
     A project builds from a file when its `project.pbxproj`, XcodeGen `project.yml` or
     `Package.swift` names the file's top-level folder (SwiftPM's `Sources`, `Tests` and `Plugins`
     always count; so does any `*Tests` folder). A checksum or script next to the project that it
     never names is not an input. A `project.yml` with `include:` is not read: every file counts.
2. Otherwise run:
   - tests whose map reaches a changed file;
   - tests in changed or new test files, and every test of a test directory whose fixtures changed;
   - tests that failed or flaked on the default branch in the last K runs (from the CI report);
   - a random sample of S% of the rest, seeded by the commit, so every test runs on some pull
     requests and stale map entries surface.
3. The Action passes the result to `xcodebuild` as `-only-testing:<target>/<class>` (XCTest) or
   `-only-testing:<target>/<suite>` (Swift Testing), and writes the list and the reason to the job
   summary. Nothing is skipped silently: the summary says "ran 64 of 1750 tests, map from
   <sha>, skipped 1686".

Locally, `warmbuild tests --changed` prints the same arguments for the working tree's diff, for a
developer or an agent: `xcodebuild test … $(warmbuild tests --changed)`. `warmbuild tests --slow`,
`--flaky` and `--failing` list those tests from the repository's recent CI reports instead.

## Incremental selection on a pull request

Opt-in on top of selection (`--incremental`; the Action's `select-tests-incremental: true`; off by
default). The Nth push of a pull request selects against the pull request's own changes since its
**baseline**, the newest earlier push whose tests passed, instead of against the merge base. Every
push is a merge commit (the base branch's tip and the pull request's head), so two pushes cannot be
compared by their trees: the base branch's own movement would count as change, trip the
run-everything rules and select more than the merge base does.

1. The CLI asks `GET /v1/test-hints?pr=N` for the pull request's passing pushes. The server reads
   the CI reports it already stores for that pull request (`job.pr`, `job.sha`, the test runs): a
   push passes when each of its jobs, at the job's latest attempt, that reached the tests failed
   none, and at least one reached them. It answers the merge-commit shas, newest first (`baselines`).
   Nothing else is stored: no paths beyond what a selection records, no source.
2. The baseline is the newest of them that is not this push. It must be a merge commit this
   checkout can fetch, and its pull-request head must be an ancestor of this push's (a force-push
   or rebase of the branch breaks that).
3. The delta is the files the pull request changed against the base branch, in this push or in the
   baseline, whose content differs between the two merge commits. A file only the base branch
   changed is in neither list. Selection then runs with the baseline as the base tree.
4. **Fallback to the merge base**, with the reason in the job summary and the CI report
   (`selection.baseline` is the baseline's sha, or null): the job is not a pull request, uncommitted
   changes are included, Warmbuild cannot say which pushes passed, no earlier push passed, the
   baseline is unknown here or not an ancestor, the delta runs everything (a run-everything rule
   fires), or the delta selects any test file the merge-base selection does not. Incremental
   never selects more than the merge base.

Trust: a baseline passed the tests selected on it, and the chain of baselines holds as long as
each push's own selection was sound. What the base branch changed between two pushes is not
retested on the pull request; the default branch's full run catches it, as for any selection. A
push after a failed one still compares with the last passing push, so a failing change stays in
the delta until it is fixed. `--baseline <sha>` names the baseline and skips the question, for a
replay.

## Measuring misses

A **selection miss**: the default branch fails a test that a pull request merged between the last
green default-branch run and this one skipped. Flaky tests (failed then passed on retry, or failed
and passed again without a change to their reach) are counted separately; they are noise, not a
selection error. The dashboard shows per repository: tests run per pull request, minutes saved,
misses with links to the pull request and the commit, and the map's age.

## Where it lives

Version 1 needs no stored map: the static map is built from the checkout in about half a second on
every run, from the base and the changed tree together (so references the change adds or removes
both count), and is never stale. What is stored is the outcome: each pull-request job's CI report
carries its selection (ids, counts, the reason), and each default-branch job the pull requests its
push merged; misses and minutes saved are computed from those. Recent default-branch failures come
from the same reports (`GET /v1/test-hints`). Version 2's coverage map will need storage: per
repository and default-branch commit, in the tenant's R2 prefix. Opt-in is the Action input
(`select-tests: true`); a pull request without it runs as before.

## Measured

Replay of the last 100 default-branch commits of a customer repository (an iOS app; 545 unit tests
in the app's two test targets, 1,291 Swift Testing tests in six local packages, a UI-test target
of about 35 tests that pull requests skip today), with version 1 of the map at each commit's
parent:

```
node scripts/selection-replay.mjs --repo <checkout> --commits 100 \
  --sources <app dir>,<packages dir> --tests <test dirs> --depth 2 \
  --ignore '/lint/,(^|/)scripts/' --failures failures.json
```

| Reach     | Unit tests per commit (median) | Package tests per commit (median) | Test time saved per commit (median / mean) | Misses |
| --------- | ------------------------------ | --------------------------------- | ------------------------------------------ | ------ |
| unbounded | 444 of 545                     | 1,116 of 1,291                    | 1.6 / 2.5 min                              | 0 of 1 |
| 2 edges   | 57                             | 93                                | 9.1 / 6.7 min                              | 0 of 1 |
| 1 edge    | 12                             | 19                                | 9.7 / 7.1 min                              | 0 of 1 |

- 86 of the 100 commits touch the app, its packages or tests. 25 of those run everything: 7
  change the project spec, 5 change more than 40 files, 4 a pinned checksum file, 3 a package
  manifest, 3 a workflow (one of them a workflow that runs no tests; the rule above now ignores
  those), 3 an asset, font or bundled JSON.
- Package manifests and workflows, replayed with the shipped code on the last 150 default-branch
  commits of a second iOS repository (seven local packages, an XcodeGen app): 53 commits ran
  everything before, 45 after. 7 of the 8 are `Package.swift` edits that now run 1,750–2,280 of
  2,400–2,940 tests; the eighth is a TestFlight workflow that now runs none. The `Package.swift`
  changes that remain run everything for other reasons (more than 40 files, a new package).
- Files no project builds from, and the file limit counting only project files, replayed on the
  same 150 commits: of the 45 that still ran everything, 16 more select tests (TypeScript-only
  backend changes, checksum files), leaving 29: 11 workflow edits to the job that runs the tests,
  6 changes of more than 40 project files, and resources, `Info.plist`s and spec settings.
- Incremental selection, replayed with the shipped code on 24 pushes of 6 pull requests of that
  repository that have an earlier passing push (the merge commits fetched from GitHub; the
  baseline is the one the CI report names): 32,137 tests selected with the merge base, 12,833
  incremental (-60%); 144 test minutes by the linear model `3.5 min + 0.11 s per test`, 66
  incremental (-54%). The baseline was used on 20 of the 24 pushes; the 4 others fell back (two
  pushes of a rebased pull request, one whose delta would select a test file the merge base does
  not, one that changed `Info.plist` itself). It never selected more than the merge base. One
  miss it adds: a push failed `RoomSealingTests` that the merge-base selection ran and the
  incremental one did not reach, and the later pushes (which selected nothing) never ran it
  again, so only the default branch's run would show it. One event is too few for a rate.
- **Unbounded reach is useless here.** App code is one connected graph (a view names its model,
  the model names the API client, the client names every request type), so almost every test
  file reaches almost every file. Bounded reach is where the savings are; it is also where misses
  come from, so the bound is a setting checked against the miss metric, not a constant.
- **Misses.** Over those 100 commits the default branch failed 2 non-UI tests. One was a real
  regression (failed on 4 consecutive runs until fixed); every variant selected it on the commit
  that introduced it. The other failed once on a commit that did not touch its code and passed
  afterwards with no fix: flaky, counted separately. One real regression is too few to state a
  miss rate; the dashboard's running miss count is what will.
- **Minutes.** Measured on the default branch: about 5 min of app unit tests and 5 min of package
  tests. With a 2-edge reach a typical pull request saves about 9 of those 10 minutes of test
  execution. Of a 21–23 min pull-request job most of the rest is the build (which the
  compilation cache addresses) and Simulator boot.
- **UI tests are where the minutes are** (about 16.5 min per default-branch run, the most failures,
  and skipped on pull requests altogether today). Static references cannot select them; version 2's
  per-test app coverage can, and would let pull requests run the few UI tests their change
  reaches instead of none.

With the shipped code (`warmbuild tests`: both trees, UI tests on any app change) on the same 100
commits: 24 of 86 relevant commits run everything; the others run a median of 34 of 505 unit tests
and 12 of 1,273 package tests, and the UI tests on 59 of 62 (any app change). Median test time
saved per commit, unit and package tests: 9.0 min (mean 6.5 min).

## Proposal

1. Build version 1 with the index store instead of identifier matching, 2-edge reach, the
   run-everything rules above, recent failures and a 5% random sample. Unit and package tests
   only. Opt-in per repository; the job summary lists what ran and why.
2. Record every default-branch failure against the pull requests merged since the last green run
   and show misses, flaky failures and minutes saved on the CI report page.
3. Version 2 (coverage, including UI tests) once version 1 has a few weeks of miss data on a
   real repository.
4. `warmbuild tests --changed` ships with version 1; it is the same selection without the CI
   parts.
