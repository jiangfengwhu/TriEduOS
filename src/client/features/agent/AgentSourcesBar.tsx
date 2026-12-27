import { useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  ChevronDown,
  ChevronUp,
  ClipboardList,
  FileText,
  GitBranch,
  Link2,
  Megaphone,
  NotebookPen,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import type { AgentSourcePillItem } from "./agentCitations";

export interface AgentSourcesBarProps {
  sources: readonly AgentSourcePillItem[];
  onSelectSource?: (source: AgentSourcePillItem) => void;
}

function renderSourceIcon(entityType: string) {
  switch (entityType.toLowerCase()) {
    case "textbook":
    case "chapter":
      return <BookOpen className="size-3.5 shrink-0 text-ink-you" aria-hidden="true" />;
    case "courseware":
      return <FileText className="size-3.5 shrink-0 text-ink-you" aria-hidden="true" />;
    case "assignment":
    case "submission":
      return <ClipboardList className="size-3.5 shrink-0 text-marker" aria-hidden="true" />;
    case "mistake":
      return <NotebookPen className="size-3.5 shrink-0 text-red" aria-hidden="true" />;
    case "knowledge_node":
      return <GitBranch className="size-3.5 shrink-0 text-green" aria-hidden="true" />;
    case "announcement":
      return <Megaphone className="size-3.5 shrink-0 text-marker" aria-hidden="true" />;
    case "student":
    case "class":
      return <Users className="size-3.5 shrink-0 text-ink-you" aria-hidden="true" />;
    default:
      return <Link2 className="size-3.5 shrink-0 text-ink-muted" aria-hidden="true" />;
  }
}

export function AgentSourcesBar({ sources, onSelectSource }: AgentSourcesBarProps) {
  const [previewExpanded, setPreviewExpanded] = useState(false);

  if (!sources || sources.length === 0) {
    return null;
  }

  const hasPreviewableDetails = sources.some(
    (s) => Boolean(s.snippet?.trim()) || Boolean(s.sublabel?.trim()),
  );

  return (
    <div
      className="mt-2.5 border-t border-line-soft pt-2"
      data-agent-sources-bar="true"
      aria-label="参考来源"
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-ink-muted">
          <BookOpen className="size-3.5 text-ink-you" aria-hidden="true" />
          <span>参考来源（{sources.length}）</span>
        </span>
        {hasPreviewableDetails ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-6 gap-1 px-1.5 text-xs text-ink-muted"
            aria-expanded={previewExpanded}
            onClick={() => setPreviewExpanded((prev) => !prev)}
          >
            {previewExpanded ? (
              <>
                <ChevronUp className="size-3.5" aria-hidden="true" />
                <span>收起摘要</span>
              </>
            ) : (
              <>
                <ChevronDown className="size-3.5" aria-hidden="true" />
                <span>展开摘要</span>
              </>
            )}
          </Button>
        ) : null}
      </div>

      <div className="flex flex-wrap gap-1.5" role="list">
        {sources.map((source) => {
          const isClickable = source.navigable && Boolean(onSelectSource);
          const pageBadge =
            typeof source.pageNumber === "number" && source.pageNumber > 0
              ? `第 ${source.pageNumber} 页`
              : null;

          if (!isClickable) {
            return (
              <span
                key={source.id}
                role="listitem"
                data-source-pill="readonly"
                data-entity-type={source.entityType}
                className="inline-flex max-w-full items-center gap-1.5 rounded-sm border border-line-soft bg-paper-shade/55 px-2.5 py-1 text-xs text-ink-muted"
                title={source.sublabel ? `${source.label} · ${source.sublabel}` : source.label}
              >
                {renderSourceIcon(source.entityType)}
                <span className="max-w-[14rem] truncate">{source.label}</span>
                {pageBadge ? (
                  <span className="shrink-0 text-xs text-ink-muted">· {pageBadge}</span>
                ) : null}
              </span>
            );
          }

          return (
            <HoverCard key={source.id} openDelay={180} closeDelay={100}>
              <HoverCardTrigger asChild>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  role="listitem"
                  data-source-pill="navigable"
                  data-entity-type={source.entityType}
                  data-entity-id={source.entityId}
                  data-target-tab={source.targetTab ?? ""}
                  aria-label={`查看参考来源：${source.kindLabel} ${source.label}${pageBadge ? `（${pageBadge}）` : ""}`}
                  onClick={() => onSelectSource?.(source)}
                  className="inline-flex h-auto max-w-full cursor-pointer items-center gap-1.5 rounded-sm border border-line bg-paper px-2.5 py-1 text-xs font-medium text-ink transition-colors hover:border-ink-you hover:bg-paper-shade/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {renderSourceIcon(source.entityType)}
                  <span className="max-w-[14rem] truncate">{source.label}</span>
                  {pageBadge ? (
                    <span className="shrink-0 text-xs text-ink-muted">· {pageBadge}</span>
                  ) : null}
                  <ArrowUpRight className="size-3 shrink-0 text-ink-muted" aria-hidden="true" />
                </Button>
              </HoverCardTrigger>
              <HoverCardContent
                stock="slip"
                tilt={false}
                align="start"
                seed={`citation-preview-${source.id}`}
                className="w-72 space-y-2 p-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <Badge variant="secondary" className="text-xs font-normal">
                    {source.kindLabel}
                  </Badge>
                  {pageBadge ? (
                    <span className="text-xs text-ink-muted">{pageBadge}</span>
                  ) : null}
                </div>
                <p className="font-hand text-sm font-bold leading-snug text-ink">{source.label}</p>
                {source.sublabel ? (
                  <p className="text-xs text-ink-muted">{source.sublabel}</p>
                ) : null}
                {source.snippet ? (
                  <p className="rounded-sm border border-line-soft bg-paper-shade/45 px-2.5 py-1.5 text-xs leading-relaxed text-ink">
                    {source.snippet}
                  </p>
                ) : null}
                <p className="inline-flex items-center gap-1 text-xs font-medium text-ink-you">
                  <ArrowUpRight className="size-3.5" aria-hidden="true" />
                  <span>点击胶囊直达对应页面核验</span>
                </p>
              </HoverCardContent>
            </HoverCard>
          );
        })}
      </div>

      {previewExpanded && hasPreviewableDetails ? (
        <div
          className="mt-2 space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/40 p-2.5"
          data-agent-sources-preview-list="true"
        >
          {sources.map((source) => (
            <div
              key={`preview-${source.id}`}
              className="flex flex-wrap items-start justify-between gap-2 border-b border-line-soft/70 pb-1.5 last:border-b-0 last:pb-0"
            >
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" className="text-xs font-normal">
                    {source.kindLabel}
                  </Badge>
                  <span className="text-xs font-medium text-ink">{source.label}</span>
                  {source.sublabel ? (
                    <span className="text-xs text-ink-muted">· {source.sublabel}</span>
                  ) : null}
                </div>
                {source.snippet ? (
                  <p className="text-xs leading-relaxed text-ink-muted">{source.snippet}</p>
                ) : null}
              </div>
              {source.navigable && onSelectSource ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="h-6 shrink-0 gap-1 px-2 text-xs text-ink-you"
                  onClick={() => onSelectSource(source)}
                >
                  <span>查看原文</span>
                  <ArrowUpRight className="size-3" aria-hidden="true" />
                </Button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
