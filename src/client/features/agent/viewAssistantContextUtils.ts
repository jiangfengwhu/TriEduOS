import { useEffect, useMemo, useState } from "react";
import type { AgentFocusedEntity } from "@shared/types";
import {
  useRegisterAssistantContext,
  type AssistantContextPatch,
} from "@/features/agent/GlobalAssistantContext";
import { MAX_MANUAL_ATTACHED_ENTITIES } from "@/lib/composer-commands";

export const VIEW_CONTEXT_DEFAULT_DEBOUNCE_MS = 180;
export const VIEW_CONTEXT_MAX_SUMMARY_LENGTH = 160;
export const VIEW_CONTEXT_MAX_ENTITIES = MAX_MANUAL_ATTACHED_ENTITIES; // 8

export const SENSITIVE_TEXT_PATTERNS: readonly RegExp[] = [
  /(?:密码|口令|认领码|重置码|临时密码|token|password|claim[_\s-]?code|reset[_\s-]?token)\s*[:：=]?\s*[A-Za-z0-9._-]{4,}/gi,
  /\b1[3-9]\d{9}\b/g, // 中国大陆手机号脱敏
];

export const SENSITIVE_META_KEY_REGEX =
  /(password|passwd|secret|token|claim|phone|mobile|tel|body|content|message|reset)/i;

/**
 * 对视图上下文动态文本（标题、搜索词、亮点、摘要等）执行空白归一化、敏感信息脱敏与定长截断。
 */
export function sanitizeViewAssistantContextText(
  raw: string | null | undefined,
  maxLength = 48,
): string {
  if (!raw) return "";
  let cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return "";
  for (const pattern of SENSITIVE_TEXT_PATTERNS) {
    cleaned = cleaned.replace(pattern, "[已脱敏]");
  }
  if (cleaned.length <= maxLength) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLength - 1)).trimEnd()}…`;
}

/**
 * 过滤实体元数据中的敏感键并对字符串值执行脱敏与截断，仅保留安全的标量字段。
 */
export function sanitizeViewEntityMetadata(
  meta?: Record<string, unknown>,
  maxValueLength = 64,
): Record<string, unknown> | undefined {
  if (!meta) return undefined;
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(meta)) {
    if (SENSITIVE_META_KEY_REGEX.test(key)) continue;
    if (typeof value === "string") {
      safe[key] = sanitizeViewAssistantContextText(value, maxValueLength);
    } else if (typeof value === "number" || typeof value === "boolean") {
      safe[key] = value;
    }
  }
  return Object.keys(safe).length > 0 ? safe : undefined;
}

export interface DedupeFocusedEntitiesOptions {
  maxCount?: number;
  maxLabelLength?: number;
  maxSublabelLength?: number;
  includeMetadata?: boolean;
}

/**
 * 对聚焦实体列表执行按 `${type}:${id}` 去重、文本脱敏截断与上限封顶。
 */
export function dedupeAndCapFocusedEntities(
  items: readonly (AgentFocusedEntity | null | undefined)[],
  options?: DedupeFocusedEntitiesOptions,
): AgentFocusedEntity[] {
  const maxCount = options?.maxCount ?? VIEW_CONTEXT_MAX_ENTITIES;
  if (maxCount <= 0) return [];
  const maxLabelLength = options?.maxLabelLength ?? 48;
  const maxSublabelLength = options?.maxSublabelLength ?? 48;
  const includeMetadata = options?.includeMetadata ?? false;

  const seen = new Set<string>();
  const result: AgentFocusedEntity[] = [];

  for (const item of items) {
    if (!item) continue;
    const id = item.id?.trim();
    const label = sanitizeViewAssistantContextText(item.label, maxLabelLength);
    if (!id || !label) continue;
    const key = `${item.type}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const sublabel = sanitizeViewAssistantContextText(item.sublabel, maxSublabelLength);
    const metadata = includeMetadata ? sanitizeViewEntityMetadata(item.metadata) : undefined;
    result.push({
      type: item.type,
      id,
      label,
      ...(sublabel ? { sublabel } : {}),
      ...(metadata ? { metadata } : {}),
    });
    if (result.length >= maxCount) break;
  }

  return result;
}

export function areStringArraysEqual(
  a?: readonly string[],
  b?: readonly string[],
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function areMetadataRecordsShallowEqual(
  a?: Record<string, unknown>,
  b?: Record<string, unknown>,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || !Object.is(a[key], b[key])) {
      return false;
    }
  }
  return true;
}

export function areFocusedEntitiesEqual(
  a?: readonly AgentFocusedEntity[],
  b?: readonly AgentFocusedEntity[],
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (
      a[i].type !== b[i].type ||
      a[i].id !== b[i].id ||
      a[i].label !== b[i].label ||
      a[i].sublabel !== b[i].sublabel ||
      !areMetadataRecordsShallowEqual(a[i].metadata, b[i].metadata)
    ) {
      return false;
    }
  }
  return true;
}

export function areAssistantContextPatchesShallowEqual(
  prev: AssistantContextPatch | null,
  next: AssistantContextPatch | null,
): boolean {
  if (prev === next) return true;
  if (!prev || !next) return false;
  return (
    prev.sectionLabel === next.sectionLabel &&
    prev.classId === next.classId &&
    prev.classNameLabel === next.classNameLabel &&
    prev.contextSummary === next.contextSummary &&
    prev.isExamLocked === next.isExamLocked &&
    areFocusedEntitiesEqual(prev.entities, next.entities) &&
    areStringArraysEqual(prev.quickPrompts, next.quickPrompts) &&
    areStringArraysEqual(prev.prioritySlashIntents, next.prioritySlashIntents)
  );
}

/**
 * 通用视图级 AI 助手上下文防抖注册 Hook：
 * - 通过纯函数 `buildPatch` 计算最新视图上下文补丁；
 * - 使用浅比较（含实体 `metadata`、`quickPrompts` 与 `prioritySlashIntents`）避免无效重注册；
 * - 在 `debounceMs`（默认 180ms）防抖后提交到 `useRegisterAssistantContext(..., "view")`。
 */
export function useDebouncedViewAssistantContext<TInput>(
  input: TInput | null,
  buildPatch: (input: TInput) => AssistantContextPatch,
  debounceMs = VIEW_CONTEXT_DEFAULT_DEBOUNCE_MS,
): void {
  const nextPatch = useMemo<AssistantContextPatch | null>(
    () => (input ? buildPatch(input) : null),
    [buildPatch, input],
  );

  const [debouncedPatch, setDebouncedPatch] = useState<AssistantContextPatch | null>(() => nextPatch);

  useEffect(() => {
    if (areAssistantContextPatchesShallowEqual(debouncedPatch, nextPatch)) {
      return;
    }
    const timer = setTimeout(() => {
      setDebouncedPatch((prev) =>
        areAssistantContextPatchesShallowEqual(prev, nextPatch) ? prev : nextPatch,
      );
    }, debounceMs);
    return () => clearTimeout(timer);
  }, [debounceMs, debouncedPatch, nextPatch]);

  useRegisterAssistantContext(debouncedPatch, "view");
}
