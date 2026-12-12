import { Effect } from "effect";
import { EXIT_OK } from "@warmbuild/core/process/exit-codes";
import { setExitCode } from "@warmbuild/core/process/signals";

export const exitWith = (code: number) => (code === EXIT_OK ? Effect.void : setExitCode(code));
