import { D1Client } from "@effect/sql-d1";
import type { Region } from "@warmbuild/backend/tenants";
import { Context, Layer, Option } from "effect";

export type WorkerBindings = Cloudflare.Env;
export type RegionBuckets = Readonly<Record<Region, R2Bucket | undefined>>;

export class Database extends Context.Service<Database, D1Database>()("warmbuild/Database") {}

export class StoreBuckets extends Context.Service<StoreBuckets, RegionBuckets>()(
  "warmbuild/StoreBuckets",
) {}

export class UsageDataset extends Context.Service<
  UsageDataset,
  Option.Option<AnalyticsEngineDataset>
>()("warmbuild/UsageDataset") {}

export class EventsDataset extends Context.Service<
  EventsDataset,
  Option.Option<AnalyticsEngineDataset>
>()("warmbuild/EventsDataset") {}

const regionBuckets = (bindings: WorkerBindings): RegionBuckets => ({
  enam: bindings.STORE_ENAM,
  wnam: bindings.STORE_WNAM,
  weur: bindings.STORE_WEUR,
  eeur: bindings.STORE_EEUR,
  apac: bindings.STORE_APAC,
  oc: bindings.STORE_OC,
});

export const bindingsLayer = (bindings: WorkerBindings) =>
  Layer.mergeAll(
    Layer.succeed(Database, bindings.DB),
    D1Client.layer({ db: bindings.DB }).pipe(Layer.orDie),
    Layer.succeed(StoreBuckets, regionBuckets(bindings)),
    Layer.succeed(UsageDataset, Option.fromNullishOr(bindings.USAGE)),
    Layer.succeed(EventsDataset, Option.fromNullishOr(bindings.EVENTS)),
  );
