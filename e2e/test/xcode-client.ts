import { join } from "node:path";
import * as grpc from "@grpc/grpc-js";
import * as loader from "@grpc/proto-loader";
import { root } from "./cache-worker.ts";

const protos = join(root, "packages/cli/cas/src/protos");

const options = {
  keepCase: false,
  longs: String,
  enums: Number,
  defaults: true,
  oneofs: true,
} as const;
const casPkg = (
  grpc.loadPackageDefinition(
    loader.loadSync(join(protos, "compilation_caching_cas.proto"), options),
  ) as any
).compilation_cache_service.cas.v1;
const kvPkg = (
  grpc.loadPackageDefinition(
    loader.loadSync(join(protos, "compilation_caching_kv.proto"), options),
  ) as any
).compilation_cache_service.keyvalue.v1;

export const xcode = (socket: string) => {
  const cas = new casPkg.CASDBService(`unix://${socket}`, grpc.credentials.createInsecure());
  const kv = new kvPkg.KeyValueDB(`unix://${socket}`, grpc.credentials.createInsecure());
  const call = (client: any, method: string, request: unknown) =>
    new Promise<any>((resolve, reject) =>
      client[method](request, (e: unknown, r: unknown) => (e ? reject(e) : resolve(r))),
    );
  return {
    save: (data: Buffer) => call(cas, "Save", { data: { blob: { data } } }),
    put: (data: Buffer, refs: Array<Buffer>) =>
      call(cas, "Put", { data: { blob: { data }, references: refs.map((id) => ({ id })) } }),
    get: (id: Buffer, writeToDisk = false) => call(cas, "Get", { casId: { id }, writeToDisk }),
    load: (id: Buffer, writeToDisk = false) => call(cas, "Load", { casId: { id }, writeToDisk }),
    getValue: (key: string) => call(kv, "GetValue", { key: Buffer.from(key) }),
    putValue: (key: string, entries: Record<string, Buffer>) =>
      call(kv, "PutValue", { key: Buffer.from(key), value: { entries } }),
    close: () => {
      cas.close();
      kv.close();
    },
  };
};
