// The release this bundle is. scripts/publish-action.sh refuses to publish another version, so the
// daemon's self-update and `warmbuild doctor` can compare it with the latest release.
export const VERSION = "1.12.3";
