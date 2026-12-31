import { useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Award,
  BookOpen,
  CalendarCheck,
  CheckCircle2,
  ClipboardList,
  Eye,
  FileText,
  Sparkles,
  UserCheck,
  Users,
} from "lucide-react";
import type {
  AvailableTeacherItem,
  SchoolTeacherOption,
  TimetableHandoverPackResponse,
} from "@shared/types";
import { buildStorageDownloadUrl, fetchTimetableHandoverPack } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { WorkspacePageView } from "@/features/shell/WorkspaceRouteContext";
import { InAppDocumentPreviewDialog } from "@/features/shared/InAppDocumentPreviewDialog";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Reveal } from "@/components/ui/reveal";
import { Skeleton } from "@/components/ui/skeleton";

export interface ParsedHandoverEntity {
  overrideId: string;
  classId?: string;
}

/**
 * 解析站内通知中的代课交接包直达标识（格式：handover:<overrideId>:<classId>）。
 */
export function parseHandoverEntityId(entityId?: string | null): ParsedHandoverEntity | null {
  const raw = (entityId ?? "").trim();
  if (!raw.startsWith("handover:")) return null;
  const parts = raw.split(":");
  const overrideId = (parts[1] ?? "").trim();
  if (!overrideId) return null;
  const classId = (parts[2] ?? "").trim() || undefined;
  return { overrideId, classId };
}

export interface GroupedAvailableTeachers {
  recommendedSameSubject: AvailableTeacherItem[];
  availableOther: AvailableTeacherItem[];
  conflicted: AvailableTeacherItem[];
}

/**
 * 将空闲教师推荐列表按“空闲且同科推荐 > 其他空闲教师 > 有课冲突教师”三组划分。
 */
export function groupAvailableTeachers(
  teachers: AvailableTeacherItem[],
): GroupedAvailableTeachers {
  const recommendedSameSubject: AvailableTeacherItem[] = [];
  const availableOther: AvailableTeacherItem[] = [];
  const conflicted: AvailableTeacherItem[] = [];
  for (const t of teachers) {
    if (t.recommendationGroup === "recommended_same_subject") {
      recommendedSameSubject.push(t);
    } else if (t.recommendationGroup === "available_other" || t.available) {
      availableOther.push(t);
    } else {
      conflicted.push(t);
    }
  }
  return { recommendedSameSubject, availableOther, conflicted };
}

export interface AvailableTeacherSelectorProps {
  value: string;
  onChange: (teacherUserId: string) => void;
  availableTeachers: AvailableTeacherItem[];
  fallbackTeachers: SchoolTeacherOption[];
  loading?: boolean;
  subjectLabel?: string;
  compact?: boolean;
  testId?: string;
}

