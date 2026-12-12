import "./Table.css";
import type { Key, ReactNode } from "react";
import { Tooltip } from "./Tooltip.tsx";

export interface Column<R> {
  readonly key: string;
  readonly header: ReactNode;
  readonly cell: (row: R) => ReactNode;
  /** Right-aligned, tabular figures, never wrapped, as narrow as its content. */
  readonly numeric?: boolean | undefined;
  /** As narrow as its content, never wrapped (badges, actions). */
  readonly shrink?: boolean | undefined;
  /** Takes the free width; the cell's content should be one line (see `Truncate`). */
  readonly truncate?: boolean | undefined;
  readonly align?: "left" | "right" | undefined;
  /** Hidden below 640px wide. */
  readonly hideOnMobile?: boolean | undefined;
  /** Leave the column out, e.g. when no row has data for it. */
  readonly hidden?: boolean | undefined;
}

export interface TableProps<R> {
  /** Read by screen readers; visually hidden. */
  readonly caption: string;
  readonly columns: ReadonlyArray<Column<R>>;
  readonly rows: ReadonlyArray<R>;
  readonly rowKey: (row: R, index: number) => Key;
  readonly dense?: boolean | undefined;
  /** A line under the table, e.g. why a column is missing. */
  readonly note?: ReactNode | undefined;
  /** Below 640px wide, show each row as a block: the truncating column on its own line, the other
      cells wrapped under it with their header as a label. Otherwise the table scrolls in its card. */
  readonly stackOnMobile?: boolean | undefined;
}

export function Table<R>({
  caption,
  columns,
  rows,
  rowKey,
  dense,
  note,
  stackOnMobile,
}: TableProps<R>) {
  const cols = columns.filter((c) => !c.hidden);
  const attrs = (c: Column<R>) => ({
    "data-align": c.numeric || c.align === "right" ? "right" : undefined,
    "data-num": c.numeric ? "" : undefined,
    "data-shrink": c.shrink ? "" : undefined,
    "data-hide-sm": c.hideOnMobile ? "" : undefined,
  });
  return (
    <>
      <div className="tbl-wrap">
        <table
          className="tbl"
          data-dense={dense ? "" : undefined}
          data-stack={stackOnMobile ? "" : undefined}
        >
          <caption className="sr-only">{caption}</caption>
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.key} scope="col" {...attrs(c)}>
                  {c.header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={rowKey(r, i)}>
                {cols.map((c) => (
                  <td
                    key={c.key}
                    {...attrs(c)}
                    data-truncate={c.truncate ? "" : undefined}
                    data-label={c.numeric && typeof c.header === "string" ? c.header : undefined}
                  >
                    {c.cell(r)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {note && <p className="tbl-note">{note}</p>}
    </>
  );
}

/** One line with an ellipsis; the full text in a tooltip on hover and focus. */
export function Truncate({
  text,
  full,
  mono,
}: {
  readonly text: string;
  readonly full?: ReactNode | undefined;
  readonly mono?: boolean | undefined;
}) {
  return (
    <Tooltip content={full ?? text} focusable block>
      <span className={mono ? "tbl-trunc tbl-mono" : "tbl-trunc"}>{text}</span>
    </Tooltip>
  );
}

/** A cell with a main line and a muted line under it, both truncated. */
export function TwoLine({ top, bottom }: { readonly top: ReactNode; readonly bottom: ReactNode }) {
  return (
    <span className="tbl-cell-two">
      <span className="tbl-trunc">{top}</span>
      <span className="tbl-trunc tbl-sub">{bottom}</span>
    </span>
  );
}
