// The prompt a visitor gives a coding agent: the same text everywhere, and only inputs and
// commands that exist.
import { describe, expect, it } from "vitest";
import actionYml from "../../../action.yml?raw";
import installSh from "../ui/public/install.sh?raw";
import {
  agentPrompt,
  PROMPT_PATH,
  PROMPT_TITLE,
  promptPanelHtml,
} from "../ui/content/agent-prompt.ts";
import { llmsTxt } from "../ui/content/landing.ts";

/** The text a data-copy attribute holds once the browser decodes it. */
const decode = (text: string) =>
  text.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));

const copied = () => {
  const match = /data-copy="([^"]*)"/.exec(promptPanelHtml());
  return decode(match?.[1] ?? "");
};

describe("the agent prompt", () => {
  it("is what the Prompt tab copies, starting with its bold first line", () => {
    expect(copied()).toBe(agentPrompt());
    expect(agentPrompt().startsWith(`${PROMPT_TITLE}\n`)).toBe(true);
    expect(promptPanelHtml()).toContain(`href="${PROMPT_PATH}"`);
  });

  it("names only inputs the Action has", () => {
    const inputs = ["workspace", "build"];
    for (const input of inputs) {
      expect(agentPrompt()).toContain(`\`${input}:\``);
      expect(actionYml).toMatch(new RegExp(`^  ${input}:`, "m"));
    }
  });

  it("uses the installer's real flag and the Action's major version", () => {
    expect(agentPrompt()).toContain("install.sh | sh -s -- --add-to-path");
    expect(installSh).toContain("--add-to-path)");
    expect(agentPrompt()).toContain("uses: warmbuild/action@v1");
    expect(agentPrompt()).toContain("id-token: write");
  });

  it("is linked from llms.txt", () => {
    expect(llmsTxt()).toContain(`https://warmbuild.dev${PROMPT_PATH}`);
  });
});
