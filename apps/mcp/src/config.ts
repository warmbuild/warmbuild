import { Config, Context, Layer, type Redacted } from "effect";

export interface McpConfigShape {
  readonly sessionSecret: Redacted.Redacted;
  readonly publicUrl: string;
  readonly webUrl: string;
}

// A stage without a hostname gets empty URLs from alchemy.run.ts; they stay empty here.
const fromEnvironment = Config.all({
  sessionSecret: Config.Redacted("SESSION_SECRET"),
  publicUrl: Config.String("PUBLIC_URL").pipe(Config.withDefault("")),
  webUrl: Config.String("WEB_URL").pipe(Config.withDefault("")),
});

export class McpConfig extends Context.Service<McpConfig, McpConfigShape>()(
  "warmbuild/mcp/McpConfig",
) {
  static readonly layer = Layer.effect(McpConfig, fromEnvironment);
}
