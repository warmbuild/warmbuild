#!/usr/bin/env bash
# Builds the fixture app, then runs its tests (which read and write files next to their sources),
# and writes hits/misses to $GITHUB_STEP_SUMMARY and $GITHUB_OUTPUT.
# Xcode picks the cache up from XCODE_XCCONFIG_FILE, set by the Warmbuild action.
#   fixture-build.sh <name> <checkout dir>
set -uo pipefail
name="$1"
cd "$2/fixtures/ios"
xcodegen generate --quiet
dd="$RUNNER_TEMP/dd"
common=(CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO)

start=$SECONDS
xcodebuild build -project Fixture.xcodeproj -scheme Fixture -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$dd" "${common[@]}" > "$RUNNER_TEMP/build.log" 2>&1
build_status=$?
xcodebuild test -project Fixture.xcodeproj -scheme FixtureTests -destination 'platform=macOS' \
  -derivedDataPath "$dd" "${common[@]}" > "$RUNNER_TEMP/test.log" 2>&1
test_status=$?
took=$((SECONDS - start))
sleep 3

logs=("$RUNNER_TEMP/build.log" "$RUNNER_TEMP/test.log")
hits=$(cat "${logs[@]}" | grep -c '^Cache hit' || true)
misses=$(cat "${logs[@]}" | grep -c '^Cache miss' || true)
echo "$name: build exit $build_status, test exit $test_status, ${took}s, Xcode cache hits $hits, misses $misses"
grep -h 'warmbuild-e2e #filePath=' "$RUNNER_TEMP/test.log" | head -1 || true
grep -hE 'error:|failed' "${logs[@]}" | sort -u | head -15 || true
{
  echo "### Fixture build and tests ($name)"
  echo
  echo "| Build | Tests | Time | Xcode cache hits | Xcode cache misses |"
  echo "| ---: | ---: | ---: | ---: | ---: |"
  echo "| $build_status | $test_status | ${took}s | $hits | $misses |"
  echo
} >> "$GITHUB_STEP_SUMMARY"
{
  echo "hits=$hits"
  echo "misses=$misses"
} >> "$GITHUB_OUTPUT"
[ "$build_status" -eq 0 ] && [ "$test_status" -eq 0 ]
