# MCP directory listings (prepared, not submitted)

Text and fields for listing the Warmbuild MCP server in MCP registries and directories. Nothing here
has been submitted: each submission is the owner's call, from the owner's accounts. Requirements were
checked on 2026-11-15; re-check each site's form before submitting.

The server: `https://mcp.warmbuild.dev/mcp`, remote, Streamable HTTP, OAuth 2.1 (GitHub sign-in
through the dashboard). An unauthenticated request gets `401` with
`WWW-Authenticate: Bearer … resource_metadata="https://mcp.warmbuild.dev/.well-known/oauth-protected-resource/mcp"`
(RFC 9728), which is what scanners use to detect OAuth. Source is in the private `warmbuild/warmbuild`
repository; the public repository is `warmbuild/action`. See [mcp.md](mcp.md).

## Shared text

Use the same wording everywhere, so listings agree with each other and with the docs.

- **Name:** Warmbuild
- **One line (≤ 100 characters, 96):** `Xcode CI reports from Warmbuild: where build minutes went, cache misses, flaky tests. Read-only.`
- **Short description:**
  > Warmbuild is a shared compilation cache for Xcode 26+ on GitHub Actions and developers' Macs.
  > Its MCP server lets an agent read the CI reports the Warmbuild GitHub Action uploads: where each
  > job's minutes went, compilation cache hits and misses and why a target missed, slow, flaky and
  > failing tests, and what test selection ran on a pull request. Every tool only reads. Results are
  > names, durations and counts, never source code or logs. Sign in with the GitHub account you use
  > on the Warmbuild dashboard; you see your accounts and repositories shared with you.
- **Tools:**

  | Tool                | Description                                                                                                                                                                |
  | ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `list_repositories` | Repositories with Warmbuild CI reports you can read, newest report first                                                                                                   |
  | `latest_ci_report`  | The newest CI job of a repository, branch or pull request: time by kind of work, cache hits and misses, targets by compile time, slowest tasks, test results, top findings |
  | `why_cache_miss`    | A target's hits and misses over recent jobs, and which of Xcode, runner, ref, event and commit changed since the last job without misses                                   |
  | `tests`             | Slow, flaky or failing tests over recent jobs                                                                                                                              |
  | `pr_test_selection` | What test selection ran for a pull request and why                                                                                                                         |
  | `build_insights`    | The median job's time split, cache hit rate, findings with estimated savings, test selection and test-cache savings                                                        |
  | `ci_checkup`        | A public repository's macOS minutes on GitHub Actions and where they go, read from GitHub, with no Warmbuild install                                                       |

- **Categories / tags:** developer tools, CI/CD, iOS, Xcode, build performance, GitHub Actions
- **Homepage:** `https://warmbuild.dev/`
- **Docs:** `https://warmbuild.dev/docs/agents/#mcp`
- **Guide for agents:** `https://warmbuild.dev/guides/xcode-builds-for-coding-agents/`
- **Auth:** OAuth 2.1 (dynamic client registration, PKCE). No API key.
- **Pricing:** say nothing unless the owner decides; Warmbuild is in beta with hand-approved accounts.
- **Requirement to state:** reports exist only for repositories whose CI runs `warmbuild/action`.
- **Icon:** none published yet. The flame from `apps/web/ui/content/chrome.ts` (`#flame`, fill
  `#ea580c`) would need to be exported as a PNG/SVG at a stable HTTPS URL first (the registry
  requires HTTPS `src`; that file would go in `apps/web/ui/public`).

Client snippets (as on `/docs/agents/#mcp`):

```sh
claude mcp add --transport http warmbuild https://mcp.warmbuild.dev/mcp   # then /mcp to sign in
```

```json
{ "mcpServers": { "warmbuild": { "url": "https://mcp.warmbuild.dev/mcp" } } }
```

```toml
# ~/.codex/config.toml, then: codex mcp login warmbuild
[mcp_servers.warmbuild]
url = "https://mcp.warmbuild.dev/mcp"
```

## 1. Official MCP Registry (registry.modelcontextprotocol.io)

