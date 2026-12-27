import { AlertTriangle } from "lucide-react";
import { createContext, useCallback, useContext, useId, useRef, useState, type ReactNode } from "react";
import { useI18n } from "../../i18n/context";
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
          <div className="p-[var(--ll-space-card-pad)] sm:p-6">
            <div className="flex items-start gap-3.5">
              <div
                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--ll-radius-control)] border shadow-[var(--ll-shadow-hair)] ${
                  isDanger
                    ? "border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] text-[var(--tone-danger-ink)]"
                    : "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                }`}
              >
                <AlertTriangle className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <h2 id={titleId} className="text-base font-semibold tracking-tight text-[var(--ll-ink)]">
                  {options.title}
                </h2>
                <p className="mt-1.5 text-sm leading-relaxed text-[var(--ll-ink-soft)]">
                  {options.description}
                </p>
              </div>
            </div>

            <div className="mt-6 flex items-center justify-end gap-2.5 border-t border-[var(--ll-border-subtle)] pt-4">
              <button
                type="button"
                onClick={() => handleClose(false)}
                className="ll-pressable rounded-[var(--ll-radius-control)] border border-[var(--ll-border)] bg-[var(--ll-paper)] px-4 py-2 text-xs font-medium text-[var(--ll-ink-soft)] shadow-[var(--ll-shadow-hair)] transition hover:border-[var(--ll-border-strong)] hover:bg-[var(--surface-hover)] hover:text-[var(--ll-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer"
              >
                {options.cancelLabel ?? t.confirm.cancel}
              </button>
              <button
                type="button"
                onClick={() => handleClose(true)}
                className={`ll-pressable rounded-[var(--ll-radius-control)] px-4 py-2 text-xs font-semibold shadow-[var(--ll-shadow-card)] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--ll-focus)] cursor-pointer ${
                  isDanger
                    ? "border border-[var(--tone-danger-border)] bg-[var(--badge-unread-bg)] text-white hover:brightness-95"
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
