import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

// The built CLI in action/client, which CI keeps in step with src.
const CLI = fileURLToPath(new URL("../../../action/client/warmbuild.mjs", import.meta.url));
const PAGE = fileURLToPath(new URL("../../../apps/web/ui/docs/cli/index.html", import.meta.url));

const subcommandsOfHelp = (help: string) => {
  const section = help.split(/^SUBCOMMANDS$/m)[1] ?? "";
  return section
    .split("\n")
    .map((line) => /^ {2}([a-z][a-z-]*)\b/.exec(line)?.[1])
    .filter((name): name is string => name !== undefined);
};

const commandsOfPage = (html: string) =>
  [...html.matchAll(/<tr><td>(.*?)<\/td>/g)].flatMap((row) =>
    [...row[1]!.matchAll(/<code>([a-z][a-z-]*)/g)].map((code) => code[1]!),
  );

describe("the CLI commands page", () => {
  it("lists every subcommand of warmbuild --help, and nothing else", () => {
    const { FORCE_COLOR: _forced, ...plainEnv } = process.env;
    const help = execFileSync(process.execPath, [CLI, "--help"], {
      encoding: "utf8",
      env: plainEnv,
    });
    const fromHelp = subcommandsOfHelp(help);
    const fromPage = commandsOfPage(readFileSync(PAGE, "utf8"));
    expect(fromHelp.length).toBeGreaterThan(20);
    expect(fromPage.toSorted()).toEqual(fromHelp.toSorted());
  });
});
