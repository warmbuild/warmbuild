import "./toast.css";
import "./badge.css";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { Button } from "./button.tsx";
import { Icon } from "./icon.tsx";

type Tone = "success" | "error" | "neutral";
interface Item {
  readonly id: number;
  readonly message: ReactNode;
  readonly tone: Tone;
}

const Ctx = createContext<(message: ReactNode, tone?: Tone) => void>(() => {});

/** `const toast = useToast(); toast("Saved", "success")`. */
export const useToast = () => useContext(Ctx);

let next = 0;

export function ToastProvider({ children }: { readonly children: ReactNode }) {
  const [items, setItems] = useState<ReadonlyArray<Item>>([]);
  const dismiss = (id: number) => setItems((xs) => xs.filter((x) => x.id !== id));
  const show = useCallback((message: ReactNode, tone: Tone = "neutral") => {
    const id = ++next;
    setItems((xs) => [...xs.slice(-2), { id, message, tone }]);
    setTimeout(() => dismiss(id), tone === "error" ? 8000 : 4000);
  }, []);
  return (
    <Ctx.Provider value={show}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {items.map((t) => (
          <div key={t.id} className="toast" data-tone={t.tone}>
            <span className="dot" aria-hidden="true" style={{ alignSelf: "flex-start" }} />
            <span>{t.message}</span>
            <Button
              variant="ghost"
              size="sm"
              icon
              aria-label="Dismiss"
              onClick={() => dismiss(t.id)}
            >
              <Icon name="x" />
            </Button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}
