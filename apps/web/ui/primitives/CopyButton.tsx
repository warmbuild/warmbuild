import { useEffect, useState } from "react";
import { Button } from "./Button.tsx";
import { Icon } from "./Icon.tsx";

/** An icon button that copies `text` and says so for a moment, also to screen readers. */
export function CopyButton({
  text,
  label = "Copy",
}: {
  readonly text: string;
  readonly label?: string | undefined;
}) {
  const [done, setDone] = useState<"copied" | "failed">();
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(() => setDone(undefined), 1600);
    return () => clearTimeout(t);
  }, [done]);
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setDone("copied"),
      () => setDone("failed"),
    );
  return (
    <Button
      variant="ghost"
      size="sm"
      icon
      onClick={() => void copy()}
      aria-label={done === "copied" ? "Copied" : done === "failed" ? "Copy failed" : label}
      title={label}
    >
      <Icon name={done === "copied" ? "check" : "copy"} />
    </Button>
  );
}
