import { CheckCircle2, Heart, HeartHandshake, MessageSquareHeart, ShieldCheck, Sparkles } from "lucide-react";
import type {
  StudentProfile360BehaviorLog,
  StudentProfile360HomeSchoolLoopback,
} from "@shared/types";
import { Badge } from "@/components/ui/badge";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import { Separator } from "@/components/ui/separator";

export interface BehaviorLogEncouragementBadgeProps {
  log: Pick<
    StudentProfile360BehaviorLog,
    "id" | "category" | "encouragementCount" | "flowerCount" | "heartCount" | "clapCount" | "hasParentNote"
  >;
}

/**
 * 教师 360 档案正向课堂行为旁的轻量家长共鸣徽章（只读、脱敏：绝不展示家长私密短评全文）。
 */
export function BehaviorLogEncouragementBadge({ log }: BehaviorLogEncouragementBadgeProps) {
  const count = log.encouragementCount ?? 0;
  if (log.category !== "positive" || count <= 0) {
    return null;
  }

  return (
    <div
      className="inline-flex flex-wrap items-center gap-1.5"
      data-testid={`behavior-log-encouragement-badge-${log.id}`}
    >
      <Badge variant="secondary" className="gap-1 text-xs">
        <Heart className="size-3 text-red" />
        <span>家长共鸣 ×{count}</span>
      </Badge>
      {log.hasParentNote ? (
        <Badge variant="outline" className="gap-1 text-xs text-ink-soft">
          <MessageSquareHeart className="size-3 text-marker" />
          <span>含家长寄语</span>
        </Badge>
      ) : null}
    </div>
  );
}

export interface StudentProfile360LoopbackCardProps {
  loopback?: StudentProfile360HomeSchoolLoopback | null;
  recentPositiveLogs?: StudentProfile360BehaviorLog[];
  studentName?: string;
}

/**
 * 教师学生 360 档案中的只读「家校协同回流」摘要卡片（Looseleaf 纸墨原语）。
 * 隐私护栏：仅展示脱敏后的本周伴学微行动完成进度与近 30 天家长鼓励共鸣统计，不展示家长给孩子的私密短评全文。
 */
export function StudentProfile360LoopbackCard({
  loopback,
  recentPositiveLogs = [],
  studentName,
}: StudentProfile360LoopbackCardProps) {
  const hasLinkedParent = Boolean(loopback?.hasLinkedParent);
  const weekly = loopback?.weeklyChecklist;
  const enc = loopback?.recentEncouragements;
  const completionRate = Math.max(0, Math.min(100, Math.round(weekly?.completionRate ?? 0)));
  const positiveLogsWithResonance = recentPositiveLogs.filter(
    (log) => log.category === "positive" && (log.encouragementCount ?? 0) > 0,
  );

  return (
    <Paper
      stock="index-card"
      rules="none"
      seed="teacher-profile360-loopback-card"
      data-testid="student-profile360-loopback-card"
      className="space-y-4 p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-0.5">
          <h3 className="flex items-center gap-1.5 font-hand text-base font-bold text-ink">
            <HeartHandshake className="size-4 text-marker" />
            <span>家校协同回流{studentName ? ` · ${studentName}` : ""}</span>
          </h3>
          <p className="text-xs text-ink-muted">
            无侵入按需聚合家庭伴学节奏与课堂表扬共鸣，辅助判断是否需要温和沟通
          </p>
        </div>
        <Badge variant="outline" className="gap-1 text-xs text-ink-muted">
          <ShieldCheck className="size-3.5 text-green" />
          <span>脱敏聚合</span>
        </Badge>
      </div>

      {!hasLinkedParent ? (
        <div
          data-testid="student-profile360-unlinked-guidance"
          className="rounded-md border border-dashed border-ink/20 bg-paper-soft/60 p-3 text-xs leading-relaxed text-ink-soft"
        >
          该生暂未绑定家长账号。可在线下家长会或班级通知中分享家长邀请码，绑定后即可在此查看脱敏的家庭伴学完成进度与表扬共鸣。
        </div>
      ) : (
        <div className="space-y-4">
          {/* 1. 最近一期周报伴学微行动完成进度 */}
          <div className="space-y-2" data-testid="student-profile360-weekly-checklist">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="flex items-center gap-1.5 font-bold text-ink">
                <CheckCircle2 className="size-3.5 text-green" />
                <span>最近一期周报伴学微行动</span>
              </span>
              {weekly?.hasWeeklyReport ? (
                <span className="text-ink-muted">
                  {weekly.weekStart} ~ {weekly.weekEnd}
                </span>
              ) : (
                <span className="text-ink-muted">暂无近期周报</span>
              )}
            </div>

            {weekly?.hasWeeklyReport ? (
              <>
                <div className="flex items-center justify-between text-xs text-ink-muted">
                  <span>
                    已完成 <strong className="text-ink">{weekly.completedCount}</strong> /{" "}
                    {weekly.totalCount} 项建议
                  </span>
                  <span className="font-bold text-ink">{completionRate}%</span>
                </div>
                <Progress value={completionRate} />
              </>
            ) : (
              <p className="text-xs text-ink-muted">
                家长端尚未生成本周成长周报，生成并打卡伴学清单后将自动在此同步脱敏完成进度。
              </p>
            )}
          </div>

          <Separator />

          {/* 2. 近 30 天家长鼓励共鸣汇总 */}
          <div className="space-y-2" data-testid="student-profile360-encouragement-summary">
            <div className="flex items-center justify-between text-xs">
              <span className="flex items-center gap-1.5 font-bold text-ink">
                <Sparkles className="size-3.5 text-marker" />
                <span>近 {enc?.windowDays ?? 30} 天家庭鼓励共鸣</span>
              </span>
              <span className="font-bold text-ink">共 {enc?.totalCount ?? 0} 次</span>
            </div>

            <div className="flex flex-wrap items-center gap-2 text-xs">
              <Badge variant="secondary">小红花 {enc?.flowerCount ?? 0}</Badge>
              <Badge variant="secondary">爱心 {enc?.heartCount ?? 0}</Badge>
              <Badge variant="secondary">鼓掌 {enc?.clapCount ?? 0}</Badge>
              {(enc?.notedCount ?? 0) > 0 ? (
                <Badge variant="outline">含亲子寄语 {enc?.notedCount} 条</Badge>
              ) : null}
            </div>
          </div>

          {/* 3. 课堂正向行为家长共鸣轻量预览（可选） */}
          {positiveLogsWithResonance.length > 0 ? (
            <>
              <Separator />
              <div className="space-y-2" data-testid="student-profile360-resonant-logs">
                <p className="text-xs font-bold text-ink">近期课堂表扬家长共鸣</p>
                <div className="space-y-1.5">
                  {positiveLogsWithResonance.slice(0, 4).map((log) => (
                    <div
                      key={log.id}
                      className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-soft"
                    >
                      <span className="truncate font-medium text-ink">
                        {log.labelZh}（+{log.delta}）
                      </span>
                      <BehaviorLogEncouragementBadge log={log} />
                    </div>
                  ))}
                </div>
              </div>
            </>
          ) : null}

          <p className="text-xs text-ink-muted">
            隐私保护：为尊重亲子沟通边界，此处仅展示聚合次数与是否留言标记，不透出家长写给孩子的私密短评原文。
          </p>
        </div>
      )}
    </Paper>
  );
}
