import React, { useCallback, useEffect, useState } from "react";
import {
  BookOpen,
  Check,
  Edit3,
  Layers,
  Plus,
  Search,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import type {
  AssignmentRubricItem,
  RubricTemplateItem,
  RubricTemplateScope,
} from "../../../shared/types";
import {
  createRubricTemplateApi,
  deleteRubricTemplateApi,
  listRubricTemplatesApi,
  updateRubricTemplateApi,
} from "../../lib/api";
import {
  buildDefaultRubricLevels,
  calculateRubricTotalPoints,
  normalizeRubricItems,
} from "../../lib/rubricUtils";

interface RubricLibraryModalProps {
  open: boolean;
  onClose: () => void;
  onImport: (rubricItems: AssignmentRubricItem[], templateTitle: string) => void;
  defaultSubject?: string;
  currentUserId?: string;
  isSchoolAdmin?: boolean;
}

const EMPTY_CRITERION = (): AssignmentRubricItem => ({
  criterion: "",
  maxPoints: 10,
  description: "",
  levels: buildDefaultRubricLevels(10),
});

const INPUT_CLS =
  "w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]";

export const RubricLibraryModal: React.FC<RubricLibraryModalProps> = ({
  open,
  onClose,
  onImport,
  defaultSubject = "",
  currentUserId,
  isSchoolAdmin = false,
}) => {
  const [templates, setTemplates] = useState<RubricTemplateItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [scopeFilter, setScopeFilter] = useState<"all" | RubricTemplateScope>("all");
  const [searchText, setSearchText] = useState("");

  // 编辑/新建模板表单状态
  const [editorMode, setEditorMode] = useState<"list" | "create" | "edit">("list");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [scope, setScope] = useState<RubricTemplateScope>("personal");
  const [subjectCode, setSubjectCode] = useState(defaultSubject);
  const [gradeLevel, setGradeLevel] = useState<string>("");
  const [description, setDescription] = useState("");
  const [rubricItems, setRubricItems] = useState<AssignmentRubricItem[]>([EMPTY_CRITERION()]);
  const [saving, setSaving] = useState(false);

  const loadTemplates = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await listRubricTemplatesApi({
        scope: scopeFilter,
        q: searchText.trim() || undefined,
      });
      setTemplates(res.templates ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载量规模板库失败");
    } finally {
      setLoading(false);
    }
  }, [scopeFilter, searchText]);

  useEffect(() => {
    if (!open) return;
    void loadTemplates();
  }, [open, loadTemplates]);

  if (!open) return null;

  const openCreateForm = () => {
    setEditorMode("create");
    setEditingId(null);
    setTitle("");
    setScope("personal");
    setSubjectCode(defaultSubject);
    setGradeLevel("");
    setDescription("");
    setRubricItems([EMPTY_CRITERION()]);
    setError(null);
  };

  const openEditForm = (tpl: RubricTemplateItem) => {
    setEditorMode("edit");
    setEditingId(tpl.id);
    setTitle(tpl.title);
    setScope(tpl.scope);
    setSubjectCode(tpl.subjectCode && tpl.subjectCode !== "general" ? tpl.subjectCode : "");
    setGradeLevel(tpl.gradeLevel != null ? String(tpl.gradeLevel) : "");
    setDescription(tpl.description || "");
    const tplItems = Array.isArray(tpl.items) ? tpl.items : [];
    setRubricItems(
      tplItems.length > 0
        ? tplItems.map((item) => ({
            ...item,
            levels: item.levels ? item.levels.map((l) => ({ ...l })) : undefined,
          }))
        : [EMPTY_CRITERION()],
    );
    setError(null);
  };

  const handleSaveTemplate = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleaned = normalizeRubricItems(rubricItems);
    if (!title.trim()) {
      setError("请填写量规模板名称");
      return;
    }
    if (cleaned.length === 0) {
      setError("请至少添加一个有效的评分维度");
      return;
    }
    const parsedGradeLevel =
      gradeLevel.trim() === "" ? null : Number.parseInt(gradeLevel.trim(), 10);
    if (
      parsedGradeLevel !== null &&
      (!Number.isInteger(parsedGradeLevel) || parsedGradeLevel < 1 || parsedGradeLevel > 12)
    ) {
      setError("年级必须在 1-12 之间");
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const payload = {
        title: title.trim(),
        scope,
        subjectCode: subjectCode.trim(),
        gradeLevel: parsedGradeLevel,
        description: description.trim(),
        items: cleaned,
      };
      if (editorMode === "edit" && editingId) {
        await updateRubricTemplateApi(editingId, payload);
      } else {
        await createRubricTemplateApi(payload);
      }
      setEditorMode("list");
      await loadTemplates();
    } catch (err) {
      setError(err instanceof Error ? err.message : "保存量规模板失败");
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteTemplate = async (tpl: RubricTemplateItem) => {
    setError(null);
    try {
      await deleteRubricTemplateApi(tpl.id);
      setTemplates((prev) => prev.filter((item) => item.id !== tpl.id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "删除量规模板失败");
    }
  };

  const canModify = (tpl: RubricTemplateItem) => {
    if (!currentUserId) return true;
    if (tpl.creatorUserId === currentUserId) return true;
    return tpl.scope === "school" && isSchoolAdmin;
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      role="dialog"
      aria-modal="true"
      aria-label="多档位量规模板库"
    >
      <div className="flex max-h-[88vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-card)] shadow-2xl">
        {/* 头部 */}
        <div className="flex items-center justify-between border-b border-[var(--surface-border)] px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
              <Layers className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                {editorMode === "list"
                  ? "多档位评分量规库"
                  : editorMode === "create"
                    ? "新建量规模板"
                    : "编辑量规模板"}
              </h3>
              <p className="text-xs text-[var(--ink-secondary)]">
                支持个人沉淀与校本共享，一键导入到作业并支持多档位点击打分
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {editorMode === "list" ? (
              <button
                type="button"
                onClick={openCreateForm}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
              >
                <Plus className="h-3.5 w-3.5" />
                新建模板
              </button>
            ) : (
              <button
                type="button"
                onClick={() => setEditorMode("list")}
                className="rounded-lg border border-[var(--surface-border)] px-3 py-1.5 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-muted)]"
              >
                返回列表
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-[var(--ink-secondary)] hover:bg-[var(--surface-muted)]"
              aria-label="关闭"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>

        {/* 错误提示 */}
        {error && (
          <div className="mx-5 mt-3 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]">
            {error}
          </div>
        )}

        {/* 主内容 */}
        <div className="flex-1 overflow-y-auto p-5">
          {editorMode === "list" ? (
            <div className="space-y-4">
              {/* 筛选栏 */}
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="inline-flex rounded-lg border border-[var(--surface-border)] bg-[var(--surface-muted)] p-0.5 text-xs">
                  {(
                    [
                      ["all", "全部模板"],
                      ["personal", "我的个人模板"],
                      ["school", "校本共享模板"],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setScopeFilter(val)}
                      className={`rounded-md px-3 py-1 font-medium transition ${
                        scopeFilter === val
                          ? "bg-[var(--surface-card)] text-[var(--ink-primary)] shadow-xs"
                          : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>

                <div className="relative min-w-[200px] flex-1">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
                  <input
                    type="text"
                    value={searchText}
                    onChange={(e) => setSearchText(e.target.value)}
                    placeholder="按标题、学科或描述搜索量规..."
                    className={`${INPUT_CLS} pl-8`}
                  />
                </div>
              </div>

              {/* 列表 */}
              {loading ? (
                <div className="py-12 text-center text-xs text-[var(--ink-secondary)]">
                  正在加载量规模板...
                </div>
              ) : templates.length === 0 ? (
                <div className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 py-12 text-center">
                  <BookOpen className="mx-auto mb-2 h-8 w-8 text-[var(--ink-muted)]" />
                  <p className="text-sm font-medium text-[var(--ink-primary)]">暂无量规模板</p>
                  <p className="mt-1 text-xs text-[var(--ink-secondary)]">
                    可点击右上角「新建模板」，或在作业编辑区将当前量规一键收藏到模板库
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                  {templates.map((tpl) => (
                    <div
                      key={tpl.id}
                      className="flex flex-col justify-between rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4 transition hover:border-[var(--role-border)]"
                    >
                      <div className="space-y-2">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="truncate text-sm font-semibold text-[var(--ink-primary)]">
                                {tpl.title}
                              </span>
                              <span
                                className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${
                                  tpl.scope === "school"
                                    ? "bg-[var(--tone-success-bg)] text-[var(--tone-success-ink)]"
                                    : "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                }`}
                              >
                                {tpl.scope === "school" ? "校本共享" : "个人模板"}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-[11px] text-[var(--ink-secondary)]">
                              {tpl.subjectCode && tpl.subjectCode !== "general" && (
                                <span>学科：{tpl.subjectCode}</span>
                              )}
                              {tpl.gradeLevel != null && <span>年级：{tpl.gradeLevel}年级</span>}
                              <span>
                                {(tpl.items ?? []).length} 个维度 · 总分 {tpl.totalPoints} 分
                              </span>
                            </div>
                          </div>
                        </div>

                        {tpl.description && (
                          <p className="line-clamp-2 text-xs text-[var(--ink-secondary)]">
                            {tpl.description}
                          </p>
                        )}

                        <div className="space-y-1 pt-1">
                          {(tpl.items ?? []).slice(0, 3).map((item, idx) => (
                            <div
                              key={`${tpl.id}-item-${idx}`}
                              className="rounded-lg bg-[var(--surface-muted)] px-2.5 py-1.5 text-[11px]"
                            >
                              <div className="flex items-center justify-between font-medium text-[var(--ink-primary)]">
                                <span className="truncate">{item.criterion}</span>
                                <span className="shrink-0 text-[var(--role-soft-ink)]">
                                  {item.maxPoints} 分
                                </span>
                              </div>
                              {item.levels && item.levels.length > 0 && (
                                <div className="mt-1 flex flex-wrap gap-1">
                                  {item.levels.map((lvl, lIdx) => (
                                    <span
                                      key={lIdx}
                                      className="rounded bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] text-[var(--ink-secondary)]"
                                    >
                                      {lvl.label} {lvl.points}分
                                    </span>
                                  ))}
                                </div>
                              )}
                            </div>
                          ))}
                          {(tpl.items ?? []).length > 3 && (
                            <div className="text-[11px] text-[var(--ink-muted)]">
                              还有 {(tpl.items ?? []).length - 3} 个评分维度...
                            </div>
                          )}
                        </div>
                      </div>

                      <div className="mt-3 flex items-center justify-between border-t border-[var(--surface-border)] pt-3">
                        <div className="flex items-center gap-1">
                          {canModify(tpl) && (
                            <>
                              <button
                                type="button"
                                onClick={() => openEditForm(tpl)}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--ink-secondary)] hover:bg-[var(--surface-muted)] hover:text-[var(--ink-primary)]"
                              >
                                <Edit3 className="h-3 w-3" />
                                编辑
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleDeleteTemplate(tpl)}
                                className="inline-flex items-center gap-1 rounded-md px-2 py-1 text-[11px] text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)]"
                              >
                                <Trash2 className="h-3 w-3" />
                                删除
                              </button>
                            </>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => {
                            onImport(normalizeRubricItems(tpl.items ?? []), tpl.title);
                            onClose();
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-medium text-white hover:opacity-90"
                        >
                          <Check className="h-3.5 w-3.5" />
                          导入到作业
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : (
            <form onSubmit={handleSaveTemplate} className="space-y-4">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-primary)]">
                    模板名称 *
                  </label>
                  <input
                    type="text"
                    required
                    value={title}
                    onChange={(e) => setTitle(e.target.value)}
                    placeholder="如：初中议论文写作四维量规"
                    className={INPUT_CLS}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-primary)]">
                    可见范围
                  </label>
                  <select
                    value={scope}
                    onChange={(e) => setScope(e.target.value as RubricTemplateScope)}
                    className={INPUT_CLS}
                  >
                    <option value="personal">个人模板（仅自己可见）</option>
                    <option value="school">校本共享（同校教师可用）</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-primary)]">
                    学科
                  </label>
                  <input
                    type="text"
                    value={subjectCode}
                    onChange={(e) => setSubjectCode(e.target.value)}
                    placeholder="如：语文、数学、物理"
                    className={INPUT_CLS}
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-primary)]">
                    适用年级（可选）
                  </label>
                  <select
                    value={gradeLevel}
                    onChange={(e) => setGradeLevel(e.target.value)}
                    className={INPUT_CLS}
                  >
                    <option value="">不限年级</option>
                    {Array.from({ length: 12 }, (_, idx) => idx + 1).map((lvl) => (
                      <option key={lvl} value={String(lvl)}>
                        {lvl} 年级
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ink-primary)]">
                  模板说明
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="简要说明适用作业类型与评分建议"
                  className={INPUT_CLS}
                />
              </div>

              {/* 维度列表 */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div className="text-xs font-semibold text-[var(--ink-primary)]">
                    评分维度（总分：{calculateRubricTotalPoints(rubricItems)} 分）
                  </div>
                  <button
                    type="button"
                    onClick={() => setRubricItems((prev) => [...prev, EMPTY_CRITERION()])}
                    className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] px-2.5 py-1 text-xs text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    添加维度
                  </button>
                </div>

                {rubricItems.map((item, idx) => (
                  <div
                    key={idx}
                    className="space-y-2.5 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/60 p-3.5"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        value={item.criterion}
                        onChange={(e) =>
                          setRubricItems((prev) =>
                            prev.map((r, i) => (i === idx ? { ...r, criterion: e.target.value } : r)),
                          )
                        }
                        placeholder={`维度 ${idx + 1}（如：论点与立意）`}
                        className="min-w-[160px] flex-1 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                      />
                      <div className="flex items-center gap-1">
                        <span className="text-xs text-[var(--ink-secondary)]">满分</span>
                        <input
                          type="number"
                          min={0}
                          value={item.maxPoints}
                          onChange={(e) => {
                            const val = Math.max(0, Number(e.target.value) || 0);
                            setRubricItems((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, maxPoints: val } : r)),
                            );
                          }}
                          className="w-16 rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1.5 text-xs text-[var(--ink-primary)]"
                        />
                      </div>
                      <button
                        type="button"
                        onClick={() =>
                          setRubricItems((prev) =>
                            prev.map((r, i) =>
                              i === idx
                                ? {
                                    ...r,
                                    levels: buildDefaultRubricLevels(r.maxPoints || 10),
                                  }
                                : r,
                            ),
                          )
                        }
                        className="inline-flex items-center gap-1 rounded-md bg-[var(--role-soft)] px-2 py-1 text-[11px] text-[var(--role-soft-ink)] hover:opacity-90"
                      >
                        <Sparkles className="h-3 w-3" />
                        生成默认四档
                      </button>
                      {rubricItems.length > 1 && (
                        <button
                          type="button"
                          onClick={() =>
                            setRubricItems((prev) => prev.filter((_, i) => i !== idx))
                          }
                          className="rounded-md p-1 text-[var(--tone-danger-ink)] hover:bg-[var(--tone-danger-bg)]"
                          aria-label="删除维度"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>

                    <input
                      type="text"
                      value={item.description}
                      onChange={(e) =>
                        setRubricItems((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, description: e.target.value } : r,
                          ),
                        )
                      }
                      placeholder="该维度的总体评分说明（可选）"
                      className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1.5 text-xs text-[var(--ink-primary)]"
                    />

                    {/* 多档位编辑区 */}
                    <div className="space-y-1.5 border-l-2 border-[var(--role-border)] pl-2">
                      <div className="flex items-center justify-between text-[11px] text-[var(--ink-secondary)]">
                        <span>多档位细则（批改时支持一键点选）</span>
                        <button
                          type="button"
                          onClick={() =>
                            setRubricItems((prev) =>
                              prev.map((r, i) =>
                                i === idx
                                  ? {
                                      ...r,
                                      levels: [
                                        ...(r.levels ?? []),
                                        { label: "新档位", points: 0, description: "" },
                                      ],
                                    }
                                  : r,
                              ),
                            )
                          }
                          className="text-[var(--role-soft-ink)] hover:underline"
                        >
                          + 添加档位
                        </button>
                      </div>
                      {(item.levels ?? []).map((lvl, lIdx) => (
                        <div key={lIdx} className="flex flex-wrap items-center gap-1.5">
                          <input
                            type="text"
                            value={lvl.label}
                            onChange={(e) =>
                              setRubricItems((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        levels: (r.levels ?? []).map((lv, li) =>
                                          li === lIdx ? { ...lv, label: e.target.value } : lv,
                                        ),
                                      }
                                    : r,
                                ),
                              )
                            }
                            placeholder="档位名称"
                            className="w-20 rounded border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-[11px] text-[var(--ink-primary)]"
                          />
                          <input
                            type="number"
                            min={0}
                            value={lvl.points}
                            onChange={(e) => {
                              const pts = Math.max(0, Number(e.target.value) || 0);
                              setRubricItems((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        levels: (r.levels ?? []).map((lv, li) =>
                                          li === lIdx ? { ...lv, points: pts } : lv,
                                        ),
                                      }
                                    : r,
                                ),
                              );
                            }}
                            className="w-14 rounded border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-[11px] text-[var(--ink-primary)]"
                          />
                          <input
                            type="text"
                            value={lvl.description}
                            onChange={(e) =>
                              setRubricItems((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        levels: (r.levels ?? []).map((lv, li) =>
                                          li === lIdx ? { ...lv, description: e.target.value } : lv,
                                        ),
                                      }
                                    : r,
                                ),
                              )
                            }
                            placeholder="该档位表现描述"
                            className="min-w-[140px] flex-1 rounded border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-1 text-[11px] text-[var(--ink-primary)]"
                          />
                          <button
                            type="button"
                            onClick={() =>
                              setRubricItems((prev) =>
                                prev.map((r, i) =>
                                  i === idx
                                    ? {
                                        ...r,
                                        levels: (r.levels ?? []).filter((_, li) => li !== lIdx),
                                      }
                                    : r,
                                ),
                              )
                            }
                            className="rounded p-1 text-[var(--ink-muted)] hover:text-[var(--tone-danger-ink)]"
                            aria-label="删除档位"
                          >
                            <X className="h-3 w-3" />
                          </button>
                        </div>
                      ))}
                    </div>
                  </div>
                ))}
              </div>

              <div className="flex justify-end gap-2 border-t border-[var(--surface-border)] pt-3">
                <button
                  type="button"
                  onClick={() => setEditorMode("list")}
                  className="rounded-lg border border-[var(--surface-border)] px-4 py-1.5 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-muted)]"
                >
                  取消
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-lg bg-[var(--role-primary)] px-4 py-1.5 text-xs font-medium text-white hover:opacity-90 disabled:opacity-50"
                >
                  {saving ? "保存中..." : "保存量规模板"}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
};
