#!/usr/bin/env bash
set -euo pipefail

version="${1:?usage: scripts/publish-action.sh X.Y.Z}"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "version must be X.Y.Z" >&2; exit 1; }
major="v${version%%.*}"
repo="${ACTION_REPO:-warmbuild/action}"
root="$(cd "$(dirname "$0")/.." && pwd)"
source_sha="$(git -C "$root" rev-parse --short HEAD)"

if [ -n "$(git -C "$root" status --porcelain)" ]; then
  echo "commit or stash your changes first: the release is made from a clean tree" >&2
  exit 1
fi

installer="$root/apps/web/ui/public/install.sh"
pinned="$(sed -n 's/^version="\(.*\)"$/\1/p' "$installer")"
if [ "$pinned" != "$version" ]; then
  echo "apps/web/ui/public/install.sh pins version $pinned; set it to $version, merge, then publish" >&2
  exit 1
fi

bundled="$(sed -n 's/^export const VERSION = "\(.*\)";$/\1/p' "$root/cli/core/src/version.ts")"
if [ "$bundled" != "$version" ]; then
  echo "cli/core/src/version.ts says $bundled; set it to $version, merge, then publish" >&2
  exit 1
fi

changelog="$root/apps/web/ui/docs/changelog/index.html"
if ! grep -q "id=\"v${version//./-}\"" "$changelog"; then
  echo "apps/web/ui/docs/changelog/index.html has no entry id=\"v${version//./-}\"; add it, merge, then publish" >&2
  exit 1
fi

if [ "$(uname -s)" != "Darwin" ]; then
  echo "publish from a Mac: the warmbuild binaries are signed with codesign" >&2
  exit 1
fi

pnpm --dir "$root" --filter @warmbuild/cli build:action
if [ -n "$(git -C "$root" status --porcelain -- action/client)" ]; then
  echo "the rebuilt action/client differs from the committed one; commit it through a pull request first" >&2
  exit 1
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

# The binaries are built before anything is tagged or pushed, so a failed build publishes nothing.
binaries=()
for arch in arm64 x64; do
  "$root/scripts/build-binary.sh" darwin "$arch" "$work/binaries"
done

if ! gh repo view "$repo" > /dev/null 2>&1; then
  gh repo create "$repo" --public --description "Warmbuild: remote compilation cache for Xcode on GitHub Actions"
fi
gh repo clone "$repo" "$work/repo" -- --quiet
cd "$work/repo"
git config user.name "$(git -C "$root" config user.name)"
git config user.email "$(git -C "$root" config user.email)"