Several directories (Glama's connectors among them, judging by their `io.github.…` names) mirror the
official registry, so publish here first.

Needs: a `server.json` (schema `2025-12-11`), the `mcp-publisher` CLI, and proof of the namespace.
The registry does not check the remote URL.

Pick a namespace:

- **`io.github.warmbuild/warmbuild`** (recommended, no DNS or keys): needs an **Owner** of the
  `warmbuild` GitHub organisation. `mcp-publisher login github` (device flow) cannot publish to an
  organisation namespace today; use a token instead: a classic PAT with `read:org`, or a
  fine-grained PAT with _Organization permissions → Members → Read-only_ (no repository scopes):
  `mcp-publisher login github --token <TOKEN>`. Or publish from a GitHub Actions workflow with OIDC.
- **`dev.warmbuild/warmbuild`** (the domain): needs an Ed25519 key pair the owner generates and keeps
  (in the vault, not in the repository), and its public key either as a TXT record on the
  `warmbuild.dev` apex (`v=MCPv1; k=ed25519; p=<base64 public key>`) or served at
  `https://warmbuild.dev/.well-known/mcp-registry-auth` with `200` and no redirect. Then
  `mcp-publisher login dns --domain warmbuild.dev` (or `login http`) with the private key in
  `MCP_PRIVATE_KEY`. More setup; the name then matches the domain.

`server.json` (for the GitHub namespace; for the domain one change `name` only):

```json
{
  "$schema": "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  "name": "io.github.warmbuild/warmbuild",
  "title": "Warmbuild",
  "description": "Xcode CI reports from Warmbuild: where build minutes went, cache misses, flaky tests. Read-only.",
  "websiteUrl": "https://warmbuild.dev/docs/agents/#mcp",
  "version": "1.0.0",
  "remotes": [
    {
      "type": "streamable-http",
      "url": "https://mcp.warmbuild.dev/mcp"
    }
  ]
}
```

`version` is `VERSION` in `apps/mcp/src/server.ts` (1.0.0 today); bump both together on later
publishes. `repository` is left out because the server's source is private.

Commands:

```sh
brew install mcp-publisher
mcp-publisher validate                 # in the folder with server.json
mcp-publisher login github --token <TOKEN>
mcp-publisher publish
```

## 2. Smithery (smithery.ai)

Smithery lists URL-hosted servers and proxies them through its gateway; it does not host them.

Needs: a public HTTPS URL, Streamable HTTP, and for servers behind sign-in, OAuth detected from a
`401` on an unauthenticated request (Warmbuild returns that; a `403` would fail the scan). Smithery
then asks the publisher to sign in so it can list the tools.

Steps:

1. Sign in at `https://smithery.ai/new` with the owner's account, enter `https://mcp.warmbuild.dev/mcp`.
2. Namespace: `@warmbuild/warmbuild` (or the CLI: `smithery mcp publish "https://mcp.warmbuild.dev/mcp" -n @warmbuild/warmbuild`).
3. Sign in with GitHub when the scan asks, so it can read the tool list. The account needs a
   Warmbuild account with at least one repository, or the tools return nothing useful.
4. Display name, description, homepage: the shared text above.

If the scan cannot complete, Smithery accepts a static server card at
`https://mcp.warmbuild.dev/.well-known/mcp/server-card.json`. That would be a change to `apps/mcp`;
only do it if the scan fails.

If Cloudflare ever blocks the scan (`403`), allow the user agent `SmitheryBot/1.0`.

## 3. mcp.so

Form at `https://mcp.so/submit`. Fields seen on 2026-11-15:

- **Type:** Remote Server
- **Repository URL (required):** `https://github.com/warmbuild/action` (the public repository; the
  server's source is private, so say in the description that the server is hosted)
- **Name:** Warmbuild
- The form offers a paid option (USD 39, published at once with a badge); the free path is reviewed.
  Paying is the owner's decision.

After it is listed, add the server URL, description, tools and client snippets above on the
listing page if the site asks for them.

## 4. Glama (glama.ai/mcp)

Glama has two lists: _servers_ (from GitHub repositories, claimed with a `glama.json` in the
repository root) and _connectors_ (remote servers, which appear to include the official registry's
entries).

- **Connector:** after the registry publish, look for `io.github.warmbuild/warmbuild` under
  `https://glama.ai/mcp/connectors`. If it is not there, use _Add Connector_ (signed in with GitHub)
  with the URL and shared text. Claim it from the listing (sign in as the author), then add a test
  profile under _Admin → Test Profile_ so Glama can sign in for health checks and tool discovery.
- **Server (optional):** only relevant if a public repository holds the server's code. For
  `warmbuild/action`, a `glama.json` in its root would claim it:

  ```json
  {
    "$schema": "https://glama.ai/mcp/schemas/server.json",
    "maintainers": ["<owner's GitHub username>"]
  }
  ```

  That repository is the GitHub Action, not the MCP server, so a connector listing is the better fit.

## After listing

- Check each listing's install snippet against `/docs/agents/#mcp`; directories sometimes generate their own.
- Keep the one-line description identical everywhere when it changes.
