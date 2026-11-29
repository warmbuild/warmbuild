// The test-selection drawing: one dot per unit test, with the ones a typical commit runs lit. The
// pick is fixed here, so the page renders the same finished drawing on every build.

/** A repeatable spread in [0, 1), so the lit dots look scattered yet never move between builds. */
const spread = (index: number) => {
  const value = Math.sin(index * 12.9898) * 43758.5453;
  return value - Math.floor(value);
};

const litTests = (total: number, run: number) => {
  const ranked = Array.from({ length: total }, (_, index) => index).toSorted(
    (left, right) => spread(left) - spread(right),
  );
  return new Set(ranked.slice(0, run));
};

export const testDotsHtml = (total: number, run: number) => {
  const lit = litTests(total, run);
  return Array.from({ length: total }, (_, index) =>
    lit.has(index) ? "<i data-run></i>" : "<i></i>",
  ).join("");
};
