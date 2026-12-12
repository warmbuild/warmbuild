import { WebApi } from "@warmbuild/api";
import { Layer } from "effect";
import { HttpApiBuilder } from "effect/http-api";
import { AccountLive } from "./account-api.ts";
import { AdminLive } from "./admin-api.ts";
import { UserAuthLive } from "./api-access.ts";
import { CliLive } from "./cli-api.ts";

export const ApiLive = HttpApiBuilder.layer(WebApi).pipe(
  Layer.provide([AccountLive, AdminLive, CliLive]),
  Layer.provide(UserAuthLive),
);
