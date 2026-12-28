import {
  ArrowLeftRight,
  BookOpen,
  CalendarCheck2,
  CheckCircle2,
  ClipboardList,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import type { SchoolClassSummary } from "@shared/types";
import { RESTRICTED_TAB_DISPLAY_NAMES } from "@/lib/class-role-capabilities";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { Separator } from "@/components/ui/separator";

export interface SubstituteAccessGuardPanelProps {
  activeClass: SchoolClassSummary;
  blockedTab: string;
  reason?: string;
  firstTeachingClass?: SchoolClassSummary | null;
  onOpenHandoverPack: () => void;
  onOpenAttendance: () => void;
  onSwitchToTeachingClass?: () => void;
}

const SUBSTITUTE_ALLOWED_CAPABILITIES = [
  {
    icon: BookOpen,
    title: "今日教学交接包",
    desc: "查看原任教师留存的授课教案、课堂备注与交接要点",
  },
  {
    icon: CalendarCheck2,
    title: "课表与点名考勤",
    desc: "查看当日周课表并完成本节课堂点名与出勤登记",
  },
  {
    icon: Sparkles,
    title: "课堂行为与工具箱",
    desc: "使用抽签、倒计时、即席分组与课堂表扬记分",
  },
  {
    icon: ClipboardList,
    title: "已发布作业（只读）",
    desc: "核对原任教师已发布的作业题目与截止要求（隐藏草稿与标准答案）",
  },
];

export function SubstituteAccessGuardPanel({
  activeClass,
  blockedTab,
  reason,
  firstTeachingClass,
  onOpenHandoverPack,
  onOpenAttendance,
  onSwitchToTeachingClass,
}: SubstituteAccessGuardPanelProps) {
  const blockedLabel = RESTRICTED_TAB_DISPLAY_NAMES[blockedTab] ?? "该教学模块";

  return (
    <Paper
      stock="paper"
      rules="ruled"
      seed={`substitute-guard-${blockedTab}`}
      data-testid="substitute-access-guard-panel"
      data-blocked-tab={blockedTab}
      className="mx-auto w-full max-w-3xl space-y-5 p-6"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="mt-0.5 flex size-10 shrink-0 items-center justify-center rounded-sm border border-line-soft bg-paper-shade text-ink-you">
            <ShieldAlert className="size-5" />
          </div>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="font-hand text-xl font-bold text-ink">
                代课临时授信边界 · 暂不可访问「{blockedLabel}」
              </h2>
              <Badge variant="secondary" className="text-xs">
                今日代课：{activeClass.className}
              </Badge>
            </div>
            <p className="text-sm text-ink-soft">
              {reason ||
                `当前选中的「${activeClass.className}」为今日临时托管的代课班级。为保护班级成绩隐私与家校沟通安全，仅开放当日课堂必需权限。`}
            </p>
          </div>
        </div>
      </div>

      <Separator />

      <div className="space-y-2.5">
        <p className="text-xs font-bold tracking-wide text-ink-muted">
          今日代课有效授权清单（随学校时区跨日或撤销安排自动失效）
        </p>
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
          {SUBSTITUTE_ALLOWED_CAPABILITIES.map((cap) => {
            const IconComp = cap.icon;
            return (
              <div
                key={cap.title}
                className="flex items-start gap-2.5 rounded-sm border border-line-soft bg-paper-shade/50 p-3"
              >
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-green" />
                <div className="min-w-0 space-y-0.5">
                  <div className="flex items-center gap-1.5 text-sm font-bold text-ink">
                    <IconComp className="size-3.5 text-ink-you" />
                    <span>{cap.title}</span>
                  </div>
                  <p className="text-xs text-ink-muted">{cap.desc}</p>
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <Separator />

      <div className="flex flex-wrap items-center gap-2.5">
        <Button
          type="button"
          size="sm"
          data-testid="substitute-guard-open-handover"
          onClick={onOpenHandoverPack}
        >
          <BookOpen className="size-4" />
          <span>打开今日交接包</span>
        </Button>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          data-testid="substitute-guard-open-attendance"
          onClick={onOpenAttendance}
        >
          <CalendarCheck2 className="size-4" />
          <span>前往课表与点名考勤</span>
        </Button>
        {firstTeachingClass && onSwitchToTeachingClass ? (
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-testid="substitute-guard-switch-teaching-class"
            onClick={onSwitchToTeachingClass}
          >
            <ArrowLeftRight className="size-4" />
            <span>切回我的任教班级（{firstTeachingClass.className}）</span>
          </Button>
        ) : null}
      </div>
    </Paper>
  );
}
