import "./field.css";
import type { SelectHTMLAttributes } from "react";
import { Field, type FieldProps } from "./input.tsx";

export interface Option {
  readonly value: string;
  readonly label: string;
}

export type SelectProps = FieldProps &
  Omit<SelectHTMLAttributes<HTMLSelectElement>, "size" | "children"> & {
    readonly options: ReadonlyArray<Option>;
    readonly size?: "sm" | "md" | undefined;
  };

export function Select({
  label,
  hideLabel,
  hint,
  error,
  width,
  options,
  size = "md",
  ...rest
}: SelectProps) {
  return (
    <Field label={label} hideLabel={hideLabel} hint={hint} error={error} width={width}>
      {(id, describedBy) => (
        <select
          id={id}
          className="select"
          data-size={size}
          aria-describedby={describedBy}
          {...rest}
        >
          {options.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      )}
    </Field>
  );
}
