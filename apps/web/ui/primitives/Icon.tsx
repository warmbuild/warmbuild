import type { SVGProps } from "react";

// A small set of 16px line icons. Decorative by default; pass `label` when the icon carries meaning.
const PATHS = {
  copy: "M5.5 5.5V3.25c0-.97.78-1.75 1.75-1.75h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75H10.5M3.25 5.5h5.5c.97 0 1.75.78 1.75 1.75v5.5c0 .97-.78 1.75-1.75 1.75h-5.5c-.97 0-1.75-.78-1.75-1.75v-5.5c0-.97.78-1.75 1.75-1.75Z",
  check: "m3 8.5 3.25 3.25L13 5",
  x: "m4 4 8 8M12 4l-8 8",
  sun: "M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.06 1.06M11.54 11.54l1.06 1.06M3.4 12.6l1.06-1.06M11.54 4.46l1.06-1.06M10.75 8a2.75 2.75 0 1 1-5.5 0 2.75 2.75 0 0 1 5.5 0Z",
  moon: "M13.5 9.6A5.75 5.75 0 0 1 6.4 2.5a5.75 5.75 0 1 0 7.1 7.1Z",
  external: "M6.5 3.5h-3v9h9v-3M9.5 2.5h4v4M13.5 2.5 7.5 8.5",
  plus: "M8 3v10M3 8h10",
  arrow: "M3 8h10M9 4l4 4-4 4",
  info: "M8 7.25V11M8 5v.01M14.5 8a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0Z",
  inbox:
    "M1.75 9.25h3.5l1 1.75h3.5l1-1.75h3.5M3.6 3.1 1.75 9.25v3.5c0 .55.45 1 1 1h10.5c.55 0 1-.45 1-1v-3.5L12.4 3.1a1 1 0 0 0-.96-.6H4.56a1 1 0 0 0-.96.6Z",
  users:
    "M10.5 13.5v-1a2.5 2.5 0 0 0-2.5-2.5H4.5A2.5 2.5 0 0 0 2 12.5v1M8.75 5.25a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0ZM14 13.5v-1a2.5 2.5 0 0 0-1.75-2.4M10.25 2.85a2.5 2.5 0 0 1 0 4.8",
  key: "M10 6h.01M14 6a4 4 0 0 1-5.2 3.8L7.5 11.1H6v1.5H4.5v1.4H2v-2.5l4.2-4.2A4 4 0 1 1 14 6Z",
  chart: "M2 2v12h12M5 11V8M8 11V5M11 11V7",
  refresh: "M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3",
  alert:
    "M8 5.5v3M8 10.75v.01M7.1 2.3 1.4 12.2c-.4.7.1 1.55.9 1.55h11.4c.8 0 1.3-.85.9-1.55L8.9 2.3a1.04 1.04 0 0 0-1.8 0Z",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  label,
  ...rest
}: { readonly name: IconName; readonly label?: string | undefined } & SVGProps<SVGSVGElement>) {
  return (
    <svg
      viewBox="0 0 16 16"
      width="16"
      height="16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      {...rest}
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

export function GitHubIcon() {
  return (
    <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
      <path
        fill="currentColor"
        d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8z"
      />
    </svg>
  );
}
