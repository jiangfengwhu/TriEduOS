import { useEffect, useState } from "react";
import { Check, Pencil, Plus, Trash2, Users, X } from "lucide-react";
import type {
  ClassStudentSummary,
  ClassStudyGroup,
  StudyGroupTier,
} from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import {
  createClassStudyGroup,
  deleteClassStudyGroup,
  updateClassStudyGroup,
} from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import { Sheet } from "../ui/Sheet";
import { useConfirm } from "../ui/ConfirmDialog";
import { EmptyState } from "../ui/EmptyState";

interface StudyGroupsDrawerProps {
  open: boolean;
  classId: string;
  className: string;
  students: ClassStudentSummary[];
  groups: ClassStudyGroup[];
  onClose: () => void;
  onGroupsChange: (groups: ClassStudyGroup[]) => void;
}

const TIER_OPTIONS: StudyGroupTier[] = ["foundation", "standard", "challenge", "custom"];

function getTierBadgeClasses(tier: StudyGroupTier): string {
  switch (tier) {
    case "foundation":
      return "bg-sky-100 text-sky-700 border-sky-200";
    case "standard":
      return "bg-emerald-100 text-emerald-700 border-emerald-200";
    case "challenge":
      return "bg-violet-100 text-violet-700 border-violet-200";
    default:
      return "bg-amber-100 text-amber-800 border-amber-200";
  }
}

