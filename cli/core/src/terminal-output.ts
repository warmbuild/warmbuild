import { Clock, Console, Context, Effect, Fiber, Layer, Ref, Schedule } from "effect";
import { clearingConsole } from "./spinner-console.ts";
import { FRAME_MS, spinnerFrame } from "./spinner-frame.ts";
import { CLEAR_LINE, HIDE_CURSOR, SHOW_CURSOR, sgr } from "./terminal-escapes.ts";
import {
  type ColorDepth,
  environmentFacts,
  streamFacts,
  terminalMode,
  type TerminalMode,
} from "./terminal-mode.ts";

export interface Style {
  readonly accent: (text: string) => string;
  readonly strong: (text: string) => string;
  readonly dim: (text: string) => string;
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

// Ember orange, #ea580c. 166 (#d75f00) is the nearest of the 256 colours. With only 16 colours
// there is no orange, and yellow means "needs action", so the accent falls back to bold.
const EMBER: Record<ColorDepth, string> = {
  truecolor: "38;2;234;88;12",
  "256": "38;5;166",
  "16": "1",
};

const accentFor = (colors: ColorDepth) =>
  colors === "16" ? sgr(EMBER["16"], "22") : sgr(EMBER[colors], "39");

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

const INDENT = "  ";
export const NOTICE_TEXT_INDENT = `${INDENT}  `;
const COMMAND_INDENT = `${INDENT}    `;
const LABEL_GAP = 2;

export type CacheState = "on" | "off";

export interface Header {
  readonly state: CacheState;
  readonly title: string;
  readonly rest: string;
}

const stateDot = (style: Style, state: CacheState) =>
  state === "on" ? style.accent("●") : style.dim("○");

const stateBadge = (style: Style, state: CacheState) =>
  state === "on" ? style.strong(style.accent(state)) : style.strong(state);

export const headerLine = (style: Style, header: Header) =>
  `${stateDot(style, header.state)} ${style.strong(header.title)} ` +
  `${stateBadge(style, header.state)}${style.dim(header.rest)}`;

export interface Field {
  readonly label: string;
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

export const fieldLines = (style: Style, fields: ReadonlyArray<Field>): ReadonlyArray<string> =>
  fields.flatMap(fieldRows(style, labelWidth(fields)));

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
  readonly more?: ReadonlyArray<string>;
  readonly command?: string;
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

export interface OutputShape {
  readonly style: Style;
  readonly errorStyle: Style;
  readonly animates: boolean;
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

export const Output = Context.Reference<OutputShape>("warmbuild/Output", {
  defaultValue: () => plainOutput,
});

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

export const printLines = (lines: ReadonlyArray<string>) =>
  Effect.forEach(lines, (line) => Console.log(line), { discard: true });

const SPINNER_DELAY_MS = 150;

const writing = (output: OutputShape, text: string) => Effect.sync(() => output.write(text));

const drawFrame = (output: OutputShape, label: Ref.Ref<string>, startedAt: number) =>
  Effect.gen(function* () {
    const elapsedMs = (yield* Clock.currentTimeMillis) - startedAt;
    const text = yield* Ref.get(label);
    yield* writing(output, spinnerFrame(output.style, text, elapsedMs, output.columns()));
  });

const startFrames = (output: OutputShape, label: Ref.Ref<string>) =>
  Effect.gen(function* () {
    const startedAt = yield* Clock.currentTimeMillis;
    yield* writing(output, HIDE_CURSOR);
    const frames = Effect.repeat(drawFrame(output, label, startedAt), Schedule.spaced(FRAME_MS));
    return yield* Effect.forkDetach(Effect.delay(frames, SPINNER_DELAY_MS));
  });

const stopFrames = (output: OutputShape, frames: Fiber.Fiber<unknown>) =>
  Fiber.interrupt(frames).pipe(Effect.andThen(writing(output, CLEAR_LINE + SHOW_CURSOR)));

export interface Wait {
  readonly animates: boolean;
  readonly relabel: (label: string) => Effect.Effect<void>;
}

const unanimated: Wait = { animates: false, relabel: () => Effect.void };

const waitOf = (label: Ref.Ref<string>): Wait => ({
  animates: true,
  relabel: (text) => Ref.set(label, text),
});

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
