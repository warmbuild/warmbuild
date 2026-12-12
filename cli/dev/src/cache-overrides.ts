import { Array as Arr, Effect, Order } from "effect";
import { PROJECT_PATTERNS, readIn, tracked } from "./project-files.ts";

// Build settings set in a project or its targets win over the project's base xcconfig, so these
// names, set there, replace what the include sets (XCODE_XCCONFIG_FILE wins over them instead).
const CACHE_SETTING = new RegExp(
  '^\\s*"?(COMPILATION_CACHE_[A-Z_]+|(?:SWIFT|CLANG)_[A-Z_]*PREFIX_MAPPINGS?|' +
    'CLANG_MODULES_BUILD_SESSION_FILE)"?\\s*[:=]',
  "gm",
);

export interface Override {
  readonly file: string;
  readonly names: ReadonlyArray<string>;
}

const overriddenSettings = (text: string) =>
  Arr.sort(Arr.dedupe([...text.matchAll(CACHE_SETTING)].map((match) => match[1]!)), Order.String);

export const cacheOverrides = Effect.fn("cacheOverrides")(function* (checkout: string) {
  const files = yield* tracked(checkout, PROJECT_PATTERNS);
  const overrides = yield* Effect.forEach(files, (file) =>
    Effect.map(readIn(checkout, file), (text): Override => ({
      file,
      names: overriddenSettings(text ?? ""),
    })),
  );
  return overrides.filter((override) => override.names.length > 0);
});

const HARMLESS = new Set(["COMPILATION_CACHE_CAS_PATH", "COMPILATION_CACHE_ENABLE_CACHING"]);

export const harmfulOverrides = (overrides: ReadonlyArray<Override>) =>
  overrides.flatMap((override) => {
    const names = override.names.filter((name) => !HARMLESS.has(name));
    return names.length ? [{ file: override.file, names }] : [];
  });
