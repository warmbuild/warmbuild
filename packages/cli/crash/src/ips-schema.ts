import { Schema } from "effect";

const optionalString = Schema.optional(Schema.String);
const optionalNumber = Schema.optional(Schema.Number);

export const IpsFrame = Schema.Struct({
  imageOffset: optionalNumber,
  imageIndex: optionalNumber,
  symbol: optionalString,
  symbolLocation: optionalNumber,
  sourceFile: optionalString,
  sourceLine: optionalNumber,
  inline: Schema.optional(Schema.Boolean),
});
export type IpsFrame = typeof IpsFrame.Type;

export const IpsThread = Schema.Struct({
  id: optionalNumber,
  name: optionalString,
  queue: optionalString,
  triggered: Schema.optional(Schema.Boolean),
  frames: Schema.optional(Schema.Array(IpsFrame)),
});
export type IpsThread = typeof IpsThread.Type;

export const IpsImage = Schema.Struct({
  base: optionalNumber,
  size: optionalNumber,
  uuid: optionalString,
  name: optionalString,
  path: optionalString,
  arch: optionalString,
  CFBundleShortVersionString: optionalString,
  CFBundleVersion: optionalString,
});
export type IpsImage = typeof IpsImage.Type;

export const IpsHeader = Schema.Struct({
  bug_type: Schema.optional(Schema.Union([Schema.String, Schema.Number])),
  incident_id: optionalString,
  app_name: optionalString,
  name: optionalString,
  bundleID: optionalString,
  os_version: optionalString,
  timestamp: optionalString,
});
export type IpsHeader = typeof IpsHeader.Type;

export const IpsBody = Schema.Struct({
  procName: optionalString,
  procPath: optionalString,
  captureTime: optionalString,
  modelCode: optionalString,
  cpuType: optionalString,
  osVersion: Schema.optional(Schema.Struct({ train: optionalString, build: optionalString })),
  bundleInfo: Schema.optional(
    Schema.Struct({
      CFBundleIdentifier: optionalString,
      CFBundleShortVersionString: optionalString,
      CFBundleVersion: optionalString,
    }),
  ),
  exception: Schema.optional(
    Schema.Struct({
      type: optionalString,
      signal: optionalString,
      codes: optionalString,
      subtype: optionalString,
      message: optionalString,
    }),
  ),
  termination: Schema.optional(
    Schema.Struct({
      namespace: optionalString,
      code: optionalNumber,
      indicator: optionalString,
      reasons: Schema.optional(Schema.Array(Schema.String)),
      byProc: optionalString,
    }),
  ),
  asi: Schema.optional(Schema.Record(Schema.String, Schema.Array(Schema.String))),
  faultingThread: optionalNumber,
  threads: Schema.Array(IpsThread),
  lastExceptionBacktrace: Schema.optional(Schema.Array(IpsFrame)),
  usedImages: Schema.optional(Schema.Array(IpsImage)),
});
export type IpsBody = typeof IpsBody.Type;

export interface Ips {
  readonly header: IpsHeader;
  readonly body: IpsBody;
}
