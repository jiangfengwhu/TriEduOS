import { useCallback, useEffect, useMemo, useState } from "react";
import {
  CalendarClock,
  Check,
  Clock,
  Loader2,
  Pencil,
  RotateCcw,
  Search,
  Trash2,
  Users,
} from "lucide-react";
import type {
  AssignmentExtensionItem,
  AssignmentExtensionsResponse,
  AssignmentLatePolicy,
  UpsertAssignmentExtensionsResponse,
} from "@shared/types";
import {
  fetchAssignmentExtensionsApi,
  revokeAssignmentExtensionApi,
  upsertAssignmentExtensionsApi,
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
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { toast } from "sonner";

export interface ExtensionRosterStudent {
  studentId: string;
  studentNo?: string;
  displayName: string;
  displayNameEn?: string;
  submissionStatus?: string;
  isLate?: boolean;
  latePenaltyApplied?: number;
  score?: number | null;
}

export interface AssignmentExtensionTarget {
  id: string;
  titleZh: string;
  titleEn?: string;
  dueAt: string;
  publishAt?: string | null;
  latePolicy?: AssignmentLatePolicy;
  lateDeductPercent?: number;
}

export function toDatetimeLocalValue(iso?: string | null): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function computeOffsetDueDateLocal(baseIso: string, addHours: number): string {
  const baseMs = Date.parse(baseIso);
  const anchorMs = Number.isFinite(baseMs) ? Math.max(baseMs, Date.now()) : Date.now();
  return toDatetimeLocalValue(new Date(anchorMs + addHours * 3600 * 1000).toISOString());
}

export function validateExtensionFormInput(params: {
  studentIds: string[];
  extendedDueAtLocal: string;
  globalDueAt: string;
  publishAt?: string | null;
  allowEarlierThanDueAt?: boolean;
}): string | null {
  if (!params.studentIds.length) {
    return "请至少选择一位需要延期的学生";
  }
  const parsed = new Date(params.extendedDueAtLocal);
  if (!params.extendedDueAtLocal || Number.isNaN(parsed.getTime())) {
    return "请选择有效的个人截止时间";
  }
  if (params.publishAt) {
    const pubMs = Date.parse(params.publishAt);
    if (Number.isFinite(pubMs) && parsed.getTime() < pubMs) {
      return "个人延期截止时间不能早于作业发布时间";
    }
  }
  const globalMs = Date.parse(params.globalDueAt);
  if (!params.allowEarlierThanDueAt && Number.isFinite(globalMs) && parsed.getTime() <= globalMs) {
    return "个人延期截止时间须晚于班级全局截止时间";
  }
  return null;
}

export function resolveDisplayDueDate(item: {
  dueAt?: string | null;
  effectiveDueAt?: string | null;
  originalDueAt?: string | null;
  isExtended?: boolean;
}): {
  effectiveDueAt: string;
  originalDueAt: string | null;
  isExtended: boolean;
} {
  const effectiveDueAt = item.effectiveDueAt || item.dueAt || "";
  const isExtended = Boolean(item.isExtended);
  const originalDueAt = isExtended ? item.originalDueAt || null : null;
  return { effectiveDueAt, originalDueAt, isExtended };
}

const QUICK_REASONS = ["病假延期", "竞赛/校外活动", "特殊学习需求", "补交请假豁免"] as const;
const QUICK_OFFSETS = [
  { label: "+24 小时", hours: 24 },
  { label: "+48 小时", hours: 48 },
  { label: "+72 小时", hours: 72 },
  { label: "+7 天", hours: 24 * 7 },
] as const;

function formatLatePolicySummary(policy?: AssignmentLatePolicy, deductPercent?: number): string {
  switch (policy) {
    case "block":
      return "逾期禁止提交";
    case "window":
      return "宽限期内允许迟交";
    case "deduct":
      return `迟交扣分（-${deductPercent ?? 0}%）`;
    default:
      return "允许迟交";
  }
}

export interface AssignmentExtensionsPanelProps {
  assignment: AssignmentExtensionTarget;
  students: ExtensionRosterStudent[];
  initialSelectedStudentId?: string | null;
  readOnly?: boolean;
  onChanged?: (res: AssignmentExtensionsResponse | UpsertAssignmentExtensionsResponse) => void;
}

export function AssignmentExtensionsPanel({
  assignment,
  students,
  initialSelectedStudentId,
  readOnly = false,
  onChanged,
}: AssignmentExtensionsPanelProps) {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [extensions, setExtensions] = useState<AssignmentExtensionItem[]>([]);
  const [meta, setMeta] = useState<AssignmentExtensionsResponse | null>(null);

  const [searchQuery, setSearchQuery] = useState("");
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>(() =>
    initialSelectedStudentId ? [initialSelectedStudentId] : [],
  );
  const [extendedDueLocal, setExtendedDueLocal] = useState<string>(() =>
    computeOffsetDueDateLocal(assignment.dueAt, 48),
  );
  const [waiveLatePenalty, setWaiveLatePenalty] = useState(true);
  const [recalculateSubmitted, setRecalculateSubmitted] = useState(false);
  const [reason, setReason] = useState("");
  const [revokeTarget, setRevokeTarget] = useState<AssignmentExtensionItem | null>(null);

  const loadExtensions = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await fetchAssignmentExtensionsApi(assignment.id);
      setMeta(res);
      setExtensions(res.extensions ?? []);
      if (initialSelectedStudentId) {
        const existing = (res.extensions ?? []).find(
          (item) => item.studentId === initialSelectedStudentId,
        );
        if (existing) {
          setExtendedDueLocal(toDatetimeLocalValue(existing.extendedDueAt));
          setWaiveLatePenalty(existing.waiveLatePenalty);
          setReason(existing.reason || "");
        }
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "加载个性化延期记录失败");
    } finally {
      setLoading(false);
    }
  }, [assignment.id, initialSelectedStudentId]);

  useEffect(() => {
    void loadExtensions();
  }, [loadExtensions]);

  useEffect(() => {
    if (initialSelectedStudentId) {
      setSelectedStudentIds([initialSelectedStudentId]);
    }
  }, [initialSelectedStudentId]);

  const extensionByStudent = useMemo(() => {
    const map = new Map<string, AssignmentExtensionItem>();
    for (const item of extensions) {
      map.set(item.studentId, item);
    }
    return map;
  }, [extensions]);

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return students;
    return students.filter(
      (s) =>
        s.displayName.toLowerCase().includes(q) ||
        (s.displayNameEn ?? "").toLowerCase().includes(q) ||
        (s.studentNo ?? "").toLowerCase().includes(q),
    );
  }, [searchQuery, students]);

  const selectedHasLateSubmission = useMemo(() => {
    const selectedSet = new Set(selectedStudentIds);
    return students.some(
      (s) =>
        selectedSet.has(s.studentId) &&
        (s.isLate || s.submissionStatus === "late" || (s.latePenaltyApplied ?? 0) > 0),
    );
  }, [selectedStudentIds, students]);

  const toggleStudent = (studentId: string) => {
    setSelectedStudentIds((prev) =>
      prev.includes(studentId) ? prev.filter((id) => id !== studentId) : [...prev, studentId],
    );
  };

  const handleSelectLateOrPending = () => {
    const targets = students
      .filter(
        (s) =>
          s.isLate ||
          s.submissionStatus === "late" ||
          !s.submissionStatus ||
          s.submissionStatus === "pending",
      )
      .map((s) => s.studentId);
    setSelectedStudentIds(targets);
  };

  const handleEditExisting = (item: AssignmentExtensionItem) => {
    setSelectedStudentIds([item.studentId]);
    setExtendedDueLocal(toDatetimeLocalValue(item.extendedDueAt));
    setWaiveLatePenalty(item.waiveLatePenalty);
    setReason(item.reason || "");
    setRecalculateSubmitted(Boolean(item.isLate || item.latePenaltyApplied > 0));
  };

  const handleSave = async () => {
    if (readOnly) return;
    const globalDueAt = meta?.dueAt ?? assignment.dueAt;
    const publishAt = meta?.publishAt ?? assignment.publishAt ?? null;
    const validationErr = validateExtensionFormInput({
      studentIds: selectedStudentIds,
      extendedDueAtLocal: extendedDueLocal,
      globalDueAt,
      publishAt,
    });
    if (validationErr) {
      toast.error(validationErr);
      return;
    }

    setSaving(true);
    try {
      const res = await upsertAssignmentExtensionsApi(assignment.id, {
        studentIds: selectedStudentIds,
        extendedDueAt: new Date(extendedDueLocal).toISOString(),
        waiveLatePenalty,
        reason: reason.trim(),
        recalculateSubmitted,
      });
      setMeta(res);
      setExtensions(res.extensions ?? []);
      onChanged?.(res);
      const recalcText =
        res.recalculatedCount > 0
          ? `，已同步重算 ${res.recalculatedCount} 份迟交记录${
              res.restoredPenaltyTotal > 0 ? `并恢复 ${res.restoredPenaltyTotal} 分扣分` : ""
            }`
          : "";
      toast.success(`已为 ${res.updatedCount} 位学生保存个性化延期${recalcText}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存个性化延期失败");
    } finally {
      setSaving(false);
    }
  };

  const handleConfirmRevoke = async () => {
    if (!revokeTarget) return;
    setRevoking(true);
    try {
      const res = await revokeAssignmentExtensionApi(assignment.id, [revokeTarget.studentId]);
      setMeta(res);
      setExtensions(res.extensions ?? []);
      onChanged?.(res);
      const preservedHint =
        res.preservedGradedCount > 0 ? "（已出分成绩已保留，未被改写）" : "";
      toast.success(`已撤销 ${revokeTarget.displayName} 的个性化延期${preservedHint}`);
      setRevokeTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "撤销延期失败");
    } finally {
      setRevoking(false);
    }
  };

  const effectiveGlobalDueAt = meta?.dueAt ?? assignment.dueAt;
  const effectiveLatePolicy = meta?.latePolicy ?? assignment.latePolicy;
  const effectiveLateDeduct = meta?.lateDeductPercent ?? assignment.lateDeductPercent;

  return (
    <div className="space-y-5" data-testid="assignment-extensions-panel">
      {/* 顶部全局截止与迟交策略摘要 */}
      <Paper
        stock="slip"
        rules="none"
        edge="cut"
        tilt={false}
        seed={`ext-summary-${assignment.id}`}
        className="flex flex-wrap items-center justify-between gap-3 px-4 py-3"
      >
        <div className="flex flex-wrap items-center gap-2 text-xs text-ink-soft">
          <Badge variant="outline" disableInk className="text-xs tabular-nums">
            <Clock className="mr-1 size-3.5" />
            全班截止：{formatShortMonthDayTime(effectiveGlobalDueAt)}
          </Badge>
          <Badge variant="secondary" disableInk className="text-xs">
            迟交策略：{formatLatePolicySummary(effectiveLatePolicy, effectiveLateDeduct)}
          </Badge>
          <Badge variant="outline" disableInk className="text-xs tabular-nums">
            已延期学生：{extensions.length} 人
          </Badge>
        </div>
        <p className="text-xs text-ink-muted">
          按学生设置独立截止时间，成绩册保持单列展示并自动豁免延长期内的迟交扣分。
        </p>
      </Paper>

      <div className="grid grid-cols-1 gap-5 lg:grid-cols-12">
        {/* 左侧：授予 / 批量修改表单 */}
        <Paper
          stock="paper"
          rules="none"
          seed={`ext-form-${assignment.id}`}
          className="min-h-0 space-y-4 p-4 lg:col-span-7"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CalendarClock className="size-4 text-ink-you" />
              <h3 className="font-hand text-base font-bold text-ink">
                授予或批量调整个人截止时间
              </h3>
            </div>
            <div className="flex items-center gap-1.5">
              <Button
                type="button"
                size="xs"
                variant="outline"
                disableInk
                disabled={readOnly || students.length === 0}
                onClick={handleSelectLateOrPending}
              >
                选中未交/迟交
              </Button>
              {selectedStudentIds.length > 0 ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disableInk
                  onClick={() => setSelectedStudentIds([])}
                >
                  清空（{selectedStudentIds.length}）
                </Button>
              ) : null}
            </div>
          </div>

          {/* 学生多选器 */}
          <div className="space-y-2">
            <div className="relative">
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索学生姓名或学号..."
                aria-label="搜索需要延期的学生"
                data-testid="extension-student-search"
                className="h-9 pl-8 text-sm"
              />
            </div>
            <ScrollCueContainer
              direction="vertical"
              showScrollButtons={false}
              className="max-h-48 rounded-sm border border-line-soft bg-paper-shade/30"
              viewportClassName="grid grid-cols-1 gap-1.5 p-2 sm:grid-cols-2"
              data-testid="extension-student-list"
            >
              {filteredStudents.length === 0 ? (
                <p className="col-span-full py-4 text-center text-xs text-ink-muted">
                  暂无匹配的学生记录
                </p>
              ) : (
                filteredStudents.map((st) => {
                  const selected = selectedStudentIds.includes(st.studentId);
                  const existing = extensionByStudent.get(st.studentId);
                  return (
                    <button
                      key={st.studentId}
                      type="button"
                      disabled={readOnly}
                      data-testid={`extension-student-option-${st.studentId}`}
                      aria-pressed={selected}
                      onClick={() => toggleStudent(st.studentId)}
                      className={`flex items-center justify-between gap-2 rounded-sm border px-2.5 py-1.5 text-left text-xs transition-colors ${
                        selected
                          ? "border-ink-you bg-ink-you/10 text-ink"
                          : "border-line-soft bg-paper hover:bg-paper-shade/60 text-ink-soft"
                      }`}
                    >
                      <span className="flex min-w-0 items-center gap-1.5">
                        <span
                          className={`inline-flex size-4 shrink-0 items-center justify-center rounded-xs border ${
                            selected
                              ? "border-ink-you bg-ink-you text-paper"
                              : "border-line-soft bg-paper"
                          }`}
                        >
                          {selected ? <Check className="size-3" /> : null}
                        </span>
                        <span className="truncate font-medium">{st.displayName}</span>
                        {st.studentNo ? (
                          <span className="shrink-0 font-mono text-xs text-ink-muted">
                            {st.studentNo}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex shrink-0 items-center gap-1">
                        {existing ? (
                          <Badge variant="outline" disableInk className="border-ink-you/50 px-1 py-0 text-xs text-ink-you">
                            已延期
                          </Badge>
                        ) : null}
                        {st.isLate || st.submissionStatus === "late" ? (
                          <Badge variant="outline" disableInk className="border-red/45 px-1 py-0 text-xs text-red">
                            已迟交
                          </Badge>
                        ) : null}
                      </span>
                    </button>
                  );
                })
              )}
            </ScrollCueContainer>
          </div>

          {/* 新的个人截止时间（全宽布局防截断） */}
          <div className="space-y-2">
            <label
              htmlFor={`ext-due-input-${assignment.id}`}
              className="block text-xs font-medium text-ink"
            >
              个人新截止时间
            </label>
            <Input
              id={`ext-due-input-${assignment.id}`}
              type="datetime-local"
              value={extendedDueLocal}
              disabled={readOnly}
              data-testid="extension-due-datetime-input"
              onChange={(e) => setExtendedDueLocal(e.target.value)}
              className="w-full font-mono text-sm tabular-nums"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              {QUICK_OFFSETS.map((item) => (
                <Button
                  key={item.hours}
                  type="button"
                  size="xs"
                  variant="outline"
                  disableInk
                  disabled={readOnly}
                  onClick={() =>
                    setExtendedDueLocal(computeOffsetDueDateLocal(effectiveGlobalDueAt, item.hours))
                  }
                >
                  {item.label}
                </Button>
              ))}
            </div>
          </div>

          {/* 延期原因 */}
          <div className="space-y-2">
            <label
              htmlFor={`ext-reason-input-${assignment.id}`}
              className="block text-xs font-medium text-ink"
            >
              延期原因（学生可见，并写入审计日志）
            </label>
            <Input
              id={`ext-reason-input-${assignment.id}`}
              value={reason}
              disabled={readOnly}
              maxLength={300}
              data-testid="extension-reason-input"
              onChange={(e) => setReason(e.target.value)}
              placeholder="例如：病假两天、外出参加学科竞赛..."
              className="text-sm"
            />
            <div className="flex flex-wrap items-center gap-1.5">
              {QUICK_REASONS.map((chip) => (
                <Button
                  key={chip}
                  type="button"
                  size="xs"
                  variant={reason === chip ? "secondary" : "ghost"}
                  disableInk
                  disabled={readOnly}
                  onClick={() => setReason(chip)}
                >
                  {chip}
                </Button>
              ))}
            </div>
          </div>

          {/* 豁免与回算选项 */}
          <div className="space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/30 p-3">
            <label className="flex cursor-pointer items-start gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={waiveLatePenalty}
                disabled={readOnly}
                data-testid="extension-waive-penalty-checkbox"
                onChange={(e) => setWaiveLatePenalty(e.target.checked)}
                className="mt-0.5 size-4 rounded-xs border-line accent-ink-you"
              />
              <span>
                <span className="font-medium">豁免延长期内的迟交拦截与迟交扣分</span>
                <span className="mt-0.5 block text-ink-muted">
                  学生在个人截止时间前提交，系统将判定为按时提交且不扣除迟交罚分。
                </span>
              </span>
            </label>

            <label className="flex cursor-pointer items-start gap-2 text-xs text-ink">
              <input
                type="checkbox"
                checked={recalculateSubmitted}
                disabled={readOnly}
                data-testid="extension-recalculate-checkbox"
                onChange={(e) => setRecalculateSubmitted(e.target.checked)}
                className="mt-0.5 size-4 rounded-xs border-line accent-ink-you"
              />
              <span>
                <span className="font-medium">
                  同步重算已提交记录的迟交状态
                  {selectedHasLateSubmission ? "（检测到所选学生已有迟交记录）" : ""}
                </span>
                <span className="mt-0.5 block text-ink-muted">
                  若学生提交时间早于本次新截止时间，自动将迟交恢复为按时提交，并返还客观题自动扣除的迟交罚分。
                </span>
              </span>
            </label>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              disabled={readOnly || saving || selectedStudentIds.length === 0}
              data-testid="extension-save-btn"
              onClick={() => void handleSave()}
            >
              {saving ? (
                <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
              ) : (
                <CalendarClock className="size-4" />
              )}
              <span>
                {saving
                  ? "保存中..."
                  : `保存延期设置（${selectedStudentIds.length} 人）`}
              </span>
            </Button>
          </div>
        </Paper>

        {/* 右侧：已生效的个性化延期列表 */}
        <Paper
          stock="paper"
          rules="none"
          seed={`ext-list-${assignment.id}`}
          className="min-h-0 space-y-3 p-4 lg:col-span-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Users className="size-4 text-ink-you" />
              <h3 className="font-hand text-base font-bold text-ink">
                已生效的延期名单（{extensions.length}）
              </h3>
            </div>
            <Button
              type="button"
              size="xs"
              variant="ghost"
              disableInk
              disabled={loading}
              onClick={() => void loadExtensions()}
            >
              <RotateCcw className="size-3.5" />
              <span>刷新</span>
            </Button>
          </div>

          {errorMsg ? (
            <div className="rounded-sm border border-red/40 bg-red/5 p-3 text-xs text-red">
              {errorMsg}
            </div>
          ) : loading ? (
            <div className="flex items-center justify-center gap-2 py-10 text-xs text-ink-muted">
              <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
              <span>正在加载延期记录...</span>
            </div>
          ) : extensions.length === 0 ? (
            <div className="rounded-sm border border-dashed border-line-soft p-6 text-center text-xs text-ink-muted">
              当前暂无学生设置个性化延期，全班均按全局截止时间执行。
            </div>
          ) : (
            <ScrollCueContainer
              direction="vertical"
              showScrollButtons={false}
              className="max-h-[26rem]"
              viewportClassName="space-y-2.5 pr-0.5"
              data-testid="extension-active-list"
            >
              {extensions.map((item) => (
                <div
                  key={item.studentId}
                  data-testid={`extension-active-row-${item.studentId}`}
                  className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/30 p-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-sm font-bold text-ink">{item.displayName}</span>
                        {item.studentNo ? (
                          <span className="font-mono text-xs text-ink-muted">{item.studentNo}</span>
                        ) : null}
                        <Badge
                          variant="outline"
                          disableInk
                          className="border-ink-you/45 px-1.5 py-0 text-xs text-ink-you"
                        >
                          已延期
                        </Badge>
                      </div>
                      <p className="mt-1 font-mono text-xs tabular-nums text-ink-soft">
                        新截止：{formatShortMonthDayTime(item.extendedDueAt)}
                      </p>
                      {item.reason ? (
                        <p className="mt-0.5 text-xs text-ink-muted">原因：{item.reason}</p>
                      ) : null}
                    </div>
                    {!readOnly ? (
                      <div className="flex shrink-0 items-center gap-1">
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disableInk
                          aria-label={`编辑 ${item.displayName} 的延期`}
                          onClick={() => handleEditExisting(item)}
                        >
                          <Pencil className="size-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="xs"
                          variant="ghost"
                          disableInk
                          aria-label={`撤销 ${item.displayName} 的延期`}
                          data-testid={`extension-revoke-btn-${item.studentId}`}
                          className="text-red hover:text-red"
                          onClick={() => setRevokeTarget(item)}
                        >
                          <Trash2 className="size-3.5" />
                        </Button>
                      </div>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-xs text-ink-muted">
                    <span>{item.waiveLatePenalty ? "免迟交扣分" : "保留迟交扣分"}</span>
                    <span>·</span>
                    <span>
                      提交状态：
                      {item.submissionStatus === "graded"
                        ? `已批改${item.score !== null ? `（${item.score} 分）` : ""}`
                        : item.submissionStatus === "submitted"
                          ? "已按时提交"
                          : item.submissionStatus === "late"
                            ? "已迟交"
                            : item.submissionStatus === "returned"
                              ? "待订正"
                              : "待提交"}
                    </span>
                  </div>
                </div>
              ))}
            </ScrollCueContainer>
          )}
        </Paper>
      </div>

      {/* 撤销确认弹窗：明确提示默认保留已出分成绩 */}
      <AlertDialog
        open={Boolean(revokeTarget)}
        onOpenChange={(open) => {
          if (!open) setRevokeTarget(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>撤销个性化延期？</AlertDialogTitle>
            <AlertDialogDescription>
              确定撤销 {revokeTarget?.displayName} 在《{assignment.titleZh}
              》的个性化延期吗？撤销后将恢复按全班截止时间执行；若该生已出分，系统默认保留原评分，不会静默改写历史成绩。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={revoking}>取消</AlertDialogCancel>
            <AlertDialogAction
              disabled={revoking}
              data-testid="extension-revoke-confirm-btn"
              onClick={() => void handleConfirmRevoke()}
            >
              {revoking ? "撤销中..." : "确认撤销（保留已出分）"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export interface AssignmentExtensionsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assignment: AssignmentExtensionTarget | null;
  students: ExtensionRosterStudent[];
  initialSelectedStudentId?: string | null;
  readOnly?: boolean;
  onChanged?: (res: AssignmentExtensionsResponse | UpsertAssignmentExtensionsResponse) => void;
}

export function AssignmentExtensionsDialog({
  open,
  onOpenChange,
  assignment,
  students,
  initialSelectedStudentId,
  readOnly = false,
  onChanged,
}: AssignmentExtensionsDialogProps) {
  if (!assignment) return null;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-layout-mode="workspace"
        data-testid="assignment-extensions-dialog"
        className="flex max-h-[90vh] w-[96vw] max-w-4xl flex-col overflow-hidden p-6"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="font-hand text-xl font-bold text-ink">
            个性化延期管理 · 《{assignment.titleZh}》
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-muted">
            为个别或多名学生延长个人截止时间，不影响全班统一截止时间与成绩册单列结构。
          </DialogDescription>
        </DialogHeader>
        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="min-h-0 flex-1"
          viewportClassName="pr-0.5"
        >
          <AssignmentExtensionsPanel
            assignment={assignment}
            students={students}
            initialSelectedStudentId={initialSelectedStudentId}
            readOnly={readOnly}
            onChanged={onChanged}
          />
        </ScrollCueContainer>
      </DialogContent>
    </Dialog>
  );
}
