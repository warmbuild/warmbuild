import "./table.css";
import type { Key, ReactNode } from "react";
import { Tooltip } from "../feedback/tooltip.tsx";

export interface Column<R> {
  readonly key: string;
  readonly header: ReactNode;
  readonly cell: (row: R) => ReactNode;
  readonly numeric?: boolean | undefined;
  readonly shrink?: boolean | undefined;
  readonly truncate?: boolean | undefined;
  readonly align?: "left" | "right" | undefined;
  readonly hideOnMobile?: boolean | undefined;
  readonly hidden?: boolean | undefined;
}

export interface TableProps<R> {
  readonly caption: string;
  readonly columns: ReadonlyArray<Column<R>>;
  readonly rows: ReadonlyArray<R>;
  readonly rowKey: (row: R, index: number) => Key;
  readonly dense?: boolean | undefined;
  readonly note?: ReactNode | undefined;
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

export function TwoLine({ top, bottom }: { readonly top: ReactNode; readonly bottom: ReactNode }) {
  return (
    <span className="tbl-cell-two">
      <span className="tbl-trunc">{top}</span>
      <span className="tbl-trunc tbl-sub">{bottom}</span>
    </span>
  );
}
