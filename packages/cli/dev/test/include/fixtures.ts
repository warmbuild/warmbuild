import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const git = (cwd: string, ...args: Array<string>) =>
  execFileSync(
    "git",
    ["-c", "user.name=t", "-c", "user.email=t@t", "-c", "init.defaultBranch=main", ...args],
    { cwd, encoding: "utf8" },
  );

export const repo = (files: Record<string, string>) => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "wb-include-")));
  git(dir, "init", "-q");
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  git(dir, "add", "-A");
  git(dir, "commit", "-qm", "init");
  return dir;
};

export const pbxproj = (based: boolean) => `// !$*UTF8*$!
{
	objects = {
		AAAAAAAAAAAAAAAAAAAAAAA1 /* Base.xcconfig */ = {isa = PBXFileReference; lastKnownFileType = text.xcconfig; path = Base.xcconfig; sourceTree = "<group>"; };
		AAAAAAAAAAAAAAAAAAAAAAA2 /* Project object */ = {
			isa = PBXProject;
			attributes = {
				LastUpgradeCheck = 2600;
			};
			buildConfigurationList = AAAAAAAAAAAAAAAAAAAAAAA3 /* Build configuration list for PBXProject "App" */;
		};
		AAAAAAAAAAAAAAAAAAAAAAA3 /* Build configuration list for PBXProject "App" */ = {
			isa = XCConfigurationList;
			buildConfigurations = (
				AAAAAAAAAAAAAAAAAAAAAAA4 /* Debug */,
				AAAAAAAAAAAAAAAAAAAAAAA5 /* Release */,
			);
		};
		AAAAAAAAAAAAAAAAAAAAAAA4 /* Debug */ = {
			isa = XCBuildConfiguration;
			${based ? "baseConfigurationReference = AAAAAAAAAAAAAAAAAAAAAAA1 /* Base.xcconfig */;" : ""}
			name = Debug;
		};
		AAAAAAAAAAAAAAAAAAAAAAA5 /* Release */ = {
			isa = XCBuildConfiguration;
			${based ? "baseConfigurationReference = AAAAAAAAAAAAAAAAAAAAAAA1 /* Base.xcconfig */;" : ""}
			name = Release;
		};
	};
}
`;
