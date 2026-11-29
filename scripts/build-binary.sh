#!/usr/bin/env bash
# Builds the warmbuild CLI as one self-contained executable (a Node.js single executable
# application): the official Node.js binary for <os>/<arch> with the CommonJS bundle of
# packages/client injected, so it runs on a Mac without Node.js. Writes to <out-dir>:
#   warmbuild-<os>-<arch>             the executable
#   warmbuild-<os>-<arch>.gz          what releases publish and install.sh downloads
#   warmbuild-<os>-<arch>.gz.sha256   its SHA-256, in sha256sum form
#
#   scripts/build-binary.sh darwin arm64 dist/binaries   # on a Mac: codesign is needed
#   scripts/build-binary.sh linux x64 dist/binaries      # CI's smoke test of the same build
set -euo pipefail

os="${1:?usage: scripts/build-binary.sh <darwin|linux> <arm64|x64> <out-dir>}"
arch="${2:?usage: scripts/build-binary.sh <darwin|linux> <arm64|x64> <out-dir>}"
out="${3:?usage: scripts/build-binary.sh <darwin|linux> <arm64|x64> <out-dir>}"
root="$(cd "$(dirname "$0")/.." && pwd)"

# The Node.js inside the binary: the current Node 24 LTS. Its security releases are what a bump
# is for; the bundle is tested on the same major in CI.
node_version="24.22.3"
cache="${WARMBUILD_NODE_CACHE:-$root/node_modules/.cache/warmbuild-node}"
# postject's marker for Node.js SEA blobs (the same in every Node.js release).
sea_fuse="NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"

fail() {
  echo "build-binary: $1" >&2
  exit 1
}

case "$os/$arch" in
  darwin/arm64 | darwin/x64 | linux/x64 | linux/arm64) ;;
  *) fail "unsupported target $os/$arch" ;;
esac
if [ "$os" = "darwin" ] && ! command -v codesign > /dev/null 2>&1; then
  fail "a macOS binary must be signed again after the injection: build it on a Mac (codesign)"
fi

sha256_of() {
  if command -v shasum > /dev/null 2>&1; then
    shasum -a 256 "$1" | awk '{print $1}'
  else
    sha256sum "$1" | awk '{print $1}'
  fi
}

host_os() {
  case "$(uname -s)" in
    Darwin) echo darwin ;;
    Linux) echo linux ;;
    *) fail "cannot build on $(uname -s)" ;;
  esac
}

host_arch() {
  case "$(uname -m)" in
    arm64 | aarch64) echo arm64 ;;
    x86_64) echo x64 ;;
    *) fail "cannot build on $(uname -m)" ;;
  esac
}

# Prints the path of the official node binary for $1/$2, downloaded once and checked against the
# SHA-256 that nodejs.org publishes for the release.
fetch_node() {
  local name="node-v$node_version-$1-$2"
  local dir="$cache/$name"
  if [ -x "$dir/bin/node" ]; then
    echo "$dir/bin/node"
    return
  fi
  mkdir -p "$cache"
  local base="https://nodejs.org/dist/v$node_version"
  local sums="$cache/SHASUMS256-$node_version.txt"
  [ -s "$sums" ] || curl -fsSL --retry 3 -o "$sums" "$base/SHASUMS256.txt"
  local expected
  expected="$(awk -v file="$name.tar.gz" '$2 == file {print $1}' "$sums")"
  [ -n "$expected" ] || fail "nodejs.org lists no $name.tar.gz"
  curl -fsSL --retry 3 -o "$cache/$name.tar.gz" "$base/$name.tar.gz"
  [ "$(sha256_of "$cache/$name.tar.gz")" = "$expected" ] || fail "checksum mismatch for $name"
  tar -xzf "$cache/$name.tar.gz" -C "$cache"
  rm "$cache/$name.tar.gz"
  echo "$dir/bin/node"
}

# The SEA blob, made by a node of the same version. When the target's node runs here (natively,
# or under Rosetta on an Apple silicon Mac) it also carries V8's code cache, which halves the
# start-up time; a node of another platform could not read that cache.
make_blob() {
  local target_node="$1"
  local bundle="$2"
  local blob="$3"
  local generator="$target_node"
  local code_cache=true
  if ! "$target_node" --version > /dev/null 2>&1; then
    generator="$(fetch_node "$(host_os)" "$(host_arch)")"
    code_cache=false
  fi
  cat > "$work/sea-config.json" << JSON
{
  "main": "$bundle",
  "output": "$blob",
  "disableExperimentalSEAWarning": true,
  "useCodeCache": $code_cache,
  "useSnapshot": false
}
JSON
  "$generator" --experimental-sea-config "$work/sea-config.json" > /dev/null
}

# Injects the blob into a copy of node. macOS kills a binary whose signature does not match its
# contents, so the official signature comes off first and an ad-hoc one goes on after.
inject() {
  local target_node="$1"
  local blob="$2"
  local binary="$3"
  cp "$target_node" "$binary"
  chmod u+w "$binary"
  if [ "$os" = "darwin" ]; then
    codesign --remove-signature "$binary"
    pnpm --dir "$root" exec postject "$binary" NODE_SEA_BLOB "$blob" \
      --sentinel-fuse "$sea_fuse" --macho-segment-name NODE_SEA > /dev/null
    codesign --sign - --force "$binary"
  else
    pnpm --dir "$root" exec postject "$binary" NODE_SEA_BLOB "$blob" \
      --sentinel-fuse "$sea_fuse" > /dev/null
  fi
  chmod 755 "$binary"
}

# A binary that runs here must answer with the version it was built from.
smoke_test() {
  local binary="$1"
  "$binary" --version > /dev/null 2>&1 || return 0
  local expected
  expected="$(sed -n 's/^export const VERSION = "\(.*\)";$/\1/p' \
    "$root/packages/client/src/Version.ts")"
  "$binary" --version | grep -qF "$expected" || fail "$binary does not report version $expected"
}

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

pnpm --dir "$root" --filter @warmbuild/client build:binary > /dev/null
bundle="$root/packages/client/dist-binary/warmbuild.cjs"
[ -f "$bundle" ] || fail "the bundle $bundle was not built"

target_node="$(fetch_node "$os" "$arch")"
make_blob "$target_node" "$bundle" "$work/sea.blob"
mkdir -p "$out"
name="warmbuild-$os-$arch"
inject "$target_node" "$work/sea.blob" "$out/$name"
smoke_test "$out/$name"

# -n leaves the name and time out of the header, so the same binary gives the same download.
gzip -9 -n -c "$out/$name" > "$out/$name.gz"
printf '%s  %s\n' "$(sha256_of "$out/$name.gz")" "$name.gz" > "$out/$name.gz.sha256"
echo "built $out/$name.gz ($(wc -c < "$out/$name.gz" | tr -d ' ') bytes, Node.js $node_version)"
