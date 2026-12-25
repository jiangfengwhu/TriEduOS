import { Keyboard, Sparkles, X } from "lucide-react";
import { useId } from "react";
import type { WorkspaceRole } from "../../shared/types";
import { useI18n } from "../i18n/context";
import { Badge } from "./ui/Badge";
import { Dialog } from "./ui/Dialog";

export interface ShortcutHelpModalProps {
  open: boolean;
  onClose: () => void;
  role: WorkspaceRole;
}

interface ShortcutRow {
  keys: string[];
  description: string;
}

/**
 * 判断键盘事件触发目标是否处于可编辑输入态（input/textarea/select/contentEditable）。
 * 处于输入态时必须禁止触发单键快捷键（例如 ?）。
 */
export function isEditableShortcutTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== "object") return false;
  const el = target as {
    tagName?: unknown;
    isContentEditable?: unknown;
    getAttribute?: (name: string) => string | null;
    closest?: (selector: string) => unknown;
  };
  const tagName = typeof el.tagName === "string" ? el.tagName.toUpperCase() : "";
  if (tagName === "INPUT" || tagName === "TEXTAREA" || tagName === "SELECT") {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  if (typeof el.getAttribute === "function") {
    const contentEditable = el.getAttribute("contenteditable");
    if (contentEditable === "" || contentEditable === "true" || contentEditable === "plaintext-only") {
      return true;
    }
  }
  if (typeof el.closest === "function") {
    if (el.closest("[contenteditable='true'], [contenteditable=''], [role='textbox']")) {
      return true;
    }
  }
  return false;
}

/**
 * 全站快捷键帮助模态框（非输入态按 ? 或点击顶栏帮助图标呼出，按 Esc 关闭）。
 * 覆盖核心快捷键并提供教师/学生/家长三端差异化高效使用提示。
 */
export function ShortcutHelpModal({ open, onClose, role }: ShortcutHelpModalProps) {
  const { t } = useI18n();
  const titleId = useId();

  const groups: Array<{ title: string; rows: ShortcutRow[] }> = [
    {
      title: t.shortcutHelp.groupSearch,
      rows: [
        { keys: ["⌘", "K"], description: t.shortcutHelp.openCommandCenter },
        { keys: ["Ctrl", "K"], description: t.shortcutHelp.openCommandCenter },
        { keys: ["↑", "↓"], description: t.shortcutHelp.navigateList },
        { keys: ["↵"], description: t.shortcutHelp.confirmSelection },
      ],
    },
    {
      title: t.shortcutHelp.groupAgent,
      rows: [
        { keys: ["⌘", "J"], description: t.shortcutHelp.openAiAssistant },
        { keys: ["Ctrl", "J"], description: t.shortcutHelp.openAiAssistant },
      ],
    },
    {
      title: t.shortcutHelp.groupNavigation,
      rows: [
        { keys: ["?"], description: t.shortcutHelp.openShortcutHelp },
        { keys: ["Esc"], description: t.shortcutHelp.closeOverlay },
      ],
    },
  ];

  const roleTip =
    role === "teacher"
      ? t.shortcutHelp.roleTipTeacher
      : role === "student"
        ? t.shortcutHelp.roleTipStudent
        : t.shortcutHelp.roleTipParent;

  return (
    <Dialog
      open={open}
      onClose={onClose}
      labelledBy={titleId}
      zIndexClassName="z-[66]"
      maxWidthClassName="max-w-lg"
    >
      <div data-testid="shortcut-help-modal" className="flex max-h-[85vh] flex-col">
        {/* 顶部标题栏 */}
        <div className="flex items-start justify-between gap-3 border-b border-[var(--surface-border)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
              <Keyboard className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <div className="flex items-center gap-2">
                <h2 id={titleId} className="text-sm font-semibold text-[var(--ink-primary)]">
                  {t.shortcutHelp.title}
                </h2>
                <Badge variant="role" className="text-[10px]">
                  {t.roles[role]}
                </Badge>
              </div>
              <p className="mt-0.5 text-xs text-[var(--ink-muted)]">{t.shortcutHelp.subtitle}</p>
            </div>
          </div>
          <button
            type="button"
            data-testid="shortcut-help-close-btn"
            onClick={onClose}
            aria-label={t.shortcutHelp.closeBtn}
            className="rounded-lg p-1.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* 快捷键分组内容 */}
        <div className="k12-scroll-area space-y-4 overflow-y-auto px-5 py-4">
          {groups.map((group) => (
            <section key={group.title}>
              <h3 className="mb-2 text-[11px] font-semibold tracking-wide text-[var(--ink-muted)] uppercase">
                {group.title}
              </h3>
              <ul className="divide-y divide-[var(--surface-border)] rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)]">
                {group.rows.map((row) => (
                  <li
                    key={`${group.title}-${row.keys.join("+")}`}
                    className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs"
                  >
                    <span className="text-[var(--ink-secondary)]">{row.description}</span>
                    <span className="inline-flex shrink-0 items-center gap-1">
                      {row.keys.map((k, idx) => (
                        <kbd
                          key={`${k}-${idx}`}
                          className="inline-flex min-w-[22px] items-center justify-center rounded-md border border-[var(--surface-border)] bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[11px] font-medium text-[var(--ink-primary)] shadow-2xs"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ))}

          {/* 三端角色差异化技巧提示 */}
          <div className="rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/70 p-3.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--role-soft-ink)]">
              <Sparkles className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              <span>{t.shortcutHelp.roleTipTitle}</span>
            </div>
            <p className="mt-1 text-xs leading-relaxed text-[var(--ink-secondary)]">{roleTip}</p>
          </div>
        </div>

        {/* 底部提示 */}
        <div className="flex items-center justify-between border-t border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-5 py-2.5 text-[11px] text-[var(--ink-muted)]">
          <span>{t.shortcutHelp.footerHint}</span>
          <kbd className="rounded border border-[var(--surface-border)] bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-[10px]">
            ESC
          </kbd>
        </div>
      </div>
    </Dialog>
  );
}
