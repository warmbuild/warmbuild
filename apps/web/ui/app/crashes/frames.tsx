import {
  type Crash,
  type CrashGroup,
  frameText,
  headlineFrame,
  meaningfulFrames,
} from "@warmbuild/api/ci-report/crashes";
import { Badge, Table, Text, Tooltip, Truncate, TwoLine } from "../../primitives/index.ts";

const TOOLTIP_FRAMES = 6;

export function CrashSummary({ group: g }: { readonly group: CrashGroup }) {
  const top = headlineFrame(g.frames);
  return (
    <Tooltip
      block
      content={
        <>
          {g.reason && (
            <>
              {g.reason}
              <br />
            </>
          )}
          {meaningfulFrames(g.frames)
            .slice(0, TOOLTIP_FRAMES)
            .map((f, i) => (
              <code key={i} style={{ display: "block" }}>
                {frameText(f)}
              </code>
            ))}
        </>
      }
    >
      <TwoLine
        top={
          <Text as="span" size="sm" weight="medium">
            {g.process}: {g.exception}
          </Text>
        }
        bottom={top ? frameText(top) : g.reason}
      />
    </Tooltip>
  );
}

const SYMBOLICATION: Record<string, string> = {
  full: "The app's frames have file and line.",
  partial: "Some of the app's frames have file and line.",
  names: "The app's frames have names but no file and line.",
  none: "No frame in the app's own code.",
};

export function CrashFrames({ crash: c }: { readonly crash: Crash }) {
  const frames = meaningfulFrames(c.frames);
  return (
    <>
      <Table
        caption="Top frames of the crashing thread, below the abort"
        dense
        rows={frames}
        rowKey={(_, i) => i}
        columns={[
          {
            key: "module",
            header: "Module",
            shrink: true,
            cell: (f) =>
              f.own ? (
                <Badge tone="accent" mono>
                  {f.module}
                </Badge>
              ) : (
                <Text as="span" size="sm" tone="muted">
                  {f.module}
                </Text>
              ),
          },
          {
            key: "symbol",
            header: "Function",
            truncate: true,
            cell: (f) => <Truncate text={f.symbol} mono />,
          },
          {
            key: "where",
            header: "File",
            shrink: true,
            cell: (f) =>
              f.file ? (
                <Text as="span" size="sm" mono>
                  {f.file}
                  {f.line !== null ? `:${f.line}` : ""}
                </Text>
              ) : (
                <Text as="span" tone="muted" size="sm">
                  –
                </Text>
              ),
          },
        ]}
      />
      <Text size="sm" tone="muted">
        {c.thread} · {SYMBOLICATION[c.symbolication.status]}{" "}
        {c.symbolication.note && `(${c.symbolication.note}) `}
        Symbolicated on the runner in {(c.symbolication.ms / 1000).toFixed(1)} s
        {c.symbolication.dsymutil ? ", with dsymutil" : ""}; from the{" "}
        {c.source === "result bundle" ? "result bundle" : "Mac's DiagnosticReports"}.
      </Text>
    </>
  );
}
