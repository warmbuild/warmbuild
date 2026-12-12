import { Effect } from "effect";
import { outputIfSucceeds } from "@warmbuild/core/process/run-command";

const XCODEBUILD_TIMEOUT = "20 seconds";

// "Xcode 26.1 Build version 17B55" (or the plist form) → the build version when there is one, else
// the marketing version.
export const xcodeBuild = (text: string) =>
  /Build version\s+(\S+)/i.exec(text)?.[1] ??
  /(\d+[A-Z]\d+[a-z]?)\b/.exec(text)?.[1] ??
  /Xcode\s+([\d.]+)/i.exec(text)?.[1];

export const xcodeLabel = (text: string) => {
  const version = /Xcode\s+([\d.]+)/i.exec(text)?.[1];
  const build = xcodeBuild(text);
  const parts = [
    version && `Xcode ${version}`,
    build && build !== version ? `(${build})` : undefined,
  ];
  return parts.filter(Boolean).join(" ") || text.trim();
};

export const sameXcode = (mine: string, ci: string) => !ci || xcodeBuild(mine) === xcodeBuild(ci);

export const localXcode = Effect.map(
  outputIfSucceeds("xcodebuild", ["-version"], { timeout: XCODEBUILD_TIMEOUT }),
  (output) => output?.trim().split("\n").join(" "),
);
