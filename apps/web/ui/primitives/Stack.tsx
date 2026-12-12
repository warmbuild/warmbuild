import "./Stack.css";
import type { CSSProperties, ElementType, ReactNode } from "react";

export interface StackProps {
  readonly as?: ElementType | undefined;
  readonly direction?: "column" | "row" | undefined;
  /** Steps of 4px. */
  readonly gap?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 8 | 10 | 12 | undefined;
  readonly align?: "start" | "center" | "end" | "baseline" | "stretch" | undefined;
  readonly justify?: "start" | "between" | "end" | undefined;
  readonly wrap?: boolean | undefined;
  /** A hairline between children (a column of findings, say). */
  readonly divided?: boolean | undefined;
  readonly className?: string | undefined;
  readonly children?: ReactNode | undefined;
  readonly "aria-label"?: string | undefined;
}

export function Stack({
  as: As = "div",
  direction = "column",
  gap = 4,
  align,
  justify,
  wrap,
  divided,
  className,
  children,
  ...aria
}: StackProps) {
  return (
    <As
      className={className ? `stack ${className}` : "stack"}
      data-dir={direction}
      data-align={align}
      data-justify={justify}
      data-wrap={wrap ? "" : undefined}
      data-divided={divided ? "" : undefined}
      style={{ "--gap": gap } as CSSProperties}
      {...aria}
    >
      {children}
    </As>
  );
}

/** Fills the free space in a row stack. */
export const Spacer = () => <span className="spacer" />;

/** Equal columns that wrap below `min` pixels wide. */
export function Grid({
  min = 240,
  gap = 4,
  children,
}: {
  readonly min?: number | undefined;
  readonly gap?: StackProps["gap"] | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="grid" style={{ "--gap": gap, "--min": `${min}px` } as CSSProperties}>
      {children}
    </div>
  );
}
