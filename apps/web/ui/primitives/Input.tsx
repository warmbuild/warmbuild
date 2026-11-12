import "./Field.css";
import { useId, type InputHTMLAttributes, type ReactNode } from "react";

export interface FieldProps {
  readonly label: ReactNode;
  /** Keep the label for screen readers only. */
  readonly hideLabel?: boolean | undefined;
  readonly hint?: ReactNode | undefined;
  readonly error?: ReactNode | undefined;
  /** Pixel width, or `grow` to take the free space in a row. */
  readonly width?: number | "grow" | undefined;
}

/** The label, hint and error around a control; `children` gets the control's id. */
export function Field({ label, hideLabel, hint, error, width, children }: FieldProps & { readonly children: (id: string, describedBy: string | undefined) => ReactNode }) {
  const id = useId();
  const describedBy = error ? `${id}-error` : hint ? `${id}-hint` : undefined;
  return (
    <div className="field" data-grow={width === "grow" ? "" : undefined} style={typeof width === "number" ? { width, maxWidth: "100%" } : undefined}>
      <label className={hideLabel ? "sr-only" : "field-label"} htmlFor={id}>{label}</label>
      {children(id, describedBy)}
      {error ? <p className="field-error" id={`${id}-error`}>{error}</p> : hint ? <p className="field-hint" id={`${id}-hint`}>{hint}</p> : null}
    </div>
  );
}

export type InputProps = FieldProps & Omit<InputHTMLAttributes<HTMLInputElement>, "size"> & { readonly size?: "sm" | "md" | undefined; readonly mono?: boolean | undefined };

export function Input({ label, hideLabel, hint, error, width, size = "md", mono, ...rest }: InputProps) {
  return (
    <Field label={label} hideLabel={hideLabel} hint={hint} error={error} width={width}>
      {(id, describedBy) => (
        <input id={id} className="input" data-size={size} data-mono={mono ? "" : undefined} aria-invalid={error ? true : undefined} aria-describedby={describedBy} {...rest} />
      )}
    </Field>
  );
}
