import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Both reports come from billet's run 43266519149, trimmed to the crashing thread and one more.
const fixtures = join(import.meta.dirname, "fixtures");
export const APP = join(fixtures, "crash-app-sigabrt.ips");
export const RUNNER = join(fixtures, "crash-runner-sigtrap.ips");
export const DEBUG_DYLIB_UUID = "eda577c4-0f07-3707-baf7-08b71deeff7d";
const TEST = "RearrangeRoomTests/testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack()";
const OWN_FRAME_OFFSET = 6450380;

export const testNodes = [
  {
    nodeType: "UI test bundle",
    name: "OurioUITests",
    children: [
      {
        nodeType: "Test Suite",
        name: "RearrangeRoomTests",
        children: [
          {
            nodeType: "Test Case",
            nodeIdentifier: TEST,
            name: "testAFineTurnTurnsFortyFiveDegreesAndCanBeTakenBack()",
            result: "Failed",
            children: [
              {
                nodeType: "Failure Message",
                name: "RearrangeRoomTests.swift:92: Failed to get matching snapshot: Lost connection to the application (pid 44299).",
              },
              { nodeType: "Failure Message", name: "com.ourio.app crashed" },
            ],
          },
          {
            nodeType: "Test Case",
            nodeIdentifier: "RearrangeRoomTests/testOpens()",
            name: "testOpens()",
            result: "Passed",
          },
        ],
      },
    ],
  },
];

export const machO = (uuid: string) => {
  const b = Buffer.alloc(32 + 24);
  b.writeUInt32LE(0xfeedfacf, 0);
  b.writeUInt32LE(0x0100000c, 4);
  b.writeUInt32LE(1, 16);
  b.writeUInt32LE(24, 20);
  b.writeUInt32LE(0x1b, 32);
  b.writeUInt32LE(24, 36);
  Buffer.from(uuid.replace(/-/g, ""), "hex").copy(b, 40);
  return b;
};

const exportAttachments = (args: ReadonlyArray<string>) => {
  const out = args[args.indexOf("--output-path") + 1]!;
  copyFileSync(APP, join(out, "a1.ips"));
  copyFileSync(RUNNER, join(out, "a2.ips"));
  writeFileSync(join(out, "a3.mp4"), "");
  writeFileSync(
    join(out, "manifest.json"),
    JSON.stringify([
      {
        testIdentifier: TEST,
        attachments: [
          {
            exportedFileName: "a3.mp4",
            suggestedHumanReadableName: "kXCTAttachmentScreenRecording_0.mp4",
          },
          {
            exportedFileName: "a1.ips",
            suggestedHumanReadableName: "Billet-2026-11-12-175102.ips",
          },
          {
            exportedFileName: "a2.ips",
            suggestedHumanReadableName: "OurioUITests-Runner-2026-11-12-175123.ips",
          },
        ],
      },
    ]),
  );
  return "";
};

const symbolicate = (args: ReadonlyArray<string>) => {
  const base = Number(args[args.indexOf("-l") + 1]);
  return args
    .slice(args.indexOf("-l") + 2)
    .map((a) =>
      Number(a) - base === OWN_FRAME_OFFSET
        ? "static OurioApp.$main() (in Billet.debug.dylib) (OurioApp.swift:14)"
        : "__debug_main_executable_dylib_entry_point (in Billet.debug.dylib) (OurioApp.swift:13)",
    )
    .join("\n");
};

export const setup = () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-crash-"));
  const products = join(dir, "dd/Build/Products");
  mkdirSync(join(products, "Debug-iphonesimulator/Billet.app"), { recursive: true });
  writeFileSync(
    join(products, "Debug-iphonesimulator/Billet.app/Billet.debug.dylib"),
    machO(DEBUG_DYLIB_UUID),
  );
  const calls: Array<ReadonlyArray<string>> = [];
  const xcrun = (args: ReadonlyArray<string>) => {
    calls.push(args);
    if (args[0] === "xcresulttool" && args[1] === "export") {
      return exportAttachments(args);
    }
    if (args[0] === "atos") {
      return symbolicate(args);
    }
    return undefined;
  };
  return { dir, products, calls, xcrun, empty: join(dir, "DiagnosticReports") };
};

export const passingTestNodes = () =>
  JSON.parse(
    JSON.stringify(testNodes)
      .replace('"Failed"', '"Passed"')
      .replace("com.ourio.app crashed", "ok"),
  );
