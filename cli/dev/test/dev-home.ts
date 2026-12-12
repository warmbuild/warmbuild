import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NodeServices } from "@effect/platform-node";
import { ConfigProvider, Console, Layer } from "effect";
import { FetchHttpClient } from "effect/http";
import { devPaths } from "../src/dev.ts";

const temp = () => realpathSync(mkdtempSync(join(tmpdir(), "wb-agent-")));

export const devHome = () => {
  const home = temp();
  const environment = {
    WARMBUILD_HOME: home,
    WARMBUILD_CREDENTIALS: join(home, "no-credentials.json"),
    HOME: home,
  };
  const layer = Layer.mergeAll(
    NodeServices.layer,
    FetchHttpClient.layer,
    ConfigProvider.layer(ConfigProvider.fromEnvRecord(environment)),
  );
  return { paths: devPaths(home), layer };
};

export const capture = () => {
  const out: Array<string> = [];
  const err: Array<string> = [];
  const console: Console.Console = {
    ...globalThis.console,
    log: (...args: Array<unknown>) => void out.push(args.join(" ")),
    error: (...args: Array<unknown>) => void err.push(args.join(" ")),
  };
  return { out, err, console };
};
