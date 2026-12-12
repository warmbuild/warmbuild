# The MCP server

`apps/mcp` is a remote MCP server for agents without a shell (Claude on the web and desktop, cloud
agents). Agents with a shell keep the CLI and the skill. It runs as the `warmbuild-mcp-<stage>`
Worker at `https://mcp.warmbuild.dev/mcp` (prod) and `https://mcp-dev.warmbuild.dev/mcp` (dev),
Streamable HTTP.

## Tools

All read; none writes. All but `ci_checkup` mirror the CLI's read routes (`/v1/repositories`, `/v1/insights`,
`/v1/ci-reports/:id`, `/v1/tests`) and read the same D1 rows, condensed for an agent's context
(`src/views.ts`: seconds, short capped lists, no logs).

| Tool                | Returns                                                                                                                                 |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `list_repositories` | repositories with reports in the user's accounts                                                                                        |
| `latest_ci_report`  | the newest job, or for a branch, PR or job id: time split, cache, targets, slow tasks, tests, top findings                              |
| `why_cache_miss`    | a target's hits and misses over recent jobs and what changed since the last job without misses (default: the newest job's worst target) |
| `tests`             | slow, flaky or failing tests                                                                                                            |
| `pr_test_selection` | what a PR's selection ran, why, and default-branch failures it skipped                                                                  |
| `build_insights`    | median job, findings, test selection and test-cache savings                                                                             |
| `ci_checkup`        | any public repository's macOS minutes on GitHub Actions, read from GitHub, and the patches that add Warmbuild                           |

## Sign-in

OAuth 2.1 by `@cloudflare/workers-oauth-provider`: discovery, dynamic client registration, Client ID
Metadata Documents, PKCE (access tokens 1 h, refresh 30 days). The provider expects a KV namespace;
it gets the `mcp_oauth` table in D1 behind the same interface (`src/oauth-store.ts`), so the stack
needs no KV and the deploy token no KV permission. Users are the dashboard's, signed in with GitHub there, so the GitHub App needs
no extra callback URL:

1. `GET /authorize`: a consent page (client name, where the tokens go). The provider binds it to the
   browser with a `__Host-` cookie.
2. `POST /authorize` (Allow): the provider stores the approved request and gives a `state`, bound to
   the browser; the browser goes to the dashboard's `/auth/mcp?state=…`.
3. The dashboard (`apps/web/src/mcp-sign-in.ts`) signs the user in with GitHub if needed and sends
   them to `MCP_URL/callback` with a two-minute grant for that state, signed with the shared
   `SESSION_SECRET` under the purpose `mcp-grant:` (`packages/backend/src/mcp-grant.ts`).
4. `GET /callback`: the provider checks the state's cookie; the Worker checks the grant and issues the
   code. A leaked grant is useless in another browser.

A token carries the user (id, login, site admin); access is read from D1 on every call, as the
CLI's read routes decide it: members read their accounts (members and admins alike), the site admin
every account, and a developer with team access (a GitHub collaborator or an invite, live and not
revoked, on an approved account) only those repositories (`src/access.ts`).

## Transport

Effect's `McpServer.layerHttp` speaks 2026-07-28 (sessionless) and 2025-11-25, 2025-06-18 and
2025-03-26 (sessions). Each request builds its own server (`src/server.ts`), so no fiber or I/O
crosses requests, which Workers forbid. A 2025 session lives in one server's memory, so the session
id handed to the client is a signed copy of its `initialize` parameters, bound to the user; a
request carrying it replays `initialize` on its own server first. GET (no server-sent stream) and
DELETE need nothing kept.

## Tests

`vp run --filter @warmbuild/mcp test`: the views against fixtures, every tool through a 2025 session,
and the whole OAuth flow followed by initialize, tools/list and a call, with raw JSON-RPC and with
Effect's MCP client on 2026-07-28.
