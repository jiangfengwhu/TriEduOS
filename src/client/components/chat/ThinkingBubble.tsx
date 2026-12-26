import { Bot } from "lucide-react";

interface ThinkingBubbleProps {
  label: string;
  accent?: "emerald" | "indigo" | "amber";
}

export function ThinkingBubble({ label, accent = "emerald" }: ThinkingBubbleProps) {
  const avatarCls =
    accent === "emerald"
      ? "bg-emerald-100 text-emerald-700"
      : accent === "amber"
        ? "bg-[var(--role-primary)] text-white"
        : "bg-[var(--role-primary)] text-white";
  const bubbleCls =
    accent === "emerald"
      ? "border-emerald-100 bg-emerald-50/50 text-emerald-800"
      : accent === "amber"
        ? "border-[var(--surface-border)] bg-[var(--parent-card-sub)] text-[var(--parent-soft-pill-ink)]"
        : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]";
  const dotCls =
    accent === "emerald"
      ? "bg-emerald-500"
      : accent === "amber"
        ? "bg-[var(--role-primary)]"
        : "bg-[var(--role-primary)]";

  return (
    <div className="flex items-start gap-3" role="status" aria-live="polite">
      <div
        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${avatarCls}`}
      >
        <Bot className="h-4 w-4" />
      </div>
      <div
        className={`inline-flex items-center gap-2.5 rounded-2xl border px-4 py-3 text-xs font-medium ${bubbleCls}`}
      >
        <span className="inline-flex items-center gap-1">
          <span className={`h-1.5 w-1.5 animate-bounce rounded-full ${dotCls}`} />
          <span
            className={`h-1.5 w-1.5 animate-bounce rounded-full ${dotCls}`}
            style={{ animationDelay: "120ms" }}
          />
          <span
            className={`h-1.5 w-1.5 animate-bounce rounded-full ${dotCls}`}
            style={{ animationDelay: "240ms" }}
          />
        </span>
        <span>{label}</span>
      </div>
    </div>
  );
}
