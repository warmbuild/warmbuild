import "./empty-state.css";
import type { ReactNode } from "react";
import { Icon, type IconName } from "../icon.tsx";

export function EmptyState({
  title,
  description,
  action,
  icon,
  level = 3,
  compact = false,
}: {
  readonly title: string;
  readonly description?: ReactNode | undefined;
  readonly action?: ReactNode | undefined;
  readonly icon?: IconName | undefined;
  readonly level?: 2 | 3 | undefined;
  /** One quiet line at the height of a table row, for a list that has nothing to show yet. */
  readonly compact?: boolean | undefined;
}) {
  const H = level === 2 ? "h2" : "h3";
  return (
    <div className="empty" data-compact={compact ? "" : undefined}>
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
