import { useEffect, useMemo, useState } from "react";
import { Building2, Pencil, Pin, Plus, Search, Trash2, User } from "lucide-react";
import type {
  TeacherMessageTemplateCategory,
  TeacherMessageTemplateItem,
  TeacherMessageTemplateScope,
} from "@shared/types";
import {
  createMessageTemplateApi,
  deleteMessageTemplateApi,
  updateMessageTemplateApi,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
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
import { toast } from "@/components/ui/sonner";
import { Textarea } from "@/components/ui/textarea";
import {
  getMessageTemplateCategoryLabel,
  MESSAGE_TEMPLATE_CATEGORIES,
  MESSAGE_TEMPLATE_PLACEHOLDERS,
} from "./messageTemplateHelpers";

export interface TeacherMessageTemplateManagerDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: TeacherMessageTemplateItem[];
  currentUserId: string;
  isAdmin: boolean;
  isSandbox: boolean;
  guardWrite: (actionLabel: string) => boolean;
  onTemplatesChange: (next: TeacherMessageTemplateItem[]) => void;
}

export function TeacherMessageTemplateManagerDialog({
  open,
  onOpenChange,
  templates,
  currentUserId,
  isAdmin,
  isSandbox,
  guardWrite,
  onTemplatesChange,
}: TeacherMessageTemplateManagerDialogProps) {
  const [scopeFilter, setScopeFilter] = useState<"all" | TeacherMessageTemplateScope>("all");
  const [categoryFilter, setCategoryFilter] = useState<"all" | TeacherMessageTemplateCategory>("all");
  const [searchQuery, setSearchQuery] = useState("");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [formTitle, setFormTitle] = useState("");
  const [formCategory, setFormCategory] = useState<TeacherMessageTemplateCategory>("homework");
  const [formScope, setFormScope] = useState<TeacherMessageTemplateScope>("personal");
  const [formContent, setFormContent] = useState("");
  const [formPinned, setFormPinned] = useState(false);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const canModifyTemplate = (tpl: TeacherMessageTemplateItem) => {
    if (tpl.isDefault) return false;
    if (tpl.scope === "school") return isAdmin;
    return tpl.creatorUserId === currentUserId;
  };

  const filteredTemplates = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return templates.filter((tpl) => {
      if (scopeFilter !== "all" && tpl.scope !== scopeFilter) return false;
      if (categoryFilter !== "all" && tpl.category !== categoryFilter) return false;
      if (q) {
        const hit =
          tpl.title.toLowerCase().includes(q) || tpl.content.toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [categoryFilter, scopeFilter, searchQuery, templates]);

  const resetForm = () => {
    setEditingId(null);
    setFormTitle("");
    setFormCategory("homework");
    setFormScope("personal");
    setFormContent("");
    setFormPinned(false);
  };

  useEffect(() => {
    if (!open) return;
    setScopeFilter("all");
    setCategoryFilter("all");
    setSearchQuery("");
    setEditingId(null);
    setFormTitle("");
    setFormCategory("homework");
    setFormScope("personal");
    setFormContent("");
    setFormPinned(false);
  }, [open]);

  const startEdit = (tpl: TeacherMessageTemplateItem) => {
    if (!canModifyTemplate(tpl)) {
      toast.error("您无权编辑该模板");
      return;
    }
    setEditingId(tpl.id);
    setFormTitle(tpl.title);
    setFormCategory(tpl.category);
    setFormScope(tpl.scope);
    setFormContent(tpl.content);
    setFormPinned(tpl.isPinned);
  };

  const insertPlaceholder = (token: string) => {
    setFormContent((prev) => (prev ? `${prev}${token}` : token));
  };

  const handleSave = async () => {
    if (!guardWrite(editingId ? "更新家校沟通模板" : "创建家校沟通模板")) return;
    const title = formTitle.trim();
    const content = formContent.trim();
    if (!title || !content) {
      toast.error("请填写模板标题和正文内容");
      return;
    }
    const targetScope: TeacherMessageTemplateScope =
      formScope === "school" && isAdmin ? "school" : "personal";

    setSaving(true);
    try {
      if (editingId) {
        const res = await updateMessageTemplateApi(editingId, {
          title,
          category: formCategory,
          scope: targetScope,
          content,
          isPinned: formPinned,
        });
        onTemplatesChange(
          templates.map((item) => (item.id === editingId ? res.template : item)),
        );
        toast.success("已更新家校沟通模板");
      } else {
        const res = await createMessageTemplateApi({
          title,
          category: formCategory,
          scope: targetScope,
          content,
          isPinned: formPinned,
        });
        onTemplatesChange([res.template, ...templates]);
        toast.success("已保存新的家校沟通模板");
      }
      resetForm();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存模板失败，请稍后重试");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (tpl: TeacherMessageTemplateItem) => {
    if (!canModifyTemplate(tpl)) {
      toast.error("您无权删除该模板");
      return;
    }
    if (!guardWrite("删除家校沟通模板")) return;
    setDeletingId(tpl.id);
    try {
      await deleteMessageTemplateApi(tpl.id);
      onTemplatesChange(templates.filter((item) => item.id !== tpl.id));
      if (editingId === tpl.id) {
        resetForm();
      }
      toast.success("已删除模板");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除模板失败，请稍后重试");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        rules="none"
        data-layout-mode="workspace"
        data-testid="teacher-message-templates-dialog"
        className="max-w-4xl p-5 sm:p-6"
      >
        <DialogHeader className="space-y-1">
          <DialogTitle className="font-hand text-xl font-bold text-ink">
            家校沟通模板库管理
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-muted">
            沉淀个人常用话术或维护全校共享通知模板，支持自动替换学生、家长与班级信息。
          </DialogDescription>
        </DialogHeader>

        <div className="mt-2 grid grid-cols-1 gap-5 lg:grid-cols-12">
          {/* 左侧：已保存模板列表与筛选 */}
          <div className="flex flex-col gap-3 lg:col-span-7">
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative min-w-[180px] flex-1">
                <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
                <Input
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="搜索模板标题或正文..."
                  aria-label="搜索模板标题或正文"
                  data-testid="teacher-msg-tpl-manager-search"
                  className="h-8 pl-8 text-xs"
                />
              </div>
              <div className="flex items-center gap-1" role="group" aria-label="作用域筛选">
                {(
                  [
                    { value: "all", label: "全部" },
                    { value: "personal", label: "个人" },
                    { value: "school", label: "校本" },
                  ] as const
                ).map((item) => (
                  <Button
                    key={item.value}
                    type="button"
                    size="sm"
                    variant={scopeFilter === item.value ? "default" : "outline"}
                    className="h-7 px-2.5 text-xs"
                    onClick={() => setScopeFilter(item.value)}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="场景分类筛选">
              <Button
                type="button"
                size="sm"
                variant={categoryFilter === "all" ? "secondary" : "ghost"}
                className="h-7 px-2 text-xs"
                onClick={() => setCategoryFilter("all")}
              >
                全部分类
              </Button>
              {MESSAGE_TEMPLATE_CATEGORIES.map((cat) => (
                <Button
                  key={cat.value}
                  type="button"
                  size="sm"
                  variant={categoryFilter === cat.value ? "secondary" : "ghost"}
                  className="h-7 px-2 text-xs"
                  onClick={() => setCategoryFilter(cat.value)}
                >
                  {cat.label}
                </Button>
              ))}
            </div>

            <Paper stock="index-card" rules="none" seed="msg-tpl-list" className="h-[360px] p-3">
              <ScrollArea className="h-full pr-1">
                {filteredTemplates.length === 0 ? (
                  <Empty seed="msg-tpl-empty" className="py-10">
                    <EmptyHeader>
                      <EmptyTitle>暂无匹配的自定义模板</EmptyTitle>
                      <EmptyDescription>
                        可在右侧新建个人话术模板；内置默认模板随时可在撰写栏一键选用。
                      </EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <div className="flex flex-col gap-2.5">
                    {filteredTemplates.map((tpl) => {
                      const editable = canModifyTemplate(tpl);
                      const isEditing = editingId === tpl.id;
                      return (
                        <div
                          key={tpl.id}
                          data-testid={`teacher-msg-tpl-item-${tpl.id}`}
                          className={`rounded-sm border p-3 transition-colors ${
                            isEditing
                              ? "border-ink-you bg-paper-shade/80"
                              : "border-line-soft bg-paper/75"
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-1.5">
                                {tpl.isPinned ? (
                                  <Pin className="size-3 shrink-0 text-ink-you" />
                                ) : null}
                                <span className="truncate font-hand text-sm font-bold text-ink">
                                  {tpl.title}
                                </span>
                                <Badge variant="outline" className="text-xs">
                                  {getMessageTemplateCategoryLabel(tpl.category)}
                                </Badge>
                                <Badge
                                  variant={tpl.scope === "school" ? "secondary" : "outline"}
                                  className="gap-1 text-xs"
                                >
                                  {tpl.scope === "school" ? (
                                    <Building2 className="size-3" />
                                  ) : (
                                    <User className="size-3" />
                                  )}
                                  <span>{tpl.scope === "school" ? "校本共享" : "个人模板"}</span>
                                </Badge>
                              </div>
                              <p className="line-clamp-3 whitespace-pre-wrap text-xs text-ink-soft">
                                {tpl.content}
                              </p>
                            </div>
                            {editable ? (
                              <div className="flex shrink-0 items-center gap-1">
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs"
                                  disabled={isSandbox}
                                  data-testid={`teacher-msg-tpl-edit-${tpl.id}`}
                                  onClick={() => startEdit(tpl)}
                                >
                                  <Pencil className="size-3.5" />
                                  <span>编辑</span>
                                </Button>
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  className="h-7 px-2 text-xs text-red hover:text-red"
                                  disabled={isSandbox || deletingId === tpl.id}
                                  data-testid={`teacher-msg-tpl-delete-${tpl.id}`}
                                  onClick={() => void handleDelete(tpl)}
                                >
                                  <Trash2 className="size-3.5" />
                                  <span>删除</span>
                                </Button>
                              </div>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </ScrollArea>
            </Paper>
          </div>

          {/* 右侧：新建 / 编辑模板表单 */}
          <Paper
            stock="slip"
            rules="none"
            seed="msg-tpl-editor"
            className="flex flex-col gap-3 border border-line-soft p-4 lg:col-span-5"
          >
            <div className="flex items-center justify-between">
              <h3 className="font-hand text-base font-bold text-ink">
                {editingId ? "编辑模板" : "新建家校沟通模板"}
              </h3>
              {editingId ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="h-7 px-2 text-xs"
                  onClick={resetForm}
                >
                  取消编辑
                </Button>
              ) : null}
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="msg-tpl-title" className="text-xs">
                模板标题
              </Label>
              <Input
                id="msg-tpl-title"
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                maxLength={80}
                placeholder="例如：晚自习作业温馨提醒"
                data-testid="teacher-msg-tpl-title-input"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1.5">
                <Label className="text-xs">场景分类</Label>
                <Select
                  value={formCategory}
                  onValueChange={(v) => setFormCategory(v as TeacherMessageTemplateCategory)}
                >
                  <SelectTrigger className="h-9 text-xs" data-testid="teacher-msg-tpl-category-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {MESSAGE_TEMPLATE_CATEGORIES.map((cat) => (
                      <SelectItem key={cat.value} value={cat.value}>
                        {cat.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="space-y-1.5">
                <Label className="text-xs">作用域</Label>
                <Select
                  value={formScope}
                  onValueChange={(v) => setFormScope(v as TeacherMessageTemplateScope)}
                  disabled={!isAdmin}
                >
                  <SelectTrigger className="h-9 text-xs" data-testid="teacher-msg-tpl-scope-select">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="personal">个人模板</SelectItem>
                    {isAdmin ? <SelectItem value="school">校本共享</SelectItem> : null}
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex flex-wrap items-center justify-between gap-1">
                <Label htmlFor="msg-tpl-content" className="text-xs">
                  模板正文
                </Label>
                <div className="flex flex-wrap items-center gap-1">
                  {MESSAGE_TEMPLATE_PLACEHOLDERS.map((ph) => (
                    <Button
                      key={ph.token}
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-6 px-1.5 text-xs"
                      data-testid={`teacher-msg-tpl-insert-${ph.token.slice(1, -1)}`}
                      onClick={() => insertPlaceholder(ph.token)}
                    >
                      +{ph.label}
                    </Button>
                  ))}
                </div>
              </div>
              <Textarea
                id="msg-tpl-content"
                value={formContent}
                onChange={(e) => setFormContent(e.target.value)}
                rows={6}
                maxLength={2000}
                placeholder="输入常用回复正文，可点击上方按钮插入 {parent_name}、{student_name}、{class_name} 占位符..."
                data-testid="teacher-msg-tpl-content-input"
              />
            </div>

            <div className="flex items-center justify-between pt-1">
              <Button
                type="button"
                size="sm"
                variant={formPinned ? "secondary" : "ghost"}
                className="h-7 gap-1 px-2 text-xs"
                onClick={() => setFormPinned((prev) => !prev)}
              >
                <Pin className="size-3.5" />
                <span>{formPinned ? "已置顶常用" : "置顶常用"}</span>
              </Button>

              <Button
                type="button"
                size="sm"
                disabled={saving || isSandbox}
                data-testid="teacher-msg-tpl-save-btn"
                onClick={() => void handleSave()}
              >
                <Plus className="size-3.5" />
                <span>{saving ? "保存中..." : editingId ? "保存修改" : "保存模板"}</span>
              </Button>
            </div>
          </Paper>
        </div>
      </DialogContent>
    </Dialog>
  );
}
