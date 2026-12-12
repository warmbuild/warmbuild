import { VERSION } from "@warmbuild/core/version";
import { asksOnlyVersion, versionLine } from "@warmbuild/core/version-only";

// The CLI's entry. `warmbuild --version` answers before the CLI's modules load: install.sh, the
// self-update and scripts ask it, and on a busy Mac loading every command costs seconds.
if (asksOnlyVersion(process.argv.slice(2))) {
  process.stdout.write(`${versionLine(VERSION)}\n`);
} else {
  void import("./cli.ts");
}
