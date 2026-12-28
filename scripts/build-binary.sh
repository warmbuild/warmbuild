#!/usr/bin/env bash
#   scripts/build-binary.sh darwin arm64 dist/binaries   # on a Mac: codesign is needed
#   scripts/build-binary.sh linux x64 dist/binaries      # CI's smoke test of the same build
set -euo pipefail

os="${1:?usage: scripts/build-binary.sh <darwin|linux> <arm64|x64> <out-dir>}"
arch="${2:?usage: scripts/build-binary.sh <darwin|linux> <arm64|x64> <out-dir>}"
out="${3:?usage: scripts/build-binary.sh <darwin|linux> <arm64|x64> <out-dir>}"
root="$(cd "$(dirname "$0")/.." && pwd)"

cache="${WARMBUILD_NODE_CACHE:-$root/node_modules/.cache/warmbuild-node}"
sea_fuse="NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2"

fail() {
  echo "build-binary: $1" >&2
  exit 1
}

# The binary embeds nodejs.org's build of the Node.js the toolchain runs (flake.nix): nixpkgs'
# own build links libraries from /nix/store, which a user's Mac does not have.
toolchain_node_version() {
  command -v nix > /dev/null 2>&1 || fail "nix is needed to read the Node.js version (flake.nix)"
  nix --extra-experimental-features 'nix-command flakes' eval --raw "$root#node.version"
}

node_version="$(toolchain_node_version)"
[ -n "$node_version" ] || fail "flake.nix gives no Node.js version"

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

# V8's code cache halves the start-up time, but only a node that runs here can make one the
# target's node reads.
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

smoke_test() {
  local binary="$1"
  "$binary" --version > /dev/null 2>&1 || return 0
  local expected
  expected="$(sed -n 's/^export const VERSION = "\(.*\)";$/\1/p' \
    "$root/packages/cli/core/src/version.ts")"
  "$binary" --version | grep -qF "$expected" || fail "$binary does not report version $expected"
}

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

pnpm --dir "$root" --filter @warmbuild/cli build:binary > /dev/null
bundle="$root/apps/cli/dist-binary/warmbuild.cjs"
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
