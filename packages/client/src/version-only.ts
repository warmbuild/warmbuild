// `warmbuild --version` alone, answered by the entry (main.ts) before the CLI loads.

const VERSION_FLAG = "--version";

// The arguments after the program: exactly `--version`.
export const asksOnlyVersion = (args: ReadonlyArray<string>) =>
  args.length === 1 && args[0] === VERSION_FLAG;

// The line the CLI itself prints for --version.
export const versionLine = (version: string) => `warmbuild v${version}`;
