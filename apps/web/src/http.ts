import { WebApi } from "@warmbuild/api";
import { Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AccountLive } from "./account/account.ts";
import { AdminLive } from "./admin/admin.ts";
import { UserAuthLive } from "./api-access.ts";
import { CliLive } from "./cli/cli.ts";

export const ApiLive = HttpApiBuilder.layer(WebApi).pipe(
  Layer.provide([AccountLive, AdminLive, CliLive]),
  Layer.provide(UserAuthLive),
);
