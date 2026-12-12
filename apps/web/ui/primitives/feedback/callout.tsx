import "./callout.css";
import type { ReactNode } from "react";
import { Icon } from "../icon.tsx";

export function Callout({
  tone = "neutral",
  children,
}: {
  readonly tone?: "neutral" | "success" | "warning" | "error" | undefined;
  readonly children: ReactNode;
}) {
  return (
    <div className="callout" data-tone={tone} role={tone === "error" ? "alert" : undefined}>
      <Icon
        name={
          tone === "error" || tone === "warning" ? "alert" : tone === "success" ? "check" : "info"
        }
      />
      <div>{children}</div>
    </div>
  );
}
