import "./code-block.css";
import type { ReactNode } from "react";
import { CopyButton } from "../controls/copy-button.tsx";

export interface CodeBlockProps {
  readonly code: string;
  readonly name?: string | undefined;
  readonly added?: ReadonlyArray<number> | undefined;
  readonly secret?: boolean | undefined;
  /** Wrap long lines instead of scrolling: for prose, such as a message to paste into a chat. */
  readonly wrap?: boolean | undefined;
  readonly copyLabel?: string | undefined;
}

const highlight = (line: string): ReactNode => {
  const comment = line.indexOf(" #");
  const body = comment >= 0 ? line.slice(0, comment) : line;
  const tail = comment >= 0 ? <span className="c">{line.slice(comment)}</span> : null;
  const m = body.match(/^(\s*-?\s*)([\w.-]+)(:)(.*)$/);
  if (!m)
    return (
      <>
        {body}
        {tail}
      </>
    );
  return (
    <>
      {m[1]}
      <span className="k">{m[2]}</span>
      {m[3]}
      {m[4]}
      {tail}
    </>
  );
};

export function CodeBlock({
  code,
  name,
  added = [],
  secret,
  wrap,
  copyLabel = "Copy code",
}: CodeBlockProps) {
  return (
    <figure
      className="code"
      data-secret={secret ? "" : undefined}
      data-wrap={wrap ? "" : undefined}
      style={{ margin: 0 }}
    >
      <div className="code-bar">
        <span className="code-name">{name ?? ""}</span>
        <CopyButton text={code} label={copyLabel} />
      </div>
      <pre tabIndex={0} aria-label={name ?? "Code"}>
        <code>
          {code.split("\n").map((line, i) => (
            <span key={i} className="ln" data-add={added.includes(i + 1) ? "" : undefined}>
              {secret ? line : highlight(line) || " "}
            </span>
          ))}
        </code>
      </pre>
    </figure>
  );
}
