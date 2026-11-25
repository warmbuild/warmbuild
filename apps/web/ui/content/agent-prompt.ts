// The prompt a visitor pastes into a coding agent to set Warmbuild up. One text, three places: the
// hero's Prompt tab (preview and copy), /prompt.txt, and llms.txt's link to it. Every command and
// input in it is the one the docs and action.yml name.
import { SITE } from "./setup.ts";

/** The first line, which the Prompt tab shows in bold. */
export const PROMPT_TITLE = "Set up Warmbuild in this repository.";

export const PROMPT_PATH = "/prompt.txt";

const PROMPT_BODY = `Warmbuild is a shared compilation cache for Xcode 26 and newer: GitHub Actions runners and Macs reuse what earlier builds compiled, through Xcode's own compilation caching, with the xcodebuild commands unchanged.

1. Check that the project builds with Xcode 26 or newer and that a GitHub Actions workflow runs xcodebuild on a macOS runner. If not, stop and tell me why.
2. Ask me to sign in at ${SITE}/app/ with GitHub and install the Warmbuild GitHub App on the account that owns this repository. Nothing else works until it is installed.
3. Edit the existing workflows; don't add a new one. In every job that runs xcodebuild:
   - give the job (or the workflow) \`permissions: id-token: write\`, keeping the permissions it has; a new permissions block also needs \`contents: read\` for the checkout;
   - add the step \`- uses: warmbuild/action@v1\` after the checkout and before the first xcodebuild;
   - set its \`workspace:\` input only when actions/checkout uses \`path:\` (to that folder), and \`build:\` only when one job runs several builds, such as a matrix (a name unique in the workflow, for example the matrix value).
   Leave runs-on and the xcodebuild commands as they are.
4. Open a pull request with the change and tell me to merge it. Builds on the default branch fill the cache and the others read it, so the first run after the merge fills it and the runs after it hit; each job's summary shows its hits and misses.
5. On a Mac, also set up local builds in the repository root: \`curl -fsSL ${SITE}/install.sh | sh -s -- --add-to-path\`, then \`warmbuild login\` in the background (show me the GitHub URL and code it prints; I enter the code; never read or print the token), then \`warmbuild start\`. Build with \`XCODE_XCCONFIG_FILE="$HOME/.warmbuild/warmbuild.xcconfig" xcodebuild …\`; \`warmbuild status\` shows the hit rate.

If a warmbuild command fails, \`warmbuild stop\` turns it off and builds run as before. Details: ${SITE}/docs/agents/index.md`;

/** The whole prompt, as copied and as served at /prompt.txt. */
export const agentPrompt = () => `${PROMPT_TITLE}\n\n${PROMPT_BODY}\n`;

/** What the tab shows under the title before it is expanded: the start of the body. */
export const promptPreview = () => PROMPT_BODY;

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

/** The install box's copy icon, as on the other tabs. */
const COPY_ICON =
  '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.5" ' +
  'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5.5 5.5V3.25c0-' +
  ".97.78-1.75 1.75-1.75h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75H10.5M3.25 " +
  "5.5h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75h-5.5c-.97 0-1.75-.78-1.75-" +
  '1.75v-5.5c0-.97.78-1.75 1.75-1.75Z"/></svg>';

/**
 * The hero's Prompt tab: the title, the body fading out after two lines, and a row with "View
 * full prompt" (a link to /prompt.txt that prompt-view.ts turns into an inline toggle) and "Copy
 * prompt", which copies the whole text.
 */
export const promptPanelHtml = () =>
  `<div class="install-panel prompt-panel" id="install-prompt" role="tabpanel" ` +
  `aria-labelledby="install-tab-prompt" hidden>` +
  `<div class="prompt-text" id="prompt-text" tabindex="0">` +
  `<p class="prompt-title">${escapeHtml(PROMPT_TITLE)}</p>` +
  `<p class="prompt-body">${escapeHtml(promptPreview())}</p></div>` +
  `<div class="prompt-foot">` +
  `<a class="prompt-view" href="${PROMPT_PATH}" aria-controls="prompt-text">View full prompt</a>` +
  `<button type="button" class="btn prompt-copy" data-variant="ghost" data-size="sm" ` +
  `data-copy="${escapeHtml(agentPrompt())}" aria-label="Copy prompt">${COPY_ICON}` +
  `<span aria-hidden="true">Copy prompt</span></button></div></div>`;
