import { Protocol } from "@warmbuild/api";
import { Duration, Request } from "effect";

const { Op, Status } = Protocol;

const BASE_TIMEOUT_MS = 20_000;
const PER_MB_TIMEOUT_MS = 1_000;
const MB = 1024 * 1024;
const OP_OVERHEAD_BYTES = 64;

export const timeoutFor = (bytes: number) =>
  Duration.millis(BASE_TIMEOUT_MS + Math.ceil(bytes / MB) * PER_MB_TIMEOUT_MS);

export class RemoteOp extends Request.Class<
  { readonly op: Protocol.BatchOp; readonly bulk: boolean },
  Protocol.BatchResult
> {}
export type Entry = Request.Entry<RemoteOp>;

const sizeOf = (entry: Entry) => entry.request.op.body.length + OP_OVERHEAD_BYTES;

const UPLOADS: ReadonlySet<Protocol.Op> = new Set([Op.PutPacked, Op.PutKv, Op.PutList]);
export const isUpload = (entry: Entry) => UPLOADS.has(entry.request.op.op);

// A Worker waits for at most six stores at once (Cloudflare's limit on connections waiting for
// their headers): a request with more reads serves them in turns.
export const READS_PER_REQUEST = 6;

export const chunk = (entries: ReadonlyArray<Entry>, maxBatchBytes: number, maxOps: number) => {
  const chunks: Array<Array<Entry>> = [];
  let current: Array<Entry> = [];
  let bytes = 0;
  for (const entry of entries) {
    const size = sizeOf(entry);
    const full = current.length >= maxOps || bytes + size > maxBatchBytes;
    if (current.length > 0 && full) {
      chunks.push(current);
      current = [];
      bytes = 0;
    }
    current.push(entry);
    bytes += size;
  }
  if (current.length > 0) chunks.push(current);
  return chunks;
};

export const errorResults = (ops: ReadonlyArray<Protocol.BatchOp>) =>
  ops.map(() => Protocol.result(Status.Error));
