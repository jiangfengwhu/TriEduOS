import { AlertTriangle } from "lucide-react";
import { createContext, useCallback, useContext, useId, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../../i18n/context";
import { DividerRule } from "../looseleaf";
import { Dialog } from "./Dialog";

export interface ConfirmOptions {
  title: string;
  description: string;
  confirmLabel?: string;
  cancelLabel?: string;
  variant?: "danger" | "primary";
}

interface ConfirmContextValue {
  confirm: (options: ConfirmOptions) => Promise<boolean>;
}

const ConfirmContext = createContext<ConfirmContextValue | null>(null);

export function ConfirmProvider({ children }: { children: ReactNode }) {
  const { t } = useI18n();
  const titleId = useId();
  const [options, setOptions] = useState<ConfirmOptions | null>(null);
  const resolverRef = useRef<((value: boolean) => void) | null>(null);

  const confirm = useCallback((nextOptions: ConfirmOptions): Promise<boolean> => {
    if (resolverRef.current) {
      resolverRef.current(false);
    }
    setOptions(nextOptions);
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve;
    });
  }, []);

  const handleClose = useCallback((accepted: boolean) => {
    const resolve = resolverRef.current;
    resolverRef.current = null;
    setOptions(null);
    resolve?.(accepted);
  }, []);

  const isDanger = (options?.variant ?? "danger") === "danger";

  return (
    <ConfirmContext value={{ confirm }}>
      {children}
      <Dialog
        open={Boolean(options)}
        onClose={() => handleClose(false)}
        role="alertdialog"
        labelledBy={titleId}
        zIndexClassName="z-[60]"
        maxWidthClassName="max-w-md"
      >
        {options && (
          <div className="p-6">
            <div className="flex items-start gap-3.5">
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                  isDanger
                    ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                    : "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                }`}
              >
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 id={titleId} className="text-base font-semibold tracking-tight text-[var(--ink-primary)]">
                  {options.title}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--ink-secondary)]">
                  {options.description}
                </p>
              </div>
            </div>

            <DividerRule className="mt-6 mb-4" />
            <div className="flex items-center justify-end gap-2.5">
              <button
                type="button"
                onClick={() => handleClose(false)}
                className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                {options.cancelLabel ?? t.confirm.cancel}
              </button>
              <button
                type="button"
                onClick={() => handleClose(true)}
                className={`rounded-xl px-4 py-2 text-xs font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                  isDanger
                    ? "border border-[var(--tone-danger-border)] bg-[var(--tone-danger-ink)] text-[var(--ink-inverse)] hover:opacity-90"
                    : "k12-btn-primary text-white"
                }`}
              >
                {options.confirmLabel ?? t.confirm.confirm}
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </ConfirmContext>
  );
}

export function useConfirm(): (options: ConfirmOptions) => Promise<boolean> {
  const ctx = useContext(ConfirmContext);
  if (!ctx) {
    throw new Error("useConfirm must be used within a ConfirmProvider");
  }
  return ctx.confirm;
}
