// The binary batch format of POST /v1/batch, and the byte layouts of what the store holds.
//
// Every key on the wire is 32 bytes: an object id (sha256 of its encoding) or the sha256 of an
// action-cache key. Integers are little-endian.

export const KEY_BYTES = 32;

export const Op = {
  GetObject: 1,
  PutObject: 2,
  GetKv: 3,
  PutKv: 4,
  GetBundle: 5,
  PutBundle: 6,
  // An object as its writer packed it (`Packing`), under its id. The API cannot check these
  // against the id; the reader does, after unpacking.
  GetPacked: 7,
  PutPacked: 8,
  // A list a repository's builds keep for each other (what to preload). The API stores it under
  // the session's repository and the key, so a session reaches only its own repository's lists;
  // a session without a repository gets Denied.
  GetList: 9,
  PutList: 10,
} as const;
export type Op = (typeof Op)[keyof typeof Op];

export const Status = {
  Ok: 0,
  NotFound: 1,
  // The response was full; ask again in another batch.
  Deferred: 2,
  // A write without write permission.
  Denied: 3,
  Error: 4,
  // The bytes do not hash to the id they were put under.
  Invalid: 5,
} as const;
export type Status = (typeof Status)[keyof typeof Status];

export interface BatchOp {
  readonly op: Op;
  readonly key: Uint8Array;
  readonly body: Uint8Array;
}

export interface BatchResult {
  readonly status: Status;
  readonly body: Uint8Array;
}

const REQUEST_MAGIC = 0x31424257; // "WBB1"
const RESPONSE_MAGIC = 0x31524257; // "WBR1"
const EMPTY = new Uint8Array(0);

export class ProtocolError extends Error {}

class Writer {
  private readonly parts: Array<Uint8Array> = [];
  private size = 0;
  u8(v: number) {
    this.push(Uint8Array.of(v));
  }
  u16(v: number) {
    const b = new Uint8Array(2);
    new DataView(b.buffer).setUint16(0, v, true);
    this.push(b);
  }
  u32(v: number) {
    const b = new Uint8Array(4);
    new DataView(b.buffer).setUint32(0, v, true);
    this.push(b);
  }
  push(b: Uint8Array) {
    this.parts.push(b);
    this.size += b.length;
  }
  finish(): Uint8Array {
    const out = new Uint8Array(this.size);
    let at = 0;
    for (const p of this.parts) {
      out.set(p, at);
      at += p.length;
    }
    return out;
  }
}

