import { Clock, Console, Context, Effect, Fiber, Layer, Ref, Schedule } from "effect";
import {
  colorTerm,
  continuousIntegration,
  noColor,
  terminalType,
} from "./environment-variables.ts";

// How the CLI's commands print: a header with the cache's state, fields in a column, notices
// marked ✓ / ! / ✗ with the commands to run, and a spinner while a command waits. In a terminal
// that is styled and animated; anywhere else (a pipe, a log file, CI, NO_COLOR, TERM=dumb) it is
// the same text without escape codes. Formatting is pure: every formatter takes a Style, and the
// plain Style returns its text unchanged.

// ---- When to style: the rules

export type ColorDepth = "16" | "256" | "truecolor";

export type TerminalMode =
  | { readonly kind: "plain" }
  | { readonly kind: "rich"; readonly colors: ColorDepth };

export interface TerminalFacts {
  readonly isTTY: boolean;
  // What Node's tty.WriteStream#getColorDepth answers: 1, 4, 8 or 24 bits.
  readonly colorDepth: number;
  readonly noColor: string | undefined;
  readonly ci: string | undefined;
  readonly term: string | undefined;
  readonly colorTerm: string | undefined;
}

const PLAIN: TerminalMode = { kind: "plain" };

// CI=false (or 0) is how some setups say "not CI".
const ciIsSet = (ci: string | undefined) => ci !== undefined && ci !== "false" && ci !== "0";

const colorDepthOf = (facts: TerminalFacts): ColorDepth => {
  const trueColor = facts.colorTerm === "truecolor" || facts.colorTerm === "24bit";
  if (trueColor || facts.colorDepth >= 24) return "truecolor";
  if (facts.colorDepth >= 8) return "256";
  return "16";
};

// Plain unless the stream is a terminal that wants colour: no NO_COLOR (https://no-color.org),
// no CI (its log keeps every frame of an animation), and a TERM other than dumb.
export const terminalMode = (facts: TerminalFacts): TerminalMode => {
  if (!facts.isTTY) return PLAIN;
  if (facts.noColor !== undefined) return PLAIN;
  if (ciIsSet(facts.ci)) return PLAIN;
  if (facts.term === "dumb") return PLAIN;
  return { kind: "rich", colors: colorDepthOf(facts) };
};

// ---- Style: colour for one stream

export interface Style {
  // The brand's ember: the state badge, the spinner, the time the cache saved.
  readonly accent: (text: string) => string;
  readonly strong: (text: string) => string;
  // Secondary text: labels, paths, explanations.
  readonly dim: (text: string) => string;
  // Only for the ✓ / ! / ✗ marks.
  readonly ok: (text: string) => string;
  readonly warn: (text: string) => string;
  readonly fail: (text: string) => string;
}

const unchanged = (text: string) => text;

export const plainStyle: Style = {
  accent: unchanged,
  strong: unchanged,
  dim: unchanged,
  ok: unchanged,
  warn: unchanged,
  fail: unchanged,
};

const ESC = "\x1b[";

// Each style ends with its own reset (22 for bold and faint, 39 for the colour), so styles nest.
const sgr = (open: string, close: string) => (text: string) =>
  text === "" ? text : `${ESC}${open}m${text}${ESC}${close}m`;

// Ember orange, #ea580c. 166 (#d75f00) is the nearest of the 256 colours. With only 16 colours
// there is no orange, and yellow means "needs action", so the accent falls back to bold.
const EMBER: Record<ColorDepth, string> = {
  truecolor: "38;2;234;88;12",
  "256": "38;5;166",
  "16": "1",
};

const accentFor = (colors: ColorDepth) =>
  colors === "16" ? sgr(EMBER["16"], "22") : sgr(EMBER[colors], "39");

// Faint and the 16 basic colours follow the terminal's own palette, so they read on light and
// dark backgrounds alike.
export const richStyle = (colors: ColorDepth): Style => ({
  accent: accentFor(colors),
  strong: sgr("1", "22"),
  dim: sgr("2", "22"),
  ok: sgr("32", "39"),
  warn: sgr("33", "39"),
  fail: sgr("31", "39"),
});

