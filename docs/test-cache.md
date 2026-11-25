# Test-result cache

When a test target's built products are the same as in an earlier passing run, the job does not run
it again and reports that run's result. Bazel and Gradle cache test results in the same way. It is
opt-in, with the `test-cache` step in the Action repository, and works on pushes and pull requests.
The main gain is on the default branch. A push whose changes leave the app and the UI test bundle as
they were (another target's tests, a script or a resource that does not reach them) no longer runs
the UI tests again; on a customer repository that run takes about 25 minutes.

## Where it runs

```yaml
      - uses: warmbuild/action@v1        # cache, select-tests as before
        id: warmbuild
        with:
          select-tests: true
      - run: xcodebuild build-for-testing -scheme App -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd" …
      - uses: warmbuild/action/test-cache@v1
        id: tests
        with:
          derived-data: ${{ runner.temp }}/dd
          destination: id=${{ env.UDID }}
          args: ${{ github.event_name == 'pull_request' && '-skip-testing:AppUITests' || '' }}
      - if: steps.tests.outputs.tests != 'none'
        run: |
          xcrun simctl bootstatus "$UDID" -b
          xcodebuild test-without-building -scheme App -destination "id=$UDID" -derivedDataPath "$RUNNER_TEMP/dd" $WARMBUILD_ONLY_TESTING …
```

The step reads the `.xctestrun` that build-for-testing wrote, computes one key per test target,
asks Warmbuild which keys passed before, and writes `WARMBUILD_ONLY_TESTING`: the workflow's own
`args`, test selection's arguments (on pull requests), and `-skip-testing:<target>` for each reused
target. When nothing is left, `tests` is `none` and the workflow skips the Simulator boot and the test
step. The Action's post step, which already reads the result bundles for the CI report, records the
targets that passed.

## The key

One key per test target and test configuration (SHA-256 over JSON):

- **What the tests load**: every product in the target's `DependentProductPaths`, which include the
  test bundle, its host app and, for UI tests, the runner and the app under test. Hashing covers
  every file, with its path, executable bit and symlinks. Other test bundles inside the host's
  `PlugIns` are left out, so changing the unit tests does not change the UI tests' key.
- **The target's settings in the .xctestrun**: environment, arguments, test plan options and
  skipped or only-run identifiers, with paths replaced by placeholders.
- **The destination**: the Simulator runtime's build and the device type, from `simctl`, or the
  Mac's OS build and architecture for `platform=macOS`.
- **Xcode**: version and build, from the selected Xcode's `version.plist`.
- **`TEST_RUNNER_` variables** in the step's environment (xcodebuild passes them to the tests), and
  `extra-key` for anything else that changes results, such as a fixture version or a server under
  test.
- **The workflow's own narrowing** of the target: the suites and tests its `args` leave out or
  keep (a CI skip list), sorted. A target `args` does not narrow has no such part, so its key is
  the same as before.

Keys are scoped per tenant and repository on the server, like the compilation cache.

### Hashing built products, measured on a customer app

The brief left two options: hash the built products, or derive keys from the compilation cache's
keys if builds are not byte-for-byte reproducible. The deciding test is whether two clean CI builds
of one commit give the same key, because otherwise the cache never hits. `determinism-macos.yml`
built a customer app (Xcode 27.2, iOS 27.2 Simulator, Debug, the Action on) twice on two fresh
`xcode-27` runners and compared `Build/Products`:

- 688 files in each build. Every Mach-O file was byte-identical: the app, its debug dylib, the
  extensions, the test bundles and the frameworks. ld's UUIDs and debug maps are stable here.
  The hasher still zeroes `LC_UUID`, the `N_OSO` modification times and the code signature, in
  case a toolchain writes them from the machine's state.
- Three kinds of file differed:
  - **The `.xctestrun`.** Its `DYLD_INSERT_LIBRARIES` names the Simulator runtime's cryptex mount,
    whose last six characters are random per machine. Normalized.
  - **App Intents metadata** (`Metadata.appintents/extract.actionsdata`, `.packagedata`). The same
    JSON with sets such as `resolvableInputTypes` in a different order, in 5 to 8 files, a
    different set in each build. Hashed as canonical JSON, with keys and arrays sorted. The metadata
    is extracted from the compiled Swift code, so ordering adds nothing the binary does not already
    hold.
  - **`default.metallib`**, a Metal library with debug info. Its bitcode, function hashes and
    embedded bzip2 sources all contain the Metal toolchain's cryptex mount path with its random
    suffix, so the sizes differ too. Byte normalization does not reach the bitcode, so this one
    file is keyed by its inputs instead. That means its strings (compiler version and options,
    function names, with mounts and paths made relative) and the contents of every source it names
    below the checkout. A metallib without such paths (a Release build) is hashed by its bytes.
- After normalization, all of those files hash the same in both builds. The same workflow then runs
  `warmbuild test-cache keys` in both jobs to compare whole keys.

Deriving keys from compilation cache keys would also need every non-compiled input (asset
catalogs, resources, App Intents metadata, Metal shaders, scripts), and the cache server does not
know which keys belong to which product. Hashing the products covers all of those, and the
measurement shows it is stable, so that is what is built. `e2e-macos.yml` checks it on every run:
the hit job, on a fresh runner, must reuse the fill job's pass and run nothing.

## What is stored

Only passes. A target is recorded when it ran whole in every result bundle of the job that has it
(started after the step), at least one test passed, none failed and none flaked (failed, then
passed on a retry). A target with some tests skipped in the run still counts: a test that skips
itself on CI skips again with the same products. So does a target the workflow's own `args` narrow
(`-skip-testing:<target>/<suite>` for tests that cannot run on a hosted runner): the same list is
part of its key, so its pass stands for that list only. Never recorded:

- failures and flaky retries;
- targets that test selection narrows (`-only-testing:<target>/<suite>` on a pull request), which
  are partial runs;
- targets the workflow skipped (for example UI tests on pull requests), because they did not run;
- targets the post step could not read (the report budget ran out, or there was no result bundle).

A whole-target pass covers any narrower run of the same products, so a pull request whose selection
picks some of a target's suites still reuses the whole target when its key passed before.

D1 `test_results`: tenant, repository, key, ref, `trusted`, target, run, commit, test count,
duration. A row from a job that may write the compilation cache (a default-branch push, under the
tenant's rules) is trusted and counts for every job of the repository. A row from any other job (a
pull request, another branch) counts only for later jobs on the same ref. A pull request cannot
make the default branch skip tests. Rows are deleted after 30 days.

## Turning it off and forcing a full run

- `cache-tests: false` on the step: every target runs (it can come from a `workflow_dispatch` input:
  `cache-tests: ${{ inputs.full-tests != true }}`). Passes are still recorded.
- `[warmbuild full tests]` in the head commit's message, or in a pull request's title or body, does
  the same for that run.
- Without the step, nothing changes.

## What the job and the dashboard show

The step's job summary lists each target as "reused from run N (commit X): T tests, S s", "runs
(recorded if it passes)" or "runs some tests (not recorded: a partial run)". The CI report carries
`testCache` (each target's key, status `reused` / `passed` / `failed` / `partial` / `unread`, and
for reused targets the run, commit and duration they came from). The dashboard's *Test cache* card
counts jobs, reused targets and the test time saved (what the reused targets took when they
passed), separately from test selection's estimate.

## Package tests and package builds

The keys above hash what build-for-testing produced, so they only save the test run. A Swift
package's `swift test`, and a package's `xcodebuild build` or build-for-testing, are mostly
compilation; to skip them the key has to be known before anything is built. The `step-cache` step
keys such a step by its inputs:

```yaml
      - uses: warmbuild/action@v1
      - uses: warmbuild/action/step-cache@v1
        with:
          name: Core package tests
          package-path: Packages/Core
          run: swift test --package-path Packages/Core
      - uses: warmbuild/action/step-cache@v1
        with:
          name: Core on iOS
          package-path: Packages/Core
          destination: platform=iOS Simulator,name=iPhone 17
          # The build and the tests in one step: skipping the build alone would leave the tests
          # without products.
          run: |
            cd Packages/Core
            xcodebuild build-for-testing -scheme Core -destination "platform=iOS Simulator,name=iPhone 17"
            xcodebuild test-without-building -scheme Core -destination "platform=iOS Simulator,name=iPhone 17"
```

### Where it belongs

In Warmbuild, not in each project's CI scripts. A project script can hash its own files, but only
Warmbuild knows which passes count: rows from the default branch for every job, a pull request's
only for its own ref, the 30-day retention, the `[warmbuild full tests]` token and the CI report
that records a pass. The step reuses all of that. What stays in the project's workflow is the
choice of which steps to cache and with which command: Warmbuild cannot know that a package's
tests read a fixture outside it, so `paths` and `extra-key` name such inputs.

### The key

SHA-256 over JSON of:

- **The files**: every file git lists (tracked, changed or new, never ignored; `.build` and
  `DerivedData` left out) below the package, below every local package it reaches through
  `.package(path:)` (read with `swift package dump-package`, transitively), and below `paths`. Each
  file by its path, its executable bit and its contents; a symlink by its target.
- **Remote packages** through the root package's `Package.resolved`, which is one of those files.
- **The command** (`run`) and the step's **name**.
- **The toolchain**: Xcode's version and build, and `swift --version`.
- **The destination**: for `destination`, the Simulator runtime's build and device type as for test
  targets; without it, the runner's macOS build (or kernel) and architecture.
- **`extra-key`**.

### Never silently, and never without a key

A skipped step prints `<name>: skipped: its inputs (key …) passed in run N (commit X, S s)` in the
log, as a notice annotation and in the job summary. The command runs, and the summary says why,
when:

- `swift package dump-package` cannot read a manifest (no Swift, a manifest that does not compile);
- a package depends on remote packages and has no `Package.resolved` (what it resolves can change);
- a path is outside the checkout, git cannot list the files, or lists none;
- neither Xcode nor Swift reports a version;
- Warmbuild does not answer, `cache-steps` is `false`, or `[warmbuild full tests]` asks for it.

A command that runs is timed; when it exits 0, the post step's CI report carries it as a
test-cache entry with configuration `step` and status `passed`, and the server stores it like a
test target's pass. A failure is reported as `failed` and never stored; a job stopped before the
command finished leaves it `unread`.

### From a script

The step is `warmbuild test-cache step plan` and `step record`, which a project's own script can
call too:

```sh
plan="$RUNNER_TEMP/warmbuild/steps/core.json"
decision="$(warmbuild test-cache step plan --name "Core package tests" \
  --package-path Packages/Core --command "swift test" --out "$plan")"
if echo "$decision" | grep -q '"run":false'; then exit 0; fi
start=$(date +%s000)
swift test --package-path Packages/Core && status=0 || status=$?
warmbuild test-cache step record --plan "$plan" --exit-code $status --duration-ms $(( $(date +%s000) - start ))
echo "WARMBUILD_STEP_CACHE=$RUNNER_TEMP/warmbuild/steps" >> "$GITHUB_ENV"
exit $status
```

## Limits

- Tests that read anything outside their products (the network, the date, a server) are only as
  cacheable as that input: name it in `extra-key`, or leave the target out with `args`.
- The step must run after build-for-testing and before the Simulator boots, so a single
  `xcodebuild test` (build and test in one invocation) cannot use it.
- The step needs the Action's CI report (`report: true`, the default) to record passes.
- A step keyed by its inputs is only as right as those inputs: a test that reads a file outside the
  package and `paths`, or a git submodule (hashed as missing, not by its commit), is not covered.
- Skipping a build is only safe when nothing later in the job needs its products: cache the build
  and its tests as one step (`run` with both commands), not the build alone.
