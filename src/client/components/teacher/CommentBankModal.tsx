import { useRef, useState } from "react";
import { Pin, Plus, Trash2, X } from "lucide-react";
import {
  createCommentTemplateApi,
  deleteCommentTemplateApi,
  updateCommentTemplateApi,
} from "../../lib/api";
import { useOverlayA11y } from "../../lib/motion";
import { EmptyState } from "../ui/EmptyState";
import type { Locale, TeacherCommentTemplate } from "../../../shared/types";

interface CommentBankModalProps {
  open: boolean;
  locale: Locale;
  templates: TeacherCommentTemplate[];
  onClose: () => void;
  onTemplatesChange: (templates: TeacherCommentTemplate[]) => void;
}

const CATEGORIES = [
  { id: "praise", zh: "表扬鼓励", en: "Praise" },
  { id: "reminder", zh: "细节提醒", en: "Reminder" },
  { id: "revision", zh: "订正建议", en: "Revision" },
  { id: "general", zh: "通用评语", en: "General" },
];

export function CommentBankModal({
  open,
  locale,
  templates,
  onClose,
  onTemplatesChange,
}: CommentBankModalProps) {
  const zh = locale === "zh-CN";
  const panelRef = useRef<HTMLDivElement | null>(null);
  useOverlayA11y({ open, onClose, panelRef });
  const [category, setCategory] = useState("general");
  const [content, setContent] = useState("");
  const [isPinned, setIsPinned] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (!open) return null;

  const handleAdd = async () => {
    const trimmed = content.trim();
    if (!trimmed) {
      setErrorMsg(zh ? "请输入评语内容" : "Please enter comment text");
      return;
    }
    setSaving(true);
    setErrorMsg(null);
    try {
      const res = await createCommentTemplateApi({ category, content: trimmed, isPinned });
      onTemplatesChange([res.template, ...templates]);
      setContent("");
      setIsPinned(false);
    } catch (err) {
      setErrorMsg((err as Error)?.message || (zh ? "添加失败" : "Failed to create template"));
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePin = async (tpl: TeacherCommentTemplate) => {
    try {
      const res = await updateCommentTemplateApi(tpl.id, { isPinned: !tpl.isPinned });
      onTemplatesChange(templates.map((t) => (t.id === tpl.id ? res.template : t)));
    } catch (err) {
      setErrorMsg((err as Error)?.message || (zh ? "更新失败" : "Failed to update"));
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteCommentTemplateApi(id);
      onTemplatesChange(templates.filter((t) => t.id !== id));
    } catch (err) {
      setErrorMsg((err as Error)?.message || (zh ? "删除失败" : "Failed to delete"));
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={zh ? "管理个人云端评语库" : "Manage Cloud Comment Bank"}
      className="k12-backdrop-enter fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="k12-modal-enter flex max-h-[82vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
      >
        <div className="flex items-center justify-between border-b border-slate-200 bg-slate-50 px-5 py-3.5">
          <div>
            <h3 className="text-base font-semibold text-slate-900">
              {zh ? "管理个人云端评语库" : "Manage Cloud Comment Bank"}
            </h3>
            <p className="text-xs text-slate-500">
              {zh
                ? "跨设备同步您的高频批改评语，置顶项将优先显示在批改快捷栏"
                : "Synced across devices; pinned comments appear first in the grading bar"}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="space-y-4 overflow-y-auto p-5">
          {errorMsg && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {errorMsg}
            </div>
          )}

          {/* Create form */}
          <div className="space-y-2.5 rounded-xl border border-slate-200 bg-slate-50/70 p-3.5">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs"
              >
                {CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {zh ? c.zh : c.en}
                  </option>
                ))}
              </select>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600">
                <input
                  type="checkbox"
                  checked={isPinned}
                  onChange={(e) => setIsPinned(e.target.checked)}
                  className="rounded border-slate-300"
                />
                {zh ? "置顶显示" : "Pin to top"}
              </label>
            </div>
            <div className="flex gap-2">
              <input
                type="text"
                value={content}
                onChange={(e) => setContent(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleAdd();
                }}
                placeholder={zh ? "输入新评语，如：解题步骤完整，注意单位换算。" : "Enter reusable comment..."}
                className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleAdd()}
                className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
              >
                <Plus className="h-3.5 w-3.5" />
                {zh ? "添加" : "Add"}
              </button>
            </div>
          </div>

          {/* List */}
          {templates.length === 0 ? (
            <EmptyState
              illustration="messages"
              title={zh ? "尚未创建自定义评语" : "No custom templates yet"}
              description={zh ? "系统已为您内置常用快捷评语，也可在上方添加个性化评语模板" : "Built-in quick comments are ready to use, or add your own above"}
              compact
            />
          ) : (
            <div className="space-y-2">
              {templates.map((tpl) => {
                const cat = CATEGORIES.find((c) => c.id === tpl.category);
                return (
                  <div
                    key={tpl.id}
                    className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-3.5 py-2.5"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600">
                          {cat ? (zh ? cat.zh : cat.en) : tpl.category}
                        </span>
                        {tpl.isPinned && (
                          <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-medium text-amber-700">
                            {zh ? "已置顶" : "Pinned"}
                          </span>
                        )}
                      </div>
                      <p className="mt-1 text-xs text-slate-800">{tpl.content}</p>
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => void handleTogglePin(tpl)}
                        className={`rounded-lg p-1.5 ${
                          tpl.isPinned
                            ? "bg-amber-50 text-amber-600 hover:bg-amber-100"
                            : "text-slate-400 hover:bg-slate-100 hover:text-slate-700"
                        }`}
                        title={zh ? "置顶/取消置顶" : "Toggle pin"}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDelete(tpl.id)}
                        className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                        title={zh ? "删除" : "Delete"}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="flex justify-end border-t border-slate-200 bg-slate-50 px-5 py-3">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg bg-slate-800 px-4 py-1.5 text-xs font-medium text-white hover:bg-slate-700"
          >
            {zh ? "完成" : "Done"}
          </button>
        </div>
      </div>
    </div>
  );
}