export const styleFor = (mode: TerminalMode): Style =>
  mode.kind === "plain" ? plainStyle : richStyle(mode.colors);

// ---- Layout

// Everything below the header is indented this far.
const INDENT = "  ";
// Notices' continuation lines start under their text, after the mark and a space.
export const NOTICE_TEXT_INDENT = `${INDENT}  `;
// Commands sit deeper than the text they belong to, on lines of their own, easy to copy.
const COMMAND_INDENT = `${INDENT}    `;
// Between the longest field label and the values.
const LABEL_GAP = 2;

export type CacheState = "on" | "off";

export interface Header {
  readonly state: CacheState;
  // The words before the state, e.g. "Warmbuild is".
  readonly title: string;
  // What follows it, e.g. " (read-only).".
  readonly rest: string;
}

const stateDot = (style: Style, state: CacheState) =>
  state === "on" ? style.accent("●") : style.dim("○");

const stateBadge = (style: Style, state: CacheState) =>
  state === "on" ? style.strong(style.accent(state)) : style.strong(state);

// "● Warmbuild is on (read-only)."
export const headerLine = (style: Style, header: Header) =>
  `${stateDot(style, header.state)} ${style.strong(header.title)} ` +
  `${stateBadge(style, header.state)}${style.dim(header.rest)}`;

export interface Field {
  readonly label: string;
  // One line, or one per entry of a list (projects, worktrees): never one wrapped line.
  readonly value: string | ReadonlyArray<string>;
}

const valuesOf = (field: Field) => (typeof field.value === "string" ? [field.value] : field.value);

const labelWidth = (fields: ReadonlyArray<Field>) =>
  Math.max(0, ...fields.map((field) => field.label.length)) + LABEL_GAP;

const fieldRows = (style: Style, width: number) => (field: Field) =>
  valuesOf(field).map((value, index) => {
    const label = index === 0 ? style.dim(field.label.padEnd(width)) : " ".repeat(width);
    return `${INDENT}${label}${value}`;
  });

// Labels in one column, values aligned after them.
export const fieldLines = (style: Style, fields: ReadonlyArray<Field>): ReadonlyArray<string> =>
  fields.flatMap(fieldRows(style, labelWidth(fields)));

// ok: fine; warn: needs action; fail: the cache does not work; skip: not checked.
export type Mark = "ok" | "warn" | "fail" | "skip";

const GLYPHS: Record<Mark, string> = { ok: "✓", warn: "!", fail: "✗", skip: "–" };

export const markGlyph = (style: Style, mark: Mark) => {
  const glyph = GLYPHS[mark];
  if (mark === "ok") return style.ok(glyph);
  if (mark === "warn") return style.strong(style.warn(glyph));
  if (mark === "fail") return style.strong(style.fail(glyph));
  return style.dim(glyph);
};

export interface Notice {
  readonly mark: Mark;
  readonly text: string;
  // Further lines of the same message.
  readonly more?: ReadonlyArray<string>;
  // A command to run, on a line of its own.
  readonly command?: string;
  // Secondary text under the command, such as where to run it.
  readonly note?: string;
}

const optionalLine = (prefix: string, text: string | undefined) =>
  text === undefined ? [] : [`${prefix}${text}`];

export const noticeLines = (style: Style, notice: Notice): ReadonlyArray<string> => [
  `${INDENT}${markGlyph(style, notice.mark)} ${notice.text}`,
  ...(notice.more ?? []).map((line) => `${NOTICE_TEXT_INDENT}${line}`),
  ...optionalLine(COMMAND_INDENT, notice.command && style.strong(notice.command)),
  ...optionalLine(COMMAND_INDENT, notice.note && style.dim(notice.note)),
];

export const noticesLines = (style: Style, notices: ReadonlyArray<Notice>) =>
  notices.flatMap((notice) => noticeLines(style, notice));

// ---- The service

