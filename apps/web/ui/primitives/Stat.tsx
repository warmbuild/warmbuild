import "./Stat.css";
import type { ReactNode } from "react";

export function Stats({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return <dl className="stats" aria-label={label}>{children}</dl>;
}

export function Stat({ label, value, sub }: { readonly label: string; readonly value: ReactNode; readonly sub?: ReactNode | undefined }) {
  return (
    <div className="stat">
      <dt className="stat-label">{label}</dt>
      <dd className="stat-value">{value}</dd>
      {sub && <dd className="stat-sub">{sub}</dd>}
    </div>
  );
}
