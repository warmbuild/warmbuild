#!/usr/bin/env bash
# Measures which prefix maps keep compile cache keys equal across checkouts and DerivedData paths.
# Plain Xcode local CAS (no Warmbuild server): a hit in build B means B computed the same key as A.
#   worktrees-probe.sh <checkout> <out dir>
set -uo pipefail
repo="$1"
out="$2"
mkdir -p "$out"
cd "$repo/fixtures/ios"
xcodegen generate --quiet

# 1. What the xcconfig expressions evaluate to.
cat > "$out/probe.xcconfig" <<'EOF'
WB_UP_Fixture = /../..
WB_UP_FixtureKit = /../../../..
WB_CHECKOUT_RAW = $(SRCROOT)$(WB_UP_$(PROJECT_NAME))
WB_CHECKOUT = $(WB_CHECKOUT_RAW:standardizepath)
WB_DD_RAW = $(OBJROOT)/../..
WB_DD = $(WB_DD_RAW:standardizepath)
WB_DD_DIR = $(OBJROOT:dir)
WB_UNKNOWN = $(WB_UP_$(PROJECT_NAME)_nothing)
EOF
for dd in "$RUNNER_TEMP/dd-probe" "/tmp/dd-probe" ""; do
  echo "== showBuildSettings, derivedDataPath='${dd}'"
  XCODE_XCCONFIG_FILE="$out/probe.xcconfig" xcodebuild -showBuildSettings -json -project Fixture.xcodeproj -scheme Fixture \
    -destination 'generic/platform=iOS Simulator' ${dd:+-derivedDataPath "$dd"} 2>/dev/null > "$out/settings.json"
  python3 - "$out/settings.json" "$repo" <<'PY'
import json, sys
s = json.load(open(sys.argv[1]))[0]["buildSettings"]
repo = sys.argv[2]
for k in sorted(s):
    v = s[k]
    if k.startswith("WB_") or k in ("SRCROOT", "PROJECT_DIR", "OBJROOT", "SYMROOT", "BUILD_DIR", "BUILD_ROOT", "PROJECT_TEMP_DIR", "BUILT_PRODUCTS_DIR", "MODULE_CACHE_DIR", "HOME"):
        print(f"  {k} = {v}")
for k in sorted(s):
    v = s[k]
    if ("DerivedData" in v or "dd-probe" in v or repo in v) and "/" in v and len(v) < 300 and not k.startswith("WB_"):
        print(f"  * {k} = {v}")
PY
done

# 2. Builds. A: the checkout itself, DerivedData under RUNNER_TEMP, maps like CI (the checkout by its
# literal path). B: a worktree under $HOME with Xcode's default DerivedData. C: a worktree under /tmp
# (a symlink to /private/tmp) with its own DerivedData, built at the same time as B.
git -C "$repo" worktree add -f "$HOME/wt/b" HEAD >/dev/null 2>&1
git -C "$repo" worktree add -f /tmp/wt-c HEAD >/dev/null 2>&1
for w in "$HOME/wt/b" /tmp/wt-c; do
  cp "$repo/fixtures/ios/Packages/FixtureKit/Sources/FixtureKit/BuildStamp.swift" "$w/fixtures/ios/Packages/FixtureKit/Sources/FixtureKit/" 2>/dev/null || true
  (cd "$w/fixtures/ios" && xcodegen generate --quiet)
done