export function AvailableTeacherSelector({
  value,
  onChange,
  availableTeachers,
  fallbackTeachers,
  loading = false,
  subjectLabel,
  compact = false,
  testId = "substitute-teacher-select",
}: AvailableTeacherSelectorProps) {
  const grouped = useMemo(
    () => groupAvailableTeachers(availableTeachers),
    [availableTeachers],
  );

  const selectedItem = useMemo(
    () => availableTeachers.find((t) => t.id === value) ?? null,
    [availableTeachers, value],
  );

  const hasRankedData = availableTeachers.length > 0;

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label className="text-xs">代课教师（智能防冲突推荐）</Label>
        {loading ? (
          <span className="text-xs text-ink-muted">正在检测当日课表...</span>
        ) : hasRankedData ? (
          <span className="text-xs text-ink-muted tabular-nums">
            空闲 {grouped.recommendedSameSubject.length + grouped.availableOther.length} 人 / 冲突{" "}
            {grouped.conflicted.length} 人
          </span>
        ) : null}
      </div>

      <Select value={value || "__auto__"} onValueChange={(v) => onChange(v === "__auto__" ? "" : v)}>
        <SelectTrigger className={compact ? "h-8 text-xs" : "mt-0.5"} data-testid={testId}>
          <SelectValue placeholder="请选择代课教师..." />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="__auto__">暂不指定（默认原任教师）</SelectItem>
          {hasRankedData ? (
            <>
              {grouped.recommendedSameSubject.length > 0 ? (
                <SelectGroup>
                  <SelectLabel>
                    空闲且同科推荐{subjectLabel ? `（${subjectLabel}）` : ""}
                  </SelectLabel>
                  {grouped.recommendedSameSubject.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.displayName} · 空闲 · 同科 · 当日 {t.dailySlotCount} 节
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : null}

              {grouped.availableOther.length > 0 ? (
                <SelectGroup>
                  <SelectLabel>其他空闲教师</SelectLabel>
                  {grouped.availableOther.map((t) => (
                    <SelectItem key={t.id} value={t.id}>
                      {t.displayName} · 空闲 · 当日 {t.dailySlotCount} 节
                      {t.subjects.length > 0 ? `（${t.subjects.slice(0, 2).join("/")}）` : ""}
                    </SelectItem>
                  ))}
                </SelectGroup>
              ) : null}

              {grouped.conflicted.length > 0 ? (
                <SelectGroup>
                  <SelectLabel>该时段有课冲突（谨慎选择）</SelectLabel>
                  {grouped.conflicted.map((t) => {
                    const firstConflict = t.conflicts[0];
                    const conflictText = firstConflict
                      ? `${firstConflict.className || "其他班级"} ${firstConflict.subject} ${firstConflict.startTime}-${firstConflict.endTime}`
                      : "时段冲突";
                    return (
                      <SelectItem key={t.id} value={t.id}>
                        {t.displayName} · 冲突：{conflictText}（当日 {t.dailySlotCount} 节）
                      </SelectItem>
                    );
                  })}
                </SelectGroup>
              ) : null}
            </>
          ) : (
            fallbackTeachers.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.displayName}
              </SelectItem>
            ))
          )}
        </SelectContent>
      </Select>

      {selectedItem && !selectedItem.available && selectedItem.conflicts.length > 0 ? (
        <div
          className="flex items-start gap-1.5 rounded-sm border border-red/40 bg-paper-shade/60 px-2.5 py-1.5 text-xs text-red"
          data-testid="substitute-teacher-conflict-warning"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" />
          <span>
            {selectedItem.displayName} 在该时段已有排课（
            {selectedItem.conflicts[0].className || "其他班级"} · {selectedItem.conflicts[0].subject}{" "}
            {selectedItem.conflicts[0].startTime}-{selectedItem.conflicts[0].endTime}
            ），直接保存将触发课表冲突拦截，建议改选上方空闲推荐教师。
          </span>
        </div>
      ) : selectedItem && selectedItem.available ? (
        <p className="flex items-center gap-1 text-xs text-green">
          <CheckCircle2 className="size-3.5 shrink-0" />
          <span>
            {selectedItem.displayName} 该时段空闲（当日已排 {selectedItem.dailySlotCount} 节
            {selectedItem.sameSubject ? " · 同科优先匹配" : ""}）
          </span>
        </p>
      ) : null}
    </div>
  );
}

export interface SubstituteHandoverPackSheetProps {
  overrideId: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onStartRollcall?: (overrideDate: string, classId: string) => void;
  onOpenBehaviorToolkit?: () => void;
}

