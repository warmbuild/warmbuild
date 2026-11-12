#!/usr/bin/env bash
# Developer-Mac mode with many worktrees, on one runner. A CI-style build (the Action's settings, the
# checkout mapped by its path, DerivedData under RUNNER_TEMP) fills the local Warmbuild server; then
# worktrees at other paths, with other DerivedData folders, build through `warmbuild start`'s
# xcconfig. Each is measured on its own against what the CI build stored, then two build at once and
# `warmbuild status` must count each.
#   worktrees-e2e.sh <checkout> <out dir> <old client bundle>
set -uo pipefail
repo="$1"
out="$2"
old="$3"
mkdir -p "$out"
export WARMBUILD_HOME="$HOME/.warmbuild"
wb=(node "$repo/action/client/warmbuild.mjs")

mk() { # worktree path
  git -C "$repo" worktree add -f "$1" HEAD > /dev/null 2>&1
  (cd "$1/fixtures/ios" && xcodegen generate --quiet)
}
(cd "$repo/fixtures/ios" && xcodegen generate --quiet)
mk "$HOME/wt/b"; mk /tmp/wt-c; mk "$HOME/wt/d"; mk "$HOME/wt/e"; mk "$HOME/wt/f"
mkdir -p /private/tmp/real && mk /private/tmp/real/wt-g

build() { # name checkout xcconfig derived-data("" = Xcode's default)
  (cd "$2/fixtures/ios" && XCODE_XCCONFIG_FILE="$3" xcodebuild build -project Fixture.xcodeproj -scheme Fixture \
    -destination 'generic/platform=iOS Simulator' ${4:+-derivedDataPath "$4"} CODE_SIGNING_ALLOWED=NO COMPILER_INDEX_STORE_ENABLE=NO \
    > "$out/$1.log" 2>&1)
  local status=$? hits misses
  hits=$(grep -c '^Cache hit' "$out/$1.log")
  misses=$(grep -c '^Cache miss' "$out/$1.log")
  echo "$1: exit $status, hits $hits, misses $misses ($2, DerivedData ${4:-default})" | tee -a "$out/summary.txt"
  awk '/^Cache hit/{h[t]++;next} /^Cache miss/{m[t]++;next} /^[A-Z][A-Za-z]+ /{t=$1} END{for(k in m)print "    miss " k, m[k]}' "$out/$1.log" | sort | tee -a "$out/summary.txt"
  [ "$status" -eq 0 ] || grep -m5 'error:' "$out/$1.log" | tee -a "$out/summary.txt"
}

start() { (cd "$repo" && "${wb[@]}" start --no-agent) > "$out/start-$1.txt" 2>&1; cat "$out/start-$1.txt"; }
stop() { "${wb[@]}" stop > /dev/null 2>&1; }
wipe_derived() { rm -rf "$HOME/Library/Developer/Xcode/DerivedData" /tmp/dd-* "$HOME"/dd-* /private/tmp/dd-*; }
# The server's store as the CI build left it, before each measured build.
snapshot() { stop; rm -rf "$RUNNER_TEMP/store-$1"; cp -R "$WARMBUILD_HOME/store" "$RUNNER_TEMP/store-$1"; }
restore() { stop; rm -rf "$WARMBUILD_HOME/store" "$WARMBUILD_HOME/cas"; cp -R "$RUNNER_TEMP/store-$1" "$WARMBUILD_HOME/store"; wipe_derived; start "$1" > /dev/null; }

ci_build() { # name client-bundle
  local cfg="$out/ci-$1.xcconfig"
  rm -rf "$RUNNER_TEMP/cas-ci" "$RUNNER_TEMP/dd-a"
  node "$2" flags --socket "$WARMBUILD_HOME/warmbuild.sock" --cas-path "$RUNNER_TEMP/cas-ci" --workspace "$repo" --link > "$cfg"
  build "ci-$1" "$repo" "$cfg" "$RUNNER_TEMP/dd-a"
}

for ci in old new; do
  stop
  rm -rf "$WARMBUILD_HOME/store" "$WARMBUILD_HOME/cas"
  wipe_derived
  echo "== CI build with the $ci client" | tee -a "$out/summary.txt"
  start "$ci"
  cp "$WARMBUILD_HOME/warmbuild.xcconfig" "$out/mac.xcconfig"
  [ "$ci" = old ] && bundle="$old" || bundle="$repo/action/client/warmbuild.mjs"
  ci_build "$ci" "$bundle"
  sleep 3
  snapshot "$ci"
  restore "$ci"; build "$ci-b" "$HOME/wt/b" "$WARMBUILD_HOME/warmbuild.xcconfig" ""
  restore "$ci"; build "$ci-c" /tmp/wt-c "$WARMBUILD_HOME/warmbuild.xcconfig" "$HOME/dd-c"
  restore "$ci"; build "$ci-d" "$HOME/wt/d" "$WARMBUILD_HOME/warmbuild.xcconfig" "$HOME/dd-d"
  restore "$ci"; build "$ci-e" "$HOME/wt/e" "$WARMBUILD_HOME/warmbuild.xcconfig" /tmp/dd-e
  restore "$ci"; build "$ci-f" "$HOME/wt/f" "$WARMBUILD_HOME/warmbuild.xcconfig" /private/tmp/dd-f
  restore "$ci"; build "$ci-g" /private/tmp/real/wt-g "$WARMBUILD_HOME/warmbuild.xcconfig" "$HOME/dd-g"
done

echo "== two worktrees at once" | tee -a "$out/summary.txt"
restore new
build both-b "$HOME/wt/b" "$WARMBUILD_HOME/warmbuild.xcconfig" "" &
build both-d "$HOME/wt/d" "$WARMBUILD_HOME/warmbuild.xcconfig" "$HOME/dd-d" &
wait
sleep 6
"${wb[@]}" status | tee -a "$out/summary.txt"
"${wb[@]}" status --json > "$out/status.json"
# Each worktree's count in `status` must be what its xcodebuild reported.
check=0
for w in b d; do
  expect=$(grep -c '^Cache hit' "$out/both-$w.log")
  got=$(node -e 'const s=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8")); const w=s.worktrees.find(x=>x.path.endsWith("/wt/"+process.argv[2])); console.log(w?.lastBuild?.hits ?? -1)' "$out/status.json" "$w")
  echo "status counts $got hits for wt/$w, xcodebuild $expect" | tee -a "$out/summary.txt"
  [ "$got" = "$expect" ] || check=1
done
cp "$WARMBUILD_HOME/warmbuild.xcconfig" "$WARMBUILD_HOME"/*.json "$out/" 2>/dev/null
cp "$WARMBUILD_HOME/warmbuild.log" "$out/" 2>/dev/null
stop
echo
cat "$out/summary.txt"
exit "$check"
