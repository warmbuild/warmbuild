// Makes every flame mark on the page burn: it steps through the frames in content/flame-mark.ts at
// an uneven pace, the way a real flame never flickers on a beat.

/** A frame lasts between these, in ms: fast enough to read as flicker, slow enough to see shapes. */
const FRAME_MIN_MS = 110;
const FRAME_MAX_MS = 210;

const frameLength = () => FRAME_MIN_MS + Math.random() * (FRAME_MAX_MS - FRAME_MIN_MS);

/** Any frame but the current one, so every step changes the shape. */
const nextFrame = (current: number, count: number) => {
  const step = 1 + Math.floor(Math.random() * (count - 1));
  return (current + step) % count;
};

const showFrame = (squares: ReadonlyArray<SVGRectElement>, frame: number) => {
  for (const square of squares) {
    const heats = square.dataset["heats"] ?? "";
    square.setAttribute("class", `h${heats[frame] ?? "0"}`);
  }
};

const frameCount = (squares: ReadonlyArray<SVGRectElement>) =>
  squares[0]?.dataset["heats"]?.length ?? 0;

export const burnFlames = () => {
  const squares = [...document.querySelectorAll<SVGRectElement>("[data-flame] rect")];
  const count = frameCount(squares);
  if (count < 2) return;
  let frame = 0;
  let due = 0;
  const tick = (now: number) => {
    if (now >= due) {
      frame = nextFrame(frame, count);
      showFrame(squares, frame);
      due = now + frameLength();
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};
