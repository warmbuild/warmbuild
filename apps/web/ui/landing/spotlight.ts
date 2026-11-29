// A warm spot follows the pointer across the pricing cards (landing.css reads --spot-x/-y).

const followPointer = (card: HTMLElement) => {
  card.addEventListener("pointermove", (event) => {
    const box = card.getBoundingClientRect();
    card.style.setProperty("--spot-x", `${event.clientX - box.left}px`);
    card.style.setProperty("--spot-y", `${event.clientY - box.top}px`);
  });
};

export const bindSpotlights = () => {
  for (const card of document.querySelectorAll<HTMLElement>(".plan")) followPointer(card);
};
