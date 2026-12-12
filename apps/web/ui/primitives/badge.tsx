import "./badge.css";
import type { ReactNode } from "react";

export type Tone = "neutral" | "success" | "warning" | "error" | "accent";

export interface BadgeProps {
  readonly tone?: Tone | undefined;
  readonly dot?: boolean | undefined;
  readonly mono?: boolean | undefined;
  readonly title?: string | undefined;
  readonly children: ReactNode;
}

export function Badge({ tone = "neutral", dot, mono, title, children }: BadgeProps) {
  return (
    <span className="badge" data-tone={tone} data-mono={mono ? "" : undefined} title={title}>
      {dot && <span className="dot" aria-hidden="true" />}
      {children}
    </span>
  );
}

/** A coloured dot and a label, for statuses in tables and headers. */
export function StatusDot({
  tone,
  children,
}: {
  readonly tone: Tone;
  readonly children: ReactNode;
}) {
  return (
    <span className="status" data-tone={tone}>
      <span className="dot" aria-hidden="true" />
      {children}
    </span>
  );
}

const TENANT: Record<string, { tone: Tone; label: string }> = {
  approved: { tone: "success", label: "Approved" },
  pending: { tone: "warning", label: "Pending" },
  revoked: { tone: "error", label: "Revoked" },
};

/** An account's approval status. */
export function TenantStatus({ status }: { readonly status: string }) {
  const s = TENANT[status] ?? { tone: "neutral" as const, label: status };
  return (
    <Badge tone={s.tone} dot>
      {s.label}
    </Badge>
  );
}
