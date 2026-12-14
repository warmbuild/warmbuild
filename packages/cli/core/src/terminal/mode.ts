import { Effect } from "effect";
import {
  colorTerm,
  continuousIntegration,
  noColor,
  terminalType,
} from "../environment-variables.ts";

export type ColorDepth = "16" | "256" | "truecolor";

export type TerminalMode =
  | { readonly kind: "plain" }
  | { readonly kind: "rich"; readonly colors: ColorDepth };

export interface TerminalFacts {
  readonly isTTY: boolean;
  readonly colorDepth: number;
  readonly noColor: string | undefined;
  readonly ci: string | undefined;
  readonly term: string | undefined;
  readonly colorTerm: string | undefined;
}

const PLAIN: TerminalMode = { kind: "plain" };

const ciIsSet = (ci: string | undefined) => ci !== undefined && ci !== "false" && ci !== "0";

const colorDepthOf = (facts: TerminalFacts): ColorDepth => {
  const trueColor = facts.colorTerm === "truecolor" || facts.colorTerm === "24bit";
  if (trueColor || facts.colorDepth >= 24) return "truecolor";
  if (facts.colorDepth >= 8) return "256";
  return "16";
};

export const terminalMode = (facts: TerminalFacts): TerminalMode => {
  if (!facts.isTTY) return PLAIN;
  if (facts.noColor !== undefined) return PLAIN;
  if (ciIsSet(facts.ci)) return PLAIN;
  if (facts.term === "dumb") return PLAIN;
  return { kind: "rich", colors: colorDepthOf(facts) };
};

export const environmentFacts = Effect.all({
  noColor,
  ci: continuousIntegration,
  term: terminalType,
  colorTerm,
});

// A stream that is no terminal (a file, a pipe) has neither isTTY nor getColorDepth at run time,
// whatever its type says.
export const streamFacts = (stream: NodeJS.WriteStream) => {
  const ttyFlag: boolean | undefined = stream.isTTY;
  const isTTY = ttyFlag ?? false;
  return { isTTY, colorDepth: isTTY ? stream.getColorDepth() : 1 };
};
