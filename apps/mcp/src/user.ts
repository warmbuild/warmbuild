import { Context, Schema } from "effect";

export const McpUser = Schema.Struct({
  userId: Schema.String,
  login: Schema.String,
  isAdmin: Schema.Boolean,
});
export type McpUser = typeof McpUser.Type;

export class CurrentUser extends Context.Service<CurrentUser, McpUser>()(
  "warmbuild/mcp/CurrentUser",
) {}
