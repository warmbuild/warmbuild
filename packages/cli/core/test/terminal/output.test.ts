import { describe, expect, it } from "@effect/vitest";
import { Console, Effect } from "effect";
import { formatElapsed, spinnerFrame } from "../../src/terminal/spinner-frame.ts";
import { type TerminalFacts, terminalMode } from "../../src/terminal/mode.ts";
import {
  fieldLines,
  headerLine,
  noticesLines,
  Output,
  type OutputShape,
  plainStyle,
  richStyle,
  waiting,
  waitingWith,
} from "../../src/terminal/output.ts";

const TERMINAL: TerminalFacts = {
  isTTY: true,
  colorDepth: 8,
  noColor: undefined,
  ci: undefined,
  term: "xterm-256color",
  colorTerm: undefined,
};

const ESCAPE = String.fromCharCode(0x1b);
const STYLE_SEQUENCE = new RegExp(`${ESCAPE}\\[[0-9;]*m`, "g");
const withoutEscapes = (line: string) => line.replace(STYLE_SEQUENCE, "");

describe("when to style", () => {
  it("styles a terminal, with as many colours as it has", () => {
    expect(terminalMode(TERMINAL)).toEqual({ kind: "rich", colors: "256" });
    expect(terminalMode({ ...TERMINAL, colorDepth: 24 })).toEqual({
      kind: "rich",
      colors: "truecolor",
    });
    expect(terminalMode({ ...TERMINAL, colorTerm: "truecolor" })).toEqual({
      kind: "rich",
      colors: "truecolor",
    });
    expect(terminalMode({ ...TERMINAL, colorDepth: 4 })).toEqual({ kind: "rich", colors: "16" });
  });

  it("prints plain text to a pipe or file, with NO_COLOR, in CI and for TERM=dumb", () => {
    const plain = { kind: "plain" };
    expect(terminalMode({ ...TERMINAL, isTTY: false })).toEqual(plain);
    expect(terminalMode({ ...TERMINAL, noColor: "1" })).toEqual(plain);
    expect(terminalMode({ ...TERMINAL, ci: "true" })).toEqual(plain);
    expect(terminalMode({ ...TERMINAL, term: "dumb" })).toEqual(plain);
  });

  it("takes CI=false and CI=0 for no CI", () => {
    expect(terminalMode({ ...TERMINAL, ci: "false" }).kind).toBe("rich");
    expect(terminalMode({ ...TERMINAL, ci: "0" }).kind).toBe("rich");
  });
});

describe("plain text", () => {
  it("draws the header with the state", () => {
    const on = { state: "on", title: "Warmbuild is", rest: " (read-only)." } as const;
    const off = { state: "off", title: "Warmbuild is", rest: ": builds run without it." } as const;
    expect(headerLine(plainStyle, on)).toBe("● Warmbuild is on (read-only).");
    expect(headerLine(plainStyle, off)).toBe("○ Warmbuild is off: builds run without it.");
  });

  it("aligns fields in a column, one list entry per line", () => {
    const fields = [
      { label: "Account", value: "acme" },
      { label: "Projects", value: ["Billet (apps/ios)", "BilletContracts (packages/contracts)"] },
    ];
    expect(fieldLines(plainStyle, fields)).toEqual([
      "  Account   acme",
      "  Projects  Billet (apps/ios)",
      "            BilletContracts (packages/contracts)",
    ]);
  });

  it("marks notices and puts commands on lines of their own", () => {
    const lines = noticesLines(plainStyle, [
      { mark: "ok", text: "Signed in." },
      { mark: "warn", text: "In this shell:", command: 'export A="b"', note: "(or ~/.zshrc)" },
      { mark: "fail", text: "The server did not start.", more: ["See the log."] },
      { mark: "skip", text: "Not checked." },
    ]);
    expect(lines).toEqual([
      "  ✓ Signed in.",
      "  ! In this shell:",
      '      export A="b"',
      "      (or ~/.zshrc)",
      "  ✗ The server did not start.",
      "    See the log.",
      "  – Not checked.",
    ]);
  });
});