export interface OutputShape {
  // How lines on stdout and on stderr are styled.
  readonly style: Style;
  readonly errorStyle: Style;
  // Whether `waiting` draws a spinner: stdout is a terminal that takes escape codes.
  readonly animates: boolean;
  // Writes to the terminal as is, without a newline: the spinner's frames.
  readonly write: (text: string) => void;
  // The terminal's width; a frame wider than it would wrap, and \r would no longer redraw it.
  readonly columns: () => number;
}

const ignore = () => {};

export const plainOutput: OutputShape = {
  style: plainStyle,
  errorStyle: plainStyle,
  animates: false,
  write: ignore,
  columns: () => Number.POSITIVE_INFINITY,
};

// Plain unless the CLI's entry point provides `layer`: tests, the daemon's log and --quiet print
// plain text without asking.
export const Output = Context.Reference<OutputShape>("warmbuild/Output", {
  defaultValue: () => plainOutput,
});

const environmentFacts = Effect.all({
  noColor,
  ci: continuousIntegration,
  term: terminalType,
  colorTerm,
});

// A stream that is no terminal (a file, a pipe) has neither isTTY nor getColorDepth at run time,
// whatever its type says.
const streamFacts = (stream: NodeJS.WriteStream) => {
  const isTTY = Boolean(stream.isTTY);
  return { isTTY, colorDepth: isTTY ? stream.getColorDepth() : 1 };
};

// What the terminal is, read once when the CLI starts.
export const layer = Layer.effect(
  Output,
  Effect.gen(function* () {
    const environment = yield* environmentFacts;
    const stdoutMode = terminalMode({ ...environment, ...streamFacts(process.stdout) });
    const stderrMode = terminalMode({ ...environment, ...streamFacts(process.stderr) });
    const output: OutputShape = {
      style: styleFor(stdoutMode),
      errorStyle: styleFor(stderrMode),
      animates: stdoutMode.kind === "rich",
      write: (text) => void process.stdout.write(text),
      columns: () => process.stdout.columns ?? Number.POSITIVE_INFINITY,
    };
    return output;
  }),
);

// Lines on stdout, through the Console (which --quiet and tests replace).
export const printLines = (lines: ReadonlyArray<string>) =>
  Effect.forEach(lines, (line) => Console.log(line), { discard: true });

// ---- The spinner

// About 12 frames a second: smooth, and cheap on a busy Mac.
const FRAME_MS = 80;
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
// A wait shorter than this shows no spinner at all, rather than one frame that flickers.
const SPINNER_DELAY_MS = 150;
// The elapsed time appears once a wait is long enough to wonder about.
const SHOW_ELAPSED_AFTER_MS = 1000;
const SECONDS_PER_MINUTE = 60;

const HIDE_CURSOR = `${ESC}?25l`;
const SHOW_CURSOR = `${ESC}?25h`;
// Back to the start of the line and erase it.
const CLEAR_LINE = `\r${ESC}2K`;

// "4s", "1m 05s".
export const formatElapsed = (ms: number) => {
  const seconds = Math.floor(ms / 1000);
  if (seconds < SECONDS_PER_MINUTE) return `${seconds}s`;
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  const rest = String(seconds % SECONDS_PER_MINUTE).padStart(2, "0");
  return `${minutes}m ${rest}s`;
};

// Room for the frame glyph, the spaces and the elapsed time.
const FRAME_CHROME = 12;

const fitLabel = (label: string, columns: number) => {
  const room = columns - FRAME_CHROME;
  if (label.length <= room) return label;
  return `${label.slice(0, Math.max(0, room - 1))}…`;
};

// One frame of the spinner, drawn over the previous one.
export const spinnerFrame = (style: Style, label: string, elapsedMs: number, columns: number) => {
  const glyph = FRAMES[Math.floor(elapsedMs / FRAME_MS) % FRAMES.length]!;
  const elapsed =
    elapsedMs < SHOW_ELAPSED_AFTER_MS ? "" : ` ${style.dim(formatElapsed(elapsedMs))}`;
  return `${CLEAR_LINE}${style.accent(glyph)} ${fitLabel(label, columns)}${elapsed}`;
};

