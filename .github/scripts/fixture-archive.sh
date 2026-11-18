#!/usr/bin/env bash
# Archives the fixture app as a TestFlight job would (Release, generic iOS device, so whole-module
# Swift at -O), unsigned, and writes Xcode's cache hits and misses to $GITHUB_STEP_SUMMARY and
# $GITHUB_OUTPUT. Xcode picks the cache up from XCODE_XCCONFIG_FILE, set by the Warmbuild action.
# With `build`, the same Release build without archiving: can a default-branch job fill archives?
#   fixture-archive.sh <name> <checkout dir> <derived data dir> [archive|build]
set -uo pipefail
name="$1"
cd "$2/fixtures/ios" || exit
dd="$3"
action="${4:-archive}"
xcodegen generate --quiet
archive=(-project Fixture.xcodeproj -scheme Fixture -configuration Release
  -destination 'generic/platform=iOS' -derivedDataPath "$dd")
common=(CODE_SIGNING_ALLOWED=NO)
log="$RUNNER_TEMP/$name-archive.log"

# What the archive builds with: whether Release compiles whole-module, and the paths the prefix
# maps must cover (archive moves intermediates and products under ArchiveIntermediates/).
shown='CONFIGURATION|SWIFT_COMPILATION_MODE|SWIFT_OPTIMIZATION_LEVEL|DEBUG_INFORMATION_FORMAT'
shown="$shown|COMPILATION_CACHE_ENABLE_CACHING|OBJROOT|PROJECT_TEMP_DIR|BUILT_PRODUCTS_DIR"
shown="$shown|MODULE_CACHE_DIR|WARMBUILD_DERIVED_DATA|DSTROOT"
xcodebuild "$action" "${archive[@]}" -showBuildSettings "${common[@]}" 2>/dev/null \
  | grep -E "^ *($shown) = " | sort -u | tee "$RUNNER_TEMP/$name-settings.txt"

start=$SECONDS
output=()
if [ "$action" = archive ]; then output=(-archivePath "$RUNNER_TEMP/$name.xcarchive"); fi
xcodebuild "$action" "${archive[@]}" ${output[@]+"${output[@]}"} "${common[@]}" > "$log" 2>&1
status=$?
took=$((SECONDS - start))

hits=$(grep -c '^Cache hit' "$log" || true)
misses=$(grep -c '^Cache miss' "$log" || true)
echo "$name: $action exit $status, ${took}s, Xcode cache hits $hits, misses $misses"
# -num-threads is on whole-module command lines; if the compiler keys on it, machines with other
# core counts would not share entries.
echo "num-threads on the command lines:"
grep -oE -- '-num-threads [0-9]+' "$log" | sort | uniq -c || true
echo "Cache misses:"
grep -A1 '^Cache miss' "$log" | head -40 || true
grep -hE 'error:|warning: .*cach' "$log" | sort -u | head -15 || true
{
  echo "### $action ($name)"
  echo
  echo "| Exit | Time | Xcode cache hits | Xcode cache misses |"
  echo "| ---: | ---: | ---: | ---: |"
  echo "| $status | ${took}s | $hits | $misses |"
  echo
} >> "$GITHUB_STEP_SUMMARY"
{
  echo "hits=$hits"
  echo "misses=$misses"
  echo "seconds=$took"
} >> "$GITHUB_OUTPUT"
[ "$status" -eq 0 ]
