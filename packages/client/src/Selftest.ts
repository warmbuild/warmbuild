import * as grpc from "@grpc/grpc-js";
import { loadServices } from "./GrpcServer.ts";

// Answers once the server on `socket` serves a CAS lookup.
export const selftest = (socket: string, timeoutMs = 3000): Promise<boolean> =>
  new Promise((resolve) => {
    const { cas } = loadServices();
    const client = new cas.CASDBService(`unix://${socket}`, grpc.credentials.createInsecure());
    client.Get({ casId: { id: Buffer.alloc(32) } }, { deadline: Date.now() + timeoutMs }, (err: unknown, res: { outcome: number }) => {
      client.close();
      resolve(!err && res?.outcome === 1);
    });
  });
