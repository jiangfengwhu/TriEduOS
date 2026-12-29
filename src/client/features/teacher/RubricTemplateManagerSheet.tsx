import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Building2,
  ChevronDown,
  Copy,
  Layers,
  Loader2,
  Pencil,
  Plus,
  Search,
  Trash2,
  User,
} from "lucide-react";
import type {
  AssignmentItem,
  AssignmentRubricItem,
  RubricTemplateItem,
  RubricTemplateScope,
} from "@shared/types";
import {
  collectRubricFromAssignmentApi,
  createRubricTemplateApi,
  deleteRubricTemplateApi,
  listRubricTemplatesApi,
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollArea } from "@/components/ui/scroll-area";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import { RubricItemsEditor } from "./RubricItemsEditor";
import {
  canModifyRubricTemplate,
  cloneRubricItems,
  RUBRIC_SUBJECT_OPTIONS,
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

// ==================== 1. 存为模板 / 收藏作业量规为模板弹窗 ====================

export interface SaveRubricTemplateDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: "from-form" | "from-assignment";
  items?: AssignmentRubricItem[];
  sourceAssignment?: AssignmentItem | null;
  defaultTitle?: string;
  defaultSubjectCode?: string;
  defaultGradeLevel?: number | null;
  guardWrite: (actionLabel: string) => boolean;
  onSaved?: (template: RubricTemplateItem) => void;
}

export function SaveRubricTemplateDialog({
  open,
  onOpenChange,
  mode,
  items,
  sourceAssignment,
  defaultTitle = "",
  defaultSubjectCode = "general",
  defaultGradeLevel = null,
  guardWrite,
  onSaved,
}: SaveRubricTemplateDialogProps) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [scope, setScope] = useState<RubricTemplateScope>("personal");
  const [subjectCode, setSubjectCode] = useState("general");
  const [gradeLevelStr, setGradeLevelStr] = useState("");
  const [submitting, setSubmitting] = useState(false);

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
    setSubjectCode(defaultSubjectCode || "general");
    setGradeLevelStr(
      typeof defaultGradeLevel === "number" && defaultGradeLevel >= 1 && defaultGradeLevel <= 12
        ? String(defaultGradeLevel)
        : "",
    );
  }, [defaultGradeLevel, defaultSubjectCode, defaultTitle, mode, open, sourceAssignment]);

  const previewItems = useMemo(
    () => (mode === "from-assignment" ? sourceAssignment?.rubric ?? [] : items ?? []),
    [items, mode, sourceAssignment],
  );
  const totalPoints = useMemo(
    () => previewItems.reduce((sum, r) => sum + (Number(r.maxPoints) || 0), 0),
    [previewItems],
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
        onOpenChange(false);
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
      onOpenChange(false);
      onSaved?.(res.template);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "收藏量规模板失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="save-rubric-template-dialog">
        <DialogHeader>
          <DialogTitle className="font-hand text-xl">
            {mode === "from-assignment" ? "收藏作业量规为模板" : "将当前评分量规存为模板"}
          </DialogTitle>
          <DialogDescription>
            共 {previewItems.length} 个评分维度 · 合计 {totalPoints} 分
            {templateHasMultiLevels(previewItems) ? " · 含多档位评分标准" : ""}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="save-rubric-title">模板标题 *</Label>
            <Input
              id="save-rubric-title"
              data-testid="save-rubric-title-input"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="例如：初中数学解答题通用量规"
            />
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="space-y-1.5">
              <Label htmlFor="save-rubric-scope">可见范围</Label>
              <Select
                value={scope}
                onValueChange={(v) => setScope(v as RubricTemplateScope)}
              >
                <SelectTrigger id="save-rubric-scope" data-testid="save-rubric-scope-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="personal">个人模板</SelectItem>
                  <SelectItem value="school">校本共享</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="save-rubric-subject">适用学科</Label>
              <Select value={subjectCode} onValueChange={setSubjectCode}>
                <SelectTrigger id="save-rubric-subject">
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
              <Label htmlFor="save-rubric-grade">适用年级（选填）</Label>
              <Input
                id="save-rubric-grade"
                type="number"
                min={1}
                max={12}
                value={gradeLevelStr}
                onChange={(e) => setGradeLevelStr(e.target.value)}
                placeholder="1-12"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="save-rubric-desc">模板说明（选填）</Label>
            <Textarea
              id="save-rubric-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="简要说明适用题型或教研使用建议..."
            />
          </div>
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={submitting}
            onClick={() => onOpenChange(false)}
          >
            取消
          </Button>
          <Button
            type="button"
            disabled={submitting}
            data-testid="save-rubric-submit-btn"
            onClick={() => void handleSubmit()}
          >
            {submitting ? <Loader2 className="size-3.5 animate-spin" /> : null}
            <span>{submitting ? "保存中..." : "确认保存"}</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ==================== 2. 从模板库导入选择弹窗 ====================

export interface RubricTemplatePickerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultSubjectCode?: string;
  refreshNonce?: number;
  onSelectTemplate: (template: RubricTemplateItem) => void;
}

