import { createHash } from "node:crypto";
import { Result } from "effect";
import { Protocol } from "@warmbuild/api";

const ENTRY_GENERATION = "warmbuild entries 2\n";
const ID_FIELD_TAG = 0x12;
const ID_FIELD_BYTES = 2 + Protocol.KEY_BYTES;
const MAX_IDS_PER_VALUE = 256;

export const sha256 = (bytes: Uint8Array | string): Uint8Array =>
  new Uint8Array(createHash("sha256").update(bytes).digest());

export const entryKey = (key: Uint8Array): Uint8Array =>
  new Uint8Array(createHash("sha256").update(ENTRY_GENERATION).update(key).digest());

// The codec throws on malformed bytes; here a damaged object or entry reads as missing.
export const decodeObject = (bytes: Uint8Array) =>
  Result.getOrUndefined(Result.try(() => Protocol.decodeObject(bytes)));

export const decodeEntry = (kv: Uint8Array) =>
  Result.getOrUndefined(Result.try(() => Protocol.decodeKv(kv)));

export const isHealthCheck = (id: Uint8Array) => id.every((byte) => byte === 0);

export const isObjectId = (bytes: Uint8Array) => bytes.length === Protocol.KEY_BYTES;

// Xcode's value schema is not public: every place that reads as a 32-byte field 2 is a candidate,
// and callers drop the ones that name no stored object.
export const namedObjectIds = (value: Uint8Array): ReadonlyArray<Uint8Array> => {
  if (isObjectId(value)) return [value];
  const ids: Array<Uint8Array> = [];
  for (let at = 0; at + ID_FIELD_BYTES <= value.length; at++) {
    if (ids.length === MAX_IDS_PER_VALUE) break;
    if (value[at] === ID_FIELD_TAG && value[at + 1] === Protocol.KEY_BYTES) {
      ids.push(value.subarray(at + 2, at + ID_FIELD_BYTES));
    }
  }
  return ids;
};

export const idsNamedBy = (value: Protocol.KvValue) => [...value.values()].flatMap(namedObjectIds);
