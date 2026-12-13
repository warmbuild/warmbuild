import { Context, Layer, Option } from "effect";
import type { TeamRequestMailer } from "./team-requests/email.ts";

// Must match the bindings `alchemy.run.ts` gives the Web Worker; its plain values are config.
export interface WebBindings {
  readonly DB: D1Database;
  readonly ASSETS?: Fetcher | undefined;
  readonly EVENTS?: AnalyticsEngineDataset | undefined;
  readonly TEAM_REQUEST_EMAIL?: TeamRequestMailer | undefined;
}

declare global {
  namespace Cloudflare {
    interface Env extends WebBindings {}
  }
}

export class DatabaseBinding extends Context.Service<DatabaseBinding, D1Database>()(
  "warmbuild/web/DatabaseBinding",
) {}

export class AssetsBinding extends Context.Service<AssetsBinding, Option.Option<Fetcher>>()(
  "warmbuild/web/AssetsBinding",
) {}

export class EventsBinding extends Context.Service<
  EventsBinding,
  Option.Option<AnalyticsEngineDataset>
>()("warmbuild/web/EventsBinding") {}

export class TeamRequestEmailBinding extends Context.Service<
  TeamRequestEmailBinding,
  Option.Option<TeamRequestMailer>
>()("warmbuild/web/TeamRequestEmailBinding") {}

export const bindingsLayer = (bindings: WebBindings) =>
  Layer.mergeAll(
    Layer.succeed(DatabaseBinding, bindings.DB),
    Layer.succeed(AssetsBinding, Option.fromNullishOr(bindings.ASSETS)),
    Layer.succeed(EventsBinding, Option.fromNullishOr(bindings.EVENTS)),
    Layer.succeed(TeamRequestEmailBinding, Option.fromNullishOr(bindings.TEAM_REQUEST_EMAIL)),
  );