export function StudyGroupsDrawer({
  open,
  classId,
  className,
  students,
  groups,
  onClose,
  onGroupsChange,
}: StudyGroupsDrawerProps) {
  const { t, pick } = useI18n();
  const confirm = useConfirm();
  // Focus & Escape handled by Sheet (Radix Dialog / Vaul)

  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [tier, setTier] = useState<StudyGroupTier>("standard");
  const [description, setDescription] = useState("");
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) {
      setFormOpen(false);
      setEditingGroupId(null);
      setNotice(null);
      setErrorMsg(null);
    }
  }, [open]);

  // Sheet manages open/closed presence with smooth enter/exit transitions

  const getTierLabel = (value: StudyGroupTier): string => {
    switch (value) {
      case "foundation":
        return t.assignmentPolicy.tierFoundation;
      case "standard":
        return t.assignmentPolicy.tierStandard;
      case "challenge":
        return t.assignmentPolicy.tierChallenge;
      default:
        return t.assignmentPolicy.tierCustom;
    }
  };

  const openCreateForm = () => {
    setEditingGroupId(null);
    setName("");
    setTier("standard");
    setDescription("");
    setSelectedStudentIds([]);
    setErrorMsg(null);
    setNotice(null);
    setFormOpen(true);
  };

  const openEditForm = (group: ClassStudyGroup) => {
    setEditingGroupId(group.id);
    setName(group.name);
    setTier(group.tier);
    setDescription(group.description ?? "");
    setSelectedStudentIds([...group.studentIds]);
    setErrorMsg(null);
    setNotice(null);
    setFormOpen(true);
  };

  const toggleStudent = (studentId: string) => {
    setSelectedStudentIds((prev) =>
      prev.includes(studentId) ? prev.filter((id) => id !== studentId) : [...prev, studentId],
    );
  };

  const handleSave = async () => {
    const trimmedName = name.trim();
    if (!trimmedName || !classId || saving) return;
    setSaving(true);
    setErrorMsg(null);
    setNotice(null);
    try {
      if (editingGroupId) {
        const res = await updateClassStudyGroup(classId, editingGroupId, {
          name: trimmedName,
          tier,
          description: description.trim(),
          studentIds: selectedStudentIds,
        });
        const next = groups.map((g) => (g.id === editingGroupId ? res.studyGroup : g));
        onGroupsChange(next);
      } else {
        const res = await createClassStudyGroup(classId, {
          name: trimmedName,
          tier,
          description: description.trim(),
          studentIds: selectedStudentIds,
        });
        onGroupsChange([res.studyGroup, ...groups]);
      }
      setNotice(t.assignmentPolicy.groupSavedNotice);
      setFormOpen(false);
      setEditingGroupId(null);
    } catch (err) {
      setErrorMsg(getLocalizedErrorMessage(err, t));
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (group: ClassStudyGroup) => {
    const ok = await confirm({
      title: t.assignmentPolicy.groupDeleteConfirmTitle,
      description: t.assignmentPolicy.groupDeleteConfirmDesc,
      variant: "danger",
    });
    if (!ok) return;
    setDeletingId(group.id);
    setErrorMsg(null);
    setNotice(null);
    try {
      await deleteClassStudyGroup(classId, group.id);
      onGroupsChange(groups.filter((g) => g.id !== group.id));
      if (editingGroupId === group.id) {
        setFormOpen(false);
        setEditingGroupId(null);
      }
      setNotice(t.assignmentPolicy.groupDeletedNotice);
    } catch (err) {
      setErrorMsg(getLocalizedErrorMessage(err, t));
    } finally {
      setDeletingId(null);
    }
  };

  const studentNameMap = new Map(
    students.map((s) => [s.studentId, pick(s.displayName, s.displayNameEn)]),
  );

  return (
    <Sheet
      open={open}
      onClose={onClose}
      ariaLabel={t.assignmentPolicy.studyGroupsTitle}
      maxWidthClassName="max-w-xl"
      panelClassName="flex h-full w-full max-w-xl flex-col bg-[var(--surface-card)] shadow-[var(--shadow-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-inset"
    >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--surface-border)] bg-[var(--surface-muted)] px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
              <Users className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                {t.assignmentPolicy.studyGroupsTitle}
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">
                {className} · {t.assignmentPolicy.studyGroupsSubtitle}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {notice && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
              {notice}
            </div>
          )}
          {errorMsg && (
            <div className="rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs font-medium text-rose-700">
              {errorMsg}
            </div>
          )}

          {/* Action Bar */}
          {!formOpen && (
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-[var(--ink-muted)] tabular-nums">
                {groups.length}
              </span>
              <button
                type="button"
                onClick={openCreateForm}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white shadow-2xs transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
              >
                <Plus className="h-3.5 w-3.5" />
                <span>{t.assignmentPolicy.newGroupBtn}</span>
              </button>
            </div>
          )}

          {/* Create / Edit Form */}
          {formOpen && (
            <div className="space-y-3 rounded-2xl border border-[var(--role-border)] bg-[var(--role-soft)]/30 p-4">
              <div className="flex items-center justify-between">
                <h4 className="text-sm font-semibold text-[var(--ink-primary)]">
                  {editingGroupId
                    ? t.assignmentPolicy.editGroupTitle
                    : t.assignmentPolicy.createGroupTitle}
                </h4>
                <button
                  type="button"
                  onClick={() => {
                    setFormOpen(false);
                    setEditingGroupId(null);
                  }}
                  className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.assignmentPolicy.groupNameLabel}
                  </label>
                  <input
                    type="text"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    placeholder={t.assignmentPolicy.groupNamePlaceholder}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                    {t.assignmentPolicy.groupTierLabel}
                  </label>
                  <select
                    value={tier}
                    onChange={(e) => setTier(e.target.value as StudyGroupTier)}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  >
                    {TIER_OPTIONS.map((opt) => (
                      <option key={opt} value={opt}>
                        {getTierLabel(opt)}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">
                  {t.assignmentPolicy.groupDescLabel}
                </label>
                <input
                  type="text"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder={t.assignmentPolicy.groupDescPlaceholder}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
              </div>

              <div>
                <div className="mb-1.5 flex items-center justify-between">
                  <label className="text-xs font-medium text-[var(--ink-secondary)]">
                    {t.assignmentPolicy.groupMembersLabel} ({selectedStudentIds.length}/{students.length})
                  </label>
                </div>
                {students.length === 0 ? (
                  <p className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-4 text-center text-xs text-[var(--ink-muted)]">
                    {t.assignmentPolicy.groupEmptyMembers}
                  </p>
                ) : (
                  <div className="max-h-48 overflow-y-auto rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-2">
                    <div className="flex flex-wrap gap-1.5">
                      {students.map((stu) => {
                        const checked = selectedStudentIds.includes(stu.studentId);
                        return (
                          <button
                            key={stu.studentId}
                            type="button"
                            onClick={() => toggleStudent(stu.studentId)}
                            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] ${
                              checked
                                ? "border-[var(--role-primary)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                                : "border-[var(--surface-border)] bg-[var(--surface-muted)] text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                            }`}
                          >
                            {checked && <Check className="h-3 w-3" />}
                            <span>{pick(stu.displayName, stu.displayNameEn)}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => {
                    setFormOpen(false);
                    setEditingGroupId(null);
                  }}
                  className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  {t.confirm.cancel}
                </button>
                <button
                  type="button"
                  disabled={saving || !name.trim()}
                  onClick={() => void handleSave()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-1.5 text-xs font-semibold text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                >
                  <span>{saving ? t.common.loading : t.common.save}</span>
                </button>
              </div>
            </div>
          )}

          {/* Existing Groups List */}
          {groups.length === 0 ? (
            <EmptyState
              illustration="assignments"
              title={t.assignmentPolicy.groupEmptyList}
              compact
            />
          ) : (
            <div className="space-y-2.5">
              {groups.map((group) => (
                <div
                  key={group.id}
                  className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-3.5 shadow-2xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <h4 className="text-sm font-semibold text-[var(--ink-primary)]">{group.name}</h4>
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[10px] font-semibold ${getTierBadgeClasses(group.tier)}`}
                        >
                          {getTierLabel(group.tier)}
                        </span>
                      </div>
                      {group.description && (
                        <p className="mt-1 text-xs text-[var(--ink-muted)]">{group.description}</p>
                      )}
                    </div>
                    <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => openEditForm(group)}
                        className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        title={t.assignmentPolicy.editGroupTitle}
                      >
                        <Pencil className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={deletingId === group.id}
                        onClick={() => void handleDelete(group)}
                        className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-rose-50 hover:text-rose-600 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
                        title={t.teacher.lpDeleteBtn}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>

                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {group.studentIds.length === 0 ? (
                      <span className="text-[11px] text-[var(--ink-muted)]">
                        {t.assignmentPolicy.groupEmptyMembers}
                      </span>
                    ) : (
                      group.studentIds.map((sid) => (
                        <span
                          key={sid}
                          className="rounded-md bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--ink-secondary)]"
                        >
                          {studentNameMap.get(sid) ?? sid}
                        </span>
                      ))
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
    </Sheet>
  );
}
