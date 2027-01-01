import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
} from "react";
import { useI18nNamespace } from "@/i18n/context";
import {
  BookOpen,
  Building2,
  Check,
  ChevronDown,
  Copy,
  Layers,
  Loader2,
  MessageSquareQuote,
  Pencil,
  Pin,
  Plus,
  Search,
  Trash2,
  User,
  X,
} from "lucide-react";
import type {
  AssignmentItem,
  AssignmentRubricItem,
  RubricTemplateItem,
  RubricTemplateScope,
  TeacherCommentTemplate,
} from "@shared/types";
import {
  collectRubricFromAssignmentApi,
  createCommentTemplateApi,
  createRubricTemplateApi,
  deleteCommentTemplateApi,
  deleteRubricTemplateApi,
  listRubricTemplatesApi,
  updateCommentTemplateApi,
  updateRubricTemplateApi,
} from "@/api";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { WorkspacePageView } from "@/features/shell/WorkspaceRouteContext";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { toast } from "@/components/ui/sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { RubricItemsEditor } from "./RubricItemsEditor";
import {
  canModifyRubricTemplate,
  cloneRubricItems,
  COMMENT_CATEGORY_PRESETS,
  filterCommentTemplates,
  formatCommentCategoryLabel,
  RUBRIC_SUBJECT_OPTIONS,
  sortCommentTemplates,
  templateHasMultiLevels,
  validateRubricItemsClient,
} from "./rubricTemplateHelpers";

const DEFAULT_NEW_TEMPLATE_ITEMS: AssignmentRubricItem[] = [
  { criterion: "解题思路与步骤完整度", maxPoints: 50, description: "逻辑清晰、步骤规范" },
  { criterion: "计算准确与规范作答", maxPoints: 50, description: "结果正确、书写工整" },
];

