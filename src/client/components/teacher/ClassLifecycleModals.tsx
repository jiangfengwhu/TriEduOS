import {
  ArrowUpRight,
  Loader2,
  Pencil,
  ShieldCheck,
  Trash2,
  UserPlus,
  Users,
  X,
} from "lucide-react";
import { useEffect, useId, useMemo, useState, type SubmitEvent } from "react";
import type { K12Stage, Locale, SchoolTeacherOption } from "../../../shared/types";
import { listSchoolTeachers } from "../../lib/api";
import {
  addClassTeacher,
  inferStageFromGrade,
  listClassTeachers,
  promoteClass,
  removeClassTeacher,
  suggestNextAcademicYear,
  suggestPromotedClassName,
  updateClassInfo,
  type ClassLifecycleSummary,
  type ClassTeacherRole,
  type ClassTeacherSummary,
  type PromoteClassResponse,
} from "../../lib/class-lifecycle-api";
import { Dialog } from "../ui/Dialog";

const COPY = {
  "zh-CN": {
    cancel: "取消",
    save: "保存更改",
    saving: "保存中...",
    close: "关闭",
    editTitle: "编辑班级信息",
    editSubtitle: "更新班级名称、年级、学科或学年，不会影响已有花名册与教学记录。",
    classNameZh: "班级中文名称",
    classNameEn: "班级英文名称（可选）",
    gradeLevel: "年级",
    stage: "学段",
    stageElementary: "小学",
    stageMiddle: "初中",
    stageHigh: "高中",
    subject: "主学科（可选）",
    academicYear: "学年",
    gradeFormat: (g: number) => `${g}年级`,
    collabTitle: "协作者管理",
    collabSubtitle: "邀请同校任课教师或助教协同管理本班花名册、作业与教学。",
    collabReadOnlyTip: "您当前为协作者角色，可查看团队成员；仅班主任或校级管理员可增删协作者。",
    currentTeam: "当前教学团队",
    loadingTeam: "正在加载协作者列表...",
    roleHomeroom: "班主任",
    roleSubject: "任课教师",
    roleAssistant: "助教",
    removeCollaborator: "移除",
    removing: "移除中...",
    addCollaboratorTitle: "添加同校协作者",
    selectTeacherLabel: "选择同校教师",
    selectTeacherPlaceholder: "从同校教师列表选择，或在下方直接输入邮箱",
    emailFallbackLabel: "或输入同校教师邮箱",
    emailPlaceholder: "teacher@school.edu",
    roleLabel: "协作角色",
    subjectLabel: "学科 / 职责标签（可选）",
    subjectPlaceholder: "如：数学、英语、班务助教",
    addBtn: "添加协作者",
    adding: "添加中...",
    addedSuccess: "已添加协作者。",
    removedSuccess: "已移除协作者。",
    emptyTeam: "暂无协作者记录。",
    promoteTitle: "一键跨学年升班",
    promoteSubtitle: "在单个事务内创建新学年班级、生成新邀请码并迁移本班活跃学生名单。",
    promoteSourceLabel: "原班级",
    promoteStudentsCount: (n: number) => `将复制 ${n} 名活跃学生到新班级`,
    promoteNewNameZh: "新班级名称",
    promoteNewNameEn: "新班级英文名（可选）",
    promoteNewGrade: "新年级",
    promoteNewYear: "新学年",
    copyStudyGroupsLabel: "同步复制本班分层学习小组配置",
    archiveSourceLabel: "升班完成后自动归档原班级（停用原邀请码，历史数据只读保留）",
    promoteConfirmBtn: "确认升班并创建新班",
    promoting: "正在升班...",
    errorGeneric: "操作失败，请稍后重试。",
    needTeacherOrEmail: "请选择同校教师或输入同校教师邮箱。",
  },
  en: {
    cancel: "Cancel",
    save: "Save Changes",
    saving: "Saving...",
    close: "Close",
    editTitle: "Edit Class Details",
    editSubtitle: "Update class name, grade level, subject, or academic year without affecting existing records.",
    classNameZh: "Class Name",
    classNameEn: "English Name (optional)",
    gradeLevel: "Grade Level",
    stage: "Stage",
    stageElementary: "Elementary",
    stageMiddle: "Middle School",
    stageHigh: "High School",
    subject: "Primary Subject (optional)",
    academicYear: "Academic Year",
    gradeFormat: (g: number) => `Grade ${g}`,
    collabTitle: "Class Collaborators",
    collabSubtitle: "Invite same-school subject teachers or teaching assistants to collaborate on this class.",
    collabReadOnlyTip: "You can view the teaching team. Only the homeroom teacher or school admin can add or remove collaborators.",
    currentTeam: "Current Teaching Team",
    loadingTeam: "Loading collaborators...",
    roleHomeroom: "Homeroom",
    roleSubject: "Subject Teacher",
    roleAssistant: "Assistant",
    removeCollaborator: "Remove",
    removing: "Removing...",
    addCollaboratorTitle: "Add Same-School Collaborator",
    selectTeacherLabel: "Select Same-School Teacher",
    selectTeacherPlaceholder: "Pick from school directory or enter email below",
    emailFallbackLabel: "Or Enter Same-School Email",
    emailPlaceholder: "teacher@school.edu",
    roleLabel: "Role",
    subjectLabel: "Subject / Label (optional)",
    subjectPlaceholder: "e.g. Math, English, TA",
    addBtn: "Add Collaborator",
    adding: "Adding...",
    addedSuccess: "Collaborator added.",
    removedSuccess: "Collaborator removed.",
    emptyTeam: "No collaborators recorded yet.",
    promoteTitle: "Promote Class to Next Academic Year",
    promoteSubtitle: "Atomically creates the new class, generates a new invite code, and copies active students.",
    promoteSourceLabel: "Source Class",
    promoteStudentsCount: (n: number) => `${n} active students will be copied to the new class`,
    promoteNewNameZh: "New Class Name",
    promoteNewNameEn: "New English Name (optional)",
    promoteNewGrade: "Next Grade Level",
    promoteNewYear: "Next Academic Year",
    copyStudyGroupsLabel: "Copy existing study groups into the new class",
    archiveSourceLabel: "Automatically archive source class after promotion (deactivates old invite code)",
    promoteConfirmBtn: "Promote & Create New Class",
    promoting: "Promoting...",
    errorGeneric: "Operation failed. Please try again.",
    needTeacherOrEmail: "Please select a teacher or enter a same-school email.",
  },
} as const;