const writing = (output: OutputShape, text: string) => Effect.sync(() => output.write(text));

const drawFrame = (output: OutputShape, label: Ref.Ref<string>, startedAt: number) =>
  Effect.gen(function* () {
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
    const text = yield* Ref.get(label);
    yield* writing(output, spinnerFrame(output.style, text, elapsedMs, output.columns()));
  });

type PrintingMethod = "log" | "info" | "warn" | "error";

// Lines the waiting effect prints erase the spinner first; the next frame draws it below them.
const clearingConsole = (inner: Console.Console, output: OutputShape): Console.Console => {
  const clearFirst =
    (method: PrintingMethod) =>
    (...args: ReadonlyArray<unknown>) => {
      output.write(CLEAR_LINE);
      inner[method](...args);
    };
  return {
    assert: (...args) => inner.assert(...args),
    clear: () => inner.clear(),
    count: (label) => inner.count(label),
    countReset: (label) => inner.countReset(label),
    debug: (...args) => inner.debug(...args),
    dir: (item, options) => inner.dir(item, options),
    dirxml: (...args) => inner.dirxml(...args),
    group: (...args) => inner.group(...args),
    groupCollapsed: (...args) => inner.groupCollapsed(...args),
    groupEnd: () => inner.groupEnd(),
    table: (data, properties) => inner.table(data, properties),
    time: (label) => inner.time(label),
    timeEnd: (label) => inner.timeEnd(label),
    timeLog: (label, ...args) => inner.timeLog(label, ...args),
    trace: (...args) => inner.trace(...args),
    log: clearFirst("log"),
    info: clearFirst("info"),
    warn: clearFirst("warn"),
    error: clearFirst("error"),
  };
};

// Hides the cursor and draws frames in a fiber of their own until `stopFrames`.
const startFrames = (output: OutputShape, label: Ref.Ref<string>) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    yield* writing(output, HIDE_CURSOR);
    const frames = Effect.repeat(drawFrame(output, label, startedAt), Schedule.spaced(FRAME_MS));
    return yield* Effect.forkDetach(Effect.delay(frames, SPINNER_DELAY_MS));
  });

const stopFrames = (output: OutputShape, frames: Fiber.Fiber<unknown>) =>
  Fiber.interrupt(frames).pipe(Effect.andThen(writing(output, CLEAR_LINE + SHOW_CURSOR)));

// What a waiting effect can tell its spinner.
export interface Wait {
  // Whether a spinner runs; without one, a label shows nowhere and the caller prints instead.
  readonly animates: boolean;
  // Replaces the label from the next frame on; the elapsed time keeps counting.
  readonly relabel: (label: string) => Effect.Effect<void>;
}

const unanimated: Wait = { animates: false, relabel: () => Effect.void };

const waitOf = (label: Ref.Ref<string>): Wait => ({
  animates: true,
  relabel: (text) => Ref.set(label, text),
});

// The line is erased and the cursor shown again however the wait ends: done, failed or
// interrupted (Ctrl-C).
const animate = <A, E, R>(
  output: OutputShape,
  label: Ref.Ref<string>,
  effect: Effect.Effect<A, E, R>,
) =>
  Effect.acquireUseRelease(
    startFrames(output, label),
    () =>
      Console.consoleWith((console) =>
        Effect.provideService(effect, Console.Console, clearingConsole(console, output)),
      ),
    (frames) => stopFrames(output, frames),
  );

// Runs `use` with a spinner and `label` (and the time it takes) on the line, which is erased when
// it ends: what the caller prints next takes its place. Without a terminal it only runs it.
export const waitingWith = <A, E, R>(
  label: string,
  use: (wait: Wait) => Effect.Effect<A, E, R>,
) =>
  Effect.gen(function* () {
    const output = yield* Output;
    if (!output.animates) return yield* use(unanimated);
    const current = yield* Ref.make(label);
    return yield* animate(output, current, use(waitOf(current)));
  });

export const waiting = <A, E, R>(label: string, effect: Effect.Effect<A, E, R>) =>
  waitingWith(label, () => effect);
