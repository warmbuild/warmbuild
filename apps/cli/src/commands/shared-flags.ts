import { tmpdir } from "node:os";
import { join } from "node:path";
import { Config } from "effect";
import { Flag } from "effect/cli";
import { SLOTS } from "@warmbuild/dev/linked/worktree-slots";
import { DEFAULT_MAX_BYTES, formatBytes } from "@warmbuild/cas/local-tier/gc";
import { DEFAULT_URL } from "@warmbuild/core/service-urls";

const ciHome = join(tmpdir(), "warmbuild");

export const socket = Flag.String("socket").pipe(
  Flag.withDescription("Unix socket the server listens on"),
  Flag.withDefault(join(ciHome, "warmbuild.sock")),
);
export const dir = Flag.String("dir").pipe(
  Flag.withDescription("Local tier directory"),
  Flag.withDefault(join(ciHome, "store")),
);
export const url = Flag.String("url").pipe(
  Flag.withDescription("Cache API URL"),
  Flag.withFallbackConfig(Config.String("WARMBUILD_URL")),
  Flag.withDefault(DEFAULT_URL),
);
export const stats = Flag.String("stats").pipe(
  Flag.withDescription("Write counters to this JSON file"),
  Flag.optional,
);
export const pidFile = Flag.String("pid").pipe(
  Flag.withDescription("The supervisor's pid file; stop --pid reads it"),
  Flag.withDefault(join(ciHome, "warmbuild.pid")),
);
export const log = Flag.String("log").pipe(
  Flag.withDescription("Append the server's log to this file"),
  Flag.withDefault(join(ciHome, "warmbuild.log")),
);
export const slots = Flag.String("slots").pipe(
  Flag.withDescription(
    `Also listen on <dir>/0.sock … ${SLOTS - 1}.sock and count each one's lookups (a developer's ` +
      "Mac: one per worktree)",
  ),
  Flag.optional,
);
export const readOnly = Flag.Boolean("read-only").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Never upload, even when the credential may write"),
);
export const write = Flag.Boolean("write").pipe(
  Flag.withDefault(false),
  Flag.withDescription(
    "Also upload what this Mac compiles (needs a write token: warmbuild login --write)",
  ),
);
export const maxSize = Flag.String("max-size").pipe(
  Flag.withDescription(
    "Size cap of the local tier, e.g. 20G or 512MiB; the least recently used files go first " +
      `(default ${formatBytes(DEFAULT_MAX_BYTES)}, or WARMBUILD_MAX_SIZE)`,
  ),
  Flag.optional,
);
export const casPath = Flag.String("cas-path").pipe(
  Flag.withDescription("Xcode's local CAS (COMPILATION_CACHE_CAS_PATH)"),
  Flag.withDefault(join(ciHome, "cas")),
);
export const workspace = Flag.String("workspace").pipe(
  Flag.withDescription("The checkout (default: the current directory)"),
  Flag.withDefault(process.cwd()),
);
export const json = Flag.Boolean("json").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Print JSON"),
);
export const quiet = Flag.Boolean("quiet").pipe(
  Flag.withDefault(false),
  Flag.withDescription("Print only the one-line result"),
);