export function roleBadgeLabel(role: string | undefined, locale: Locale): string {
  const c = COPY[locale];
  switch (role) {
    case "homeroom":
      return c.roleHomeroom;
    case "subject_teacher":
      return c.roleSubject;
    case "assistant":
      return c.roleAssistant;
    case "admin":
      return locale === "zh-CN" ? "校级管理员" : "Admin";
    default:
      return c.roleHomeroom;
  }
}

/* ==================== 1. Edit Class Modal ==================== */

interface EditClassModalProps {
  open: boolean;
  locale: Locale;
  target: ClassLifecycleSummary | null;
  onClose: () => void;
  onSaved: (updated: ClassLifecycleSummary) => Promise<void> | void;
}

export function EditClassModal({
  open,
  locale,
  target,
  onClose,
  onSaved,
}: EditClassModalProps) {
  const c = COPY[locale];
  const titleId = useId();
  const [className, setClassName] = useState("");
  const [classNameEn, setClassNameEn] = useState("");
  const [gradeLevel, setGradeLevel] = useState<number>(7);
  const [stage, setStage] = useState<K12Stage>("middle");
  const [subject, setSubject] = useState("");
  const [academicYear, setAcademicYear] = useState("2025-2026");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !target) return;
    setClassName(target.className);
    setClassNameEn(target.classNameEn ?? "");
    setGradeLevel(target.gradeLevel);
    setStage(target.stage);
    setSubject(target.subject ?? "");
    setAcademicYear(target.academicYear);
    setError(null);
  }, [open, target]);

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!target || !className.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await updateClassInfo(target.id, {
        className: className.trim(),
        classNameEn: classNameEn.trim() || className.trim(),
        gradeLevel,
        stage,
        subject: subject.trim(),
        academicYear: academicYear.trim(),
      });
      await onSaved(res.class);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : c.errorGeneric);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open && Boolean(target)} onClose={onClose} labelledBy={titleId} maxWidthClassName="max-w-lg">
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id={titleId} className="inline-flex items-center gap-2 text-base font-semibold text-[var(--ink-primary)]">
              <Pencil className="h-4 w-4 text-[var(--role-primary)]" />
              <span>{c.editTitle}</span>
            </h3>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">{c.editSubtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={c.close}
            className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.classNameZh}</label>
              <input
                type="text"
                required
                value={className}
                onChange={(e) => setClassName(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.classNameEn}</label>
              <input
                type="text"
                value={classNameEn}
                onChange={(e) => setClassNameEn(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.gradeLevel}</label>
              <select
                value={gradeLevel}
                onChange={(e) => {
                  const next = Number(e.target.value);
                  setGradeLevel(next);
                  setStage(inferStageFromGrade(next));
                }}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              >
                {Array.from({ length: 12 }, (_, idx) => idx + 1).map((g) => (
                  <option key={g} value={g}>
                    {c.gradeFormat(g)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.stage}</label>
              <select
                value={stage}
                onChange={(e) => setStage(e.target.value as K12Stage)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              >
                <option value="elementary">{c.stageElementary}</option>
                <option value="middle">{c.stageMiddle}</option>
                <option value="high">{c.stageHigh}</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.academicYear}</label>
              <input
                type="text"
                required
                value={academicYear}
                onChange={(e) => setAcademicYear(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.subject}</label>
            <input
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
          </div>

          {error && <p className="text-xs font-medium text-rose-600">{error}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[var(--surface-border)] px-4 py-2 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
            >
              {c.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting || !className.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{submitting ? c.saving : c.save}</span>
            </button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}

/* ==================== 2. Collaborators Management Drawer ==================== */

interface ClassCollaboratorsDrawerProps {
  open: boolean;
  locale: Locale;
  target: ClassLifecycleSummary | null;
  canManage: boolean;
  onClose: () => void;
  onChanged: () => Promise<void> | void;
}

export function ClassCollaboratorsDrawer({
  open,
  locale,
  target,
  canManage,
  onClose,
  onChanged,
}: ClassCollaboratorsDrawerProps) {
  const c = COPY[locale];
  const titleId = useId();
  const [teachers, setTeachers] = useState<ClassTeacherSummary[]>([]);
  const [schoolTeachers, setSchoolTeachers] = useState<SchoolTeacherOption[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedTeacherId, setSelectedTeacherId] = useState("");
  const [emailInput, setEmailInput] = useState("");
  const [role, setRole] = useState<"subject_teacher" | "assistant">("subject_teacher");
  const [subjectLabel, setSubjectLabel] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !target) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setNotice(null);
    setSelectedTeacherId("");
    setEmailInput("");
    setSubjectLabel("");
    setRole("subject_teacher");

    Promise.all([
      listClassTeachers(target.id),
      canManage ? listSchoolTeachers().catch(() => ({ teachers: [] })) : Promise.resolve({ teachers: [] }),
    ])
      .then(([collabRes, directoryRes]) => {
        if (cancelled) return;
        setTeachers(collabRes.teachers ?? []);
        setSchoolTeachers(directoryRes.teachers ?? []);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : c.errorGeneric);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, target, canManage, c.errorGeneric]);

  const existingIds = useMemo(
    () => new Set(teachers.map((t) => t.teacherUserId)),
    [teachers],
  );

  const availableDirectoryTeachers = useMemo(
    () => schoolTeachers.filter((st) => !existingIds.has(st.id)),
    [schoolTeachers, existingIds],
  );

  async function handleAdd(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!target) return;
    if (!selectedTeacherId && !emailInput.trim()) {
      setError(c.needTeacherOrEmail);
      return;
    }
    setSubmitting(true);
    setError(null);
    setNotice(null);
    try {
      const res = await addClassTeacher(target.id, {
        teacherUserId: selectedTeacherId || undefined,
        email: !selectedTeacherId ? emailInput.trim() : undefined,
        role,
        subjectLabel: subjectLabel.trim(),
      });
      setTeachers((prev) => {
        const idx = prev.findIndex((item) => item.teacherUserId === res.teacher.teacherUserId);
        if (idx >= 0) {
          const next = [...prev];
          next[idx] = res.teacher;
          return next;
        }
        return [...prev, res.teacher];
      });
      setSelectedTeacherId("");
      setEmailInput("");
      setSubjectLabel("");
      setNotice(c.addedSuccess);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : c.errorGeneric);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRemove(teacherUserId: string) {
    if (!target) return;
    setRemovingId(teacherUserId);
    setError(null);
    setNotice(null);
    try {
      await removeClassTeacher(target.id, teacherUserId);
      setTeachers((prev) => prev.filter((item) => item.teacherUserId !== teacherUserId));
      setNotice(c.removedSuccess);
      await onChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : c.errorGeneric);
    } finally {
      setRemovingId(null);
    }
  }

  function renderRoleBadge(r: ClassTeacherRole) {
    const tone =
      r === "homeroom"
        ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)] border-[var(--role-border)]"
        : r === "subject_teacher"
          ? "bg-emerald-50 text-emerald-700 border-emerald-200"
          : "bg-[var(--surface-muted)] text-[var(--ink-secondary)] border-[var(--surface-border)]";
    return (
      <span className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${tone}`}>
        {roleBadgeLabel(r, locale)}
      </span>
    );
  }

  return (
    <Dialog
      open={open && Boolean(target)}
      onClose={onClose}
      labelledBy={titleId}
      variant="drawer"
      maxWidthClassName="max-w-md"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-start justify-between gap-3 border-b border-[var(--surface-border)] px-5 py-4">
          <div>
            <h3 id={titleId} className="inline-flex items-center gap-2 text-base font-semibold text-[var(--ink-primary)]">
              <Users className="h-4 w-4 text-[var(--role-primary)]" />
              <span>{c.collabTitle}</span>
            </h3>
            {target && (
              <p className="mt-0.5 text-xs font-medium text-[var(--ink-secondary)]">
                {locale === "en" ? target.classNameEn || target.className : target.className} · {target.academicYear}
              </p>
            )}
            <p className="mt-1 text-xs text-[var(--ink-muted)]">{c.collabSubtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={c.close}
            className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex-1 space-y-5 overflow-y-auto px-5 py-4">
          {!canManage && (
            <div className="flex items-start gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] p-3 text-xs text-[var(--ink-secondary)]">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[var(--ink-muted)]" />
              <span>{c.collabReadOnlyTip}</span>
            </div>
          )}

          {notice && (
            <p className="rounded-xl border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs font-medium text-emerald-700">
              {notice}
            </p>
          )}
          {error && (
            <p className="rounded-xl border border-rose-200 bg-rose-50 px-3 py-2 text-xs font-medium text-rose-700">
              {error}
            </p>
          )}

          <div>
            <h4 className="mb-2.5 text-xs font-semibold uppercase tracking-wide text-[var(--ink-muted)]">
              {c.currentTeam} ({teachers.length})
            </h4>
            {loading ? (
              <div className="flex items-center gap-2 py-4 text-xs text-[var(--ink-muted)]">
                <Loader2 className="h-4 w-4 animate-spin text-[var(--role-primary)]" />
                <span>{c.loadingTeam}</span>
              </div>
            ) : teachers.length === 0 ? (
              <p className="text-xs text-[var(--ink-muted)]">{c.emptyTeam}</p>
            ) : (
              <div className="space-y-2">
                {teachers.map((item) => (
                  <div
                    key={item.teacherUserId}
                    className="flex items-center justify-between gap-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 px-3 py-2.5"
                  >
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-[var(--ink-primary)]">
                          {locale === "en" ? item.displayNameEn || item.displayName : item.displayName}
                        </span>
                        {renderRoleBadge(item.role)}
                        {item.subjectLabel && (
                          <span className="rounded-full bg-[var(--surface-card)] px-2 py-0.5 text-[11px] text-[var(--ink-secondary)] ring-1 ring-[var(--surface-border)]">
                            {item.subjectLabel}
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 truncate text-xs text-[var(--ink-muted)]">{item.email}</p>
                    </div>
                    {canManage && item.role !== "homeroom" && (
                      <button
                        type="button"
                        disabled={removingId === item.teacherUserId}
                        onClick={() => void handleRemove(item.teacherUserId)}
                        className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-rose-200 bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-rose-600 hover:bg-rose-50 disabled:opacity-50"
                      >
                        <Trash2 className="h-3 w-3" />
                        <span>{removingId === item.teacherUserId ? c.removing : c.removeCollaborator}</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          {canManage && (
            <form onSubmit={(e) => void handleAdd(e)} className="space-y-3 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4">
              <h4 className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--ink-primary)]">
                <UserPlus className="h-3.5 w-3.5 text-[var(--role-primary)]" />
                <span>{c.addCollaboratorTitle}</span>
              </h4>

              {availableDirectoryTeachers.length > 0 && (
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.selectTeacherLabel}</label>
                  <select
                    value={selectedTeacherId}
                    onChange={(e) => {
                      setSelectedTeacherId(e.target.value);
                      if (e.target.value) setEmailInput("");
                    }}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  >
                    <option value="">{c.selectTeacherPlaceholder}</option>
                    {availableDirectoryTeachers.map((st) => (
                      <option key={st.id} value={st.id}>
                        {locale === "en" ? st.displayNameEn || st.displayName : st.displayName} ({st.email})
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.emailFallbackLabel}</label>
                <input
                  type="email"
                  value={emailInput}
                  disabled={Boolean(selectedTeacherId)}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder={c.emailPlaceholder}
                  className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)] disabled:opacity-50"
                />
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.roleLabel}</label>
                  <select
                    value={role}
                    onChange={(e) => setRole(e.target.value as "subject_teacher" | "assistant")}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  >
                    <option value="subject_teacher">{c.roleSubject}</option>
                    <option value="assistant">{c.roleAssistant}</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.subjectLabel}</label>
                  <input
                    type="text"
                    maxLength={40}
                    value={subjectLabel}
                    onChange={(e) => setSubjectLabel(e.target.value)}
                    placeholder={c.subjectPlaceholder}
                    className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || (!selectedTeacherId && !emailInput.trim())}
                className="inline-flex w-full items-center justify-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
              >
                {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                <span>{submitting ? c.adding : c.addBtn}</span>
              </button>
            </form>
          )}
        </div>
      </div>
    </Dialog>
  );
}

/* ==================== 3. Promote Class Wizard Modal ==================== */

interface PromoteClassModalProps {
  open: boolean;
  locale: Locale;
  target: ClassLifecycleSummary | null;
  onClose: () => void;
  onPromoted: (result: PromoteClassResponse) => Promise<void> | void;
}

export function PromoteClassModal({
  open,
  locale,
  target,
  onClose,
  onPromoted,
}: PromoteClassModalProps) {
  const c = COPY[locale];
  const titleId = useId();
  const [className, setClassName] = useState("");
  const [classNameEn, setClassNameEn] = useState("");
  const [gradeLevel, setGradeLevel] = useState<number>(8);
  const [academicYear, setAcademicYear] = useState("2026-2027");
  const [copyStudyGroups, setCopyStudyGroups] = useState(true);
  const [archiveSourceClass, setArchiveSourceClass] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !target) return;
    const nextGrade = Math.min(12, target.gradeLevel + 1);
    setGradeLevel(nextGrade);
    setAcademicYear(suggestNextAcademicYear(target.academicYear));
    setClassName(suggestPromotedClassName(target.className, nextGrade));
    setClassNameEn(
      target.classNameEn ? suggestPromotedClassName(target.classNameEn, nextGrade) : "",
    );
    setCopyStudyGroups(true);
    setArchiveSourceClass(true);
    setError(null);
  }, [open, target]);

  async function handleSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!target || !className.trim()) return;
    setSubmitting(true);
    setError(null);
    try {
      const res = await promoteClass(target.id, {
        className: className.trim(),
        classNameEn: classNameEn.trim() || className.trim(),
        gradeLevel,
        stage: inferStageFromGrade(gradeLevel),
        subject: target.subject,
        academicYear: academicYear.trim(),
        copyStudyGroups,
        archiveSourceClass,
      });
      await onPromoted(res);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : c.errorGeneric);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open && Boolean(target)} onClose={onClose} labelledBy={titleId} maxWidthClassName="max-w-lg">
      <div className="p-5">
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 id={titleId} className="inline-flex items-center gap-2 text-base font-semibold text-[var(--ink-primary)]">
              <ArrowUpRight className="h-4 w-4 text-[var(--role-primary)]" />
              <span>{c.promoteTitle}</span>
            </h3>
            <p className="mt-1 text-xs text-[var(--ink-muted)]">{c.promoteSubtitle}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={c.close}
            className="rounded-lg p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-secondary)]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {target && (
          <div className="mt-3 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/60 px-3.5 py-2.5 text-xs">
            <p className="font-medium text-[var(--ink-primary)]">
              {c.promoteSourceLabel}：{locale === "en" ? target.classNameEn || target.className : target.className} ({target.academicYear})
            </p>
            <p className="mt-0.5 text-[var(--role-soft-ink)]">
              {c.promoteStudentsCount(target.studentCount)}
            </p>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3.5">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.promoteNewNameZh}</label>
              <input
                type="text"
                required
                value={className}
                onChange={(e) => setClassName(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.promoteNewNameEn}</label>
              <input
                type="text"
                value={classNameEn}
                onChange={(e) => setClassNameEn(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.promoteNewGrade}</label>
              <select
                value={gradeLevel}
                onChange={(e) => setGradeLevel(Number(e.target.value))}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              >
                {Array.from({ length: 12 }, (_, idx) => idx + 1).map((g) => (
                  <option key={g} value={g}>
                    {c.gradeFormat(g)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-[var(--ink-secondary)]">{c.promoteNewYear}</label>
              <input
                type="text"
                required
                value={academicYear}
                onChange={(e) => setAcademicYear(e.target.value)}
                className="w-full rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)] px-3 py-2 text-sm text-[var(--ink-primary)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
              />
            </div>
          </div>

          <div className="space-y-2 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-muted)]/70 p-3 text-xs text-[var(--ink-secondary)]">
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={copyStudyGroups}
                onChange={(e) => setCopyStudyGroups(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-[var(--surface-border)] text-[var(--role-primary)]"
              />
              <span>{c.copyStudyGroupsLabel}</span>
            </label>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                checked={archiveSourceClass}
                onChange={(e) => setArchiveSourceClass(e.target.checked)}
                className="mt-0.5 h-3.5 w-3.5 rounded border-[var(--surface-border)] text-[var(--role-primary)]"
              />
              <span>{c.archiveSourceLabel}</span>
            </label>
          </div>

          {error && <p className="text-xs font-medium text-rose-600">{error}</p>}

          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-[var(--surface-border)] px-4 py-2 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
            >
              {c.cancel}
            </button>
            <button
              type="submit"
              disabled={submitting || !className.trim()}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
            >
              {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              <span>{submitting ? c.promoting : c.promoteConfirmBtn}</span>
            </button>
          </div>
        </form>
      </div>
    </Dialog>
  );
}
