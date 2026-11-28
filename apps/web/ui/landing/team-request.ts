// The Team plan request with script: the Team button opens the form as a modal, the form posts
// JSON and shows its outcome in place. Without script the same form posts and the Worker
// redirects back with ?team-request=sent or =error (content/team-request-form.ts).
import {
  TEAM_REQUEST_ACTION,
  TEAM_REQUEST_COPY,
  TEAM_REQUEST_ID,
  TEAM_REQUEST_PARAM,
  teamRequestThanks,
} from "../content/team-request.ts";

interface TeamRequestView {
  readonly dialog: HTMLDialogElement;
  readonly form: HTMLFormElement;
  readonly submit: HTMLButtonElement;
  readonly error: HTMLElement;
  readonly done: HTMLElement;
  readonly doneText: HTMLElement;
}

interface Outcome {
  readonly ok: boolean;
  readonly message?: string | undefined;
}

type Field = "email" | "organization" | "size" | "note" | "website";
type RequestBody = Record<Field, string>;

const viewOf = (dialog: HTMLDialogElement): TeamRequestView | undefined => {
  const form = dialog.querySelector<HTMLFormElement>("[data-team-form]");
  const submit = form?.querySelector<HTMLButtonElement>('button[type="submit"]');
  const error = dialog.querySelector<HTMLElement>("[data-team-error]");
  const done = dialog.querySelector<HTMLElement>("[data-team-done]");
  const doneText = dialog.querySelector<HTMLElement>("[data-team-done-text]");
  if (!form || !submit || !error || !done || !doneText) return undefined;
  return { dialog, form, submit, error, done, doneText };
};

/** Back to an empty form, so a second request starts fresh after a sent one. */
const resetView = (view: TeamRequestView) => {
  if (view.done.hidden) return;
  view.form.reset();
  view.form.hidden = false;
  view.done.hidden = true;
};

const openDialog = (view: TeamRequestView) => {
  resetView(view);
  view.error.hidden = true;
  view.dialog.showModal();
};

const closeDialog = (view: TeamRequestView) => {
  view.dialog.close();
  if (location.hash === `#${TEAM_REQUEST_ID}`) history.replaceState(null, "", location.pathname);
};

const setBusy = (view: TeamRequestView, busy: boolean) => {
  view.submit.disabled = busy;
  view.submit.setAttribute("aria-busy", String(busy));
  view.submit.textContent = busy ? TEAM_REQUEST_COPY.sending : TEAM_REQUEST_COPY.submit;
};

const showError = (view: TeamRequestView, message: string) => {
  view.error.textContent = message;
  view.error.hidden = false;
};

const showDone = (view: TeamRequestView, email: string) => {
  view.doneText.textContent = teamRequestThanks(email);
  view.form.hidden = true;
  view.done.hidden = false;
  view.done.querySelector<HTMLElement>("[data-team-close]")?.focus();
};

/** A text field's value; a file input would give a File, and the form has none. */
const textOf = (data: FormData, name: Field) => {
  const value = data.get(name);
  return typeof value === "string" ? value : "";
};

const bodyOf = (form: HTMLFormElement): RequestBody => {
  const data = new FormData(form);
  return {
    email: textOf(data, "email"),
    organization: textOf(data, "organization"),
    size: textOf(data, "size"),
    note: textOf(data, "note"),
    website: textOf(data, "website"),
  };
};

const messageOf = (json: unknown) => {
  if (typeof json !== "object" || json === null || !("message" in json)) return undefined;
  return typeof json.message === "string" ? json.message : undefined;
};

const readMessage = async (response: Response) =>
  messageOf(await response.json().catch(() => undefined));

const post = async (body: RequestBody): Promise<Outcome> => {
  try {
    const response = await fetch(TEAM_REQUEST_ACTION, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (response.ok) return { ok: true };
    return { ok: false, message: await readMessage(response) };
  } catch {
    return { ok: false };
  }
};

const submitRequest = async (view: TeamRequestView) => {
  const body = bodyOf(view.form);
  view.error.hidden = true;
  setBusy(view, true);
  const outcome = await post(body);
  setBusy(view, false);
  if (outcome.ok) {
    showDone(view, body.email.trim());
    return;
  }
  showError(view, outcome.message ?? TEAM_REQUEST_COPY.error);
};

/** A click on the dialog itself, not its content, is a click on the backdrop. */
const closeOnBackdrop = (view: TeamRequestView) => {
  view.dialog.addEventListener("click", (event) => {
    if (event.target === view.dialog) closeDialog(view);
  });
};

const bindOpeners = (view: TeamRequestView) => {
  for (const opener of document.querySelectorAll<HTMLElement>("[data-team-open]")) {
    opener.addEventListener("click", (event) => {
      event.preventDefault();
      openDialog(view);
    });
  }
};

const bindClosers = (view: TeamRequestView) => {
  for (const closer of view.dialog.querySelectorAll<HTMLElement>("[data-team-close]")) {
    closer.addEventListener("click", (event) => {
      event.preventDefault();
      closeDialog(view);
    });
  }
};

const bindSubmit = (view: TeamRequestView) => {
  view.form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submitRequest(view);
  });
};

/** A shared link to /#team-request opens the form as the button does. */
const openFromHash = (view: TeamRequestView) => {
  if (location.hash === `#${TEAM_REQUEST_ID}`) openDialog(view);
};

/**
 * Back from a form post without script (or a Worker that already unhid it): show the matching
 * notice and drop the parameter, so a reload doesn't repeat it.
 */
export const showTeamRequestNotice = () => {
  const params = new URLSearchParams(location.search);
  const outcome = params.get(TEAM_REQUEST_PARAM);
  if (!outcome) return;
  const notice = document.querySelector<HTMLElement>(`[data-team-notice="${CSS.escape(outcome)}"]`);
  if (notice) notice.hidden = false;
  params.delete(TEAM_REQUEST_PARAM);
  const rest = params.toString();
  const query = rest ? `?${rest}` : "";
  history.replaceState(null, "", location.pathname + query + location.hash);
};

export const bindTeamRequest = (dialog: HTMLDialogElement) => {
  const view = viewOf(dialog);
  if (!view) return;
  // Marks the dialog as script-driven, so the no-script :target fallback stays out of the way.
  dialog.dataset.js = "";
  bindOpeners(view);
  bindClosers(view);
  closeOnBackdrop(view);
  bindSubmit(view);
  openFromHash(view);
};
