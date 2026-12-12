// Inline, because the page's CSP allows no files.
const PAGE_STYLE = [
  ":root{color-scheme:light dark;--bg:#faf7f3;--surface:#fffdfa;--border:#e0d7cc;--text:#1c1714;",
  "--muted:#5a4e44;--button:#1c1714;--on-button:#fff}",
  "@media (prefers-color-scheme:dark){:root{--bg:#0b0908;--surface:#12100e;--border:#2f2924;",
  "--text:#f5f1ec;--muted:#b3a99f;--button:#f5f1ec;--on-button:#0b0908}}",
  "body{margin:0;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}",
  "main{max-width:32rem;margin:12vh auto;padding:0 1rem}",
  ".brand{color:var(--text);font-weight:600;text-decoration:none}",
  ".card{margin-top:1.5rem;padding:1.5rem;background:var(--surface);border:1px solid var(--border);",
  "border-radius:8px}",
  "h1{margin:0 0 .5rem;font-size:1.25rem}p{margin:0;color:var(--muted)}",
  ".button{display:inline-block;margin-top:1.25rem;padding:.5rem .875rem;border-radius:6px;",
  "background:var(--button);color:var(--on-button);font-weight:500;text-decoration:none}",
].join("");

const PAGE_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "content-security-policy":
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  "x-frame-options": "DENY",
  "x-content-type-options": "nosniff",
  "referrer-policy": "strict-origin-when-cross-origin",
};

export interface PageAction {
  readonly href: string;
  readonly label: string;
}

export const SIGN_IN_AGAIN: PageAction = { href: "/auth/github/login", label: "Sign in again" };

export const redirect = (location: string, cookies: Array<string> = []) => {
  const headers = new Headers({ location, "cache-control": "no-store" });
  for (const value of cookies) headers.append("set-cookie", value);
  return new Response(null, { status: 302, headers });
};

const pageHtml = (title: string, text: string, action?: PageAction) =>
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">` +
  `<title>${title}</title><style>${PAGE_STYLE}</style>` +
  `<main><a class="brand" href="/">Warmbuild</a><div class="card"><h1>${title}</h1><p>${text}</p>` +
  (action ? `<a class="button" href="${action.href}">${action.label}</a>` : "") +
  `</div></main>`;

export const page = (
  status: number,
  title: string,
  text: string,
  action?: PageAction,
  headers: Record<string, string> = {},
) =>
  new Response(pageHtml(title, text, action), {
    status,
    headers: { ...PAGE_HEADERS, ...headers },
  });