common_settings() { # $1 cas
  cat <<EOF
COMPILATION_CACHE_ENABLE_CACHING = YES
COMPILATION_CACHE_CAS_PATH = $1
SWIFT_ENABLE_PREFIX_MAPPING = YES
CLANG_ENABLE_PREFIX_MAPPING = YES
SWIFT_ENABLE_PROJECT_PREFIX_MAPPING = NO
CLANG_ENABLE_PROJECT_PREFIX_MAPPING = NO
CLANG_MODULES_BUILD_SESSION_FILE =
EOF
}
# old: what v1.7.1 writes. checkout map literal.
old_config() { # $1 cas $2 checkout
  common_settings "$1"
  echo "WB_MAPS = \$(PROJECT_TEMP_DIR)=/tmp/warmbuild/derived/temp \$(BUILT_PRODUCTS_DIR)=/tmp/warmbuild/derived/products \$(OBJROOT)/../..=/tmp/warmbuild/derived/root $2=/tmp/warmbuild/src"
  echo 'SWIFT_OTHER_PREFIX_MAPPINGS = $(WB_MAPS)'
  echo 'CLANG_OTHER_PREFIX_MAPPINGS = $(WB_MAPS)'
}
# new: DerivedData standardized; checkout literal (CI) or from SRCROOT and the project's depth (Mac).
# $3: extra maps: "mc" maps Xcode's shared module cache, "priv" adds /private variants.
new_config() { # $1 cas $2 checkout ("" = from SRCROOT) $3 extras
  common_settings "$1"
  echo 'WB_DD_RAW = $(OBJROOT)/../..'
  echo 'WB_DD = $(WB_DD_RAW:standardizepath)'
  if [ -n "$2" ]; then
    echo "WB_CHECKOUT = $2"
  else
    echo 'WB_UP_Fixture = /../..'
    echo 'WB_UP_FixtureKit = /../../../..'
    echo 'WB_CHECKOUT_RAW = $(SRCROOT)$(WB_UP_$(PROJECT_NAME))'
    echo 'WB_CHECKOUT = $(WB_CHECKOUT_RAW:standardizepath)'
  fi
  local maps='$(PROJECT_TEMP_DIR)=/tmp/warmbuild/derived/temp $(BUILT_PRODUCTS_DIR)=/tmp/warmbuild/derived/products'
  case "$3" in *mc*) maps="$maps \$(MODULE_CACHE_DIR)=/tmp/warmbuild/derived/root/ModuleCache.noindex" ;; esac
  maps="$maps \$(WB_DD)=/tmp/warmbuild/derived/root \$(WB_CHECKOUT)=/tmp/warmbuild/src"
  case "$3" in *priv*) maps="$maps /private\$(PROJECT_TEMP_DIR)=/tmp/warmbuild/derived/temp /private\$(BUILT_PRODUCTS_DIR)=/tmp/warmbuild/derived/products /private\$(MODULE_CACHE_DIR)=/tmp/warmbuild/derived/root/ModuleCache.noindex /private\$(WB_DD)=/tmp/warmbuild/derived/root /private\$(WB_CHECKOUT)=/tmp/warmbuild/src" ;; esac
  echo "WB_MAPS = $maps"
  echo 'SWIFT_OTHER_PREFIX_MAPPINGS = $(WB_MAPS)'
  echo 'CLANG_OTHER_PREFIX_MAPPINGS = $(WB_MAPS)'
}

build() { # $1 name $2 checkout $3 xcconfig $4 derived data ("" = Xcode's default)
  (cd "$2/fixtures/ios" && XCODE_XCCONFIG_FILE="$3" xcodebuild build -project Fixture.xcodeproj -scheme Fixture \
    -destination 'generic/platform=iOS Simulator' ${4:+-derivedDataPath "$4"} CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO \
    > "$out/$1.log" 2>&1)
  local status=$?
  local hits misses
  hits=$(grep -c '^Cache hit' "$out/$1.log")
  misses=$(grep -c '^Cache miss' "$out/$1.log")
  echo "$1: exit $status, hits $hits, misses $misses" | tee -a "$out/summary.txt"
  awk '/^Cache hit/{h[t]++;next} /^Cache miss/{m[t]++;next} /^[A-Z][A-Za-z]+ /{t=$1} END{for(k in h)print "    hit  " k, h[k]; for(k in m)print "    miss " k, m[k]}' "$out/$1.log" | sort | tee -a "$out/summary.txt"
}

# control: one checkout, one DerivedData path, a clean rebuild.
cas="$RUNNER_TEMP/cas-control"
new_config "$cas" "$repo" "" > "$out/control.xcconfig"
echo "== control" | tee -a "$out/summary.txt"
build control-1 "$repo" "$out/control.xcconfig" "$RUNNER_TEMP/dd-control"
rm -rf "$RUNNER_TEMP/dd-control"
build control-2 "$repo" "$out/control.xcconfig" "$RUNNER_TEMP/dd-control"

for variant in mc priv mc,priv; do
  cas="$RUNNER_TEMP/cas-$variant"
  rm -rf "$HOME/Library/Developer/Xcode/DerivedData" /tmp/dd-c
  new_config "$cas" "$repo" "$variant" > "$out/$variant-a.xcconfig"
  new_config "$cas" "" "$variant" > "$out/$variant-b.xcconfig"
  echo "== $variant" | tee -a "$out/summary.txt"
  build "$variant-a" "$repo" "$out/$variant-a.xcconfig" "$RUNNER_TEMP/dd-a-$variant"
  build "$variant-b" "$HOME/wt/b" "$out/$variant-b.xcconfig" "" &
  build "$variant-c" /tmp/wt-c "$out/$variant-b.xcconfig" /tmp/dd-c &
  wait
  # What Xcode leaves in each DerivedData: build logs and the workspace it belongs to.
  for dd in "$RUNNER_TEMP/dd-a-$variant" "$HOME"/Library/Developer/Xcode/DerivedData/Fixture-* /tmp/dd-c; do
    echo "  $dd: $(ls "$dd/Logs/Build" 2>/dev/null | tr '\n' ' ')" >> "$out/summary.txt"
    plutil -p "$dd/info.plist" >> "$out/summary.txt" 2>&1 || true
  done
done
cat "$out/summary.txt"