export function RubricTemplatePickerDialog({
  open,
  onOpenChange,
  defaultSubjectCode,
  refreshNonce = 0,
  onSelectTemplate,
}: RubricTemplatePickerDialogProps) {
  const [scopeFilter, setScopeFilter] = useState<"all" | RubricTemplateScope>("all");
  const [subjectFilter, setSubjectFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [templates, setTemplates] = useState<RubricTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    if (defaultSubjectCode && RUBRIC_SUBJECT_OPTIONS.some((o) => o.value === defaultSubjectCode)) {
      setSubjectFilter("all");
    }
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
    }, 150);
    return () => {
      window.clearTimeout(timer);
      ctrl.abort();
    };
  }, [loadTemplates, open, refreshNonce]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-2xl" data-testid="rubric-template-picker-dialog">
        <DialogHeader>
          <DialogTitle className="font-hand text-xl">从量规模板库导入</DialogTitle>
          <DialogDescription>
            按个人或校本共享、学科与关键词筛选评分量规，预览各维度与多档位后一键填充至当前作业。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="按范围筛选模板"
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
                  data-testid={`rubric-picker-scope-${opt.value}`}
                  onClick={() => setScopeFilter(opt.value)}
                >
                  {opt.label}
                </Button>
              ))}
            </div>

            <Select value={subjectFilter} onValueChange={setSubjectFilter}>
              <SelectTrigger className="h-8 w-32 text-xs" data-testid="rubric-picker-subject">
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
                placeholder="搜索标题、维度或描述..."
                data-testid="rubric-picker-search"
                className="h-8 pl-8 text-xs"
              />
            </div>
          </div>

          <ScrollArea className="max-h-[55vh] pr-2">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-xs text-ink-muted">
                <Loader2 className="size-4 animate-spin" />
                <span>正在加载量规模板...</span>
              </div>
            ) : templates.length === 0 ? (
              <Empty seed="rubric-picker-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="book" size={48} />
                  <EmptyTitle>未找到匹配的量规模板</EmptyTitle>
                  <EmptyDescription>
                    可调整筛选条件，或在「量规模板库」中新建个人或校本共享模板。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="space-y-2.5">
                {templates.map((tpl) => {
                  const isExpanded = expandedId === tpl.id;
                  const multiLevel = templateHasMultiLevels(tpl.items);
                  return (
                    <Paper
                      key={tpl.id}
                      stock="paper"
                      edge="cut"
                      tilt={false}
                      seed={`rubric-pick-${tpl.id}`}
                      data-testid={`rubric-picker-item-${tpl.id}`}
                      className="space-y-2 p-3"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-hand text-sm font-bold text-ink">
                              {tpl.title}
                            </span>
                            <Badge variant={tpl.scope === "school" ? "secondary" : "outline"}>
                              {tpl.scope === "school" ? "校本共享" : "个人"}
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
                                <span>{tpl.subjectCode}</span>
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

                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            type="button"
                            size="xs"
                            variant="ghost"
                            onClick={() => setExpandedId(isExpanded ? null : tpl.id)}
                          >
                            <span>{isExpanded ? "收起预览" : "预览维度"}</span>
                            <ChevronDown
                              className={`size-3.5 transition-transform ${isExpanded ? "rotate-180" : ""}`}
                            />
                          </Button>
                          <Button
                            type="button"
                            size="xs"
                            data-testid={`rubric-picker-apply-${tpl.id}`}
                            onClick={() => onSelectTemplate(tpl)}
                          >
                            应用到当前作业
                          </Button>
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

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

// ==================== 3. 独立量规模板库管理抽屉 ====================

export interface RubricTemplateManagerSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  currentUserId?: string;
  currentUserRole?: string;
  defaultSubjectCode?: string;
  defaultGradeLevel?: number | null;
  refreshNonce?: number;
  guardWrite: (actionLabel: string) => boolean;
  onTemplatesMutated?: () => void;
}

export function RubricTemplateManagerSheet({
  open,
  onOpenChange,
  currentUserId,
  currentUserRole,
  defaultSubjectCode = "general",
  defaultGradeLevel = null,
  refreshNonce = 0,
  guardWrite,
  onTemplatesMutated,
}: RubricTemplateManagerSheetProps) {
  const [scopeFilter, setScopeFilter] = useState<"all" | RubricTemplateScope>("all");
  const [subjectFilter, setSubjectFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [templates, setTemplates] = useState<RubricTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(null);

  // Create / Edit form state
  const [formOpen, setFormOpen] = useState(false);
  const [editingTemplate, setEditingTemplate] = useState<RubricTemplateItem | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formDesc, setFormDesc] = useState("");
  const [formScope, setFormScope] = useState<RubricTemplateScope>("personal");
  const [formSubject, setFormSubject] = useState("general");
  const [formGradeStr, setFormGradeStr] = useState("");
  const [formItems, setFormItems] = useState<AssignmentRubricItem[]>(DEFAULT_NEW_TEMPLATE_ITEMS);
  const [savingForm, setSavingForm] = useState(false);

  // Delete confirmation & fork loading state
  const [deleteTarget, setDeleteTarget] = useState<RubricTemplateItem | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [forkingId, setForkingId] = useState<string | null>(null);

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
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          className="flex h-[88vh] max-h-[88vh] w-full max-w-[min(94vw,1080px)] flex-col sm:max-w-[min(94vw,1080px)] max-sm:h-[94dvh] max-sm:max-h-[94dvh]"
          data-testid="rubric-template-manager-sheet"
          data-layout-mode="workspace"
        >
          <DialogHeader>
            <div className="flex flex-wrap items-center justify-between gap-2 pr-6">
              <div>
                <DialogTitle className="font-hand text-xl">评分量规模板库</DialogTitle>
                <DialogDescription>
                  沉淀与维护个人及校本共享评分量规，支持多档位分值标准与跨作业一键导入。
                </DialogDescription>
              </div>
              {!formOpen ? (
                <Button
                  type="button"
                  size="sm"
                  data-testid="rubric-manager-create-btn"
                  onClick={openCreateForm}
                >
                  <Plus className="size-4" />
                  <span>新建模板</span>
                </Button>
              ) : null}
            </div>
          </DialogHeader>

          <Separator className="my-3" />

          {formOpen ? (
            <ScrollArea className="flex-1 pr-3">
              <div className="space-y-4 pb-6" data-testid="rubric-manager-editor-form">
                <div className="flex items-center justify-between">
                  <h3 className="font-hand text-base font-bold text-ink">
                    {editingTemplate ? `编辑模板：${editingTemplate.title}` : "新建评分量规模板"}
                  </h3>
                  <Badge variant="outline" className="tabular-nums text-xs">
                    {formItems.length} 项 · 合计 {formTotalPoints} 分
                  </Badge>
                </div>

                <div className="space-y-1.5">
                  <Label htmlFor="rubric-mgr-title">模板标题 *</Label>
                  <Input
                    id="rubric-mgr-title"
                    data-testid="rubric-manager-title-input"
                    value={formTitle}
                    onChange={(e) => setFormTitle(e.target.value)}
                    placeholder="例如：议论文写作四档评分量规"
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
        </DialogContent>
      </Dialog>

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
