// Every command of the built CLI, as a user or an agent first meets it: its --help names what it
// does, and every flag and argument says what it is for.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../..", import.meta.url));
const cli = join(root, "packages/client/dist/warmbuild.mjs");

// Help prints each entry as "  <name and type>  <description>", the columns two or more spaces
// apart; an entry without a description ends after its name.
const ENTRY = /^ {2}(\S(?:\S| (?! ))*)(?: {2,}(\S.*))?$/;

interface Section {
  readonly title: string;
  readonly entries: ReadonlyArray<{ readonly name: string; readonly description: string }>;
}

const help = (command: ReadonlyArray<string>) =>
  execFileSync(process.execPath, [cli, ...command, "--help"], { encoding: "utf8" });

const sectionsOf = (text: string): ReadonlyArray<Section> => {
  const sections: Array<{ title: string; entries: Array<Section["entries"][number]> }> = [];
  for (const line of text.split("\n")) {
    if (/^[A-Z][A-Z ]+$/.test(line)) {
      sections.push({ title: line, entries: [] });
      continue;
    }
    const entry = ENTRY.exec(line.trimEnd());
    const section = sections.at(-1);
    if (!entry || !section) continue;
    section.entries.push({ name: entry[1]!, description: entry[2] ?? "" });
  }
  return sections;
};

const entriesIn = (sections: ReadonlyArray<Section>, title: string) =>
  sections.find((section) => section.title === title)?.entries ?? [];

// The command tree from the root's help down, as argument lists: ["test-cache", "step", …].
const allCommands = (prefix: ReadonlyArray<string> = []): Array<ReadonlyArray<string>> => {
  const children = entriesIn(sectionsOf(help(prefix)), "SUBCOMMANDS").map((entry) => [
    ...prefix,
    entry.name,
  ]);
  return [...children, ...children.flatMap((child) => allCommands(child))];
};

const commands = allCommands();

describe("the CLI's help", () => {
  it("lists every command", () => {
    const names = commands.map((command) => command.join(" "));
    for (const expected of ["login", "start", "stop", "status", "selftest", "test-cache step"]) {
      expect(names).toContain(expected);
    }
  });

  it.each(commands.map((command) => [command.join(" "), command] as const))(
    "%s: describes itself, every subcommand, flag and argument",
    (_name, command) => {
      const parent = command.slice(0, -1);
      const listed = entriesIn(sectionsOf(help(parent)), "SUBCOMMANDS");
      const self = listed.find((entry) => entry.name === command.at(-1));
      expect(self?.description, "description in the parent's list").not.toBe("");
      const sections = sectionsOf(help(command));
      const undocumented = ["FLAGS", "ARGUMENTS", "SUBCOMMANDS"].flatMap((title) =>
        entriesIn(sections, title)
          .filter((entry) => entry.description === "")
          .map((entry) => `${title}: ${entry.name}`),
      );
      expect(undocumented).toEqual([]);
    },
  );
});

describe("commands that need no server or account", () => {
  const run = (...args: Array<string>) =>
    spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  const socket = join(mkdtempSync(join(tmpdir(), "wb-cli-")), "s.sock");

  it("flags prints the xcodebuild settings without --link", () => {
    const flags = run("flags", "--socket", socket);
    expect(flags.status).toBe(0);
    expect(flags.stdout).toContain(`COMPILATION_CACHE_REMOTE_SERVICE_PATH=${socket}`);
  });

  it("selftest says which socket did not answer", () => {
    const selftest = run("selftest", "--socket", socket);
    expect(selftest.status).toBe(1);
    expect(selftest.stderr).toContain(`no cache server answers on ${socket}`);
  });
});
