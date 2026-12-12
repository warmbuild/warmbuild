import type { Style } from "@warmbuild/core/terminal-output";
import type { StatusReport } from "./status-report.ts";

export interface StatusContext {
  readonly report: StatusReport;
  readonly home: string;
  readonly style: Style;
}

export const dateOf = (time: number) => new Date(time).toLocaleDateString();

export const ago = (ms: number) => {
  const seconds = Math.round(ms / 1000);
  if (seconds < 90) return `${seconds} s ago`;
  if (seconds < 5400) return `${Math.round(seconds / 60)} min ago`;
  return `${Math.round(seconds / 3600)} h ago`;
};

export const percentOf = (rate: number) => `${Math.round(rate * 100)}%`;

export const underHomeAsTilde = (path: string, home: string) =>
  home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;

export const gigabytes = (bytes: number) => `${(bytes / 1e9).toFixed(1)} GB`;
