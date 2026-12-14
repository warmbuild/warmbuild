import { Config, Effect, Option } from "effect";
import { realPathIfPresent } from "@warmbuild/core/files";
import { programKind } from "@warmbuild/core/process/program";

// Nix's own variable for a store outside /nix/store; tests point it at a temporary folder.
const storeDirectory = Config.String("NIX_STORE_DIR").pipe(
  Config.option,
  Effect.map(Option.getOrElse(() => "/nix/store")),
  Effect.orDie,
);

export const runningProgram = () =>
  programKind === "binary" ? process.execPath : process.argv[1]!;

export const NIX_UPDATE_ADVICE =
  "update it where it is pinned (nix flake update warmbuild), then run warmbuild start";

// A program in the Nix store is read-only and its version is the flake's: Warmbuild neither
// copies nor updates it. Returns its real path, or nothing for any other install.
export const nixStoreProgram = Effect.fn("nixStoreProgram")(function* (
  program: string = runningProgram(),
) {
  const store = yield* storeDirectory;
  const resolved = yield* realPathIfPresent(program);
  const real = resolved ?? program;
  return real.startsWith(`${store}/`) ? real : undefined;
});
