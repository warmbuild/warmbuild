// How this CLI runs: as a single binary (a Node single executable application, built by
// scripts/build-binary.sh, that install.sh downloads), or as the bundle warmbuild.mjs on a Node.js
// the user installed (npm, npx, Homebrew, the GitHub Action). The binary is its own program; the
// bundle needs node in front of it.

export type ProgramKind = "binary" | "bundle";

// `node:sea` exists from Node 20.12; getBuiltinModule leaves out an older Node, which is no SEA.
const runsAsSingleBinary = () => process.getBuiltinModule?.("node:sea")?.isSea() ?? false;

export const programKind: ProgramKind = runsAsSingleBinary() ? "binary" : "bundle";

export interface SelfCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

// The command that runs this same CLI again with `args`. A single binary puts its own path in
// argv[1] by itself, so its arguments follow the program directly.
export const selfCommand = (args: ReadonlyArray<string>): SelfCommand =>
  programKind === "binary"
    ? { command: process.execPath, args }
    : { command: process.execPath, args: [...process.execArgv, process.argv[1]!, ...args] };

// The release asset of the single binary for this Mac's architecture (arm64 or x64), gzipped.
export const binaryAsset = (arch: string = process.arch) => `warmbuild-darwin-${arch}.gz`;
