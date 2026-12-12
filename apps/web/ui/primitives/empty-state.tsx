import "./empty-state.css";
import type { ReactNode } from "react";
import { Icon, type IconName } from "./icon.tsx";

export function EmptyState({
  title,
  description,
  action,
  icon,
  level = 3,
}: {
  readonly title: string;
  readonly description?: ReactNode | undefined;
  readonly action?: ReactNode | undefined;
  readonly icon?: IconName | undefined;
  /** The title's heading level: 2 directly under a page title, 3 inside a titled card. */
  readonly level?: 2 | 3 | undefined;
}) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div className="empty">
      {icon && (
        <span className="empty-icon">
          <Icon name={icon} />
        </span>
      )}
      <H className="empty-title">{title}</H>
      {description && <p className="empty-desc">{description}</p>}
      {action && <div className="empty-action">{action}</div>}
    </div>
  );
}
