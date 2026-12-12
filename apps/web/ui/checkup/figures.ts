const SECONDS_PER_MINUTE = 60;
const MINUTES_PER_HOUR = 60;

export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

export const count = (value: number) => Math.round(value).toLocaleString("en-US");

export const percent = (fraction: number) => `${Math.round(fraction * 100)}%`;

export const atLeastOne = (value: number, text: string, unit: string) =>
  value > 0 && text === `0${unit}` ? `<1${unit}` : text;

export const usd = (value: number) =>
  value.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

export const duration = (seconds: number) => {
  const minutes = Math.floor(seconds / SECONDS_PER_MINUTE);
  if (minutes < MINUTES_PER_HOUR)
    return `${minutes}m ${String(Math.round(seconds % 60)).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / MINUTES_PER_HOUR);
  return `${hours}h ${String(minutes % MINUTES_PER_HOUR).padStart(2, "0")}m`;
};

export const hours = (minutes: number) => (minutes / MINUTES_PER_HOUR).toFixed(1);

export const times = (speedup: number) => `${speedup.toFixed(2)}×`;
