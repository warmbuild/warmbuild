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

const render = (form: HTMLFormElement) => {
  const figures = savingsFigures(estimateSavings(readInput(form)));
  for (const output of form.querySelectorAll<HTMLElement>("[data-out]")) {
    output.textContent = figures[output.dataset.out ?? ""] ?? "";
  }
};

export const bindSavings = (form: HTMLFormElement) => {
  form.addEventListener("input", () => render(form));
  // Enter in a field must not reload the page.
  form.addEventListener("submit", (event) => event.preventDefault());
};
