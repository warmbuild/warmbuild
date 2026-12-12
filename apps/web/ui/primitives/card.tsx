import "./card.css";
import { useId, type ReactNode } from "react";

export interface CardProps {
  readonly title?: ReactNode | undefined;
  readonly description?: ReactNode | undefined;
  readonly actions?: ReactNode | undefined;
  readonly footer?: ReactNode | undefined;
  /** Body without side padding, for a full-width table. */
  readonly flush?: boolean | undefined;
  /** A full-width table (or tabs and a table) under the padded body. */
  readonly table?: ReactNode | undefined;
  readonly id?: string | undefined;
  readonly children?: ReactNode | undefined;
}

export function Card({
  title,
  description,
  actions,
  footer,
  flush,
  table,
  id,
  children,
}: CardProps) {
  const headingId = useId();
  return (
    <section
      className="card"
      data-flush={flush ? "" : undefined}
      id={id}
      aria-labelledby={title ? headingId : undefined}
    >
      {(title || actions) && (
        <header className="card-head">
          <div>
            {title && (
              <h2 className="card-title" id={headingId}>
                {title}
              </h2>
            )}
            {description && <p className="card-desc">{description}</p>}
          </div>
          {actions && <div className="card-actions">{actions}</div>}
        </header>
      )}
      {children !== undefined && <div className="card-body">{children}</div>}
      {table !== undefined && <div className="card-table">{table}</div>}
      {footer && <footer className="card-foot">{footer}</footer>}
    </section>
  );
}