export function SubstituteHandoverPackSheet({
  overrideId,
  open,
  onOpenChange,
  onStartRollcall,
  onOpenBehaviorToolkit,
}: SubstituteHandoverPackSheetProps) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pack, setPack] = useState<TimetableHandoverPackResponse | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<{
    key: string;
    title: string;
  } | null>(null);

  useEffect(() => {
    if (!open || !overrideId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    void fetchTimetableHandoverPack(overrideId)
      .then((res) => {
        if (!cancelled) setPack(res);
      })
      .catch((err) => {
        if (!cancelled) {
          setPack(null);
          setError(err instanceof Error ? err.message : "加载教学交接包失败");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, overrideId]);

  return (
    <WorkspacePageView
      open={open}
      onClose={() => onOpenChange(false)}
      subviewId="substitute-handover"
      entityId={overrideId ?? undefined}
      data-testid="handover-pack-drawer"
      breadcrumbLabel={
        pack
          ? `${pack.override.className || "代课班级"} · ${pack.override.subject} 交接包`
          : "代课教学交接包"
      }
      title="代课教学交接包"
      description="汇总本节课关联教案、当日脱敏花名册与请假状态、近期作业及近 14 天班级高频错题。"
      icon={<BookOpen className="size-5 text-ink" />}
    >
      <Paper
        stock="paper"
        seed="handover-pack-surface"
        className="flex min-h-[60vh] flex-1 flex-col gap-4 p-5"
      >
        <ScrollCueContainer
          direction="vertical"
          className="min-h-0 flex-1"
          viewportClassName="h-full pr-1 pb-2"
        >
          {loading ? (
            <div className="space-y-3" data-testid="handover-pack-loading">
              <Skeleton className="h-24 w-full" />
              <Skeleton className="h-32 w-full" />
              <Skeleton className="h-28 w-full" />
            </div>
          ) : error ? (
            <Paper stock="slip" seed="handover-error" className="border-red/40 p-4 text-sm text-red">
              <p className="flex items-center gap-2 font-bold">
                <AlertTriangle className="size-4 shrink-0" />
                <span>无法加载交接包</span>
              </p>
              <p className="mt-1 text-xs text-ink-soft">{error}</p>
            </Paper>
          ) : !pack ? (
            <Empty seed="handover-empty">
              <EmptyHeader>
                <EmptyMedia doodle="leaf" size={48} />
                <EmptyTitle>暂未选择代课交接记录</EmptyTitle>
                <EmptyDescription>从课表或站内通知点击代课记录即可查看完整交接包。</EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            <Reveal
              effect="soak"
              threshold={0.01}
              className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:items-start"
            >
              {/* 左栏：课程概览与临时授信操作 + 关联教案要点与附件 */}
              <div className="min-w-0 space-y-4 lg:col-span-5">
                {/* 1. 代课课程概览与一键进班动作 */}
                <Paper stock="slip" seed={`handover-ov-${pack.override.id}`} className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <p className="font-hand text-base font-bold text-ink">
                        {pack.override.className || "目标班级"} · {pack.override.subject}
                      </p>
                      <p className="mt-0.5 text-xs text-ink-muted tabular-nums">
                        {pack.override.overrideDate} · {pack.override.periodLabel}（
                        {pack.override.startTime}-{pack.override.endTime}）· 教室：
                        {pack.override.room || "本班教室"}
                      </p>
                    </div>
                    <Badge variant={pack.canAccessClassroomToday ? "default" : "secondary"}>
                      {pack.canAccessClassroomToday ? "当日临时授信已生效" : "预备交接模式"}
                    </Badge>
                  </div>

                  {pack.override.reason ? (
                    <p className="text-xs text-ink-soft">调代课原因：{pack.override.reason}</p>
                  ) : null}

                  {pack.override.handoverNote ? (
                    <div className="rounded-sm border border-line-soft bg-paper/85 p-2.5 text-xs text-ink">
                      <span className="font-bold">原任教师交接备注：</span>
                      <span>{pack.override.handoverNote}</span>
                    </div>
                  ) : null}

                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button
                      type="button"
                      size="sm"
                      data-testid="handover-start-rollcall-btn"
                      onClick={() => {
                        onStartRollcall?.(pack.override.overrideDate, pack.override.classId);
                        onOpenChange(false);
                      }}
                    >
                      <CalendarCheck className="size-4" />
                      <span>进入当日点名</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="handover-open-behavior-btn"
                      onClick={() => {
                        onOpenChange(false);
                        onOpenBehaviorToolkit?.();
                      }}
                    >
                      <Award className="size-4" />
                      <span>打开课堂记分</span>
                    </Button>
                  </div>
                  {!pack.canAccessClassroomToday ? (
                    <p className="text-xs text-ink-muted">
                      提示：点名与课堂记分临时授信仅在代课当日（{pack.override.overrideDate}）自动生效，跨日或撤销后自动失效。
                    </p>
                  ) : null}
                </Paper>

                {/* 2. 关联教案要点与附件 */}
                <Paper stock="paper" seed={`handover-lp-${pack.override.id}`} className="space-y-2.5 p-4">
                  <div className="flex items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 font-hand text-sm font-bold text-ink">
                      <FileText className="size-4" />
                      <span>关联教案与教学要点</span>
                    </p>
                    {pack.lessonPlan ? (
                      <Badge variant="outline" className="text-xs">
                        {pack.lessonPlan.isFallback ? "自动匹配同班最新教案" : "原任显式关联"}
                      </Badge>
                    ) : null}
                  </div>

                  {pack.lessonPlan ? (
                    <div className="space-y-2 text-xs text-ink-soft">
                      <p className="font-bold text-ink">
                        《{pack.lessonPlan.topic}》（{pack.lessonPlan.subject} ·{" "}
                        {pack.lessonPlan.durationMinutes} 分钟）
                      </p>
                      {pack.lessonPlan.objectives.length > 0 ? (
                        <div>
                          <p className="font-medium text-ink">教学目标：</p>
                          <ul className="mt-0.5 list-disc space-y-0.5 pl-4">
                            {pack.lessonPlan.objectives.slice(0, 4).map((obj, idx) => (
                              <li key={idx}>{obj}</li>
                            ))}
                          </ul>
                        </div>
                      ) : null}
                      {pack.lessonPlan.keyPoints.length > 0 ? (
                        <div>
                          <p className="font-medium text-ink">教学重点：</p>
                          <div className="mt-1 flex flex-wrap gap-1">
                            {pack.lessonPlan.keyPoints.slice(0, 5).map((kp, idx) => (
                              <Badge key={idx} variant="secondary" className="text-xs">
                                {kp}
                              </Badge>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {pack.lessonPlan.notes ? (
                        <p className="rounded-sm border border-line-soft bg-paper-shade/40 p-2">
                          备课备注：{pack.lessonPlan.notes}
                        </p>
                      ) : null}
                      {pack.lessonPlan.attachmentKeys.length > 0 ? (
                        <div className="flex flex-wrap gap-2 pt-1">
                          {pack.lessonPlan.attachmentKeys.map((key, idx) => (
                            <Button
                              key={key}
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid={`handover-attachment-preview-${idx}`}
                              className="h-7 text-xs"
                              onClick={() =>
                                setPreviewAttachment({
                                  key,
                                  title: `教案附件 ${idx + 1}`,
                                })
                              }
                            >
                              <Eye className="size-3.5" />
                              <span>教案附件 {idx + 1}</span>
                            </Button>
                          ))}
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-xs text-ink-muted">
                      当前暂无关联教案，请按本节课程进度与原任备注开展教学。
                    </p>
                  )}
                </Paper>
              </div>

              {/* 右栏：脱敏花名册网格 + 近期作业进度 + 近 14 天高频错题 */}
              <div className="min-w-0 space-y-4 lg:col-span-7">
                {/* 3. 当日脱敏学生花名册与请假状态 */}
                <Paper stock="paper" seed={`handover-roster-${pack.override.id}`} className="space-y-2.5 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 font-hand text-sm font-bold text-ink">
                      <Users className="size-4" />
                      <span>当日学生花名册（已脱敏）</span>
                    </p>
                    <div className="flex items-center gap-1.5">
                      <Badge variant="outline" className="tabular-nums text-xs">
                        共 {pack.roster.totalStudents} 人
                      </Badge>
                      {pack.roster.onLeaveCount > 0 ? (
                        <Badge variant="secondary" className="tabular-nums text-xs text-red">
                          当日请假 {pack.roster.onLeaveCount} 人
                        </Badge>
                      ) : (
                        <Badge variant="secondary" className="text-xs">
                          无请假记录
                        </Badge>
                      )}
                    </div>
                  </div>

                  {pack.roster.students.length === 0 ? (
                    <p className="text-xs text-ink-muted">暂无在册学生记录。</p>
                  ) : (
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {pack.roster.students.map((stu) => (
                        <div
                          key={stu.studentId}
                          className="flex items-center justify-between gap-1 rounded-sm border border-line-soft bg-paper-shade/30 px-2 py-1.5 text-xs"
                        >
                          <div className="min-w-0">
                            <p className="truncate font-medium text-ink">{stu.displayName}</p>
                            {stu.studentNo ? (
                              <p className="truncate font-mono text-xs text-ink-muted">
                                {stu.studentNo}
                              </p>
                            ) : null}
                          </div>
                          {stu.leaveStatus === "approved" ? (
                            <Badge variant="secondary" className="shrink-0 text-xs text-red">
                              已批请假
                            </Badge>
                          ) : stu.leaveStatus === "pending" ? (
                            <Badge variant="outline" className="shrink-0 text-xs">
                              请假待审
                            </Badge>
                          ) : (
                            <UserCheck className="size-3.5 shrink-0 text-ink-muted" />
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </Paper>

                {/* 4. 近期作业与未交清单 */}
                {pack.recentAssignments.length > 0 ? (
                  <Paper stock="paper" seed={`handover-asg-${pack.override.id}`} className="space-y-2.5 p-4">
                    <p className="flex items-center gap-1.5 font-hand text-sm font-bold text-ink">
                      <ClipboardList className="size-4" />
                      <span>近期作业与提交进度</span>
                    </p>
                    <div className="space-y-1.5">
                      {pack.recentAssignments.map((asg) => (
                        <div
                          key={asg.id}
                          className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-2.5 py-1.5 text-xs"
                        >
                          <span className="truncate font-medium text-ink">{asg.titleZh}</span>
                          <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                            <Badge variant="outline" className="text-xs">
                              已交 {asg.submittedCount}/{asg.totalStudents}
                            </Badge>
                            {asg.unsubmittedCount > 0 ? (
                              <Badge variant="secondary" className="text-xs text-red">
                                未交 {asg.unsubmittedCount}
                              </Badge>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  </Paper>
                ) : null}

                {/* 5. 近 14 天班级高频错题与薄弱知识点 */}
                <Paper stock="paper" seed={`handover-mistakes-${pack.override.id}`} className="space-y-2.5 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="flex items-center gap-1.5 font-hand text-sm font-bold text-ink">
                      <Sparkles className="size-4" />
                      <span>近 {pack.mistakesSummary.windowDays} 天班级高频错题与薄弱点</span>
                    </p>
                    <Badge variant="outline" className="tabular-nums text-xs">
                      未掌握 {pack.mistakesSummary.totalUnmasteredMistakes} 题
                    </Badge>
                  </div>

                  {pack.mistakesSummary.weakNodes.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {pack.mistakesSummary.weakNodes.map((node) => (
                        <Badge key={node.nodeId} variant="secondary" className="text-xs">
                          {node.nameZh} · 掌握度 {Math.round(node.avgPKnow)}%
                        </Badge>
                      ))}
                    </div>
                  ) : null}

                  {pack.mistakesSummary.frequentMistakes.length > 0 ? (
                    <div className="space-y-2">
                      <Separator />
                      {pack.mistakesSummary.frequentMistakes.slice(0, 4).map((m) => (
                        <div
                          key={m.id}
                          className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/30 p-2.5 text-xs"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-bold text-ink">{m.knowledgePoint}</span>
                            <span className="tabular-nums text-ink-muted">
                              {m.studentCount} 人出错（共 {m.mistakeCount} 次）
                            </span>
                          </div>
                          <p className="line-clamp-2 text-ink-soft">{m.questionText}</p>
                          {m.errorReasons.length > 0 ? (
                            <p className="text-ink-muted">主要错因：{m.errorReasons.join("；")}</p>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ) : pack.mistakesSummary.weakNodes.length === 0 ? (
                    <p className="text-xs text-ink-muted">
                      近 14 天暂无高频未掌握错题记录，课堂可按教案正常推进。
                    </p>
                  ) : null}
                </Paper>
              </div>
            </Reveal>
          )}
        </ScrollCueContainer>
      </Paper>

      <InAppDocumentPreviewDialog
        open={Boolean(previewAttachment)}
        onOpenChange={(isOpen) => {
          if (!isOpen) setPreviewAttachment(null);
        }}
        url={previewAttachment ? buildStorageDownloadUrl(previewAttachment.key, "inline") : null}
        downloadUrl={
          previewAttachment ? buildStorageDownloadUrl(previewAttachment.key, "attachment") : null
        }
        title={previewAttachment?.title}
        filename={previewAttachment?.key.split("/").pop() || previewAttachment?.title}
        testId="handover-attachment-preview-dialog"
      />
    </WorkspacePageView>
  );
}
