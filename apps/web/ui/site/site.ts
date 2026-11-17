// Behaviour shared by the static pages: theme toggle, copy buttons, the account menu and the
// session-aware header. Signed-out is what the HTML shows; a signed-in hint cookie (no credential in
// it) makes the page ask /api/me, and only then is the header swapped. Everyone else makes no request.
import { track } from "./track.ts";

const $$ = <T extends Element>(sel: string, root: ParentNode = document) => [...root.querySelectorAll<T>(sel)];
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Theme: follow the system until the visitor picks one.
{
  const KEY = "warmbuild-theme";
  const root = document.documentElement;
  const current = () => (root.dataset.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  const sync = () => {
    for (const b of $$<HTMLButtonElement>("[data-theme-toggle]")) {
      const label = current() === "dark" ? "Switch to light theme" : "Switch to dark theme";
      b.setAttribute("aria-label", label);
      b.title = label;
      b.dataset.mode = current();
    }
  };
  const toggle = () => {
    root.dataset.theme = current() === "dark" ? "light" : "dark";
    try {
      localStorage.setItem(KEY, root.dataset.theme);
    } catch {}
    sync();
  };
  // A cross-fade between the themes where the browser has view transitions and motion is welcome.
  const animate = () =>
    "startViewTransition" in document && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  for (const b of $$<HTMLButtonElement>("[data-theme-toggle]")) {
    b.addEventListener("click", () => {
      if (animate()) document.startViewTransition(toggle);
      else toggle();
    });
  }
  sync();
}

// Copy buttons: the text is in data-copy.
for (const b of $$<HTMLButtonElement>("[data-copy]")) {
  const label = b.getAttribute("aria-label") ?? "Copy";
  b.addEventListener("click", async () => {
    let ok = true;
    try {
      await navigator.clipboard.writeText(b.dataset.copy ?? "");
    } catch {
      ok = false;
    }
    if (ok && b.dataset.copy?.includes("/install.sh")) track("install_copy");
    b.setAttribute("aria-label", ok ? "Copied" : "Copy failed: select the text and press ⌘C");
    b.dataset.done = ok ? "ok" : "fail";
    setTimeout(() => {
      b.setAttribute("aria-label", label);
      delete b.dataset.done;
    }, 1600);
  });
}

// Menus close on Escape and on a click outside.
const wireMenus = () => {
  for (const d of $$<HTMLDetailsElement>("details.menu")) {
    if (d.dataset.wired) continue;
    d.dataset.wired = "1";
    addEventListener("click", (e) => d.open && !d.contains(e.target as Node) && (d.open = false));
    addEventListener("keydown", (e) => {
      if (e.key === "Escape" && d.open) {
        d.open = false;
        d.querySelector("summary")?.focus();
      }
    });
  }
};

// Search shortcut label: ⌘K on Apple platforms, Ctrl K elsewhere (same width, see site.css).
if (!/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) for (const k of $$("[data-search] kbd")) k.textContent = "Ctrl K";

// Search: the button, ⌘K / Ctrl+K and "/" open a dialog over the docs' sections. Its code loads on
// first use, so pages that never search never pay for it.
{
  const open = () => void import("./search.ts").then((m) => m.openSearch());
  for (const b of $$<HTMLButtonElement>("[data-search]")) b.addEventListener("click", open);
  addEventListener("keydown", (e) => {
    const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
    if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey)) {
      if (document.querySelector("dialog.search[open]")) return;
      e.preventDefault();
      open();
    }
  });
}

// Session-aware header and calls to action.
interface MeLite {
  readonly user: { readonly login: string; readonly avatarUrl: string | null };
  readonly tenants: ReadonlyArray<{ readonly status: string }>;
}
if (/(?:^|;\s*)wb_signed_in=1/.test(document.cookie)) {
  fetch("/api/me", { headers: { accept: "application/json" } })
    .then((r) => (r.ok ? (r.json() as Promise<MeLite>) : undefined))
    .then((me) => {
      if (!me) return;
      const pending = me.tenants.length > 0 && me.tenants.every((t) => t.status === "pending");
      const login = esc(me.user.login);
      const avatar = me.user.avatarUrl
        ? `<img class="avatar" src="${esc(me.user.avatarUrl)}" alt="" width="24" height="24" />`
        : `<span class="avatar" aria-hidden="true">${login.slice(0, 1).toUpperCase()}</span>`;
      for (const slot of $$<HTMLElement>("[data-session]")) {
        slot.innerHTML =
          (pending ? `<span class="badge" data-tone="warning"><span class="dot" aria-hidden="true"></span>Pending approval</span>` : "") +
          `<a class="btn" data-variant="primary" data-size="sm" href="/app/">Dashboard</a>` +
          `<details class="menu"><summary aria-label="Account menu for ${login}">${avatar}</summary><div class="menu-pop">` +
          `<div class="menu-head">Signed in as ${login}</div><a href="/app/">Dashboard</a><a href="/docs/">Docs</a><a href="/auth/logout">Sign out</a></div></details>`;
      }
      for (const a of $$<HTMLAnchorElement>("[data-cta]")) {
        a.href = "/app/";
        // Same label either way: the header already shows "Pending approval", and a longer label here
        // would widen the hero's button after first paint.
        a.textContent = "Open dashboard";
      }
      wireMenus();
    })
    .catch(() => {});
}
