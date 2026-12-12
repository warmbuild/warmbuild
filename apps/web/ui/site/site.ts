// Behaviour shared by the static pages: theme toggle, copy buttons, the account menu and the
// session-aware header. Signed-out is what the HTML shows; a signed-in hint cookie (no credential in
// it) makes the page ask /api/me, and only then is the header swapped. Everyone else makes no request.
import { openSearch, preloadSearch } from "./search.ts";
import { track } from "./track.ts";

const $$ = <T extends Element>(sel: string, root: ParentNode = document) => [
  ...root.querySelectorAll<T>(sel),
];
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// Theme: follow the system until the visitor picks one.
{
  const KEY = "warmbuild-theme";
  const root = document.documentElement;
  const current = () =>
    root.dataset.theme ?? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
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

// Copy buttons: the text is in data-copy. A copy swaps the icon for a drawn check and shows
// "Copied" beside the button (site.css); a failure says how to copy by hand.
// Long enough to read "Copied", short enough that a second copy finds the button at rest.
const COPY_FEEDBACK_MS = 1600;
const CHECK_ICON =
  '<svg class="copy-check" viewBox="0 0 16 16" fill="none" stroke="currentColor" ' +
  'stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  '<path pathLength="1" d="M3.5 8.5l3 3 6-7"/></svg>';
const copyTimers = new WeakMap<HTMLButtonElement, number>();

/**
 * The older copy path, for pages served over plain http (a preview on the local network), where
 * the browser gives no Clipboard API: a hidden field, selected and copied.
 */
const copyThroughSelection = (text: string) => {
  const field = document.createElement("textarea");
  field.value = text;
  field.setAttribute("readonly", "");
  field.style.position = "fixed";
  field.style.opacity = "0";
  document.body.append(field);
  field.select();
  const copied = document.execCommand("copy");
  field.remove();
  return copied;
};

const writeClipboard = async (text: string) => {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return copyThroughSelection(text);
  }
};

// Clears the last state and reads layout once, so a second click replays the animation.
const restartFeedback = (button: HTMLButtonElement) => {
  clearTimeout(copyTimers.get(button));
  delete button.dataset.done;
  button.getBoundingClientRect();
};

// A button with words instead of an icon says the outcome in its own label; its width is held,
// so the shorter word does not shift the buttons beside it.
const swapTextLabel = (button: HTMLButtonElement, ok: boolean) => {
  const original = button.dataset.copyText ?? "";
  button.style.minWidth = `${button.getBoundingClientRect().width}px`;
  button.textContent = ok ? "Copied ✓" : "Press ⌘C to copy";
  return () => {
    button.textContent = original;
    button.style.minWidth = "";
  };
};

const showCopyResult = (button: HTMLButtonElement, ok: boolean, label: string) => {
  restartFeedback(button);
  button.setAttribute("aria-label", ok ? "Copied" : "Copy failed: select the text and press ⌘C");
  button.dataset.done = ok ? "ok" : "fail";
  const isTextButton = button.dataset.copyText !== undefined;
  const restoreText = isTextButton ? swapTextLabel(button, ok) : () => {};
  const reset = () => {
    restoreText();
    button.setAttribute("aria-label", label);
    delete button.dataset.done;
  };
  copyTimers.set(button, window.setTimeout(reset, COPY_FEEDBACK_MS));
};

const copyFrom = async (button: HTMLButtonElement, label: string) => {
  const text = button.dataset.copy ?? "";
  const ok = await writeClipboard(text);
  if (ok && text.includes("/install.sh")) track("install_copy");
  showCopyResult(button, ok, label);
};

/** Wires a copy button; pages that add buttons after load (the checkup's report) call it too. */
export const wireCopyButton = (button: HTMLButtonElement) => {
  const hasIcon = button.querySelector("svg") !== null;
  const label = button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "Copy";
  if (hasIcon) {
    button.insertAdjacentHTML("beforeend", CHECK_ICON);
  } else {
    button.dataset.copyText = button.textContent ?? "";
  }
  button.addEventListener("click", () => void copyFrom(button, label));
};

for (const button of $$<HTMLButtonElement>("[data-copy]")) wireCopyButton(button);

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
if (!/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent))
  for (const k of $$("[data-search] kbd")) k.textContent = "Ctrl K";

// Search: the button, ⌘K / Ctrl+K and "/" open a dialog over the docs' sections. The script is
// part of this bundle (a few kB), so the dialog opens complete on the first click; only the
// sections are fetched, ahead of time: on idle on docs pages, and as soon as a pointer or focus
// reaches the button on any page.
{
  const open = () => openSearch();
  for (const b of $$<HTMLButtonElement>("[data-search]")) {
    b.addEventListener("click", open);
    for (const ahead of ["pointerenter", "focus", "touchstart"]) {
      b.addEventListener(ahead, preloadSearch, { once: true, passive: true });
    }
  }
  if (location.pathname.startsWith("/docs/")) {
    const idle = window.requestIdleCallback ?? ((run: () => void) => setTimeout(run, 1500));
    idle(preloadSearch);
  }
  addEventListener("keydown", (e) => {
    const typing =
      e.target instanceof HTMLElement &&
      (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName));
    if (
      (e.key === "k" && (e.metaKey || e.ctrlKey)) ||
      (e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey)
    ) {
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
          (pending
            ? `<span class="badge" data-tone="warning"><span class="dot" aria-hidden="true"></span>Pending approval</span>`
            : "") +
          `<a class="btn" data-variant="primary" data-size="sm" href="/app/">Dashboard</a>` +
          `<details class="menu"><summary aria-label="Account menu for ${login}">${avatar}</summary><div class="menu-pop">` +
          `<div class="menu-head">Signed in as ${login}</div><a href="/app/">Dashboard</a><a href="/docs/">Docs</a><a href="/auth/logout">Sign out</a></div></details>`;
      }
      // The bar's session slot already shows "Dashboard", so its own call to action would repeat it.
      for (const element of $$<HTMLElement>("[data-signed-out-only]")) {
        element.remove();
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
