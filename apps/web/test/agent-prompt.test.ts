// The prompt a visitor gives a coding agent: the same text everywhere, and only inputs and
// commands that exist.
import { describe, expect, it } from "vitest";
import actionYml from "../../../action.yml?raw";
import installSh from "../ui/public/install.sh?raw";
import { agentPrompt, PROMPT_PATH, PROMPT_TITLE } from "../ui/content/agent-prompt.ts";
import { llmsTxt, renderLanding } from "../ui/content/landing.ts";
import landing from "../ui/index.html?raw";

/** The text a data-copy attribute holds once the browser decodes it. */
const decode = (text: string) =>
  text.replace(/&#(\d+);/g, (_, code: string) => String.fromCharCode(Number(code)));

/** What the landing page's "Copy the prompt" button copies. */
const copied = () => {
  const button = /data-copy="([^"]*)">Copy the prompt</.exec(renderLanding(landing));
  return decode(button?.[1] ?? "");
};

describe("the agent prompt", () => {
  it("is what the landing page's button copies, starting with its title line", () => {
    expect(copied()).toBe(agentPrompt());
    expect(agentPrompt().startsWith(`${PROMPT_TITLE}\n`)).toBe(true);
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
