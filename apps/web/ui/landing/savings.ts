// The savings calculator in the Pricing section: the markup arrives with the defaults computed
// (content/savings.ts), and this only recomputes the same estimate as the inputs change.
import { estimateSavings, savingsFigures, type SavingsInput } from "../content/savings.ts";

const numberIn = (form: HTMLFormElement, name: keyof SavingsInput) => {
  const input = form.elements.namedItem(name);
  return input instanceof HTMLInputElement ? Number(input.value) : 0;
};

const readInput = (form: HTMLFormElement): SavingsInput => ({
  buildMinutes: numberIn(form, "buildMinutes"),
  jobsPerDay: numberIn(form, "jobsPerDay"),
  perMinute: numberIn(form, "perMinute"),
});

const showFigures = (form: HTMLFormElement) => {
  const figures = savingsFigures(estimateSavings(readInput(form)));
  for (const output of form.querySelectorAll<HTMLElement>("[data-out]")) {
    output.textContent = figures[output.dataset.out ?? ""] ?? "";
  }
};

/** Each slider's value, printed large beside its label. */
const echoSliders = (form: HTMLFormElement) => {
  for (const output of form.querySelectorAll<HTMLOutputElement>("[data-echo]")) {
    const name = output.dataset.echo ?? "";
    const input = form.elements.namedItem(name);
    if (input instanceof HTMLInputElement) output.value = input.value;
  }
};

/** Each slider's track fills up to its thumb (landing.css reads --fill). */
const fillTracks = (form: HTMLFormElement) => {
  for (const input of form.querySelectorAll<HTMLInputElement>('input[type="range"]')) {
    const min = Number(input.min);
    const share = (Number(input.value) - min) / (Number(input.max) - min);
    input.style.setProperty("--fill", `${(share * 100).toFixed(1)}%`);
  }
};

const render = (form: HTMLFormElement) => {
  echoSliders(form);
  fillTracks(form);
  showFigures(form);
};

export const bindSavings = (form: HTMLFormElement) => {
  fillTracks(form);
  form.addEventListener("input", () => render(form));
  // Enter in a field must not reload the page.
  form.addEventListener("submit", (event) => event.preventDefault());
};
