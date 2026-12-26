import { Check, Keyboard, Sigma, Type } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { MathfieldElementInstance } from "../../types/mathlive";

export interface MathFormulaInputProps {
  value: string;
  onChange: (latex: string, mathJson?: string) => void;
  onInsert?: (wrappedLatex: string) => void;
  placeholder?: string;
  locale?: "zh-CN" | "en";
  disabled?: boolean;
  compact?: boolean;
  defaultMode?: "visual" | "text";
}

const QUICK_SYMBOLS: Array<{ label: string; latex: string; titleZh: string; titleEn: string }> = [
  { label: "a/b", latex: "\\frac{#0}{#?}", titleZh: "分数", titleEn: "Fraction" },
  { label: "√x", latex: "\\sqrt{#0}", titleZh: "根号", titleEn: "Square root" },
  { label: "x²", latex: "^{2}", titleZh: "平方", titleEn: "Square" },
  { label: "xₙ", latex: "_{#0}", titleZh: "下标", titleEn: "Subscript" },
  { label: "±", latex: "\\pm ", titleZh: "正负号", titleEn: "Plus-minus" },
  { label: "π", latex: "\\pi ", titleZh: "圆周率", titleEn: "Pi" },
  { label: "∑", latex: "\\sum_{i=1}^{n}", titleZh: "求和", titleEn: "Summation" },
  { label: "→", latex: "\\ce{->}", titleZh: "化学反应箭头", titleEn: "Reaction arrow" },
  { label: "H₂O", latex: "\\ce{2H2 + O2 -> 2H2O}", titleZh: "化学方程式模板", titleEn: "Chem eq" },
];

let mathliveLoaded = false;

async function ensureMathliveReady(): Promise<void> {
  if (mathliveLoaded) return;
  const mod = await import("mathlive");
  // Self-hosted fonts & sounds copied to public/mathlive/ so desktop & mobile never hit 404
  if (mod.MathfieldElement) {
    mod.MathfieldElement.fontsDirectory = "/mathlive/fonts";
    mod.MathfieldElement.soundsDirectory = "/mathlive/sounds";
  }
  mathliveLoaded = true;
}

export default function MathFormulaInput({
  value,
  onChange,
  onInsert,
  placeholder,
  locale = "zh-CN",
  disabled = false,
  compact = false,
  defaultMode = "visual",
}: MathFormulaInputProps) {
  const isEn = locale === "en";
  const [mode, setMode] = useState<"visual" | "text">(defaultMode);
  const [ready, setReady] = useState(mathliveLoaded);
  const fieldRef = useRef<MathfieldElementInstance | null>(null);

  useEffect(() => {
    let active = true;
    void ensureMathliveReady().then(() => {
      if (active) setReady(true);
    });
    return () => {
      active = false;
    };
  }, []);

  // Keep <math-field> value in sync with external value changes
  useEffect(() => {
    const el = fieldRef.current;
    if (!el || !ready || mode !== "visual") return;
    if (el.value !== value) {
      el.value = value;
    }
  }, [value, ready, mode]);

  // Attach native input listener on custom element
  useEffect(() => {
    const el = fieldRef.current;
    if (!el || !ready || mode !== "visual") return;

    const handleInput = () => {
      const nextLatex = el.value ?? "";
      let mathJson: string | undefined;
      try {
        mathJson = el.getValue?.("math-json");
      } catch {
        mathJson = undefined;
      }
      onChange(nextLatex, mathJson);
    };

    el.addEventListener("input", handleInput);
    return () => {
      el.removeEventListener("input", handleInput);
    };
  }, [ready, mode, onChange]);

  function handleQuickSymbol(latex: string) {
    if (disabled) return;
    if (mode === "visual" && fieldRef.current && ready) {
      fieldRef.current.focus();
      fieldRef.current.insert(latex);
      const nextLatex = fieldRef.current.value ?? "";
      onChange(nextLatex);
    } else {
      const clean = latex.replace(/#0|#\?/g, "");
      onChange(`${value}${clean}`);
    }
  }

  return (
    <div
      className={`rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/40 ${
        compact ? "p-2" : "p-3"
      }`}
    >
      <div className="mb-2 flex flex-wrap items-center justify-between gap-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--role-soft-ink)]">
          <Sigma className="h-3.5 w-3.5 text-[var(--role-soft-ink)]" />
          <span>{isEn ? "Visual Formula Editor" : "可视化公式键盘"}</span>
        </div>

        <div className="flex items-center gap-1">
          <button
            type="button"
            disabled={disabled}
            onClick={() => setMode((m) => (m === "visual" ? "text" : "visual"))}
            className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)] disabled:opacity-50"
          >
            {mode === "visual" ? (
              <>
                <Type className="h-3 w-3" />
                <span>{isEn ? "Plain LaTeX" : "切换纯文本"}</span>
              </>
            ) : (
              <>
                <Keyboard className="h-3 w-3" />
                <span>{isEn ? "Visual Mode" : "切换公式键盘"}</span>
              </>
            )}
          </button>

          {onInsert && (
            <button
              type="button"
              disabled={disabled || !value.trim()}
              onClick={() => onInsert(`$${value.trim()}$`)}
              className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-0.5 text-[11px] font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
            >
              <Check className="h-3 w-3" />
              <span>{isEn ? "Insert" : "插入公式"}</span>
            </button>
          )}
        </div>
      </div>

      {/* Quick STEM symbol chips */}
      <div className="mb-2 flex flex-wrap gap-1">
        {QUICK_SYMBOLS.map((sym) => (
          <button
            key={sym.label}
            type="button"
            disabled={disabled}
            title={isEn ? sym.titleEn : sym.titleZh}
            onClick={() => handleQuickSymbol(sym.latex)}
            className="rounded-md border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-primary)] shadow-2xs transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] disabled:opacity-50"
          >
            {sym.label}
          </button>
        ))}
      </div>

      {mode === "visual" ? (
        ready ? (
          <math-field
            ref={fieldRef}
            read-only={disabled || undefined}
            math-virtual-keyboard-policy="auto"
            className="block w-full rounded-lg border border-[var(--role-border)] bg-[var(--surface-input)] px-3 py-2 text-base text-[var(--ink-primary)] shadow-inner focus-within:border-[var(--role-primary)] focus-within:bg-[var(--surface-input-focus)] focus-within:ring-2 focus-within:ring-[var(--role-border)]"
            style={{ minHeight: compact ? "38px" : "46px" }}
          />
        ) : (
          <div className="flex h-11 items-center justify-center rounded-lg border border-[var(--role-border)] bg-[var(--surface-input)] text-xs text-[var(--ink-muted)]">
            {isEn ? "Loading formula keyboard..." : "正在按需加载公式键盘…"}
          </div>
        )
      ) : (
        <input
          type="text"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          placeholder={
            placeholder ||
            (isEn
              ? "Enter LaTeX e.g. \\frac{1}{2} or x^2 + 2x + 1"
              : "输入 LaTeX，例如 \\frac{1}{2} 或 \\ce{2H2 + O2 -> 2H2O}")
          }
          className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 font-mono text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
        />
      )}
    </div>
  );
}
