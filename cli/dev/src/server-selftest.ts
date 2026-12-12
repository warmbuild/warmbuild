import { Effect } from "effect";
import { selftest } from "@warmbuild/cas/selftest";

export const SELFTEST_MS = 10_000;

export const selftestFor = (timeoutMs: number) => (socket: string) =>
  Effect.scoped(selftest(socket, timeoutMs));