describe("in a terminal", () => {
  const style = richStyle("truecolor");

  it("styles the same text", () => {
    const notices = [{ mark: "warn", text: "Run:", command: "warmbuild login" }] as const;
    const fields = [{ label: "Account", value: style.dim("acme") }];
    const header = { state: "on", title: "Warmbuild is", rest: " (read-only)." } as const;
    expect(noticesLines(style, notices).map(withoutEscapes)).toEqual(
      noticesLines(plainStyle, notices),
    );
    expect(fieldLines(style, fields).map(withoutEscapes)).toEqual(["  Account  acme"]);
    expect(headerLine(style, header)).toContain("\x1b[38;2;234;88;12m");
  });

  it("draws a spinner frame over the line, with the time once it is long", () => {
    expect(spinnerFrame(plainStyle, "Waiting for GitHub…", 0, 80)).toBe(
      "\r\x1b[2K⠋ Waiting for GitHub…",
    );
    expect(spinnerFrame(plainStyle, "Waiting for GitHub…", 4_100, 80)).toMatch(
      new RegExp(`^\r${ESCAPE}\\[2K. Waiting for GitHub… 4s$`),
    );
    expect(spinnerFrame(plainStyle, "x".repeat(100), 0, 40)).toHaveLength(
      "\r\x1b[2K⠋ ".length + 28,
    );
  });

  it("formats the elapsed time", () => {
    expect(formatElapsed(900)).toBe("0s");
    expect(formatElapsed(59_999)).toBe("59s");
    expect(formatElapsed(65_000)).toBe("1m 05s");
  });
});

const recorder = (animates: boolean) => {
  const written: Array<string> = [];
  const output: OutputShape = {
    style: plainStyle,
    errorStyle: plainStyle,
    animates,
    write: (text) => void written.push(text),
    columns: () => 80,
  };
  return { written, output };
};

describe("waiting", () => {
  it.effect("only runs the effect without a terminal", () =>
    Effect.gen(function* () {
      const { written, output } = recorder(false);
      const answer = yield* waiting("Working…", Effect.succeed(42)).pipe(
        Effect.provideService(Output, output),
      );
      expect(answer).toBe(42);
      expect(written).toEqual([]);
    }),
  );

  it.live("hides the cursor while it spins and restores it, also when interrupted", () =>
    Effect.gen(function* () {
      const { written, output } = recorder(true);
      yield* waiting("Working…", Effect.sleep("400 millis")).pipe(
        Effect.provideService(Output, output),
      );
      expect(written[0]).toBe("\x1b[?25l");
      expect(written.some((text) => text.includes("Working…"))).toBe(true);
      expect(written.at(-1)).toBe("\r\x1b[2K\x1b[?25h");

      const interrupted = recorder(true);
      yield* waiting("Working…", Effect.never).pipe(
        Effect.provideService(Output, interrupted.output),
        Effect.timeout("50 millis"),
        Effect.ignore,
      );
      expect(interrupted.written.at(-1)).toBe("\r\x1b[2K\x1b[?25h");
    }),
  );

  it.live("draws the new label once the effect changes it", () =>
    Effect.gen(function* () {
      const { written, output } = recorder(true);
      yield* waitingWith("Starting…", (wait) =>
        Effect.gen(function* () {
          yield* Effect.sleep("250 millis");
          yield* wait.relabel("Still starting: load 312…");
          yield* Effect.sleep("250 millis");
        }),
      ).pipe(Effect.provideService(Output, output));
      const frames = written.filter((text) => text.includes("tarting"));
      expect(frames[0]).toContain("Starting…");
      expect(frames.at(-1)).toContain("Still starting: load 312…");
    }),
  );

  it.effect("tells the effect that nothing animates without a terminal", () =>
    Effect.gen(function* () {
      const animates = yield* waitingWith("Starting…", (wait) => Effect.succeed(wait.animates));
      expect(animates).toBe(false);
    }).pipe(Effect.provideService(Output, recorder(false).output)),
  );

  it.live("erases the spinner before a line the effect prints", () =>
    Effect.gen(function* () {
      const { written, output } = recorder(true);
      const printed: Array<string> = [];
      const console: Console.Console = {
        ...globalThis.console,
        log: (...args: Array<unknown>) => {
          written.push("<line>");
          printed.push(args.join(" "));
        },
      };
      yield* waiting("Working…", Console.log("still going")).pipe(
        Effect.provideService(Output, output),
        Effect.provideService(Console.Console, console),
      );
      expect(printed).toEqual(["still going"]);
      expect(written.slice(1, 3)).toEqual(["\r\x1b[2K", "<line>"]);
    }),
  );
});
