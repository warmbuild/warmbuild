import { HttpApiEndpoint, HttpApiGroup } from "effect/http-api";
import { ChooseTenant, Forbidden, SignedOut } from "./web-api-errors.ts";
import { CliConfig, CliLogin, CliToken } from "./web-api-team.ts";

export class CliGroup extends HttpApiGroup.make("cli").add(
  HttpApiEndpoint.get("config", "/api/cli/config", { success: CliConfig }),
  HttpApiEndpoint.post("login", "/api/cli/login", {
    payload: CliLogin,
    success: CliToken,
    error: [SignedOut, Forbidden, ChooseTenant],
  }),
) {}
