#!/usr/bin/env bash
# Builds the fixture app and writes hits/misses to $GITHUB_STEP_SUMMARY and $GITHUB_OUTPUT.
# Xcode picks the cache up from XCODE_XCCONFIG_FILE, set by the Warmbuild action.
set -uo pipefail
name="$1"
log="$RUNNER_TEMP/build.log"
cd fixtures/ios
xcodegen generate --quiet
start=$SECONDS
xcodebuild build -project Fixture.xcodeproj -scheme Fixture \
  -destination 'generic/platform=iOS Simulator' -derivedDataPath "$RUNNER_TEMP/dd" \
  CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO > "$log" 2>&1
status=$?
took=$((SECONDS - start))
sleep 3
hits=$(grep -c '^Cache hit' "$log" || true)
misses=$(grep -c '^Cache miss' "$log" || true)
echo "$name: exit $status, ${took}s, Xcode cache hits $hits, misses $misses"
grep -E 'error:' "$log" | sort -u | head -10 || true
{
  echo "### Fixture build ($name)"
  echo
  echo "| Exit | Time | Xcode cache hits | Xcode cache misses |"
  echo "| ---: | ---: | ---: | ---: |"
  echo "| $status | ${took}s | $hits | $misses |"
  echo
} >> "$GITHUB_STEP_SUMMARY"
{
  echo "hits=$hits"
  echo "misses=$misses"
} >> "$GITHUB_OUTPUT"
exit "$status"
