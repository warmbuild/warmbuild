const VERSION_FLAG = "--version";

export const asksOnlyVersion = (args: ReadonlyArray<string>) =>
  args.length === 1 && args[0] === VERSION_FLAG;

export const versionLine = (version: string) => `warmbuild v${version}`;
