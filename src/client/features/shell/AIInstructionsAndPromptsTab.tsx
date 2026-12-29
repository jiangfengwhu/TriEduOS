import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Pin,
  PinOff,
  Plus,
  ShieldCheck,
  Sparkles,
  Trash2,
  Pencil,
  X,
} from "lucide-react";
import type { UserRole } from "@shared/types";
import {
  createAIPromptTemplate,
  deleteAIPromptTemplate,
  deleteClassAIInstruction,
  deletePersonalAIInstruction,
  dispatchCustomPromptsUpdated,
  fetchAIInstructions,
  fetchAIPromptTemplates,
  MAX_CUSTOM_INSTRUCTION_LENGTH,
  MAX_PROMPT_COMMAND_LENGTH,
  MAX_PROMPT_TEMPLATE_LENGTH,
  saveClassAIInstruction,
  savePersonalAIInstruction,
  updateAIPromptTemplate,
  type AccessibleClassOption,
  type AICustomInstructionItem,
  type AIPromptTemplateItem,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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

export interface AIInstructionsAndPromptsTabProps {
  userRole: UserRole;
  isSandbox: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  prefillTemplateContent?: string | null;
  onConsumePrefillTemplate?: () => void;
}

interface TemplateFormState {
  editingId: string | null;
  command: string;
  title: string;
  description: string;
  keywordsText: string;
  content: string;
  isPinned: boolean;
}

const EMPTY_TEMPLATE_FORM: TemplateFormState = {
  editingId: null,
  command: "",
  title: "",
  description: "",
  keywordsText: "",
  content: "",
  isPinned: false,
};

export function AIInstructionsAndPromptsTab({
  userRole,
  isSandbox,
  onDirtyChange,
  prefillTemplateContent = null,
  onConsumePrefillTemplate,
}: AIInstructionsAndPromptsTabProps) {
  const canManageClassInstructions = userRole === "teacher" || userRole === "admin";
  const isStudent = userRole === "student";

  const [loading, setLoading] = useState(true);
  const [personalContent, setPersonalContent] = useState("");
  const [personalEnabled, setPersonalEnabled] = useState(true);
  const [savedPersonalBaseline, setSavedPersonalBaseline] = useState({
    content: "",
    isEnabled: true,
  });
  const [savingPersonal, setSavingPersonal] = useState(false);

  const [accessibleClasses, setAccessibleClasses] = useState<AccessibleClassOption[]>([]);
  const [classInstructionsMap, setClassInstructionsMap] = useState<
    Record<string, AICustomInstructionItem>
  >({});
  const [selectedClassId, setSelectedClassId] = useState<string>("");
  const [classContent, setClassContent] = useState("");
  const [classEnabled, setClassEnabled] = useState(true);
  const [savingClass, setSavingClass] = useState(false);
  const [pendingClassSwitchId, setPendingClassSwitchId] = useState<string | null>(null);

  const [templates, setTemplates] = useState<AIPromptTemplateItem[]>([]);
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<TemplateFormState>(EMPTY_TEMPLATE_FORM);
  const [savingTemplate, setSavingTemplate] = useState(false);
  const [deletingTemplate, setDeletingTemplate] = useState<AIPromptTemplateItem | null>(null);
  const [deletingTemplateBusy, setDeletingTemplateBusy] = useState(false);

  const isPersonalDirty =
    !loading &&
    (personalContent !== savedPersonalBaseline.content ||
      personalEnabled !== savedPersonalBaseline.isEnabled);

  const currentClassBaseline = selectedClassId ? classInstructionsMap[selectedClassId] : undefined;
  const isClassDirty =
    !loading &&
    canManageClassInstructions &&
    Boolean(selectedClassId) &&
    (classContent !== (currentClassBaseline?.content ?? "") ||
      classEnabled !== (currentClassBaseline ? currentClassBaseline.isEnabled : true));

  const isDirty = isPersonalDirty || isClassDirty;

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  useEffect(() => {
    return () => {
      onDirtyChange?.(false);
    };
  }, [onDirtyChange]);

  // 响应从对话消息工具栏「存为 / 模板」触发的预填创建
  useEffect(() => {
    const trimmed = prefillTemplateContent?.trim();
    if (!trimmed) return;
    const clipped = Array.from(trimmed).slice(0, MAX_PROMPT_TEMPLATE_LENGTH).join("");
    const titleHint = Array.from(trimmed.replace(/\s+/g, " ")).slice(0, 16).join("");
    setForm({
      ...EMPTY_TEMPLATE_FORM,
      title: titleHint,
      content: clipped,
    });
    setFormOpen(true);
    onConsumePrefillTemplate?.();
  }, [prefillTemplateContent, onConsumePrefillTemplate]);

  const loadAll = useCallback(async () => {
    if (isSandbox) {
      setLoading(false);
      return;
    }
    setLoading(true);
    try {
      const [instrRes, tplRes] = await Promise.all([
        fetchAIInstructions(),
        fetchAIPromptTemplates(),
      ]);

      const loadedPersonalContent = instrRes.personal?.content ?? "";
      const loadedPersonalEnabled = instrRes.personal ? instrRes.personal.isEnabled : true;
      setPersonalContent(loadedPersonalContent);
      setPersonalEnabled(loadedPersonalEnabled);
      setSavedPersonalBaseline({
        content: loadedPersonalContent,
        isEnabled: loadedPersonalEnabled,
      });

      const classes = instrRes.accessibleClasses ?? [];
      setAccessibleClasses(classes);

      const map: Record<string, AICustomInstructionItem> = {};
      for (const item of instrRes.classes ?? []) {
        if (item.classId) {
          map[item.classId] = item;
        }
      }
      setClassInstructionsMap(map);

      if (classes.length > 0) {
        const nextClassId =
          selectedClassId && classes.some((c) => c.id === selectedClassId)
            ? selectedClassId
            : classes[0].id;
        setSelectedClassId(nextClassId);
        const existing = map[nextClassId];
        setClassContent(existing?.content ?? "");
        setClassEnabled(existing ? existing.isEnabled : true);
      }

      setTemplates(tplRes.items ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载指令与提示词库失败");
    } finally {
      setLoading(false);
    }
  }, [isSandbox, selectedClassId]);

  useEffect(() => {
    void loadAll();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isSandbox]);

  const applyClassSelection = (nextId: string) => {
    setSelectedClassId(nextId);
    const existing = classInstructionsMap[nextId];
    setClassContent(existing?.content ?? "");
    setClassEnabled(existing ? existing.isEnabled : true);
  };

  const handleClassChange = (nextId: string) => {
    if (nextId === selectedClassId) return;
    if (isClassDirty) {
      setPendingClassSwitchId(nextId);
      return;
    }
    applyClassSelection(nextId);
  };

  const handleConfirmClassSwitch = () => {
    if (!pendingClassSwitchId) return;
    const nextId = pendingClassSwitchId;
    setPendingClassSwitchId(null);
    applyClassSelection(nextId);
  };

  const handleSavePersonal = async () => {
    if (isSandbox) {
      toast.warning("只读沙盒模式暂不支持保存自定义指令。");
      return;
    }
    setSavingPersonal(true);
    try {
      const res = await savePersonalAIInstruction({
        content: personalContent,
        isEnabled: personalEnabled,
      });
      setPersonalContent(res.instruction.content);
      setPersonalEnabled(res.instruction.isEnabled);
      setSavedPersonalBaseline({
        content: res.instruction.content,
        isEnabled: res.instruction.isEnabled,
      });
      toast.success("已保存个人默认指令");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存个人指令失败");
    } finally {
      setSavingPersonal(false);
    }
  };

  const handleClearPersonal = async () => {
    if (isSandbox) {
      toast.warning("只读沙盒模式暂不支持清空指令。");
      return;
    }
    setSavingPersonal(true);
    try {
      await deletePersonalAIInstruction();
      setPersonalContent("");
      setPersonalEnabled(true);
      setSavedPersonalBaseline({ content: "", isEnabled: true });
      toast.success("已清空个人默认指令");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "清空个人指令失败");
    } finally {
      setSavingPersonal(false);
    }
  };

  const handleSaveClass = async () => {
    if (!selectedClassId) return;
    if (isSandbox) {
      toast.warning("只读沙盒模式暂不支持保存班级指令。");
      return;
    }
    setSavingClass(true);
    try {
      const res = await saveClassAIInstruction(selectedClassId, {
        content: classContent,
        isEnabled: classEnabled,
      });
      setClassInstructionsMap((prev) => ({
        ...prev,
        [selectedClassId]: res.instruction,
      }));
      setClassContent(res.instruction.content);
      setClassEnabled(res.instruction.isEnabled);
      toast.success("已保存当前班级教学人设");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存班级指令失败");
    } finally {
      setSavingClass(false);
    }
  };

  const handleClearClass = async () => {
    if (!selectedClassId) return;
    if (isSandbox) {
      toast.warning("只读沙盒模式暂不支持清空班级指令。");
      return;
    }
    setSavingClass(true);
    try {
      await deleteClassAIInstruction(selectedClassId);
      setClassInstructionsMap((prev) => {
        const next = { ...prev };
        delete next[selectedClassId];
        return next;
      });
      setClassContent("");
      setClassEnabled(true);
      toast.success("已清空该班级教学人设");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "清空班级指令失败");
    } finally {
      setSavingClass(false);
    }
  };

  const openCreateTemplate = () => {
    setForm(EMPTY_TEMPLATE_FORM);
    setFormOpen(true);
  };

  const openEditTemplate = (tpl: AIPromptTemplateItem) => {
    setForm({
      editingId: tpl.id,
      command: tpl.command,
      title: tpl.title,
      description: tpl.description,
      keywordsText: (tpl.keywords ?? []).join(", "),
      content: tpl.content,
      isPinned: tpl.isPinned,
    });
    setFormOpen(true);
  };

  const handleSaveTemplate = async () => {
    if (isSandbox) {
      toast.warning("只读沙盒模式暂不支持保存自定义提示词模板。");
      return;
    }
    const cleanCommand = form.command.replace(/^\/+/, "").trim();
    if (!cleanCommand) {
      toast.error("请填写斜杠命令名");
      return;
    }
    if (!form.content.trim()) {
      toast.error("请填写提示词正文");
      return;
    }
    const keywords = form.keywordsText
      .split(/[,，\s]+/)
      .map((k) => k.trim())
      .filter(Boolean);

    setSavingTemplate(true);
    try {
      const payload = {
        command: cleanCommand,
        title: form.title.trim() || cleanCommand,
        description: form.description.trim(),
        content: form.content.trim(),
        keywords,
        isPinned: form.isPinned,
      };
      if (form.editingId) {
        const res = await updateAIPromptTemplate(form.editingId, payload);
        setTemplates((prev) =>
          prev.map((item) => (item.id === form.editingId ? res.template : item)),
        );
        toast.success(`已更新 /${res.template.command} 模板`);
      } else {
        const res = await createAIPromptTemplate(payload);
        setTemplates((prev) => [res.template, ...prev]);
        toast.success(`已创建 /${res.template.command} 模板`);
      }
      setFormOpen(false);
      setForm(EMPTY_TEMPLATE_FORM);
      dispatchCustomPromptsUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存提示词模板失败");
    } finally {
      setSavingTemplate(false);
    }
  };

  const handleTogglePin = async (tpl: AIPromptTemplateItem) => {
    if (isSandbox) {
      toast.warning("只读沙盒模式暂不支持修改置顶状态。");
      return;
    }
    try {
      const res = await updateAIPromptTemplate(tpl.id, {
        command: tpl.command,
        title: tpl.title,
        description: tpl.description,
        content: tpl.content,
        keywords: tpl.keywords,
        isPinned: !tpl.isPinned,
      });
      setTemplates((prev) =>
        prev
          .map((item) => (item.id === tpl.id ? res.template : item))
          .sort((a, b) => Number(b.isPinned) - Number(a.isPinned) || b.useCount - a.useCount),
      );
      dispatchCustomPromptsUpdated();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "更新置顶状态失败");
    }
  };

  const handleDeleteTemplate = async (tpl: AIPromptTemplateItem) => {
    if (isSandbox) {
      toast.warning("只读沙盒模式暂不支持删除模板。");
      return;
    }
    setDeletingTemplateBusy(true);
    try {
      await deleteAIPromptTemplate(tpl.id);
      setTemplates((prev) => prev.filter((item) => item.id !== tpl.id));
      toast.success(`已删除 /${tpl.command} 模板`);
      dispatchCustomPromptsUpdated();
      setDeletingTemplate(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除模板失败");
    } finally {
      setDeletingTemplateBusy(false);
    }
  };

  const selectedClassName = useMemo(
    () => accessibleClasses.find((c) => c.id === selectedClassId)?.name ?? "",
    [accessibleClasses, selectedClassId],
  );

  const previewLines = useMemo(() => {
    const lines: string[] = [];
    if (personalEnabled && personalContent.trim()) {
      lines.push(`【个人默认指令】${personalContent.trim()}`);
    }
    if (canManageClassInstructions && classEnabled && classContent.trim()) {
      lines.push(
        `【班级人设${selectedClassName ? ` · ${selectedClassName}` : ""}】${classContent.trim()}`,
      );
    }
    return lines;
  }, [
    personalEnabled,
    personalContent,
    canManageClassInstructions,
    classEnabled,
    classContent,
    selectedClassName,
  ]);

  const personalLen = Array.from(personalContent).length;
  const classLen = Array.from(classContent).length;
  const tplContentLen = Array.from(form.content).length;

  return (
    <div className="space-y-4" data-testid="ai-instructions-prompts-tab">
      {/* 安全护栏提示 */}
      <div className="flex items-start gap-2 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-muted">
        <ShieldCheck className="mt-0.5 size-4 shrink-0 text-ink-you" />
        <span>
          所有自定义指令均在 K12 安全护栏与防泄题规则之后生效，严禁包含越狱、伪造系统前缀或绕过规则语句。
        </span>
      </div>

      {/* 1. 个人默认指令编辑器 */}
      <section
        className="space-y-2.5 rounded-sm border border-line-soft bg-paper px-3.5 py-3"
        data-testid="ai-personal-instruction-section"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-hand text-sm font-bold text-ink">个人默认指令</h4>
            <p className="text-xs text-ink-muted">
              {isStudent
                ? "仅支持学习偏好设置（如讲解节奏、举例风格），防泄题护栏始终生效。"
                : "跨会话自动生效，用于沉淀学科课标术语、输出结构与语气风格。"}
            </p>
          </div>
          <label className="flex cursor-pointer items-center gap-1.5 text-xs text-ink">
            <input
              type="checkbox"
              checked={personalEnabled}
              onChange={(e) => setPersonalEnabled(e.target.checked)}
              data-testid="ai-personal-instruction-enabled"
            />
            <span>{personalEnabled ? "已启用" : "已暂停"}</span>
          </label>
        </div>

        <Textarea
          value={personalContent}
          onChange={(e) => setPersonalContent(e.target.value)}
          rows={3}
          maxLength={MAX_CUSTOM_INSTRUCTION_LENGTH}
          disabled={loading}
          placeholder={
            isStudent
              ? "例如：请放慢讲解节奏，多用生活中的小例子引导我思考。"
              : "例如：备课与出题统一遵循人教版九年级数学课标术语，先给核心思路再附分层练习。"
          }
          data-testid="ai-personal-instruction-textarea"
        />

        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <span
            className={
              personalLen > MAX_CUSTOM_INSTRUCTION_LENGTH ? "text-red" : "text-ink-muted tabular-nums"
            }
            data-testid="ai-personal-instruction-count"
          >
            {personalLen} / {MAX_CUSTOM_INSTRUCTION_LENGTH} 字
          </span>
          <div className="flex items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={savingPersonal || loading || !personalContent.trim()}
              onClick={() => void handleClearPersonal()}
            >
              清空
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={savingPersonal || loading || personalLen > MAX_CUSTOM_INSTRUCTION_LENGTH}
              onClick={() => void handleSavePersonal()}
              data-testid="ai-personal-instruction-save"
            >
              <CheckCircle2 className="size-3.5" />
              <span>{savingPersonal ? "保存中..." : "保存个人指令"}</span>
            </Button>
          </div>
        </div>
      </section>

      {/* 2. 班级教学人设编辑器（仅教师与管理员） */}
      {canManageClassInstructions ? (
        <section
          className="space-y-2.5 rounded-sm border border-line-soft bg-paper px-3.5 py-3"
          data-testid="ai-class-instruction-section"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-hand text-sm font-bold text-ink">班级教学人设</h4>
              <p className="text-xs text-ink-muted">
                按授课/协作班级分别绑定难度梯度与鼓励语气，切换班级上下文时自动合并生效。
              </p>
            </div>
            {accessibleClasses.length > 0 ? (
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-ink">
                <input
                  type="checkbox"
                  checked={classEnabled}
                  onChange={(e) => setClassEnabled(e.target.checked)}
                  data-testid="ai-class-instruction-enabled"
                />
                <span>{classEnabled ? "已启用" : "已暂停"}</span>
              </label>
            ) : null}
          </div>

          {accessibleClasses.length === 0 ? (
            <p className="text-xs text-ink-muted">
              当前账号暂无可配置的授课或协作班级。
            </p>
          ) : (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="ai-class-instruction-select" className="text-xs">
                  选择授课班级
                </Label>
                <Select value={selectedClassId} onValueChange={handleClassChange}>
                  <SelectTrigger
                    id="ai-class-instruction-select"
                    data-testid="ai-class-instruction-select"
                  >
                    <SelectValue placeholder="选择授课班级" />
                  </SelectTrigger>
                  <SelectContent>
                    {accessibleClasses.map((cls) => (
                      <SelectItem key={cls.id} value={cls.id}>
                        {cls.name}
                        {classInstructionsMap[cls.id]?.content ? "（已配置）" : ""}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {pendingClassSwitchId !== null ? (
                  <div
                    role="alert"
                    data-testid="ai-class-switch-dirty-inline"
                    className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-marker/50 bg-paper-shade/60 px-2.5 py-2 text-xs"
                  >
                    <span className="text-ink">
                      「{selectedClassName || "当前班级"}」教学人设有未保存修改，切换将丢弃更改。
                    </span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        data-testid="ai-class-switch-cancel-btn"
                        onClick={() => setPendingClassSwitchId(null)}
                      >
                        留在当前班级
                      </Button>
                      <Button
                        type="button"
                        variant="destructive"
                        size="xs"
                        data-testid="ai-class-switch-confirm-btn"
                        onClick={handleConfirmClassSwitch}
                      >
                        放弃并切换
                      </Button>
                    </div>
                  </div>
                ) : null}
              </div>

              <Textarea
                value={classContent}
                onChange={(e) => setClassContent(e.target.value)}
                rows={3}
                maxLength={MAX_CUSTOM_INSTRUCTION_LENGTH}
                disabled={loading || !selectedClassId}
                placeholder="例如：实验班偏重思维拓展与压轴题变式训练，讲解简明扼要。"
                data-testid="ai-class-instruction-textarea"
              />

              <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                <span
                  className={
                    classLen > MAX_CUSTOM_INSTRUCTION_LENGTH
                      ? "text-red"
                      : "text-ink-muted tabular-nums"
                  }
                  data-testid="ai-class-instruction-count"
                >
                  {classLen} / {MAX_CUSTOM_INSTRUCTION_LENGTH} 字
                </span>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={savingClass || loading || !classContent.trim()}
                    onClick={() => void handleClearClass()}
                  >
                    清空
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={
                      savingClass ||
                      loading ||
                      !selectedClassId ||
                      classLen > MAX_CUSTOM_INSTRUCTION_LENGTH
                    }
                    onClick={() => void handleSaveClass()}
                    data-testid="ai-class-instruction-save"
                  >
                    <CheckCircle2 className="size-3.5" />
                    <span>{savingClass ? "保存中..." : "保存班级人设"}</span>
                  </Button>
                </div>
              </div>
            </>
          )}
        </section>
      ) : null}

      {/* 3. 生效预览 */}
      <section
        className="space-y-1.5 rounded-sm border border-dashed border-line bg-paper-shade/30 px-3.5 py-2.5 text-xs"
        data-testid="ai-instructions-preview"
      >
        <div className="flex items-center gap-1.5 font-medium text-ink">
          <Sparkles className="size-3.5 text-ink-you" />
          <span>当前生效指令预览</span>
        </div>
        {previewLines.length === 0 ? (
          <p className="text-ink-muted">
            暂未启用个人或当前班级指令，对话将使用系统默认角色提示词。
          </p>
        ) : (
          <div className="space-y-1 whitespace-pre-wrap text-ink-muted">
            {previewLines.map((line, idx) => (
              <p key={idx} className="leading-relaxed">
                {line}
              </p>
            ))}
          </div>
        )}
      </section>

      <Separator />

      {/* 4. 自定义 / 斜杠提示词库 */}
      <section className="space-y-3" data-testid="ai-prompt-templates-section">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h4 className="font-hand text-sm font-bold text-ink">自定义 / 斜杠提示词库</h4>
            <p className="text-xs text-ink-muted">
              在全局助手输入框键入 <code className="font-mono">/</code> 即可检索与一键上屏，置顶模板优先展示。
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={openCreateTemplate}
            data-testid="ai-new-prompt-template-btn"
          >
            <Plus className="size-3.5" />
            <span>新建 / 模板</span>
          </Button>
        </div>

        {formOpen ? (
          <div
            className="space-y-2.5 rounded-sm border border-line bg-paper-shade/30 p-3 text-xs"
            data-testid="ai-prompt-template-form"
          >
            <div className="flex items-center justify-between">
              <span className="font-medium text-ink">
                {form.editingId ? "编辑自定义 / 模板" : "新建自定义 / 模板"}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-6"
                onClick={() => setFormOpen(false)}
                aria-label="关闭模板表单"
              >
                <X className="size-3.5" />
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="tpl-command" className="text-xs">
                  斜杠命令名（不含 /）
                </Label>
                <Input
                  id="tpl-command"
                  value={form.command}
                  onChange={(e) => setForm((f) => ({ ...f, command: e.target.value }))}
                  maxLength={MAX_PROMPT_COMMAND_LENGTH}
                  placeholder="例如：周报评语"
                  data-testid="ai-tpl-command-input"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tpl-title" className="text-xs">
                  展示标题
                </Label>
                <Input
                  id="tpl-title"
                  value={form.title}
                  onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                  maxLength={80}
                  placeholder="例如：班主任三段式周报评语"
                  data-testid="ai-tpl-title-input"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="tpl-desc" className="text-xs">
                  一句话说明（选填）
                </Label>
                <Input
                  id="tpl-desc"
                  value={form.description}
                  onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  maxLength={200}
                  placeholder="按亮点、薄弱点与家校建议生成"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="tpl-keywords" className="text-xs">
                  检索关键词（逗号分隔，选填）
                </Label>
                <Input
                  id="tpl-keywords"
                  value={form.keywordsText}
                  onChange={(e) => setForm((f) => ({ ...f, keywordsText: e.target.value }))}
                  placeholder="周报, 评语, 家校"
                />
              </div>
            </div>

            <div className="space-y-1">
              <Label htmlFor="tpl-content" className="text-xs">
                提示词正文
              </Label>
              <Textarea
                id="tpl-content"
                value={form.content}
                onChange={(e) => setForm((f) => ({ ...f, content: e.target.value }))}
                rows={3}
                maxLength={MAX_PROMPT_TEMPLATE_LENGTH}
                placeholder="请结合当前上下文，按「本周亮点—待巩固点—下周建议」三段式生成评语："
                data-testid="ai-tpl-content-textarea"
              />
              <div className="flex items-center justify-between text-ink-muted">
                <label className="flex cursor-pointer items-center gap-1.5 text-ink">
                  <input
                    type="checkbox"
                    checked={form.isPinned}
                    onChange={(e) => setForm((f) => ({ ...f, isPinned: e.target.checked }))}
                    data-testid="ai-tpl-pin-checkbox"
                  />
                  <span>置顶到 / 浮层首位</span>
                </label>
                <span className="tabular-nums">
                  {tplContentLen} / {MAX_PROMPT_TEMPLATE_LENGTH} 字
                </span>
              </div>
            </div>

            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setFormOpen(false)}
              >
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                disabled={savingTemplate}
                onClick={() => void handleSaveTemplate()}
                data-testid="ai-tpl-save-btn"
              >
                <CheckCircle2 className="size-3.5" />
                <span>{savingTemplate ? "保存中..." : "保存模板"}</span>
              </Button>
            </div>
          </div>
        ) : null}

        {templates.length === 0 ? (
          <p className="rounded-sm border border-dashed border-line-soft px-3 py-4 text-center text-xs text-ink-muted">
            尚未创建自定义 / 模板，点击右上角「新建 / 模板」沉淀高频提示词。
          </p>
        ) : (
          <div className="space-y-2" data-testid="ai-prompt-templates-list">
            {templates.map((tpl) => (
              <div
                key={tpl.id}
                className="flex items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper px-3 py-2 text-xs"
                data-testid={`ai-prompt-template-row-${tpl.id}`}
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="rounded bg-paper-shade px-1.5 py-0.5 font-mono font-medium text-ink">
                      /{tpl.command}
                    </span>
                    <span className="font-medium text-ink">{tpl.title}</span>
                    {tpl.isPinned ? (
                      <Badge variant="secondary" className="text-xs">
                        置顶
                      </Badge>
                    ) : null}
                    {tpl.useCount > 0 ? (
                      <span className="text-ink-muted tabular-nums">已用 {tpl.useCount} 次</span>
                    ) : null}
                  </div>
                  <p className="line-clamp-2 text-ink-muted">
                    {tpl.description || tpl.content}
                  </p>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    title={tpl.isPinned ? "取消置顶" : "置顶"}
                    aria-label={tpl.isPinned ? "取消置顶" : "置顶"}
                    onClick={() => void handleTogglePin(tpl)}
                  >
                    {tpl.isPinned ? (
                      <PinOff className="size-3.5 text-ink-muted" />
                    ) : (
                      <Pin className="size-3.5 text-ink-muted" />
                    )}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7"
                    title="编辑模板"
                    aria-label="编辑模板"
                    onClick={() => openEditTemplate(tpl)}
                  >
                    <Pencil className="size-3.5 text-ink-muted" />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-7 text-red hover:text-red"
                    title="删除模板"
                    aria-label="删除模板"
                    data-testid={`ai-prompt-template-delete-${tpl.id}`}
                    onClick={() => setDeletingTemplate(tpl)}
                  >
                    <Trash2 className="size-3.5" />
                  </Button>
                </div>
              </div>
            ))}
            {deletingTemplate !== null ? (
              <div
                role="alert"
                data-testid="ai-delete-template-inline-confirm"
                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-red/40 bg-paper-shade/60 px-3 py-2 text-xs"
              >
                <span className="text-ink">
                  确认删除模板「{deletingTemplate.title}」（
                  <span className="font-mono">/{deletingTemplate.command}</span>）？删除后不可恢复。
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    disabled={deletingTemplateBusy}
                    data-testid="ai-delete-template-cancel-btn"
                    onClick={() => setDeletingTemplate(null)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    variant="destructive"
                    size="xs"
                    disabled={deletingTemplateBusy}
                    data-testid="ai-delete-template-confirm-btn"
                    onClick={() => void handleDeleteTemplate(deletingTemplate)}
                  >
                    {deletingTemplateBusy ? "删除中..." : "确认删除"}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}
