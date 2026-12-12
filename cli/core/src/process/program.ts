export type ProgramKind = "binary" | "bundle";

// `node:sea` exists from Node 20.12; getBuiltinModule leaves out an older Node, which is no SEA.
const runsAsSingleBinary = () => process.getBuiltinModule?.("node:sea")?.isSea() ?? false;

export const programKind: ProgramKind = runsAsSingleBinary() ? "binary" : "bundle";

export interface SelfCommand {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
}

// A single binary puts its own path in argv[1] by itself, so its arguments follow the program
// directly.
export const selfCommand = (args: ReadonlyArray<string>): SelfCommand =>
  programKind === "binary"
    ? { command: process.execPath, args }
    : { command: process.execPath, args: [...process.execArgv, process.argv[1]!, ...args] };

export const binaryAsset = (arch: string = process.arch) => `warmbuild-darwin-${arch}.gz`;
