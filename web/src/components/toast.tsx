import { createContext, useCallback, useContext, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { s } from "../strings";
import { StatusBadge } from "./status-badge";

interface Toast {
  id: number;
  tone: "ok" | "error";
  text: string;
  action?: ToastAction;
}

/** A link-like button at the end of a toast, such as "View". */
export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastApi {
  success: (text: string, action?: ToastAction) => void;
  error: (text: string, action?: ToastAction) => void;
}

const Ctx = createContext<ToastApi | null>(null);
let nextId = 1;

/**
 * Result messages at the bottom right: a status word and a sentence, gone
 * after a few seconds (errors stay longer) or when dismissed.
 */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);

  const dismiss = useCallback((id: number) => setToasts((t) => t.filter((x) => x.id !== id)), []);
  const push = useCallback(
    (tone: Toast["tone"], text: string, action?: ToastAction) => {
      const id = nextId++;
      setToasts((t) => [...t, { id, tone, text, action }]);
      setTimeout(() => dismiss(id), tone === "error" ? 9000 : 5000);
    },
    [dismiss],
  );

  const api = useMemo<ToastApi>(() => ({ success: (t, a) => push("ok", t, a), error: (t, a) => push("error", t, a) }), [push]);

  return (
    <Ctx.Provider value={api}>
      {children}
      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => (
          <div key={t.id} className={`toast ${t.tone}`}>
            <StatusBadge outcome={t.tone === "ok" ? "succeeded" : "failed"} />
            <span className="grow">{t.text}</span>
            {t.action && (
              <button
                type="button"
                className="btn link"
                onClick={() => {
                  t.action?.onClick();
                  dismiss(t.id);
                }}
              >
                {t.action.label}
              </button>
            )}
            <button type="button" className="toast-x" aria-label={s.ui.toast.dismiss} onClick={() => dismiss(t.id)}>
              ✕
            </button>
          </div>
        ))}
      </div>
    </Ctx.Provider>
  );
}

export function useToast(): ToastApi {
  const api = useContext(Ctx);
  if (!api) throw new Error("useToast needs a ToastProvider");
  return api;
}
