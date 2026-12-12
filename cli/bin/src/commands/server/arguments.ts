import { Option } from "effect";
import { slotSockets } from "@warmbuild/dev/linked/worktree-slots";

export interface ServeFlags {
  readonly socket: string;
  readonly dir: string;
  readonly url: string;
  readonly stats: Option.Option<string>;
  readonly slots?: Option.Option<string>;
}

export const taggedSockets = (slotsDirectory: Option.Option<string>) =>
  Option.isSome(slotsDirectory) ? slotSockets(slotsDirectory.value) : undefined;

export const serveArgs = (flags: ServeFlags) => {
  const statsArgs = Option.isSome(flags.stats) ? ["--stats", flags.stats.value] : [];
  const slotArgs = flags.slots && Option.isSome(flags.slots) ? ["--slots", flags.slots.value] : [];
  return [
    "--socket",
    flags.socket,
    "--dir",
    flags.dir,
    "--url",
    flags.url,
    ...statsArgs,
    ...slotArgs,
  ];
};