class Reader {
  private at = 0;
  private readonly view: DataView;
  constructor(private readonly bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  private need(n: number) {
    if (this.at + n > this.bytes.length) throw new ProtocolError("truncated");
  }
  u8() {
    this.need(1);
    return this.view.getUint8(this.at++);
  }
  u16() {
    this.need(2);
    const v = this.view.getUint16(this.at, true);
    this.at += 2;
    return v;
  }
  u32() {
    this.need(4);
    const v = this.view.getUint32(this.at, true);
    this.at += 4;
    return v;
  }
  take(n: number) {
    this.need(n);
    const v = this.bytes.subarray(this.at, this.at + n);
    this.at += n;
    return v;
  }
  rest() {
    return this.take(this.bytes.length - this.at);
  }
  get done() {
    return this.at === this.bytes.length;
  }
}

export const encodeBatch = (ops: ReadonlyArray<BatchOp>): Uint8Array => {
  const w = new Writer();
  w.u32(REQUEST_MAGIC);
  w.u32(ops.length);
  for (const { op, key, body } of ops) {
    if (key.length !== KEY_BYTES) throw new ProtocolError("key must be 32 bytes");
    w.u8(op);
    w.push(key);
    w.u32(body.length);
    w.push(body);
  }
  return w.finish();
};

export const decodeBatch = (bytes: Uint8Array): Array<BatchOp> => {
  const r = new Reader(bytes);
  if (r.u32() !== REQUEST_MAGIC) throw new ProtocolError("not a batch");
  const ops: Array<BatchOp> = [];
  for (let n = r.u32(); n > 0; n--) {
    const op = r.u8();
    if (op < Op.GetObject || op > Op.PutList) throw new ProtocolError(`unknown op ${op}`);
    const key = r.take(KEY_BYTES);
    const body = r.take(r.u32());
    ops.push({ op: op as Op, key, body });
  }
  if (!r.done) throw new ProtocolError("trailing bytes");
  return ops;
};

export const encodeResults = (results: ReadonlyArray<BatchResult>): Uint8Array => {
  const w = new Writer();
  w.u32(RESPONSE_MAGIC);
  w.u32(results.length);
  for (const { status, body } of results) {
    w.u8(status);
    w.u32(body.length);
    w.push(body);
  }
  return w.finish();
};

export const decodeResults = (bytes: Uint8Array): Array<BatchResult> => {
  const r = new Reader(bytes);
  if (r.u32() !== RESPONSE_MAGIC) throw new ProtocolError("not a batch response");
  const results: Array<BatchResult> = [];
  for (let n = r.u32(); n > 0; n--) {
    const status = r.u8() as Status;
    results.push({ status, body: r.take(r.u32()) });
  }
  if (!r.done) throw new ProtocolError("trailing bytes");
  return results;
};

// How a packed object's bytes are stored: its first byte.
export const Packing = {
  Plain: 0,
  Zstd: 1,
} as const;
export type Packing = (typeof Packing)[keyof typeof Packing];

// After the byte that says Zstd: the object's length (four bytes, little-endian), then a zstd
// frame, which starts with these four bytes.
export const PACKED_LENGTH_BYTES = 4;
const ZSTD_MAGIC = [0x28, 0xb5, 0x2f, 0xfd];

const startsWithZstdFrame = (bytes: Uint8Array, at: number) =>
  ZSTD_MAGIC.every((byte, index) => bytes[at + index] === byte);

// Whether bytes have the shape of a packed object. What they unpack to is the reader's to check.
export const isPacked = (bytes: Uint8Array): boolean => {
  if (bytes[0] === Packing.Plain) return true;
  return bytes[0] === Packing.Zstd && startsWithZstdFrame(bytes, 1 + PACKED_LENGTH_BYTES);
};

export const result = (status: Status, body: Uint8Array = EMPTY): BatchResult => ({ status, body });

// A CAS object: reference count, each reference as length + id, then the payload. Its id is the
// sha256 of exactly these bytes, so anyone holding them can check them.
export interface CasObject {
  readonly refs: ReadonlyArray<Uint8Array>;
  readonly blob: Uint8Array;
}

export const encodeObject = ({ refs, blob }: CasObject): Uint8Array => {
  const w = new Writer();
  w.u32(refs.length);
  for (const ref of refs) {
    w.u16(ref.length);
    w.push(ref);
  }
  w.push(blob);
  return w.finish();
};

export const decodeObject = (bytes: Uint8Array): CasObject => {
  const r = new Reader(bytes);
  const refs: Array<Uint8Array> = [];
  for (let n = r.u32(); n > 0; n--) refs.push(r.take(r.u16()));
  return { refs, blob: r.rest() };
};

// An action-cache value: Xcode's map of names to bytes, in key order.
export type KvValue = ReadonlyMap<string, Uint8Array>;

const utf8 = new TextEncoder();
const fromUtf8 = new TextDecoder();

export const encodeKv = (value: KvValue): Uint8Array => {
  const w = new Writer();
  const keys = [...value.keys()].sort();
  w.u32(keys.length);
  for (const k of keys) {
    const name = utf8.encode(k);
    w.u16(name.length);
    w.push(name);
    const v = value.get(k)!;
    w.u32(v.length);
    w.push(v);
  }
  return w.finish();
};

export const decodeKv = (bytes: Uint8Array): Map<string, Uint8Array> => {
  const r = new Reader(bytes);
  const out = new Map<string, Uint8Array>();
  for (let n = r.u32(); n > 0; n--) {
    const name = fromUtf8.decode(r.take(r.u16()));
    out.set(name, r.take(r.u32()));
  }
  if (!r.done) throw new ProtocolError("trailing bytes");
  return out;
};

// What a reader of one action-cache entry needs, in one object: the encoded KV value and the
// objects it references (each an id and its encoding).
export interface Bundle {
  readonly kv: Uint8Array;
  readonly objects: ReadonlyArray<{ readonly id: Uint8Array; readonly bytes: Uint8Array }>;
}

export const encodeBundle = ({ kv, objects }: Bundle): Uint8Array => {
  const w = new Writer();
  w.u32(kv.length);
  w.push(kv);
  w.u32(objects.length);
  for (const { id, bytes } of objects) {
    if (id.length !== KEY_BYTES) throw new ProtocolError("object id must be 32 bytes");
    w.push(id);
    w.u32(bytes.length);
    w.push(bytes);
  }
  return w.finish();
};

export const decodeBundle = (bytes: Uint8Array): Bundle => {
  const r = new Reader(bytes);
  const kv = r.take(r.u32());
  const objects: Array<{ id: Uint8Array; bytes: Uint8Array }> = [];
  for (let n = r.u32(); n > 0; n--) {
    const id = r.take(KEY_BYTES);
    objects.push({ id, bytes: r.take(r.u32()) });
  }
  if (!r.done) throw new ProtocolError("trailing bytes");
  return { kv, objects };
};

export const toHex = (bytes: Uint8Array): string => {
  let s = "";
  for (const b of bytes) s += b.toString(16).padStart(2, "0");
  return s;
};

export const fromHex = (hex: string): Uint8Array => {
  if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/.test(hex)) throw new ProtocolError("bad hex");
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
};

export const equalBytes = (a: Uint8Array, b: Uint8Array): boolean => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
};
