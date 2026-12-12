import type { Effect } from "effect";
import type { ProfileChoice } from "./shell-profile.ts";

export type IncludeChoice = "add" | "ask" | "suggest";

export type Ask = (question: string) => Effect.Effect<boolean>;

export interface StartOptions {
  readonly write: boolean;
  readonly agent: boolean;
  readonly include?: IncludeChoice;
  readonly profile?: ProfileChoice;
  readonly ask?: Ask;
  readonly quiet?: boolean;
}
