// The worker accepts only the event names it whitelists.
type EventName = "install_copy" | "cta_click";

export const track = (name: EventName) => {
  const body = JSON.stringify({ name });
  if (navigator.sendBeacon?.("/api/e", body)) return;
  void fetch("/api/e", { method: "POST", body, keepalive: true }).catch(() => undefined);
};