function RubricTemplatePreviewList({ items }: { items: AssignmentRubricItem[] }) {
  return (
    <div className="space-y-1.5 border-t border-line-soft pt-2">
      {items.map((item, idx) => (
        <div
          key={`${item.criterion}-${idx}`}
          className="rounded-sm border border-line-soft/60 bg-paper/70 px-2.5 py-1.5 text-xs"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="font-medium text-ink">
              {idx + 1}. {item.criterion}
            </span>
            <Badge variant="outline" className="text-xs tabular-nums">
              {item.maxPoints} 分
            </Badge>
          </div>
          {item.description ? (
            <p className="mt-0.5 text-ink-muted">{item.description}</p>
          ) : null}
          {Array.isArray(item.levels) && item.levels.length > 0 ? (
            <div className="mt-1.5 grid grid-cols-1 gap-1 sm:grid-cols-2">
              {item.levels.map((lvl, lIdx) => (
                <div
                  key={`${lvl.label}-${lIdx}`}
                  className="rounded-sm bg-paper-shade/50 px-2 py-1 text-xs text-ink-soft"
                >
                  <div className="flex items-center justify-between gap-1 font-medium text-ink">
                    <span>{lvl.label}</span>
                    <span className="font-mono tabular-nums">{lvl.points} 分</span>
                  </div>
                  {lvl.description ? (
                    <p className="mt-0.5 text-ink-muted">{lvl.description}</p>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ))}
    </div>
  );
}

// ==================== 1. 行内 Popover：存为模板 / 收藏作业量规 ====================

export interface SaveRubricTemplatePopoverProps {
  trigger: ReactNode;
  mode: "from-form" | "from-assignment";
  items?: AssignmentRubricItem[];
  sourceAssignment?: AssignmentItem | null;
  defaultTitle?: string;
  defaultSubjectCode?: string;
  defaultGradeLevel?: number | null;
  guardWrite: (actionLabel: string) => boolean;
  onBeforeOpen?: () => boolean;
  onSaved?: (template: RubricTemplateItem) => void;
  align?: "start" | "center" | "end";
  open?: boolean;
  defaultOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

function resolveKnownSubjectCode(raw?: string): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed) return "general";
  if (RUBRIC_SUBJECT_OPTIONS.some((opt) => opt.value === trimmed)) return trimmed;
  return "general";
}

export function SaveRubricTemplatePopover({
  trigger,
  mode,
  items,
  sourceAssignment,
  defaultTitle = "",
  defaultSubjectCode = "general",
  defaultGradeLevel = null,
  guardWrite,
  onBeforeOpen,
  onSaved,
  align = "end",
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange: controlledOnOpenChange,
}: SaveRubricTemplatePopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
  const isControlled = controlledOpen !== undefined;
  const open = isControlled ? controlledOpen : uncontrolledOpen;
  const setOpen = (nextOpen: boolean) => {
    if (!isControlled) {
      setUncontrolledOpen(nextOpen);
    }
    controlledOnOpenChange?.(nextOpen);
  };
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<RubricTemplateScope>("personal");
  const [subjectCode, setSubjectCode] = useState("general");
  const [gradeLevelStr, setGradeLevelStr] = useState("");
  const [metaExpanded, setMetaExpanded] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const handleOpenChange = (nextOpen: boolean) => {
    if (nextOpen && onBeforeOpen && !onBeforeOpen()) {
      return;
    }
    setOpen(nextOpen);
  };

  useEffect(() => {
    if (!open) return;
    const resolvedTitle =
      mode === "from-assignment" && sourceAssignment
        ? `${sourceAssignment.titleZh} 量规模板`
        : defaultTitle.trim()
          ? `${defaultTitle.trim()} 量规模板`
          : "";
    setTitle(resolvedTitle);
    setDescription("");
    setScope("personal");
    setSubjectCode(resolveKnownSubjectCode(defaultSubjectCode));
    setGradeLevelStr(
      typeof defaultGradeLevel === "number" && defaultGradeLevel >= 1 && defaultGradeLevel <= 12
        ? String(defaultGradeLevel)
        : "",
    );
    setMetaExpanded(false);
  }, [defaultGradeLevel, defaultSubjectCode, defaultTitle, mode, open, sourceAssignment]);

  const previewItems = useMemo(
    () => (mode === "from-assignment" ? sourceAssignment?.rubric ?? [] : items ?? []),
    [items, mode, sourceAssignment],
  );
  const totalPoints = useMemo(
    () => previewItems.reduce((sum, r) => sum + (Number(r.maxPoints) || 0), 0),
    [previewItems],
  );

  const subjectLabel = useMemo(
    () =>
      RUBRIC_SUBJECT_OPTIONS.find((opt) => opt.value === subjectCode)?.label ??
      (subjectCode === "general" ? "通用学科" : subjectCode),
    [subjectCode],
  );

  const handleSubmit = async () => {
    const actionLabel = mode === "from-assignment" ? "收藏作业量规为模板" : "保存评分为量规模板";
    if (!guardWrite(actionLabel)) return;

    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      toast.error("请输入量规模板标题");
      return;
    }

    let parsedGrade: number | null = null;
    if (gradeLevelStr.trim()) {
      const g = Number(gradeLevelStr.trim());
      if (!Number.isInteger(g) || g < 1 || g > 12) {
        toast.error("年级必须在 1-12 之间");
        return;
      }
      parsedGrade = g;
    }

    if (mode === "from-form") {
      const validation = validateRubricItemsClient(items ?? []);
      if (!validation.ok) {
        toast.error(validation.error);
        return;
      }
      setSubmitting(true);
      try {
        const res = await createRubricTemplateApi({
          title: trimmedTitle,
          description: description.trim(),
          scope,
          subjectCode: subjectCode || "general",
          gradeLevel: parsedGrade,
          items: validation.normalized,
        });
        toast.success(`已保存量规模板「${res.template.title}」`);
        setOpen(false);
        onSaved?.(res.template);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "保存量规模板失败");
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (!sourceAssignment) return;
    setSubmitting(true);
    try {
      const res = await collectRubricFromAssignmentApi({
        assignmentId: sourceAssignment.id,
        title: trimmedTitle,
        description: description.trim(),
        scope,
        subjectCode: subjectCode || "general",
        gradeLevel: parsedGrade,
      });
      toast.success(`已收藏为量规模板「${res.template.title}」`);
      setOpen(false);
      onSaved?.(res.template);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "收藏量规模板失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        className="w-96 max-w-[calc(100vw-2rem)] space-y-3 p-3.5"
        data-testid="save-rubric-template-popover"
      >
        <div className="space-y-1">
          <div className="flex items-center justify-between gap-2">
            <p className="font-hand text-sm font-bold text-ink">
              {mode === "from-assignment" ? "收藏作业量规为模板" : "将当前评分量规存为模板"}
            </p>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              aria-label="关闭收藏量规浮层"
              onClick={() => setOpen(false)}
            >
              <X className="size-3.5" />
            </Button>
          </div>
          <p className="text-xs text-ink-muted">
            共 {previewItems.length} 个评分维度 · 合计 {totalPoints} 分
            {templateHasMultiLevels(previewItems) ? " · 含多档位" : ""}
          </p>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor={`save-rubric-title-${mode}`} className="text-xs">
            模板标题 *
          </Label>
          <Input
            id={`save-rubric-title-${mode}`}
            data-testid="save-rubric-title-input"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="例如：初中数学解答题通用量规"
            className="h-8 text-xs"
          />
        </div>

        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <Badge variant={scope === "school" ? "secondary" : "outline"} className="text-xs">
            {scope === "school" ? "校本共享" : "个人模板"}
          </Badge>
          <Badge variant="outline" className="text-xs">
            {subjectLabel}
          </Badge>
          {gradeLevelStr ? (
            <Badge variant="outline" className="text-xs">
              {gradeLevelStr} 年级
            </Badge>
          ) : null}
        </div>

        <Collapsible open={metaExpanded} onOpenChange={setMetaExpanded}>
          <CollapsibleTrigger asChild>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="gap-1 px-0 text-xs text-ink-muted hover:text-ink"
              data-testid="save-rubric-meta-toggle"
            >
              <ChevronDown
                className={`size-3.5 transition-transform ${metaExpanded ? "rotate-180" : ""}`}
              />
              <span>{metaExpanded ? "收起范围与说明" : "调整可见范围、学科年级或说明"}</span>
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-2 space-y-2.5 border-t border-line-soft pt-2.5">
            <div className="grid grid-cols-3 gap-2">
              <div className="space-y-1">
                <Label htmlFor={`save-rubric-scope-${mode}`} className="text-xs">
                  范围
                </Label>
                <Select
                  value={scope}
                  onValueChange={(v) => setScope(v as RubricTemplateScope)}
                >
                  <SelectTrigger
                    id={`save-rubric-scope-${mode}`}
                    data-testid="save-rubric-scope-select"
                    className="h-8 text-xs"
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="personal">个人</SelectItem>
                    <SelectItem value="school">校本共享</SelectItem>
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`save-rubric-subject-${mode}`} className="text-xs">
                  学科
                </Label>
                <Select value={subjectCode} onValueChange={setSubjectCode}>
                  <SelectTrigger id={`save-rubric-subject-${mode}`} className="h-8 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {RUBRIC_SUBJECT_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label htmlFor={`save-rubric-grade-${mode}`} className="text-xs">
                  年级
                </Label>
                <Input
                  id={`save-rubric-grade-${mode}`}
                  type="number"
                  min={1}
                  max={12}
                  value={gradeLevelStr}
                  onChange={(e) => setGradeLevelStr(e.target.value)}
                  placeholder="1-12"
                  className="h-8 text-xs"
                />
              </div>
            </div>
            <div className="space-y-1">
              <Label htmlFor={`save-rubric-desc-${mode}`} className="text-xs">
                模板说明（选填）
              </Label>
              <Textarea
                id={`save-rubric-desc-${mode}`}
                rows={2}
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="简要说明适用题型或教研建议..."
                className="text-xs"
              />
            </div>
          </CollapsibleContent>
        </Collapsible>

        <div className="flex items-center justify-end gap-1.5 border-t border-line-soft pt-2.5">
          <Button
            type="button"
            size="xs"
            variant="outline"
            disabled={submitting}
            onClick={() => setOpen(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            size="xs"
            disabled={submitting}
            data-testid="save-rubric-submit-btn"
            onClick={() => void handleSubmit()}
          >
            {submitting ? <Loader2 className="size-3 animate-spin" /> : null}
            <span>{submitting ? "保存中..." : "确认保存"}</span>
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

// ==================== 2. 行内 Popover：从模板库导入 ====================

export interface RubricTemplatePickerPopoverProps {
  trigger: ReactNode;
  defaultSubjectCode?: string;
  refreshNonce?: number;
  onSelectTemplate: (template: RubricTemplateItem) => void;
  align?: "start" | "center" | "end";
}

export function RubricTemplatePickerPopover({
  trigger,
  defaultSubjectCode,
  refreshNonce = 0,
  onSelectTemplate,
  align = "end",
}: RubricTemplatePickerPopoverProps) {
  const [open, setOpen] = useState(false);
  const [scopeFilter, setScopeFilter] = useState<"all" | RubricTemplateScope>("all");
  const [subjectFilter, setSubjectFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [templates, setTemplates] = useState<RubricTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const known = resolveKnownSubjectCode(defaultSubjectCode);
    setSubjectFilter(known !== "general" ? known : "all");
  }, [defaultSubjectCode, open]);

  const loadTemplates = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await listRubricTemplatesApi(
          {
            scope: scopeFilter,
            subjectCode: subjectFilter,
            q: searchQuery.trim() || undefined,
          },
          signal,
        );
        setTemplates(res.templates ?? []);
      } catch (err) {
        if ((err as Error)?.name !== "AbortError") {
          toast.error(err instanceof Error ? err.message : "加载量规模板库失败");
        }
      } finally {
        setLoading(false);
      }
    },
    [scopeFilter, searchQuery, subjectFilter],
  );

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void loadTemplates(ctrl.signal);
    }, 120);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [loadTemplates, open, refreshNonce]);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{trigger}</PopoverTrigger>
      <PopoverContent
        align={align}
        className="w-[460px] max-w-[calc(100vw-2rem)] space-y-2.5 p-3.5"
        data-testid="rubric-template-picker-popover"
      >
        <div className="flex items-center justify-between gap-2">
          <div>
            <p className="font-hand text-sm font-bold text-ink">从量规模板库套用</p>
            <p className="text-xs text-ink-muted">
              已按当前班级学科自动筛选，可切换全部学科或关键词搜索
            </p>
          </div>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            aria-label="关闭模板选择浮层"
            onClick={() => setOpen(false)}
          >
            <X className="size-3.5" />
          </Button>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          <div
            role="group"
            aria-label="按范围筛选模板"
            className="inline-flex items-center gap-0.5 rounded-sm border border-line-soft bg-paper-shade/50 p-0.5"
          >
            {(
              [
                { value: "all" as const, label: "全部" },
                { value: "personal" as const, label: "个人" },
                { value: "school" as const, label: "校本" },
              ] as const
            ).map((opt) => (
              <Button
                key={opt.value}
                type="button"
                size="xs"
                variant={scopeFilter === opt.value ? "default" : "ghost"}
                data-testid={`rubric-picker-scope-${opt.value}`}
                onClick={() => setScopeFilter(opt.value)}
              >
                {opt.label}
              </Button>
            ))}
          </div>

          <Select value={subjectFilter} onValueChange={setSubjectFilter}>
            <SelectTrigger className="h-7 w-28 text-xs" data-testid="rubric-picker-subject">
              <SelectValue placeholder="全部学科" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">全部学科</SelectItem>
              {RUBRIC_SUBJECT_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value}>
                  {opt.label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>

          <div className="relative min-w-32 flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2 size-3.5 -translate-y-1/2 text-ink-muted" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索模板..."
              data-testid="rubric-picker-search"
              className="h-7 pl-7 text-xs"
            />
          </div>
        </div>

        <ScrollArea className="max-h-72 pr-1.5">
          {loading ? (
            <div className="flex items-center justify-center gap-2 py-8 text-xs text-ink-muted">
              <Loader2 className="size-4 animate-spin" />
              <span>正在加载量规模板...</span>
            </div>
          ) : templates.length === 0 ? (
            <div className="space-y-2 py-6 text-center text-xs text-ink-muted">
              <p>当前筛选下暂无匹配的量规模板</p>
              {subjectFilter !== "all" ? (
                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() => setSubjectFilter("all")}
                >
                  查看全部学科模板
                </Button>
              ) : null}
            </div>
          ) : (
            <div className="space-y-2">
              {templates.map((tpl) => {
                const isExpanded = expandedId === tpl.id;
                const multiLevel = templateHasMultiLevels(tpl.items);
                return (
                  <div
                    key={tpl.id}
                    data-testid={`rubric-picker-item-${tpl.id}`}
                    className="space-y-1.5 rounded-sm border border-line-soft bg-paper p-2.5"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <span className="font-hand text-xs font-bold text-ink">
                            {tpl.title}
                          </span>
                          <Badge
                            variant={tpl.scope === "school" ? "secondary" : "outline"}
                            className="text-xs"
                          >
                            {tpl.scope === "school" ? "校本" : "个人"}
                          </Badge>
                          {multiLevel ? (
                            <Badge variant="secondary" className="text-xs">
                              多档位
                            </Badge>
                          ) : null}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-muted">
                          <span className="tabular-nums">{tpl.totalPoints} 分</span>
                          <span>·</span>
                          <span className="tabular-nums">{tpl.items.length} 维度</span>
                          {tpl.subjectCode && tpl.subjectCode !== "general" ? (
                            <>
                              <span>·</span>
                              <span>{tpl.subjectCode}</span>
                            </>
                          ) : null}
                        </div>
                      </div>

                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          onClick={() => setExpandedId(isExpanded ? null : tpl.id)}
                        >
                          <span>{isExpanded ? "收起" : "预览"}</span>
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          data-testid={`rubric-picker-apply-${tpl.id}`}
                          onClick={() => {
                            onSelectTemplate(tpl);
                            setOpen(false);
                          }}
                        >
                          套用
                        </Button>
                      </div>
                    </div>

                    {isExpanded ? <RubricTemplatePreviewList items={tpl.items} /> : null}
                  </div>
                );
              })}
            </div>
          )}
        </ScrollArea>
      </PopoverContent>
    </Popover>
  );
}

// ==================== 3. 统一二级资源库视图（评分量规 + 高频评语） ====================

export interface RubricTemplateManagerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultTab?: "rubrics" | "comments";
  currentUserId?: string;
  currentUserRole?: string;
  defaultSubjectCode?: string;
  defaultGradeLevel?: number | null;
  refreshNonce?: number;
  commentTemplates?: TeacherCommentTemplate[];
  onCommentTemplatesChange?: Dispatch<SetStateAction<TeacherCommentTemplate[]>>;
  guardWrite: (actionLabel: string) => boolean;
  onTemplatesMutated?: () => void;
}

export function RubricTemplateManagerSheet({
  open,
  onOpenChange,
  defaultTab = "rubrics",
  currentUserId,
  currentUserRole,
  defaultSubjectCode = "general",
  defaultGradeLevel = null,
  refreshNonce = 0,
  commentTemplates = [],
  onCommentTemplatesChange,
  guardWrite,
  onTemplatesMutated,
}: RubricTemplateManagerSheetProps) {
  const { tn } = useI18nNamespace("teacher");
  const [activeTab, setActiveTab] = useState<"rubrics" | "comments">(defaultTab);
  const [scopeFilter, setScopeFilter] = useState<"all" | RubricTemplateScope>("all");
  const [subjectFilter, setSubjectFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [templates, setTemplates] = useState<RubricTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Create / Edit form state (Rubrics)
  const [formOpen, setFormOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<RubricTemplateItem | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formScope, setFormScope] = useState<RubricTemplateScope>("personal");
  const [formSubject, setFormSubject] = useState("general");
  const [formGradeStr, setFormGradeStr] = useState("");
  const [formItems, setFormItems] = useState<AssignmentRubricItem[]>(DEFAULT_NEW_TEMPLATE_ITEMS);
  const [savingForm, setSavingForm] = useState(false);

  // Delete confirmation & fork loading state (Rubrics)
  const [deleteTarget, setDeleteTarget] = useState<RubricTemplateItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [forkingId, setForkingId] = useState<string | null>(null);

  // Comment templates tab state
  const [commentSearch, setCommentSearch] = useState("");
  const [commentCategoryFilter, setCommentCategoryFilter] = useState("all");
  const [creatingCommentOpen, setCreatingCommentOpen] = useState(false);
  const [newCommentCategory, setNewCommentCategory] = useState<string>(COMMENT_CATEGORY_PRESETS[0]);
  const [newCommentContent, setNewCommentContent] = useState("");
  const [newCommentPinned, setNewCommentPinned] = useState(false);
  const [savingNewComment, setSavingNewComment] = useState(false);
  const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
  const [editCommentCategory, setEditCommentCategory] = useState("");
  const [editCommentContent, setEditCommentContent] = useState("");
  const [busyCommentId, setBusyCommentId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setActiveTab(defaultTab);
  }, [defaultTab, open]);

  const commentCategories = useMemo(() => {
    const set = new Set<string>();
    for (const tpl of commentTemplates) {
      if (tpl.category) set.add(tpl.category);
    }
    return Array.from(set);
  }, [commentTemplates]);

  const filteredCommentTemplates = useMemo(
    () =>
      filterCommentTemplates(
        sortCommentTemplates(commentTemplates),
        commentSearch,
        commentCategoryFilter,
      ),
    [commentCategoryFilter, commentSearch, commentTemplates],
  );

  const handleCreateCommentTemplate = async () => {
    if (!guardWrite("保存评语模板")) return;
    const content = newCommentContent.trim();
    if (!content) {
      toast.warning("请先填写评语正文");
      return;
    }
    setSavingNewComment(true);
    try {
      const res = await createCommentTemplateApi({
        category: newCommentCategory.trim() || COMMENT_CATEGORY_PRESETS[0],
        content,
        isPinned: newCommentPinned,
      });
      onCommentTemplatesChange?.((prev) =>
        sortCommentTemplates([res.template, ...prev.filter((item) => item.id !== res.template.id)]),
      );
      setNewCommentContent("");
      setNewCommentPinned(false);
      setCreatingCommentOpen(false);
      toast.success("已新增云端评语模板");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "新增评语模板失败");
    } finally {
      setSavingNewComment(false);
    }
  };

  const handleToggleCommentPin = async (tpl: TeacherCommentTemplate) => {
    if (!guardWrite("置顶评语模板")) return;
    setBusyCommentId(tpl.id);
    try {
      const res = await updateCommentTemplateApi(tpl.id, {
        category: tpl.category,
        content: tpl.content,
        isPinned: !tpl.isPinned,
      });
      onCommentTemplatesChange?.((prev) =>
        sortCommentTemplates(prev.map((item) => (item.id === tpl.id ? res.template : item))),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新置顶状态失败");
    } finally {
      setBusyCommentId(null);
    }
  };

  const handleSaveCommentEdit = async (tpl: TeacherCommentTemplate) => {
    if (!guardWrite("更新评语模板")) return;
    const content = editCommentContent.trim();
    if (!content) {
      toast.warning("评语内容不能为空");
      return;
    }
    setBusyCommentId(tpl.id);
    try {
      const res = await updateCommentTemplateApi(tpl.id, {
        category: editCommentCategory.trim() || tpl.category || COMMENT_CATEGORY_PRESETS[0],
        content,
        isPinned: tpl.isPinned,
      });
      onCommentTemplatesChange?.((prev) =>
        sortCommentTemplates(prev.map((item) => (item.id === tpl.id ? res.template : item))),
      );
      setEditingCommentId(null);
      toast.success("已更新评语模板");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新评语模板失败");
    } finally {
      setBusyCommentId(null);
    }
  };

  const handleDeleteCommentTemplate = async (tpl: TeacherCommentTemplate) => {
    if (!guardWrite("删除评语模板")) return;
    setBusyCommentId(tpl.id);
    try {
      await deleteCommentTemplateApi(tpl.id);
      onCommentTemplatesChange?.((prev) => prev.filter((item) => item.id !== tpl.id));
      toast.success("已删除评语模板");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除评语模板失败");
    } finally {
      setBusyCommentId(null);
    }
  };

  const loadTemplates = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      try {
        const res = await listRubricTemplatesApi(
          {
            scope: scopeFilter,
            subjectCode: subjectFilter,
            q: searchQuery.trim() || undefined,
          },
          signal,
        );
        setTemplates(res.templates ?? []);
      } catch (err) {
        if ((err as Error)?.name !== "AbortError") {
          toast.error(err instanceof Error ? err.message : "加载量规模板库失败");
        }
      } finally {
        setLoading(false);
      }
    },
    [scopeFilter, searchQuery, subjectFilter],
  );

  useEffect(() => {
    if (!open) return;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => {
      void loadTemplates(ctrl.signal);
    }, 150);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [loadTemplates, open, refreshNonce]);

  const openCreateForm = () => {
    if (!guardWrite("新建量规模板")) return;
    setEditingTemplate(null);
    setFormTitle("");
    setFormDesc("");
    setFormScope("personal");
    setFormSubject(defaultSubjectCode || "general");
    setFormGradeStr(
      typeof defaultGradeLevel === "number" && defaultGradeLevel >= 1 && defaultGradeLevel <= 12
        ? String(defaultGradeLevel)
        : "",
    );
    setFormItems(cloneRubricItems(DEFAULT_NEW_TEMPLATE_ITEMS));
    setFormOpen(true);
  };

  const openEditForm = (tpl: RubricTemplateItem) => {
    if (!guardWrite("编辑量规模板")) return;
    setEditingTemplate(tpl);
    setFormTitle(tpl.title);
    setFormDesc(tpl.description ?? "");
    setFormScope(tpl.scope);
    setFormSubject(tpl.subjectCode || "general");
    setFormGradeStr(
      typeof tpl.gradeLevel === "number" && tpl.gradeLevel >= 1 && tpl.gradeLevel <= 12
        ? String(tpl.gradeLevel)
        : "",
    );
    setFormItems(cloneRubricItems(tpl.items.length > 0 ? tpl.items : DEFAULT_NEW_TEMPLATE_ITEMS));
    setFormOpen(true);
  };

  const handleSaveForm = async () => {
    if (!guardWrite(editingTemplate ? "更新量规模板" : "新建量规模板")) return;
    const trimmedTitle = formTitle.trim();
    if (!trimmedTitle) {
      toast.error("量规模板标题不能为空");
      return;
    }
    let parsedGrade: number | null = null;
    if (formGradeStr.trim()) {
      const g = Number(formGradeStr.trim());
      if (!Number.isInteger(g) || g < 1 || g > 12) {
        toast.error("年级必须在 1-12 之间");
        return;
      }
      parsedGrade = g;
    }
    const validation = validateRubricItemsClient(formItems);
    if (!validation.ok) {
      toast.error(validation.error);
      return;
    }

    setSavingForm(true);
    try {
      const payload = {
        title: trimmedTitle,
        description: formDesc.trim(),
        scope: formScope,
        subjectCode: formSubject || "general",
        gradeLevel: parsedGrade,
        items: validation.normalized,
      };
      if (editingTemplate) {
        const res = await updateRubricTemplateApi(editingTemplate.id, payload);
        setTemplates((prev) =>
          prev.map((t) => (t.id === res.template.id ? res.template : t)),
        );
        toast.success(`已更新量规模板「${res.template.title}」`);
      } else {
        const res = await createRubricTemplateApi(payload);
        setTemplates((prev) => [res.template, ...prev]);
        toast.success(`已创建量规模板「${res.template.title}」`);
      }
      setFormOpen(false);
      onTemplatesMutated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存量规模板失败");
    } finally {
      setSavingForm(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    if (!guardWrite("删除量规模板")) return;
    setDeleting(true);
    try {
      await deleteRubricTemplateApi(deleteTarget.id);
      setTemplates((prev) => prev.filter((t) => t.id !== deleteTarget.id));
      toast.success(`已删除量规模板「${deleteTarget.title}」`);
      setDeleteTarget(null);
      onTemplatesMutated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除量规模板失败");
    } finally {
      setDeleting(false);
    }
  };

  const handleCopyAsPersonal = async (tpl: RubricTemplateItem) => {
    if (!guardWrite("复制为个人量规模板")) return;
    setForkingId(tpl.id);
    try {
      const res = await createRubricTemplateApi({
        title: `${tpl.title}（个人副本）`,
        description: tpl.description,
        scope: "personal",
        subjectCode: tpl.subjectCode || "general",
        gradeLevel: tpl.gradeLevel ?? null,
        items: cloneRubricItems(tpl.items),
      });
      setTemplates((prev) => [res.template, ...prev]);
      toast.success(`已复制为个人模板「${res.template.title}」`);
      onTemplatesMutated?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "复制个人副本失败");
    } finally {
      setForkingId(null);
    }
  };

  const formTotalPoints = useMemo(
    () => formItems.reduce((sum, item) => sum + (Number(item.maxPoints) || 0), 0),
    [formItems],
  );

  return (
    <>
      <WorkspacePageView
        open={open}
        onClose={() => onOpenChange(false)}
        subviewId="rubric-library"
        subtab={activeTab}
        testId="rubric-template-manager-sheet"
        breadcrumbLabel={tn("rubric.sheetTitle", "量规与评语资源库")}
        title={tn("rubric.sheetTitle", "量规与评语资源库")}
        description={tn(
          "rubric.sheetDesc",
          "统一管理个人及校本评分量规模板与高频红笔评语，支持多档位分值标准与云端置顶复用。",
        )}
        headerActions={
          activeTab === "rubrics" && !formOpen ? (
            <Button
              type="button"
              size="sm"
              data-testid="rubric-manager-create-btn"
              onClick={openCreateForm}
            >
              <Plus className="size-4" />
              <span>{tn("rubric.createTemplate", "新建量规模板")}</span>
            </Button>
          ) : activeTab === "comments" ? (
            <Button
              type="button"
              size="sm"
              variant={creatingCommentOpen ? "secondary" : "default"}
              data-testid="comment-library-create-btn"
              onClick={() => setCreatingCommentOpen((prev) => !prev)}
            >
              <Plus className="size-4" />
              <span>
                {creatingCommentOpen
                  ? tn("rubric.collapseCreateComment", "收起新建")
                  : tn("rubric.createComment", "新建评语")}
              </span>
            </Button>
          ) : null
        }
      >
        <Paper
          stock="paper"
          seed="rubric-template-manager-surface"
          className="flex min-h-[60vh] flex-1 flex-col gap-3 p-5"
        >
          <Tabs
            value={activeTab}
            onValueChange={(v) => {
              setActiveTab(v as "rubrics" | "comments");
              if (v === "comments") setFormOpen(false);
            }}
            className="flex min-h-0 flex-1 flex-col gap-3"
          >
            <TabsList className="w-fit">
              <TabsTrigger value="rubrics" data-testid="resource-library-tab-rubrics">
                <Layers className="mr-1.5 size-3.5" />
                <span>{tn("rubric.tabRubrics", "评分量规")}</span>
                <Badge variant="secondary" className="ml-1.5 tabular-nums text-xs">
                  {templates.length}
                </Badge>
              </TabsTrigger>
              <TabsTrigger value="comments" data-testid="resource-library-tab-comments">
                <MessageSquareQuote className="mr-1.5 size-3.5" />
                <span>{tn("rubric.tabComments", "高频评语")}</span>
                <Badge variant="secondary" className="ml-1.5 tabular-nums text-xs">
                  {commentTemplates.length}
                </Badge>
              </TabsTrigger>
            </TabsList>

            <TabsContent value="rubrics" className="mt-0 flex min-h-0 flex-1 flex-col">

          {formOpen ? (
            <ScrollArea className="flex-1 pr-3">
              <div className="space-y-4 pb-6" data-testid="rubric-manager-editor-form">
                <div className="flex items-center justify-between">
                  <h3 className="font-hand text-base font-bold text-ink">
                    {editingTemplate
                      ? tn("rubric.editTemplateTitle", "编辑模板：{title}", {
                          title: editingTemplate.title,
                        })
                      : tn("rubric.newTemplateTitle", "新建评分量规模板")}
                  </h3>
                  <Badge variant="outline" className="tabular-nums text-xs">
                    {tn("rubric.itemsSummary", "{count} 项 · 合计 {points} 分", {
                      count: formItems.length,
                      points: formTotalPoints,
                    })}
                  </Badge>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="rubric-mgr-title">
                    {tn("rubric.titleLabel", "模板标题 *")}
                  </Label>
                  <Input
                    id="rubric-mgr-title"
                    data-testid="rubric-manager-title-input"
                    value={formTitle}
                    onChange={(e) => setFormTitle(e.target.value)}
                    placeholder={tn("rubric.titlePlaceholder", "例如：议论文写作四档评分量规")}
                  />
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <div className="space-y-1.5">
                    <Label htmlFor="rubric-mgr-scope">可见范围</Label>
                    <Select
                      value={formScope}
                      onValueChange={(v) => setFormScope(v as RubricTemplateScope)}
                    >
                      <SelectTrigger id="rubric-mgr-scope" data-testid="rubric-manager-scope-select">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="personal">个人模板</SelectItem>
                        <SelectItem value="school">校本共享</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="rubric-mgr-subject">适用学科</Label>
                    <Select value={formSubject} onValueChange={setFormSubject}>
                      <SelectTrigger id="rubric-mgr-subject">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {RUBRIC_SUBJECT_OPTIONS.map((opt) => (
                          <SelectItem key={opt.value} value={opt.value}>
                            {opt.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>

                  <div className="space-y-1.5">
                    <Label htmlFor="rubric-mgr-grade">适用年级（选填）</Label>
                    <Input
                      id="rubric-mgr-grade"
                      type="number"
                      min={1}
                      max={12}
                      value={formGradeStr}
                      onChange={(e) => setFormGradeStr(e.target.value)}
                      placeholder="1-12"
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="rubric-mgr-desc">模板说明（选填）</Label>
                  <Textarea
                    id="rubric-mgr-desc"
                    rows={2}
                    value={formDesc}
                    onChange={(e) => setFormDesc(e.target.value)}
                    placeholder="填写教研使用说明或适用题型..."
                  />
                </div>

                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <Label>评分维度与多档位细则 *</Label>
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      data-testid="rubric-manager-add-criterion-btn"
                      onClick={() =>
                        setFormItems((prev) => [
                          ...prev,
                          { criterion: `评分维度 ${prev.length + 1}`, maxPoints: 20, description: "" },
                        ])
                      }
                    >
                      <Plus className="size-3.5" />
                      <span>新增维度</span>
                    </Button>
                  </div>
                  <RubricItemsEditor
                    items={formItems}
                    onChange={setFormItems}
                    testIdPrefix="rubric-manager-items"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 border-t border-line-soft pt-3">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={savingForm}
                    onClick={() => setFormOpen(false)}
                  >
                    返回列表
                  </Button>
                  <Button
                    type="button"
                    disabled={savingForm}
                    data-testid="rubric-manager-save-btn"
                    onClick={() => void handleSaveForm()}
                  >
                    {savingForm ? <Loader2 className="size-3.5 animate-spin" /> : null}
                    <span>{savingForm ? "保存中..." : editingTemplate ? "保存修改" : "创建模板"}</span>
                  </Button>
                </div>
              </div>
            </ScrollArea>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <div
                  role="group"
                  aria-label="按模板范围筛选"
                  className="inline-flex items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/50 p-0.5"
                >
                  {(
                    [
                      { value: "all" as const, label: "全部" },
                      { value: "personal" as const, label: "个人" },
                      { value: "school" as const, label: "校本共享" },
                    ] as const
                  ).map((opt) => (
                    <Button
                      key={opt.value}
                      type="button"
                      size="xs"
                      variant={scopeFilter === opt.value ? "default" : "ghost"}
                      data-testid={`rubric-manager-scope-${opt.value}`}
                      onClick={() => setScopeFilter(opt.value)}
                    >
                      {opt.label}
                    </Button>
                  ))}
                </div>

                <Select value={subjectFilter} onValueChange={setSubjectFilter}>
                  <SelectTrigger className="h-8 w-32 text-xs" data-testid="rubric-manager-subject">
                    <SelectValue placeholder="全部学科" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">全部学科</SelectItem>
                    {RUBRIC_SUBJECT_OPTIONS.map((opt) => (
                      <SelectItem key={opt.value} value={opt.value}>
                        {opt.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>

                <div className="relative min-w-44 flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
                  <Input
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="搜索模板标题或评分维度..."
                    data-testid="rubric-manager-search"
                    className="h-8 pl-8 text-xs"
                  />
                </div>
              </div>

              <ScrollArea className="flex-1 pr-3">
                {loading ? (
                  <div className="flex items-center justify-center gap-2 py-12 text-xs text-ink-muted">
                    <Loader2 className="size-4 animate-spin" />
                    <span>正在加载评分量规模板...</span>
                  </div>
                ) : templates.length === 0 ? (
                  <Empty seed="rubric-manager-empty">
                    <EmptyHeader>
                      <EmptyMedia doodle="book" size={52} />
                      <EmptyTitle>暂未找到评分量规模板</EmptyTitle>
                      <EmptyDescription>
                        点击右上角「新建模板」创建个人或校本共享评分量规，或在布置作业时一键沉淀。
                      </EmptyDescription>
                    </EmptyHeader>
                    <Button type="button" size="sm" onClick={openCreateForm}>
                      <Plus className="size-3.5" />
                      <span>新建第一套量规模板</span>
                    </Button>
                  </Empty>
                ) : (
                  <div className="space-y-3 pb-6">
                    {templates.map((tpl) => {
                      const canModify = canModifyRubricTemplate(
                        tpl,
                        currentUserId,
                        currentUserRole,
                      );
                      const isExpanded = expandedId === tpl.id;
                      const multiLevel = templateHasMultiLevels(tpl.items);
                      return (
                        <Paper
                          key={tpl.id}
                          stock="paper"
                          edge="cut"
                          tilt={false}
                          seed={`rubric-mgr-card-${tpl.id}`}
                          data-testid={`rubric-manager-item-${tpl.id}`}
                          className="space-y-2 p-3.5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="font-hand text-base font-bold text-ink">
                                  {tpl.title}
                                </span>
                                <Badge
                                  variant={tpl.scope === "school" ? "secondary" : "outline"}
                                  className="gap-1"
                                >
                                  {tpl.scope === "school" ? (
                                    <Building2 className="size-3" />
                                  ) : (
                                    <User className="size-3" />
                                  )}
                                  <span>{tpl.scope === "school" ? "校本共享" : "个人"}</span>
                                </Badge>
                                {multiLevel ? (
                                  <Badge variant="secondary" className="gap-1">
                                    <Layers className="size-3" />
                                    <span>多档位</span>
                                  </Badge>
                                ) : null}
                              </div>

                              <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                                <span className="tabular-nums">共 {tpl.totalPoints} 分</span>
                                <span>·</span>
                                <span className="tabular-nums">{tpl.items.length} 个维度</span>
                                {tpl.subjectCode && tpl.subjectCode !== "general" ? (
                                  <>
                                    <span>·</span>
                                    <span className="inline-flex items-center gap-1">
                                      <BookOpen className="size-3" />
                                      {tpl.subjectCode}
                                    </span>
                                  </>
                                ) : null}
                                {tpl.gradeLevel ? (
                                  <>
                                    <span>·</span>
                                    <span>{tpl.gradeLevel} 年级</span>
                                  </>
                                ) : null}
                                {tpl.creatorName ? (
                                  <>
                                    <span>·</span>
                                    <span>创建者：{tpl.creatorName}</span>
                                  </>
                                ) : null}
                                <span>·</span>
                                <span className="tabular-nums">已复用 {tpl.usageCount} 次</span>
                              </div>

                              {tpl.description ? (
                                <p className="text-xs text-ink-soft">{tpl.description}</p>
                              ) : null}
                            </div>

                            <div className="flex shrink-0 flex-wrap items-center gap-1">
                              <Button
                                type="button"
                                size="xs"
                                variant="ghost"
                                onClick={() => setExpandedId(isExpanded ? null : tpl.id)}
                              >
                                <span>{isExpanded ? "收起" : "详情"}</span>
                                <ChevronDown
                                  className={`size-3.5 transition-transform ${isExpanded ? "rotate-180" : ""}`}
                                />
                              </Button>

                              {canModify ? (
                                <>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="outline"
                                    data-testid={`rubric-manager-edit-${tpl.id}`}
                                    onClick={() => openEditForm(tpl)}
                                  >
                                    <Pencil className="size-3" />
                                    <span>编辑</span>
                                  </Button>
                                  <Button
                                    type="button"
                                    size="xs"
                                    variant="ghost"
                                    className="text-ink-muted hover:text-red"
                                    data-testid={`rubric-manager-delete-${tpl.id}`}
                                    onClick={() => setDeleteTarget(tpl)}
                                  >
                                    <Trash2 className="size-3.5" />
                                    <span>删除</span>
                                  </Button>
                                </>
                              ) : (
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={forkingId === tpl.id}
                                  data-testid={`rubric-manager-copy-${tpl.id}`}
                                  onClick={() => void handleCopyAsPersonal(tpl)}
                                >
                                  {forkingId === tpl.id ? (
                                    <Loader2 className="size-3 animate-spin" />
                                  ) : (
                                    <Copy className="size-3" />
                                  )}
                                  <span>复制为个人模板</span>
                                </Button>
                              )}
                            </div>
                          </div>

                          {isExpanded ? <RubricTemplatePreviewList items={tpl.items} /> : null}
                        </Paper>
                      );
                    })}
                  </div>
                )}
              </ScrollArea>
            </div>
          )}
            </TabsContent>

            <TabsContent
              value="comments"
              className="mt-0 flex min-h-0 flex-1 flex-col gap-3"
              data-testid="resource-library-comments-panel"
            >
              {creatingCommentOpen ? (
                <div
                  data-testid="comment-library-inline-create-form"
                  className="space-y-2.5 rounded-sm border border-line bg-paper-soft/70 p-3.5"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      value={newCommentCategory}
                      onChange={(e) => setNewCommentCategory(e.target.value)}
                      placeholder="分类（如：鼓励肯定 / 错因提醒）"
                      aria-label="新建评语分类"
                      className="h-8 w-48 text-xs"
                    />
                    <div className="flex flex-wrap items-center gap-1">
                      {COMMENT_CATEGORY_PRESETS.map((preset) => (
                        <Button
                          key={preset}
                          type="button"
                          size="xs"
                          variant={newCommentCategory === preset ? "secondary" : "ghost"}
                          onClick={() => setNewCommentCategory(preset)}
                        >
                          {formatCommentCategoryLabel(preset)}
                        </Button>
                      ))}
                    </div>
                    <Button
                      type="button"
                      size="xs"
                      variant={newCommentPinned ? "default" : "outline"}
                      onClick={() => setNewCommentPinned((prev) => !prev)}
                      className="ml-auto"
                    >
                      <Pin className="size-3" />
                      <span>{newCommentPinned ? "已置顶" : "置顶"}</span>
                    </Button>
                  </div>
                  <Textarea
                    rows={2}
                    value={newCommentContent}
                    onChange={(e) => setNewCommentContent(e.target.value)}
                    placeholder="输入可复用的红笔批改评语正文..."
                    aria-label="新建评语正文"
                    className="text-xs"
                  />
                  <div className="flex items-center justify-end gap-1.5">
                    <Button
                      type="button"
                      size="xs"
                      variant="outline"
                      disabled={savingNewComment}
                      onClick={() => setCreatingCommentOpen(false)}
                    >
                      取消
                    </Button>
                    <Button
                      type="button"
                      size="xs"
                      disabled={savingNewComment}
                      data-testid="comment-library-create-submit"
                      onClick={() => void handleCreateCommentTemplate()}
                    >
                      {savingNewComment ? <Loader2 className="size-3 animate-spin" /> : null}
                      <span>{savingNewComment ? "保存中..." : "保存到评语库"}</span>
                    </Button>
                  </div>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center gap-2">
                <div className="relative min-w-44 flex-1">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
                  <Input
                    value={commentSearch}
                    onChange={(e) => setCommentSearch(e.target.value)}
                    placeholder="搜索评语正文或分类..."
                    data-testid="comment-library-search-input"
                    className="h-8 pl-8 text-xs"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <Button
                    type="button"
                    size="xs"
                    variant={commentCategoryFilter === "all" ? "default" : "outline"}
                    onClick={() => setCommentCategoryFilter("all")}
                  >
                    全部 ({commentTemplates.length})
                  </Button>
                  {commentCategories.map((cat) => (
                    <Button
                      key={cat}
                      type="button"
                      size="xs"
                      variant={commentCategoryFilter === cat ? "default" : "outline"}
                      onClick={() => setCommentCategoryFilter(cat)}
                    >
                      {formatCommentCategoryLabel(cat)}
                    </Button>
                  ))}
                </div>
              </div>

              <ScrollArea className="flex-1 pr-3">
                {filteredCommentTemplates.length === 0 ? (
                  <Empty seed="comment-library-empty">
                    <EmptyHeader>
                      <EmptyMedia doodle="book" size={48} />
                      <EmptyTitle>暂未找到匹配的高频评语</EmptyTitle>
                      <EmptyDescription>
                        点击右上角「新建评语」维护个人云端评语库，或在红笔批改时一键收藏常用评语。
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <div className="space-y-2.5 pb-6">
                    {filteredCommentTemplates.map((tpl) => {
                      const isEditing = editingCommentId === tpl.id;
                      const isBusy = busyCommentId === tpl.id;
                      return (
                        <Paper
                          key={tpl.id}
                          stock="paper"
                          edge="cut"
                          tilt={false}
                          seed={`comment-lib-card-${tpl.id}`}
                          data-testid={`comment-library-item-${tpl.id}`}
                          className="p-3"
                        >
                          {isEditing ? (
                            <div className="space-y-2">
                              <Input
                                value={editCommentCategory}
                                onChange={(e) => setEditCommentCategory(e.target.value)}
                                className="h-8 w-48 text-xs"
                                aria-label="编辑评语分类"
                              />
                              <Textarea
                                rows={2}
                                value={editCommentContent}
                                onChange={(e) => setEditCommentContent(e.target.value)}
                                className="text-xs"
                                aria-label="编辑评语正文"
                              />
                              <div className="flex items-center justify-end gap-1.5">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={isBusy}
                                  onClick={() => setEditingCommentId(null)}
                                >
                                  取消
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  disabled={isBusy}
                                  onClick={() => void handleSaveCommentEdit(tpl)}
                                >
                                  <Check className="size-3" />
                                  <span>保存</span>
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <div className="flex flex-wrap items-start justify-between gap-2">
                              <div className="min-w-0 flex-1 space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <Badge variant="outline" className="text-xs">
                                    {formatCommentCategoryLabel(tpl.category)}
                                  </Badge>
                                  {tpl.isPinned ? (
                                    <Badge variant="secondary" className="gap-1 text-xs">
                                      <Pin className="size-3" />
                                      <span>置顶</span>
                                    </Badge>
                                  ) : null}
                                  <span className="text-xs text-ink-muted tabular-nums">
                                    已使用 {tpl.usageCount ?? 0} 次
                                  </span>
                                </div>
                                <p className="text-xs leading-relaxed text-ink">{tpl.content}</p>
                              </div>

                              <div className="flex shrink-0 items-center gap-1">
                                <Button
                                  type="button"
                                  size="xs"
                                  variant={tpl.isPinned ? "secondary" : "ghost"}
                                  disabled={isBusy}
                                  onClick={() => void handleToggleCommentPin(tpl)}
                                >
                                  <Pin className="size-3" />
                                  <span>{tpl.isPinned ? "取消置顶" : "置顶"}</span>
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="outline"
                                  disabled={isBusy}
                                  onClick={() => {
                                    setEditingCommentId(tpl.id);
                                    setEditCommentCategory(tpl.category || COMMENT_CATEGORY_PRESETS[0]);
                                    setEditCommentContent(tpl.content);
                                  }}
                                >
                                  <Pencil className="size-3" />
                                  <span>编辑</span>
                                </Button>
                                <Button
                                  type="button"
                                  size="xs"
                                  variant="ghost"
                                  className="text-ink-muted hover:text-red"
                                  disabled={isBusy}
                                  onClick={() => void handleDeleteCommentTemplate(tpl)}
                                >
                                  <Trash2 className="size-3.5" />
                                  <span>删除</span>
                                </Button>
                              </div>
                            </div>
                          )}
                        </Paper>
                      );
                    })}
                  </div>
                )}
              </ScrollArea>
            </TabsContent>
          </Tabs>
        </Paper>
      </WorkspacePageView>

      <AlertDialog
        open={Boolean(deleteTarget)}
        onOpenChange={(nextOpen) => !nextOpen && setDeleteTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认删除该量规模板？</AlertDialogTitle>
            <AlertDialogDescription>
              模板《{deleteTarget?.title}》删除后将无法恢复，但不影响已布置作业的现有评分量规。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? "删除中..." : "确认删除"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
