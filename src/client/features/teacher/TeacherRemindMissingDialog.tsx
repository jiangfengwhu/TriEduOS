import { useCallback, useEffect, useMemo, useState } from "react";
import { AlertTriangle, BellRing, CheckCircle2, Loader2, RefreshCw, Users } from "lucide-react";
import type { AssignmentItem } from "@shared/types";
import {
  fetchAssignmentExtensionsApi,
  listAssignmentSubmissions,
  listClassStudents,
  remindMissingSubmissions,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Paper } from "@/components/ui/paper";
import { ScrollArea } from "@/components/ui/scroll-area";
import { toast } from "@/components/ui/sonner";
import {
  formatRemindMissingReceipt,
  groupRemindMissingCandidates,
  type RemindMissingCandidate,
  type RemindMissingGroups,
} from "./teacherAssignmentHelpers";

export interface TeacherRemindMissingDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  assignment: AssignmentItem | null;
  classId: string;
}

const EMPTY_GROUPS: RemindMissingGroups = {
  unsubmitted: [],
  returned: [],
  all: [],
  excludedExtendedCount: 0,
};

export function TeacherRemindMissingDialog({
  open,
  onOpenChange,
  assignment,
  classId,
}: TeacherRemindMissingDialogProps) {
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [groups, setGroups] = useState<RemindMissingGroups>(EMPTY_GROUPS);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [sending, setSending] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!open || !assignment) return;
    const effectiveClassId = assignment.classId || classId;
    if (!effectiveClassId) {
      setGroups(EMPTY_GROUPS);
      setSelectedIds(new Set());
      setLoadError("未找到作业所属班级，无法拉取学生名单");
      setLoading(false);
      return;
    }

    let cancelled = false;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(null);

    void Promise.all([
      listClassStudents(effectiveClassId, controller.signal),
      listAssignmentSubmissions(assignment.id),
      fetchAssignmentExtensionsApi(assignment.id).catch(() => null),
    ])
      .then(([studentsRes, submissionsRes, extensionsRes]) => {
        if (cancelled) return;
        const effectiveTargetIds =
          submissionsRes.assignment?.targetStudentIds ?? assignment.targetStudentIds;
        const grouped = groupRemindMissingCandidates(
          studentsRes.students ?? [],
          submissionsRes.submissions ?? [],
          effectiveTargetIds,
          extensionsRes?.extensions ?? [],
        );
        setGroups(grouped);
        setSelectedIds(new Set(grouped.all.map((item) => item.studentId)));
      })
      .catch((err) => {
        if (cancelled || controller.signal.aborted) return;
        setGroups(EMPTY_GROUPS);
        setSelectedIds(new Set());
        setLoadError(err instanceof Error ? err.message : "加载未交与待订正学生名单失败");
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [assignment, classId, open, reloadNonce]);

  const totalCandidates = groups.all.length;
  const selectedCount = selectedIds.size;
  const allSelected = totalCandidates > 0 && selectedCount === totalCandidates;

  const selectedUnsubmittedCount = useMemo(
    () => groups.unsubmitted.filter((item) => selectedIds.has(item.studentId)).length,
    [groups.unsubmitted, selectedIds],
  );
  const selectedReturnedCount = useMemo(
    () => groups.returned.filter((item) => selectedIds.has(item.studentId)).length,
    [groups.returned, selectedIds],
  );

  const toggleStudent = useCallback((studentId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(studentId)) {
        next.delete(studentId);
      } else {
        next.add(studentId);
      }
      return next;
    });
  }, []);

  const toggleGroup = useCallback((items: RemindMissingCandidate[], selectAll: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const item of items) {
        if (selectAll) {
          next.add(item.studentId);
        } else {
          next.delete(item.studentId);
        }
      }
      return next;
    });
  }, []);

  const handleSelectAll = useCallback(() => {
    setSelectedIds(new Set(groups.all.map((item) => item.studentId)));
  }, [groups.all]);

  const handleClearAll = useCallback(() => {
    setSelectedIds(new Set());
  }, []);

  const handleConfirmSend = useCallback(async () => {
    if (!assignment || sending || selectedIds.size === 0) return;
    setSending(true);
    try {
      const orderedStudentIds = groups.all
        .map((item) => item.studentId)
        .filter((sid) => selectedIds.has(sid));
      const res = await remindMissingSubmissions(assignment.id, {
        studentIds: orderedStudentIds,
      });
      const receipt = formatRemindMissingReceipt(res);
      if (receipt.tone === "info") {
        toast.info(receipt.message, { duration: 5000 });
      } else {
        toast.success(receipt.message, { duration: 5000 });
      }
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发送催交提醒失败，请稍后重试");
    } finally {
      setSending(false);
    }
  }, [assignment, groups.all, onOpenChange, selectedIds, sending]);

  const renderGroupSection = (
    groupKey: "unsubmitted" | "returned",
    title: string,
    emptyHint: string,
    items: RemindMissingCandidate[],
    groupSelectedCount: number,
  ) => {
    const groupAllChecked = items.length > 0 && groupSelectedCount === items.length;
    const groupIndeterminate = groupSelectedCount > 0 && groupSelectedCount < items.length;

    return (
      <Paper
        stock="index-card"
        rules="none"
        seed={`remind-group-${groupKey}`}
        data-testid={`remind-missing-group-${groupKey}`}
        className="flex min-h-0 flex-col gap-2.5 p-3.5"
      >
        <div className="flex items-center justify-between gap-2 border-b border-line-soft pb-2">
          <label className="flex cursor-pointer items-center gap-2 text-sm font-medium text-ink">
            <Checkbox
              disableInk
              disabled={items.length === 0 || sending}
              checked={groupAllChecked ? true : groupIndeterminate ? "indeterminate" : false}
              onCheckedChange={(checked) => toggleGroup(items, checked === true)}
              aria-label={`全选${title}学生`}
              data-testid={`remind-missing-group-toggle-${groupKey}`}
            />
            <span className="font-hand text-base font-bold text-ink">{title}</span>
          </label>
          <Badge variant={groupKey === "returned" ? "secondary" : "outline"} disableInk className="text-xs">
            已选 {groupSelectedCount}/{items.length}
          </Badge>
        </div>

        {items.length === 0 ? (
          <div className="flex flex-1 items-center justify-center py-8 text-xs text-ink-muted">
            {emptyHint}
          </div>
        ) : (
          <ScrollArea className="max-h-[300px] pr-1">
            <div className="flex flex-col gap-1.5">
              {items.map((student) => {
                const checked = selectedIds.has(student.studentId);
                return (
                  <label
                    key={student.studentId}
                    data-testid={`remind-missing-student-${student.studentId}`}
                    className={`flex cursor-pointer items-start gap-2.5 rounded-sm border px-2.5 py-2 transition-colors ${
                      checked
                        ? "border-ink-you/60 bg-paper-shade/70"
                        : "border-line-soft bg-paper/75 hover:border-line"
                    } ${sending ? "pointer-events-none opacity-60" : ""}`}
                  >
                    <Checkbox
                      disableInk
                      disabled={sending}
                      checked={checked}
                      onCheckedChange={() => toggleStudent(student.studentId)}
                      aria-label={`选择催交学生 ${student.displayName}`}
                      className="mt-0.5"
                    />
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-sm font-medium text-ink">
                          {student.displayName}
                        </span>
                        {student.studentNo ? (
                          <span className="text-xs text-ink-muted">#{student.studentNo}</span>
                        ) : null}
                        <Badge
                          variant={student.parentBound ? "outline" : "secondary"}
                          disableInk
                          className="text-xs"
                        >
                          {student.parentBound ? "已绑家长" : "未绑家长"}
                        </Badge>
                      </div>
                      {student.returnReason ? (
                        <p className="line-clamp-1 text-xs text-ink-muted">
                          退回原因：{student.returnReason}
                        </p>
                      ) : null}
                    </div>
                  </label>
                );
              })}
            </div>
          </ScrollArea>
        )}
      </Paper>
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && sending) return;
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent
        rules="none"
        data-layout-mode="workspace"
        data-testid="teacher-remind-missing-dialog"
        className="max-w-3xl p-5 sm:p-6"
      >
        <DialogHeader className="space-y-1">
          <DialogTitle className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
            <BellRing className="size-5 shrink-0 text-ink-you" />
            <span>定向催交确认</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-muted">
            {assignment ? `作业《${assignment.titleZh}》 · ` : ""}
            勾选需要温和提醒的学生（可取消勾选请假或线下已交学生），系统将同步通知绑定家长并对 12 小时内已提醒学生自动去重。
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div
            data-testid="remind-missing-loading"
            className="flex flex-col items-center justify-center gap-2.5 py-12 text-sm text-ink-muted"
          >
            <Loader2 className="size-5 animate-spin text-ink-you" />
            <span>正在拉取班级名单与作业提交状态...</span>
          </div>
        ) : loadError ? (
          <Empty seed="remind-missing-error" className="py-10">
            <EmptyMedia variant="icon">
              <AlertTriangle className="size-5 text-red" />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>加载催交名单失败</EmptyTitle>
              <EmptyDescription>{loadError}</EmptyDescription>
            </EmptyHeader>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disableInk
              className="mt-2 gap-1.5"
              onClick={() => setReloadNonce((n) => n + 1)}
            >
              <RefreshCw className="size-3.5" />
              重新加载
            </Button>
          </Empty>
        ) : totalCandidates === 0 ? (
          <Empty
            seed="remind-missing-empty"
            data-testid="remind-missing-empty"
            className="py-10"
          >
            <EmptyMedia variant="icon">
              <CheckCircle2 className="size-5 text-green" />
            </EmptyMedia>
            <EmptyHeader>
              <EmptyTitle>当前无需催交</EmptyTitle>
              <EmptyDescription>
                {groups.excludedExtendedCount > 0
                  ? `已自动排除 ${groups.excludedExtendedCount} 位有效延期学生，其余目标学生均已提交或已完成批改。`
                  : "本作业所有目标学生均已提交或已完成批改，暂无未提交或待订正学生。"}
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="space-y-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-ink">
                <span className="inline-flex items-center gap-1 font-medium">
                  <Users className="size-3.5 text-ink-you" />
                  共 {totalCandidates} 位候选学生
                </span>
                <span className="text-ink-muted">·</span>
                <span>未提交 {groups.unsubmitted.length} 人</span>
                <span className="text-ink-muted">·</span>
                <span>待订正 {groups.returned.length} 人</span>
                <Badge variant="secondary" disableInk className="text-xs">
                  已选 {selectedCount} 人
                </Badge>
                {groups.excludedExtendedCount > 0 ? (
                  <Badge
                    variant="outline"
                    disableInk
                    data-testid="remind-missing-excluded-extended"
                    className="text-xs text-ink-muted"
                  >
                    已自动排除 {groups.excludedExtendedCount} 位有效延期学生
                  </Badge>
                ) : null}
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disableInk
                  disabled={sending || allSelected}
                  className="h-7 px-2.5 text-xs"
                  onClick={handleSelectAll}
                  data-testid="remind-missing-select-all"
                >
                  全部勾选
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disableInk
                  disabled={sending || selectedCount === 0}
                  className="h-7 px-2.5 text-xs"
                  onClick={handleClearAll}
                  data-testid="remind-missing-clear-all"
                >
                  清空选择
                </Button>
              </div>
            </div>

            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
              {renderGroupSection(
                "unsubmitted",
                "未提交",
                "暂无未提交学生",
                groups.unsubmitted,
                selectedUnsubmittedCount,
              )}
              {renderGroupSection(
                "returned",
                "待订正",
                "暂无退回待订正学生",
                groups.returned,
                selectedReturnedCount,
              )}
            </div>
          </div>
        )}

        <DialogFooter className="mt-2 flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs text-ink-muted">
            发送后将展示学生提醒数、家长通知数与 12 小时去重回执
          </p>
          <div className="flex items-center justify-end gap-2">
            <Button
              type="button"
              variant="outline"
              disableInk
              disabled={sending}
              onClick={() => onOpenChange(false)}
              data-testid="remind-missing-cancel"
            >
              取消
            </Button>
            <Button
              type="button"
              disableInk
              disabled={loading || Boolean(loadError) || totalCandidates === 0 || selectedCount === 0 || sending}
              onClick={() => void handleConfirmSend()}
              data-testid="remind-missing-confirm"
              className="gap-1.5"
            >
              {sending ? (
                <>
                  <Loader2 className="size-4 animate-spin" />
                  发送中...
                </>
              ) : (
                <>
                  <BellRing className="size-4" />
                  {selectedCount > 0 ? `发送催交提醒 (${selectedCount}人)` : "发送催交提醒"}
                </>
              )}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
