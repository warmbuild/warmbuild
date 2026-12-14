import { Array as Arr, Effect, Option, Order, Schema } from "effect";
import type { Destination } from "./test-key.ts";
import { toolOutput } from "./tool-output.ts";

export const parseDestination = (destination: string): Record<string, string> => {
  const pairs = destination
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const separator = part.indexOf("=");
      return [part.slice(0, separator).trim(), part.slice(separator + 1).trim()] as const;
    });
  return Object.fromEntries(pairs);
};

const SimDevice = Schema.Struct({
  udid: Schema.String,
  name: Schema.String,
  deviceTypeIdentifier: Schema.optional(Schema.String),
});
const SimDevices = Schema.Struct({
  devices: Schema.optional(Schema.Record(Schema.String, Schema.Array(SimDevice))),
});
const SimRuntime = Schema.Struct({
  identifier: Schema.String,
  buildversion: Schema.optional(Schema.String),
  version: Schema.optional(Schema.String),
  name: Schema.optional(Schema.String),
  platform: Schema.optional(Schema.String),
});
const SimRuntimes = Schema.Struct({ runtimes: Schema.optional(Schema.Array(SimRuntime)) });

type SimRuntime = typeof SimRuntime.Type;

interface PlacedDevice {
  readonly runtime: string;
  readonly device: typeof SimDevice.Type;
}

const simctlList = <S extends Schema.Top & { readonly DecodingServices: never }>(
  what: string,
  schema: S,
) =>
  Effect.gen(function* () {
    const json = yield* toolOutput("xcrun", ["simctl", "list", "-j", what]);
    if (!json) return undefined;
    const decode = Schema.decodeUnknownOption(Schema.fromJsonString(schema));
    return Option.getOrUndefined(decode(json));
  });

const trimmedOrUnknown = Effect.fnUntraced(function* (
  command: string,
  args: ReadonlyArray<string>,
) {
  const output = yield* toolOutput(command, args);
  return output?.trim() ?? "?";
});

const macDestination = Effect.fnUntraced(function* (fields: Record<string, string>) {
  const build = yield* trimmedOrUnknown("sw_vers", ["-buildVersion"]);
  const arch = fields.arch ?? (yield* trimmedOrUnknown("uname", ["-m"]));
  const destination: Destination = {
    description: `macOS ${build} ${arch}`,
    key: `macos:${build}:${arch}`,
  };
  return destination;
});

const isMac = (fields: Record<string, string>) =>
  /macos/i.test(fields.platform ?? "") && !/catalyst/i.test(fields.variant ?? "");

export const matchDevice = (
  fields: Record<string, string>,
  devices: ReadonlyArray<PlacedDevice>,
  runtimeOf: (id: string) => SimRuntime | undefined,
) => {
  if (fields.id) {
    const byId = devices.find((entry) => entry.device.udid === fields.id);
    if (byId) return byId;
  }
  if (!fields.name) return undefined;
  const os = fields.OS;
  const runsOs = (entry: PlacedDevice) =>
    !os || os === "latest" || runtimeOf(entry.runtime)?.version === os;
  const named = devices.filter((entry) => entry.device.name === fields.name && runsOs(entry));
  const versionOf = (entry: PlacedDevice) => runtimeOf(entry.runtime)?.version ?? "";
  const newestFirst = Order.make<PlacedDevice>((a, b) => {
    const order = versionOf(b).localeCompare(versionOf(a), undefined, { numeric: true });
    return Math.sign(order) as -1 | 0 | 1;
  });
  return Arr.sort(named, newestFirst)[0];
};

export const resolveDestination = Effect.fn("resolveDestination")(function* (destination: string) {
  const fields = parseDestination(destination);
  if (isMac(fields)) return yield* macDestination(fields);
  const deviceList = yield* simctlList("devices", SimDevices);
  const runtimeList = yield* simctlList("runtimes", SimRuntimes);
  const devices = deviceList?.devices ?? {};
  const runtimes = runtimeList?.runtimes ?? [];
  const placed = Object.entries(devices).flatMap(([runtime, list]) =>
    list.map((device) => ({ runtime, device })),
  );
  const runtimeOf = (id: string) => runtimes.find((runtime) => runtime.identifier === id);
  const match = matchDevice(fields, placed, runtimeOf);
  if (!match) {
    const asGiven: Destination = { description: destination, key: `as-given:${destination}` };
    return asGiven;
  }
  const runtime = runtimeOf(match.runtime);
  const build = runtime?.buildversion ?? match.runtime;
  const deviceType = match.device.deviceTypeIdentifier ?? match.device.name;
  const resolved: Destination = {
    description: `${runtime?.name ?? match.runtime} (${build}), ${match.device.name}`,
    key: `simulator:${match.runtime}:${build}:${deviceType}`,
  };
  return resolved;
});
