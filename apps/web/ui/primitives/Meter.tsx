import "./Meter.css";

export function Meter({
  label,
  value,
  max,
  format,
}: {
  readonly label: string;
  readonly value: number;
  readonly max: number;
  readonly format: (n: number) => string;
}) {
  const share = max > 0 ? Math.min(1, value / max) : 0;
  const level = share >= 1 ? "full" : share >= 0.8 ? "high" : undefined;
  const text = `${format(value)} of ${format(max)}`;
  return (
    <div className="meter" data-level={level}>
      <div className="meter-head">
        <span>{label}</span>
        <span>{text}</span>
      </div>
      <div
        className="meter-track"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={text}
      >
        <div className="meter-fill" style={{ width: `${share * 100}%` }} />
      </div>
    </div>
  );
}

/** Usage against a limit in one table cell: "62 GB / 100 GB" over a thin bar. */
export function MiniMeter({
  label,
  value,
  max,
  format,
}: {
  readonly label: string;
  readonly value: number;
  readonly max: number;
  readonly format: (n: number) => string;
}) {
  const share = max > 0 ? Math.min(1, value / max) : 0;
  const level = max > 0 && value >= max ? "full" : share >= 0.8 ? "high" : undefined;
  const text = `${format(value)} of ${format(max)}`;
  return (
    <span className="mini-meter" data-level={level}>
      <span className="mini-meter-text">
        {format(value)} <span>/ {format(max)}</span>
      </span>
      <span
        className="meter-track"
        role="meter"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={max}
        aria-valuenow={value}
        aria-valuetext={text}
      >
        <span className="meter-fill" style={{ display: "block", width: `${share * 100}%` }} />
      </span>
    </span>
  );
}
