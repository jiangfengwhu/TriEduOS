import { useMemo, useState } from "react";
import {
  Bell,
  CalendarDays,
  CheckCircle2,
  Heart,
  Plus,
  Settings2,
} from "lucide-react";
import type {
  AnnouncementItem,
  StudentEncouragementsResponse,
  StudentTimetableSlot,
} from "@shared/types";
import { acknowledgeAnnouncement } from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { Paper } from "@/components/ui/paper";
import { Seal } from "@/components/ui/seal";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tally } from "@/components/ui/tally";
import { formatShortDate, useStudentSandboxWriteGuard } from "./shared";

export interface StudentScheduleNoticesViewProps {
  timetable: StudentTimetableSlot[];
  announcements: AnnouncementItem[];
  encouragements: StudentEncouragementsResponse | null;
  onOpenJoinClass: () => void;
  onOpenSettings: () => void;
  onRefreshHub?: () => void;
}

const WEEKDAYS: Array<{ key: "Mon" | "Tue" | "Wed" | "Thu" | "Fri"; label: string }> = [
  { key: "Mon", label: "周一" },
  { key: "Tue", label: "周二" },
  { key: "Wed", label: "周三" },
  { key: "Thu", label: "周四" },
  { key: "Fri", label: "周五" },
];

export function StudentScheduleNoticesView({
  timetable,
  announcements,
  encouragements,
  onOpenJoinClass,
  onOpenSettings,
  onRefreshHub,
}: StudentScheduleNoticesViewProps) {
  const { guardWrite } = useStudentSandboxWriteGuard();
  const [ackedIds, setAckedIds] = useState<Record<string, boolean>>({});

  const periodLabels = useMemo(() => {
    const seen = new Map<string, string>();
    for (const s of timetable) {
      if (!seen.has(s.periodLabel)) {
        seen.set(s.periodLabel, s.startTime);
      }
    }
    if (seen.size === 0) {
      return ["第 1 节", "第 2 节", "第 3 节", "第 4 节", "第 5 节"];
    }
    return Array.from(seen.entries())
      .sort((a, b) => a[1].localeCompare(b[1]))
      .map(([label]) => label);
  }, [timetable]);

  const slotMap = useMemo(() => {
    const map = new Map<string, StudentTimetableSlot>();
    for (const slot of timetable) {
      map.set(`${slot.dayOfWeek}-${slot.periodLabel}`, slot);
    }
    return map;
  }, [timetable]);

  const handleAck = async (id: string) => {
    if (!guardWrite("确认公告已读回执")) return;
    try {
      await acknowledgeAnnouncement(id);
      setAckedIds((prev) => ({ ...prev, [id]: true }));
      toast.success("已提交公告已读回执");
      onRefreshHub?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交回执失败");
    }
  };

  return (
    <div className="flex flex-col gap-6" data-student-view="schedule">
      {/* 顶部纸眉 */}
      <Paper stock="paper" rules="ruled" seed="student-schedule-header" className="p-6">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1">
            <h1 className="flex items-center gap-2 font-hand text-2xl font-bold text-ink">
              <CalendarDays className="size-5 text-ink-you" />
              <span>五日方格纸周课表、班级公告与个人设置</span>
            </h1>
            <p className="text-sm text-ink-muted">
              查看每日课程与临时调代课印章，及时确认班级公告回执，管理班级邀请码与个人 AI 配置
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" onClick={onOpenJoinClass}>
              <Plus className="size-4" />
              <span>加入新班级</span>
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={onOpenSettings}>
              <Settings2 className="size-4" />
              <span>个人 AI 配置</span>
            </Button>
          </div>
        </div>
      </Paper>

      {/* 五日方格纸周课表 */}
      <Paper stock="graph" rules="graph" seed="student-weekly-timetable" className="space-y-4 p-5 sm:p-6">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-hand text-xl font-bold text-ink">周一至周五课程表</h2>
          <Stamp text="WEEKLY" shape="rect" ink="ink-you" w={78} h={28} tilt={-2} seed="week-stamp" />
        </div>

        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-20">节次</TableHead>
                {WEEKDAYS.map((day) => (
                  <TableHead key={day.key}>{day.label}</TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {periodLabels.map((period) => (
                <TableRow key={period}>
                  <TableCell className="font-hand font-bold">{period}</TableCell>
                  {WEEKDAYS.map((day) => {
                    const slot = slotMap.get(`${day.key}-${period}`);
                    if (!slot) {
                      return (
                        <TableCell key={day.key} className="text-xs text-ink-muted">
                          —
                        </TableCell>
                      );
                    }
                    return (
                      <TableCell key={day.key} className="min-w-32 align-top">
                        <Paper stock="slip" seed={`cell-${slot.id}`} className="space-y-1 p-2.5">
                          <div className="flex items-start justify-between gap-1">
                            <span className="font-hand text-sm font-bold text-ink">
                              {slot.subject}
                            </span>
                            {slot.overrideType ? (
                              <Stamp
                                text={
                                  slot.overrideType === "cancelled"
                                    ? "CANCEL"
                                    : slot.overrideType === "substitute"
                                      ? "SUB"
                                      : "SHIFT"
                                }
                                shape="rect"
                                ink="red"
                                w={54}
                                h={22}
                                tilt={-3}
                                seed={`tt-ovr-${slot.id}`}
                              />
                            ) : null}
                          </div>
                          <p className="text-xs text-ink-muted">
                            {slot.startTime}-{slot.endTime}
                          </p>
                          <p className="text-xs text-ink-soft">
                            {slot.overrideTeacherName || slot.teacherName || "任课老师"} ·{" "}
                            {slot.room || "本班"}
                          </p>
                        </Paper>
                      </TableCell>
                    );
                  })}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </Paper>

      {/* 班级公告 + 课堂闪光点与鼓励 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <Paper stock="paper" seed="student-all-announcements" className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
                <Bell className="size-4 text-marker" />
                <span>班级公告与已读回执</span>
              </h2>
              <Badge variant="outline">{announcements.length} 条</Badge>
            </div>

            {announcements.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>暂无班级公告</EmptyTitle>
                  <EmptyDescription>老师发布新通知后会第一时间贴在这里。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="space-y-3">
                {announcements.map((ann) => {
                  const acked = Boolean(ann.acknowledgedByMe || ackedIds[ann.id]);
                  return (
                    <Paper
                      key={ann.id}
                      stock="slip"
                      seed={`sched-ann-${ann.id}`}
                      className="space-y-2 p-4"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-hand text-base font-bold text-ink">
                            {ann.titleZh}
                          </span>
                          {ann.isPinned ? <Badge variant="secondary">置顶</Badge> : null}
                        </div>
                        <span className="text-xs text-ink-muted">
                          {formatShortDate(ann.publishedAt)}
                        </span>
                      </div>
                      <p className="text-sm leading-relaxed text-ink-soft">{ann.bodyZh}</p>
                      <div className="flex items-center justify-between pt-1">
                        <span className="text-xs text-ink-muted">
                          发布人：{ann.authorName || "班主任"}
                        </span>
                        {acked ? (
                          <Badge variant="outline" className="gap-1 text-green">
                            <CheckCircle2 className="size-3.5" />
                            已提交回执
                          </Badge>
                        ) : (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            onClick={() => void handleAck(ann.id)}
                          >
                            我已阅读回执
                          </Button>
                        )}
                      </div>
                    </Paper>
                  );
                })}
              </div>
            )}
          </Paper>
        </div>

        <div className="lg:col-span-5">
          <Paper stock="index-card" seed="student-schedule-highlights" className="space-y-4 p-5">
            <div className="flex items-center justify-between">
              <h2 className="flex items-center gap-1.5 font-hand text-xl font-bold text-ink">
                <Heart className="size-4 text-red" />
                <span>课堂闪光点与鼓励墙</span>
              </h2>
              <Seal
                variant="wax"
                text={`${encouragements?.totalPraiseCount ?? 0} UP`}
                tone="red"
                size={48}
                seed="sched-praise-seal"
              />
            </div>

            <div className="flex items-center gap-2 text-xs text-ink-muted">
              <span>本周课堂表扬正字计数</span>
              <Tally
                count={Math.max(1, encouragements?.weeklyPraiseCount ?? 1)}
                size="sm"
                tone="red"
                seed="sched-praise-tally"
              />
            </div>

            <div className="space-y-3">
              {(encouragements?.highlights ?? []).map((hl) => (
                <StickyNote key={hl.id} color="pink" seed={`sched-hl-${hl.id}`} tilt={false}>
                  <StickyNoteTitle className="text-sm font-bold">
                    {hl.labelZh}（+{hl.delta}）
                  </StickyNoteTitle>
                  <StickyNoteContent className="text-xs leading-relaxed">
                    {hl.comment || "课堂发言积极，解题思路清晰！"}
                  </StickyNoteContent>
                  <StickyNoteFooter className="text-xs text-ink-muted">
                    {hl.teacherName} 老师 · {formatShortDate(hl.createdAt)}
                  </StickyNoteFooter>
                </StickyNote>
              ))}

              {(encouragements?.highlights?.length ?? 0) === 0 ? (
                <StickyNote color="yellow" seed="sched-hl-empty" tilt={false}>
                  <StickyNoteTitle className="text-sm font-bold">继续发光</StickyNoteTitle>
                  <StickyNoteContent className="text-xs leading-relaxed">
                    每一次认真听讲与积极举手，老师都会为你点亮课堂闪光点贴纸。
                  </StickyNoteContent>
                </StickyNote>
              ) : null}
            </div>
          </Paper>
        </div>
      </div>
    </div>
  );
}
