import "./Tooltip.css";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export interface TooltipProps {
  readonly content: ReactNode;
  /** Make the trigger itself focusable, for text that has no focusable element inside. */
  readonly focusable?: boolean | undefined;
  /** The trigger fills its container's width (for truncated cells). */
  readonly block?: boolean | undefined;
  readonly children: ReactNode;
}

export function Tooltip({ content, focusable, block, children }: TooltipProps) {
  const id = useId();
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number; below: boolean; max: number }>();
  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (!r) return;
    const half = Math.min(200, innerWidth / 2 - 8);
    const x = Math.min(Math.max(r.left + r.width / 2, half + 8), innerWidth - half - 8);
    const below = r.top < 96;
    setPos({ x, y: below ? r.bottom : r.top, below, max: half * 2 });
  };
  const hide = () => setPos(undefined);
  useEffect(() => {
    if (!pos) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && hide();
    addEventListener("keydown", onKey);
    addEventListener("scroll", hide, { passive: true, capture: true });
    return () => {
      removeEventListener("keydown", onKey);
      removeEventListener("scroll", hide, { capture: true });
    };
  }, [pos]);
  return (
    <span
      ref={ref}
      className="tip-trigger"
      data-block={block ? "" : undefined}
      tabIndex={focusable ? 0 : undefined}
      aria-describedby={id}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
    >
      {children}
      <span
        role="tooltip"
        id={id}
        className="tip"
        hidden={!pos}
        data-below={pos?.below ? "" : undefined}
        style={pos ? { left: pos.x, top: pos.y, maxWidth: pos.max } : undefined}
      >
        {content}
      </span>
    </span>
  );
}
