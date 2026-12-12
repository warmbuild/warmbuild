#!/usr/bin/env bash
# Pins the flake (flake.nix, nix/release.json) to a published release: its version and the SHA-256
# of the Apple silicon binary, read from the .sha256 file the release publishes beside it.
#   scripts/pin-nix-release.sh 1.14.2
set -euo pipefail

version="${1:?usage: scripts/pin-nix-release.sh X.Y.Z}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "version must be X.Y.Z" >&2; exit 1; }
root="$(cd "$(dirname "$0")/.." && pwd)"
releases="${WARMBUILD_RELEASES_URL:-https://github.com/warmbuild/action/releases}"

published_sha256() {
  local asset="warmbuild-darwin-$1.gz"
  local sum
  sum="$(curl -fsSL --retry 3 "$releases/download/v$version/$asset.sha256" | awk '{print $1}')"
  [[ "$sum" =~ ^[0-9a-f]{64}$ ]] || { echo "v$version publishes no SHA-256 for $asset" >&2; exit 1; }
  echo "$sum"
}

arm64="$(published_sha256 arm64)"
cat > "$root/nix/release.json" << JSON
{
  "version": "$version",
  "sha256": {
    "arm64": "$arm64"
  }
}
JSON
echo "nix/release.json pins warmbuild $version"
