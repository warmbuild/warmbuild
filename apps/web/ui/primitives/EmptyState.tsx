import "./EmptyState.css";
import type { ReactNode } from "react";

export function EmptyState({ title, description, action }: { readonly title: string; readonly description?: ReactNode | undefined; readonly action?: ReactNode | undefined }) {
  return (
    <div className="empty">
      <h3 className="empty-title">{title}</h3>
      {description && <p className="empty-desc">{description}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}
