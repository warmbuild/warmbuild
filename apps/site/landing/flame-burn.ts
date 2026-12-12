const FRAME_MIN_MS = 110;
const FRAME_MAX_MS = 210;

const frameLength = () => FRAME_MIN_MS + Math.random() * (FRAME_MAX_MS - FRAME_MIN_MS);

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
