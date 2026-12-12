import "./menu.css";
import { useEffect, useRef, type ReactNode } from "react";

export function Avatar({ src, login }: { readonly src: string | null; readonly login: string }) {
  return src ? (
    <img className="avatar" src={src} alt="" width={24} height={24} />
  ) : (
    <span className="avatar" aria-hidden="true">
      {login.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function Menu({
  label,
  trigger,
  heading,
  children,
}: {
  readonly label: string;
  readonly trigger: ReactNode;
  readonly heading?: ReactNode | undefined;
  readonly children: ReactNode;
}) {
  const ref = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const close = (e: Event) => {
      const d = ref.current;
      if (!d?.open) return;
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !d.contains(e.target as Node)) {
        d.open = false;
        if (e instanceof KeyboardEvent) d.querySelector("summary")?.focus();
      }
    };
    addEventListener("click", close);
    addEventListener("keydown", close);
    return () => {
      removeEventListener("click", close);
      removeEventListener("keydown", close);
    };
  }, []);
  return (
    <details ref={ref} className="menu">
      <summary aria-label={label}>{trigger}</summary>
      <div className="menu-pop">
        {heading && <div className="menu-head">{heading}</div>}
        {children}
      </div>
    </details>
  );
}
