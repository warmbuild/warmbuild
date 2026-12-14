import "./stat.css";
import type { ReactNode } from "react";

export function Stats({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  return (
    <dl className="stats" data-top="" aria-label={label}>
      {children}
    </dl>
  );
}

export function Stat({
  label,
  value,
  sub,
  tone,
}: {
  readonly label: ReactNode;
  readonly value: ReactNode;
  readonly sub?: ReactNode | undefined;
  readonly tone?: "warning" | "error" | "warm" | undefined;
}) {
  return (
    <div className="stat">
      <dt className="stat-label">{label}</dt>
      <dd className="stat-value" data-tone={tone}>
        {value}
      </dd>
      {sub && <dd className="stat-sub">{sub}</dd>}
    </div>
  );
}