find . -mindepth 1 -maxdepth 1 ! -name .git -exec rm -rf {} +
mkdir -p action skills test-cache step-cache
cp "$root/action.yml" .
cp "$root/test-cache/action.yml" test-cache/
cp "$root/step-cache/action.yml" step-cache/
cp "$root"/action/*.mjs action/
cp -R "$root/action/client" action/client
cp -R "$root/skills/warmbuild" skills/warmbuild
cp "$root/scripts/action-repo/README.md" "$root/scripts/action-repo/LICENSE" .
cp "$installer" install.sh
# The flake (github:warmbuild/action/vX.Y.Z) pins the Apple silicon binary built above, which this release
# uploads under the same names.
mkdir -p nix
cp "$root/flake.nix" "$root/flake.lock" .
cp "$root/nix/warmbuild.nix" nix/
cat > nix/release.json << JSON
{
  "version": "$version",
  "sha256": {
    "arm64": "$(awk '{print $1}' "$work/binaries/warmbuild-darwin-arm64.gz.sha256")"
  }
}
JSON
cat > package.json <<JSON
{
  "name": "warmbuild",
  "version": "$version",
  "description": "Warmbuild: remote compilation cache for Xcode, for CI and developers' Macs",
  "license": "MIT",
  "type": "module",
  "bin": { "warmbuild": "action/client/warmbuild.mjs" },
  "files": ["action", "skills", "test-cache", "step-cache"],
  "engines": { "node": ">=20" }
}
JSON

# Nothing secret or internal may ship: credentials, vault references, other hosts.
if grep -rIlE 'pass://|BEGIN [A-Z ]*PRIVATE KEY|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_|wbt_[A-Za-z0-9_-]{20,}|workers\.dev|gimpelllll|billet' . --exclude-dir=.git; then
  echo "refusing to publish: the files above contain secrets or internal references" >&2
  exit 1
fi
unexpected="$(grep -rhoIE 'https://[a-z0-9.-]*(mikitahimpel\.com|warmbuild\.dev)' . --exclude-dir=.git | sort -u | grep -vxE 'https://((cache|mcp)\.)?warmbuild\.dev' || true)"
if [ -n "$unexpected" ]; then
  echo "refusing to publish: unexpected hosts: $unexpected" >&2
  exit 1
fi

git add -A
if git diff --cached --quiet; then
  echo "no changes since the last release"
else
  git commit --quiet -m "release: v$version (warmbuild $source_sha)"
fi
git tag -a "v$version" -m "v$version (warmbuild $source_sha)"
git tag -f -a "$major" -m "$major → v$version"
git push --quiet origin HEAD:main "v$version"
git push --quiet --force origin "refs/tags/$major"

assets="$work/assets"
mkdir -p "$assets"
for arch in arm64 x64; do
  cp "$work/binaries/warmbuild-darwin-$arch.gz" "$work/binaries/warmbuild-darwin-$arch.gz.sha256" "$assets/"
  binaries+=("$assets/warmbuild-darwin-$arch.gz" "$assets/warmbuild-darwin-$arch.gz.sha256")
done
cp action/client/warmbuild.mjs "$assets/warmbuild.mjs"
(cd "$assets" && shasum -a 256 warmbuild.mjs 2> /dev/null || sha256sum warmbuild.mjs) > "$assets/warmbuild.mjs.sha256.tmp"
awk '{print $1 "  warmbuild.mjs"}' "$assets/warmbuild.mjs.sha256.tmp" > "$assets/warmbuild.mjs.sha256"
rm "$assets/warmbuild.mjs.sha256.tmp"
if gh release view "v$version" --repo "$repo" > /dev/null 2>&1; then
  # Never replaces a published file: installed clients checked their copy against it.
  gh release upload "v$version" --repo "$repo" "$assets/warmbuild.mjs" "$assets/warmbuild.mjs.sha256" \
    "${binaries[@]}"
else
  gh release create "v$version" --repo "$repo" --verify-tag --title "v$version" \
    --notes "Warmbuild v$version (warmbuild $source_sha). What changed: https://warmbuild.dev/docs/changelog/#v${version//./-}. Install the CLI on a Mac: see install.sh; the Action: warmbuild/action@$major." \
    "$assets/warmbuild.mjs" "$assets/warmbuild.mjs.sha256" "${binaries[@]}"
fi
sha256="$(awk '{print $1}' "$assets/warmbuild.mjs.sha256")"
echo "published $repo v$version ($major) at $(git rev-parse HEAD), warmbuild.mjs sha256 $sha256"

tap="${TAP_REPO:-warmbuild/homebrew-tap}"
if ! gh repo view "$tap" > /dev/null 2>&1; then
  gh repo create "$tap" --public --description "Homebrew formulae: warmbuild (Xcode compilation cache)"
fi
gh repo clone "$tap" "$work/tap" -- --quiet
cd "$work/tap"
git config user.name "$(git -C "$root" config user.name)"
git config user.email "$(git -C "$root" config user.email)"
mkdir -p Formula
sed -e "s/@VERSION@/$version/g" -e "s/@SHA256@/$sha256/g" "$root/scripts/homebrew/warmbuild.rb" > Formula/warmbuild.rb
cp "$root/scripts/homebrew/README.md" README.md
git add -A
if git diff --cached --quiet; then
  echo "tap $tap already at v$version"
else
  git commit --quiet -m "warmbuild $version"
  git push --quiet origin HEAD:main
  echo "updated $tap: warmbuild $version"
fi

echo "next: scripts/pin-nix-release.sh $version, then merge it, so this repository's flake pins v$version"
