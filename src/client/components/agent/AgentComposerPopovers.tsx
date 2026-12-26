import {
  AlertCircle,
  BookOpen,
  Check,
  ClipboardCheck,
  CornerDownLeft,
  FileText,
  GraduationCap,
  Library,
  Loader2,
  Megaphone,
  Search,
  Sparkles,
  Users,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import type { AgentFocusedEntity, Locale } from "../../../shared/types";
import { getEntityKey } from "../../lib/agent-store";
import {
  formatSlashCommandDisplay,
  getSearchEntityGroupLabel,
  mapSearchEntityTypeToAgentType,
  mapSearchItemToAgentEntity,
  MENTION_SEARCH_DEBOUNCE_MS,
  type SlashCommandItem,
} from "../../lib/composer-commands";
import { safeScrollIntoView } from "../../lib/motion";
import {
  searchGlobalEntities,
  type GlobalSearchEntityType,
  type GlobalSearchGroup,
  type GlobalSearchItem,
} from "../../lib/search-api";
import { isAbortError } from "../../lib/useAsyncResource";

function renderEntityTypeIcon(entityType: GlobalSearchEntityType): ReactNode {
  switch (entityType) {
    case "class":
      return <Users className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "student":
      return <GraduationCap className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "assignment":
      return <ClipboardCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "announcement":
      return <Megaphone className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "textbook":
      return <Library className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "lesson_plan":
      return <FileText className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "mistake":
      return <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
    case "course":
      return <BookOpen className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />;
  }
}

export function getMentionOptionId(
  prefix: string,
  item: Pick<GlobalSearchItem, "entityType" | "id">,
): string {
  return `${prefix}-option-${item.entityType}-${item.id}`;
}

export function getSlashOptionId(prefix: string, cmd: Pick<SlashCommandItem, "id">): string {
  return `${prefix}-option-${cmd.id}`;
}

export interface AgentMentionPopoverProps {
  query: string;
  groups: GlobalSearchGroup[];
  flatItems: GlobalSearchItem[];
  activeIndex: number;
  loading: boolean;
  error: string | null;
  attachedEntityKeys: ReadonlySet<string>;
  locale: Locale;
  listboxId?: string;
  optionIdPrefix?: string;
  onSelect: (item: GlobalSearchItem) => void;
  onHighlight: (index: number) => void;
  onClose: () => void;
}

/**
 * 全局输入框 `@` 跨实体实时检索浮层，按实体类型分组展示并支持键盘导航。
 */
export function AgentMentionPopover({
  query,
  groups,
  flatItems,
  activeIndex,
  loading,
  error,
  attachedEntityKeys,
  locale,
  listboxId,
  optionIdPrefix,
  onSelect,
  onHighlight,
  onClose,
}: AgentMentionPopoverProps) {
  const isEn = locale === "en";
  const generatedId = useId();
  const resolvedListboxId = listboxId ?? `agent-mention-listbox-${generatedId}`;
  const resolvedOptionPrefix = optionIdPrefix ?? resolvedListboxId;
  const trimmed = query.trim();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // 计算每条 item 在扁平列表中的全局下标，用于键盘上下键高亮同步
  const itemIndexMap = useMemo(() => {
    const map = new Map<string, number>();
    flatItems.forEach((item, idx) => {
      map.set(`${item.entityType}:${item.id}`, idx);
    });
    return map;
  }, [flatItems]);

  // 键盘上下切换时，使用 safeScrollIntoView 确保当前高亮项滚入可视区并遵守 prefers-reduced-motion
  useEffect(() => {
    const activeEl = optionRefs.current.get(activeIndex);
    safeScrollIntoView(activeEl, { block: "nearest" });
  }, [activeIndex, flatItems.length]);

  // 点击浮层及所属输入区之外的区域时自动收起浮层
  useEffect(() => {
    if (typeof document === "undefined") return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      const popoverEl = popoverRef.current;
      if (!target || !popoverEl) return;
      if (popoverEl.contains(target)) return;
      const scopeEl = popoverEl.closest("[data-agent-popover-scope]");
      if (scopeEl && scopeEl.contains(target)) return;
      if (
        typeof Element !== "undefined" &&
        target instanceof Element &&
        target.closest('[data-testid="agent-context-add-entity-btn"]')
      ) {
        return;
      }
      onCloseRef.current();
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, []);

  return (
    <div
      ref={popoverRef}
      id={resolvedListboxId}
      role="listbox"
      aria-label={isEn ? "Mention context entity" : "引用跨页面实体"}
      data-testid="agent-mention-popover"
      className="z-30 overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] shadow-lg"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-3 py-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink-secondary)]">
          <Search className="h-3 w-3 text-[var(--role-primary)]" aria-hidden="true" />
          <span>
            {isEn ? "Reference entity (@)" : "引用跨页实体（@）"}
          </span>
          {trimmed && (
            <span className="rounded bg-[var(--role-soft)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--role-soft-ink)]">
              @{trimmed}
            </span>
          )}
        </div>
        <div className="flex items-center gap-1.5">
          {loading && (
            <Loader2
              className="h-3 w-3 animate-spin text-[var(--role-primary)] motion-reduce:animate-none"
              aria-hidden="true"
            />
          )}
          <button
            type="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={onClose}
            aria-label={isEn ? "Close mention menu" : "关闭引用浮层"}
            className="rounded p-0.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <X className="h-3 w-3" />
          </button>
        </div>
      </div>

      <div className="max-h-60 overflow-y-auto p-1.5">
        {!trimmed ? (
          <p className="px-2.5 py-3 text-center text-xs text-[var(--ink-muted)]">
            {isEn
              ? "Type a keyword to search classes, students, assignments, announcements, textbooks, or lesson plans…"
              : "输入关键词实时检索班级、学生、作业、公告、教材或教案…"}
          </p>
        ) : error ? (
          <div
            role="alert"
            className="flex items-center gap-2 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2.5 py-2 text-xs text-[var(--tone-danger-ink)]"
          >
            <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            <span>{error}</span>
          </div>
        ) : loading && flatItems.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-4 text-xs text-[var(--ink-muted)]">
            <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" />
            <span>{isEn ? "Searching entities…" : "正在检索实体…"}</span>
          </div>
        ) : groups.length === 0 ? (
          <p className="px-2.5 py-3 text-center text-xs text-[var(--ink-muted)]">
            {isEn
              ? `No matching entities found for "${trimmed}"`
              : `未找到与「${trimmed}」匹配的实体`}
          </p>
        ) : (
          <div className="space-y-1.5">
            {groups.map((group) => (
              <div key={group.entityType} data-testid={`agent-mention-group-${group.entityType}`}>
                <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
                  {getSearchEntityGroupLabel(group.entityType, locale)}
                </p>
                <div className="space-y-0.5">
                  {group.items.map((item) => {
                    const flatIdx = itemIndexMap.get(`${item.entityType}:${item.id}`) ?? 0;
                    const isActive = flatIdx === activeIndex;
                    const mappedKey = getEntityKey({
                      type: mapSearchEntityTypeToAgentType(item.entityType),
                      id: item.id,
                    });
                    const isAlreadyAttached = attachedEntityKeys.has(mappedKey);
                    const displayTitle = isEn && item.titleEn ? item.titleEn : item.title;
                    const displaySub = isEn && item.subtitleEn ? item.subtitleEn : item.subtitle;

                    return (
                      <button
                        key={`${item.entityType}:${item.id}`}
                        id={getMentionOptionId(resolvedOptionPrefix, item)}
                        ref={(el) => {
                          if (el) {
                            optionRefs.current.set(flatIdx, el);
                          } else {
                            optionRefs.current.delete(flatIdx);
                          }
                        }}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        data-testid={`agent-mention-item-${item.entityType}-${item.id}`}
                        onMouseEnter={() => onHighlight(flatIdx)}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => onSelect(item)}
                        className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                          isActive
                            ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                            : "text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                        }`}
                      >
                        <div className="flex min-w-0 items-center gap-2">
                          <span
                            className={`flex h-6 w-6 shrink-0 items-center justify-center rounded-md border ${
                              isActive
                                ? "border-[var(--role-border)] bg-[var(--surface-card)] text-[var(--role-primary)]"
                                : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)]"
                            }`}
                          >
                            {renderEntityTypeIcon(item.entityType)}
                          </span>
                          <div className="min-w-0">
                            <p className="truncate font-medium">{displayTitle}</p>
                            {displaySub && (
                              <p className="truncate text-[10px] text-[var(--ink-muted)]">
                                {displaySub}
                              </p>
                            )}
                          </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-1.5">
                          {isAlreadyAttached && (
                            <span className="inline-flex items-center gap-0.5 rounded-full border border-[var(--tone-success-border)] bg-[var(--tone-success-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--tone-success-ink)]">
                              <Check className="h-2.5 w-2.5" aria-hidden="true" />
                              <span>{isEn ? "Attached" : "已挂载"}</span>
                            </span>
                          )}
                          {isActive && (
                            <CornerDownLeft
                              className="h-3 w-3 text-[var(--role-primary)]"
                              aria-hidden="true"
                            />
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-[var(--surface-border)] bg-[var(--surface-muted)]/40 px-3 py-1 text-[10px] text-[var(--ink-muted)]">
        <span>{isEn ? "↑↓ Navigate · Enter Attach" : "↑↓ 切换 · 回车挂载"}</span>
        <span>{isEn ? "Esc Close · Click outside" : "Esc 关闭 · 点击外部收起"}</span>
      </div>
    </div>
  );
}

export interface AgentSlashCommandPopoverProps {
  query: string;
  commands: SlashCommandItem[];
  activeIndex: number;
  locale: Locale;
  listboxId?: string;
  optionIdPrefix?: string;
  onSelect: (cmd: SlashCommandItem) => void;
  onHighlight: (index: number) => void;
  onClose: () => void;
}

/**
 * 角色感知 `/` 斜杠快捷指令面板。
 */
export function AgentSlashCommandPopover({
  query,
  commands,
  activeIndex,
  locale,
  listboxId,
  optionIdPrefix,
  onSelect,
  onHighlight,
  onClose,
}: AgentSlashCommandPopoverProps) {
  const isEn = locale === "en";
  const generatedId = useId();
  const resolvedListboxId = listboxId ?? `agent-slash-listbox-${generatedId}`;
  const resolvedOptionPrefix = optionIdPrefix ?? resolvedListboxId;
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const optionRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  // 键盘上下切换时，使用 safeScrollIntoView 确保当前高亮指令滚入可视区并遵守 prefers-reduced-motion
  useEffect(() => {
    const activeEl = optionRefs.current.get(activeIndex);
    safeScrollIntoView(activeEl, { block: "nearest" });
  }, [activeIndex, commands.length]);

  // 点击浮层及所属输入区之外的区域时自动收起指令浮层
  useEffect(() => {
    if (typeof document === "undefined") return;
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      const popoverEl = popoverRef.current;
      if (!target || !popoverEl) return;
      if (popoverEl.contains(target)) return;
      const scopeEl = popoverEl.closest("[data-agent-popover-scope]");
      if (scopeEl && scopeEl.contains(target)) return;
      onCloseRef.current();
    };
    document.addEventListener("pointerdown", handlePointerDown);
    return () => document.removeEventListener("pointerdown", handlePointerDown);
  }, []);

  return (
    <div
      ref={popoverRef}
      id={resolvedListboxId}
      role="listbox"
      aria-label={isEn ? "Slash commands" : "斜杠快捷指令"}
      data-testid="agent-slash-popover"
      className="z-30 overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] shadow-lg"
    >
      <div className="flex items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-3 py-1.5">
        <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--ink-secondary)]">
          <Sparkles className="h-3 w-3 text-[var(--role-primary)]" aria-hidden="true" />
          <span>{isEn ? "Quick Commands (/)" : "快捷指令（/）"}</span>
          {query.trim() && (
            <span className="rounded bg-[var(--role-soft)] px-1.5 py-0.2 font-mono text-[10px] text-[var(--role-soft-ink)]">
              /{query.trim()}
            </span>
          )}
        </div>
        <button
          type="button"
          onMouseDown={(e) => e.preventDefault()}
          onClick={onClose}
          aria-label={isEn ? "Close command menu" : "关闭指令面板"}
          className="rounded p-0.5 text-[var(--ink-muted)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
        >
          <X className="h-3 w-3" />
        </button>
      </div>

      <div className="max-h-60 overflow-y-auto p-1.5">
        {commands.length === 0 ? (
          <p className="px-2.5 py-3 text-center text-xs text-[var(--ink-muted)]">
            {isEn
              ? `No commands matching "/${query.trim()}"`
              : `没有匹配「/${query.trim()}」的角色指令`}
          </p>
        ) : (
          <div className="space-y-0.5">
            {commands.map((cmd, idx) => {
              const isActive = idx === activeIndex;
              return (
                <button
                  key={cmd.id}
                  id={getSlashOptionId(resolvedOptionPrefix, cmd)}
                  ref={(el) => {
                    if (el) {
                      optionRefs.current.set(idx, el);
                    } else {
                      optionRefs.current.delete(idx);
                    }
                  }}
                  type="button"
                  role="option"
                  aria-selected={isActive}
                  data-testid={`agent-slash-item-${cmd.id}`}
                  onMouseEnter={() => onHighlight(idx)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onSelect(cmd)}
                  className={`flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                    isActive
                      ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                      : "text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                  }`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="rounded-md border border-[var(--role-border)] bg-[var(--surface-card)] px-1.5 py-0.5 font-mono text-[11px] font-semibold text-[var(--role-primary)]">
                        {formatSlashCommandDisplay(cmd, locale)}
                      </span>
                      <span className="truncate text-xs font-semibold">
                        {isEn ? cmd.labelEn : cmd.labelZh}
                      </span>
                    </div>
                    <p className="mt-0.5 truncate text-[11px] text-[var(--ink-muted)]">
                      {isEn ? cmd.descriptionEn : cmd.descriptionZh}
                    </p>
                  </div>
                  {isActive && (
                    <CornerDownLeft
                      className="h-3.5 w-3.5 shrink-0 text-[var(--role-primary)]"
                      aria-hidden="true"
                    />
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="flex items-center justify-between border-t border-[var(--surface-border)] bg-[var(--surface-muted)]/40 px-3 py-1 text-[10px] text-[var(--ink-muted)]">
        <span>{isEn ? "↑↓ Navigate · Enter Apply" : "↑↓ 切换 · 回车应用"}</span>
        <span>{isEn ? "Esc Close · Click outside" : "Esc 关闭 · 点击外部收起"}</span>
      </div>
    </div>
  );
}

export interface AgentManualEntityPickerProps {
  open: boolean;
  locale: Locale;
  studentId?: string;
  attachedEntityKeys: ReadonlySet<string>;
  onAttachEntity: (entity: AgentFocusedEntity) => void;
  onClose: () => void;
}

/**
 * 上下文胶囊 `+` 按钮打开的跨实体检索浮层，复用同一 GET /api/search 接口与分组展示。
 */
export function AgentManualEntityPicker({
  open,
  locale,
  studentId,
  attachedEntityKeys,
  onAttachEntity,
  onClose,
}: AgentManualEntityPickerProps) {
  const isEn = locale === "en";
  const pickerId = useId();
  const listboxId = `agent-manual-entity-listbox-${pickerId}`;
  const [query, setQuery] = useState("");
  const [groups, setGroups] = useState<GlobalSearchGroup[]>([]);
  const [flatItems, setFlatItems] = useState<GlobalSearchItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const composingRef = useRef(false);
  const seqRef = useRef(0);

  useEffect(() => {
    if (!open) {
      setQuery("");
      setGroups([]);
      setFlatItems([]);
      setError(null);
      setActiveIndex(0);
      return;
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setGroups([]);
      setFlatItems([]);
      setLoading(false);
      setError(null);
      setActiveIndex(0);
      return;
    }

    const controller = new AbortController();
    const mySeq = ++seqRef.current;
    setLoading(true);
    setError(null);

    const timer = window.setTimeout(() => {
      void searchGlobalEntities(trimmed, {
        limit: 5,
        signal: controller.signal,
        ...(studentId ? { studentId } : {}),
      })
        .then((res) => {
          if (seqRef.current !== mySeq || controller.signal.aborted) return;
          setGroups(res.groups ?? []);
          setFlatItems(res.items ?? []);
          setActiveIndex(0);
        })
        .catch((err) => {
          if (isAbortError(err) || seqRef.current !== mySeq) return;
          setGroups([]);
          setFlatItems([]);
          setError(
            isEn ? "Failed to search entities. Please try again." : "实体检索失败，请稍后重试。",
          );
        })
        .finally(() => {
          if (seqRef.current === mySeq && !controller.signal.aborted) {
            setLoading(false);
          }
        });
    }, MENTION_SEARCH_DEBOUNCE_MS);

    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [open, query, isEn, studentId]);

  if (!open) return null;

  function handleSelect(item: GlobalSearchItem) {
    onAttachEntity(mapSearchItemToAgentEntity(item, locale));
    onClose();
  }

  function handleKeyDown(e: KeyboardEvent<HTMLInputElement>) {
    if (composingRef.current || e.nativeEvent.isComposing) return;
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (flatItems.length === 0) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % flatItems.length);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + flatItems.length) % flatItems.length);
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = flatItems[activeIndex];
      if (target) handleSelect(target);
    }
  }

  const activeOptionItem = flatItems[activeIndex];
  const activeDescendantId = activeOptionItem
    ? getMentionOptionId(listboxId, activeOptionItem)
    : undefined;

  return (
    <div
      data-testid="agent-manual-entity-picker"
      data-agent-popover-scope="true"
      className="border-b border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-2.5"
    >
      <div className="relative mb-2">
        <Search
          className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]"
          aria-hidden="true"
        />
        <input
          ref={inputRef}
          type="search"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={open}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendantId}
          data-testid="agent-manual-entity-search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleKeyDown}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onCompositionEnd={() => {
            composingRef.current = false;
          }}
          placeholder={
            isEn
              ? "Search class, student, assignment, announcement, textbook, or lesson plan…"
              : "搜索班级、学生、作业、公告、教材或教案以附加到上下文…"
          }
          className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] py-1.5 pr-8 pl-8 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
        />
        <button
          type="button"
          onClick={onClose}
          aria-label={isEn ? "Close entity picker" : "关闭实体选择器"}
          className="absolute top-1/2 right-2 -translate-y-1/2 rounded p-0.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <AgentMentionPopover
        query={query}
        groups={groups}
        flatItems={flatItems}
        activeIndex={activeIndex}
        loading={loading}
        error={error}
        attachedEntityKeys={attachedEntityKeys}
        locale={locale}
        listboxId={listboxId}
        optionIdPrefix={listboxId}
        onSelect={handleSelect}
        onHighlight={setActiveIndex}
        onClose={onClose}
      />
    </div>
  );
}
