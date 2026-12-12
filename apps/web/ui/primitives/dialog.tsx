import "./dialog.css";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Button } from "./button.tsx";

export interface DialogProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly title: ReactNode;
  readonly description?: ReactNode | undefined;
  /** Buttons; a submit button submits `onSubmit`. */
  readonly footer: ReactNode;
  readonly onSubmit?: (() => void | Promise<void>) | undefined;
  readonly children?: ReactNode | undefined;
}

export function Dialog({
  open,
  onClose,
  title,
  description,
  footer,
  onSubmit,
  children,
}: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void onSubmit?.();
  };
  return (
    <dialog
      ref={ref}
      className="dlg"
      aria-labelledby={`${id}-t`}
      aria-describedby={description ? `${id}-d` : undefined}
      onClose={onClose}
    >
      <form onSubmit={submit}>
        <div className="dlg-body">
          <h2 className="dlg-title" id={`${id}-t`}>
            {title}
          </h2>
          {description && (
            <p className="dlg-desc" id={`${id}-d`}>
              {description}
            </p>
          )}
          {children}
        </div>
        <div className="dlg-foot">{footer}</div>
      </form>
    </dialog>
  );
}

export interface ConfirmOptions {
  readonly title: string;
  readonly description: ReactNode;
  readonly confirmLabel: string;
  readonly danger?: boolean | undefined;
}

/** `confirm(options)` opens a dialog and resolves to whether the user confirmed. Render `dialog`. */
export function useConfirm(): {
  readonly dialog: ReactNode;
  readonly confirm: (o: ConfirmOptions) => Promise<boolean>;
} {
  const [state, setState] = useState<ConfirmOptions & { resolve: (ok: boolean) => void }>();
  const confirm = useCallback(
    (o: ConfirmOptions) => new Promise<boolean>((resolve) => setState({ ...o, resolve })),
    [],
  );
  const done = (ok: boolean) => {
    state?.resolve(ok);
    setState(undefined);
  };
  const dialog = (
    <Dialog
      open={state !== undefined}
      onClose={() => done(false)}
      onSubmit={() => done(true)}
      title={state?.title ?? ""}
      description={state?.description}
      footer={
        <>
          <Button onClick={() => done(false)}>Cancel</Button>
          <Button type="submit" variant={state?.danger ? "danger-solid" : "primary"} autoFocus>
            {state?.confirmLabel}
          </Button>
        </>
      }
    />
  );
  return { dialog, confirm };
}
