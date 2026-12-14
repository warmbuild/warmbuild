import { Effect, Layer } from "effect";
import { McpProtocol, McpServer } from "effect/ai";
import { HttpServer } from "effect/http";
import { WarmbuildTools } from "./tools/definitions.ts";
import { ToolsLive } from "./tools/live.ts";
import { CurrentUser, type McpUser } from "./user.ts";

const VERSION = "1.0.0";
export const MCP_PATH = "/mcp";

const INSTRUCTIONS =
  "Warmbuild reads the CI reports its GitHub Action uploads for Xcode builds: where each job's " +
  "minutes went, compilation cache hits and misses, slow, flaky and failing tests, and test " +
  "selection on pull requests. Start with list_repositories; every other tool takes owner/name. " +
  "ci_checkup works on any public repository, with or without Warmbuild: where its macOS " +
  "minutes on GitHub Actions go. Results are names, durations and counts, never source or " +
  "logs. All tools read; none changes anything.";

// 2026-07-28 is sessionless. The 2025 revisions keep a session, which lives in one server's memory;
// see session.ts for how it survives Workers' many isolates.
const protocols = [
  McpProtocol.v2026_07_28,
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
] as const;

const signedInAs = (user: McpUser) =>
  McpServer.middleware<{ provides: CurrentUser }>()((effect) =>
    Effect.provideService(effect, CurrentUser, user),
  );

interface McpServerOptions {
  readonly user: McpUser;
  readonly websiteUrl: string | undefined;
}

// Built for one request and one user: the server holds the 2025 sessions in memory.
export const mcpServerLayer = (options: McpServerOptions) => {
  const registrations = McpServer.toolkit(WarmbuildTools).pipe(
    Layer.provide(signedInAs(options.user).layer),
    Layer.provide(ToolsLive),
  );
  return McpServer.layerHttp({
    name: "warmbuild",
    version: VERSION,
    instructions: INSTRUCTIONS,
    websiteUrl: options.websiteUrl,
    path: MCP_PATH,
    protocols,
    allowSubscriptions: false,
    registrations,
  }).pipe(Layer.provide(HttpServer.layerServices));
};
