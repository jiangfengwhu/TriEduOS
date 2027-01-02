import type { AgentResultCardMetric } from "@shared/types";
import {
  Award,
  CheckCircle2,
  HeartHandshake,
  UserCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { Highlight } from "@/components/ui/highlight";
import { Paper } from "@/components/ui/paper";
import { Seal } from "@/components/ui/seal";
import { Stamp } from "@/components/ui/stamp";
import {
  StickyNote,
  StickyNoteContent,
  StickyNoteFooter,
  StickyNoteTitle,
} from "@/components/ui/sticky-note";
import {
  asArray,
  asRecord,
  numVal,
  strVal,
} from "../agentCardHelpers";
import {
  CardActionsAndFollowUps,
  CardMetricsGrid,
  CardSourcesFooter,
  type AgentCardRendererProps,
} from "../agentCardPrimitives";

// 7. student_profile_360
export function StudentProfile360Card(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const attendance = asRecord(payload.attendance);
  const recentScores = asArray(payload.recentScores);
  const weakNodes = asArray(payload.weakNodes);
  const guardians = asArray(payload.guardians);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "正常出勤", value: numVal(attendance, "present") },
          { label: "迟到 / 缺勤", value: `${numVal(attendance, "late")}/${numVal(attendance, "absent")}` },
          { label: "近期作业", value: recentScores.length },
          { label: "薄弱知识点", value: weakNodes.length },
        ];

  return (
    <Paper
      stock="paper"
      rules="none"
      seed={`genui-p360-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="student_profile_360"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <UserCheck className="size-4 text-ink-you" />
            <span>
              {title}
              {strVal(payload, "studentName") ? ` · ${strVal(payload, "studentName")}` : ""}
            </span>
          </h4>
          {summary ? (
            <p className="text-sm text-ink-soft">{summary}</p>
          ) : strVal(payload, "className") ? (
            <p className="text-sm text-ink-soft">{strVal(payload, "className")} 360° 综合学情画像</p>
          ) : null}
        </div>
        <Stamp text="360°" shape="rect" ink="ink-you" w={72} h={26} tilt={-2} seed={`stamp-p360-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {weakNodes.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">薄弱知识点：</span>
          {weakNodes.map((n, ni) => (
            <Badge key={strVal(n, "id", `wn-${ni}`)} variant="destructive">
              {strVal(n, "nameZh")} ({Math.round(numVal(n, "pKnow") * 100)}%)
            </Badge>
          ))}
        </div>
      ) : null}

      {recentScores.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">近期成绩走势</p>
          {recentScores.slice(0, 5).map((sc, si) => (
            <div
              key={strVal(sc, "assignmentId", `sc-${si}`)}
              className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-1.5 text-sm"
            >
              <span className="text-ink">{strVal(sc, "titleZh", "近期作业")}</span>
              <Badge variant="secondary">
                {(() => {
                  const rawScore = sc.studentScore ?? sc.score;
                  return typeof rawScore === "number" && Number.isFinite(rawScore)
                    ? String(rawScore)
                    : "—";
                })()}{" "}
                / {String(sc.maxScore ?? 100)}
              </Badge>
            </div>
          ))}
        </div>
      ) : null}

      {guardians.length > 0 ? (
        <p className="text-xs text-ink-muted">
          绑定家长：{guardians.map((g) => strVal(g, "displayName", "家长")).join("、")}
        </p>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}


// 10. companion_overview
export function CompanionOverviewCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const childName = strVal(payload, "childName", "孩子");
  const todayTimetable = asArray(payload.todayTimetable);
  const actionableAssignments = asArray(payload.actionableAssignments);
  const weakKnowledgePoints = asArray(payload.weakKnowledgePoints);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "在读班级", value: numVal(payload, "enrolledCount") },
          { label: "近期出勤", value: numVal(payload, "attendanceRate"), unit: "%" },
          { label: "待关注作业", value: actionableAssignments.length },
          { label: "成长周报", value: numVal(payload, "reportCount") },
        ];

  return (
    <Paper
      stock="paper"
      rules="none"
      seed={`genui-comp-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="companion_overview"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <HeartHandshake className="size-4 text-green" />
            <span>{title}</span>
          </h4>
          {summary ? (
            <p className="text-sm leading-relaxed text-ink-soft">
              <Highlight tone="yellow" cover="under" seed={`comp-hi-${cardId}`}>
                {summary}
              </Highlight>
            </p>
          ) : (
            <p className="text-sm text-ink-soft">{childName} 今日学习与温和陪伴概览</p>
          )}
        </div>
        <Stamp text="COMPANION" shape="rect" ink="green" w={98} h={26} tilt={-2} seed={`stamp-comp-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {todayTimetable.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">今日课程：</span>
          {todayTimetable.slice(0, 6).map((slot, si) => (
            <Badge key={`comp-tt-${si}`} variant="secondary">
              {strVal(slot, "subject", "课程")}
              {strVal(slot, "startTime") ? ` ${strVal(slot, "startTime")}` : ""}
            </Badge>
          ))}
        </div>
      ) : null}

      {actionableAssignments.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">待完成作业提醒</p>
          {actionableAssignments.slice(0, 4).map((asg, ai) => {
            const isExtended = asg.isExtended === true;
            const effectiveDueAt = strVal(asg, "effectiveDueAt") || strVal(asg, "dueAt");
            const originalDueAt = strVal(asg, "originalDueAt");
            const extensionReason = strVal(asg, "extensionReason");
            return (
              <div
                key={strVal(asg, "id", `comp-asg-${ai}`)}
                className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-1.5 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex flex-wrap items-center gap-1.5 text-ink">
                    <CheckCircle2 className="size-3.5 text-green" />
                    <span>{strVal(asg, "titleZh", strVal(asg, "title", "作业"))}</span>
                    {isExtended ? <Badge variant="secondary">已延期</Badge> : null}
                  </span>
                  {effectiveDueAt ? (
                    <Badge variant="outline">
                      {isExtended ? `已延期至 ${effectiveDueAt}` : effectiveDueAt}
                    </Badge>
                  ) : null}
                </div>
                {isExtended && (originalDueAt || extensionReason) ? (
                  <p className="text-xs text-ink-muted">
                    {originalDueAt && originalDueAt !== effectiveDueAt ? `原截止 ${originalDueAt}` : ""}
                    {originalDueAt && originalDueAt !== effectiveDueAt && extensionReason ? " · " : ""}
                    {extensionReason ? `老师已放宽时间：${extensionReason}` : ""}
                  </p>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {weakKnowledgePoints.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">温和巩固方向：</span>
          {weakKnowledgePoints.slice(0, 5).map((kp, ki) => (
            <Badge key={`comp-kp-${ki}`} variant="outline">
              {strVal(kp, "nameZh", strVal(kp, "knowledgePoint", "知识点"))}
            </Badge>
          ))}
        </div>
      ) : null}

      <Callout direction="left" tone="green" arrow={false} seed={`callout-comp-${cardId}`}>
        低焦虑温和陪伴建议：先肯定孩子今天的努力，再轻松陪伴完成 1 个小目标。
      </Callout>

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}


// 11. behavior_praise
export function BehaviorPraiseCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const logs = asArray(payload.logs);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "累计积分", value: numVal(payload, "totalPoints") },
          { label: "课堂表扬", value: numVal(payload, "positiveCount") },
          { label: "待改进项", value: numVal(payload, "needsWorkCount") },
        ];

  return (
    <StickyNote
      color="yellow"
      seed={`genui-praise-${cardId}`}
      tilt={false}
      className="w-full max-w-none"
      data-genui-component="behavior_praise"
    >
      <StickyNoteTitle className="flex flex-wrap items-center justify-between gap-2 text-base font-bold">
        <span className="flex items-center gap-1.5">
          <Award className="size-4 text-marker" />
          <span>{title}</span>
        </span>
        <Seal
          variant="starburst"
          text="STAR"
          tone="marker"
          size={34}
          seed={`genui-praise-seal-${cardId}`}
          decorative
        />
      </StickyNoteTitle>
      <StickyNoteContent className="space-y-3 text-sm leading-relaxed">
        {summary ? <p>{summary}</p> : null}

        <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

        {logs.length > 0 ? (
          <ul className="space-y-1.5">
            {logs.slice(0, 8).map((log, idx) => {
              const delta = numVal(log, "delta");
              return (
                <li
                  key={strVal(log, "id", `praise-log-${idx}`)}
                  className="flex flex-wrap items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper/60 px-2.5 py-1.5"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <span className="font-medium text-ink">· {strVal(log, "labelZh", "课堂表扬")}</span>
                    {strVal(log, "comment") ? (
                      <p className="text-xs text-ink-soft">{strVal(log, "comment")}</p>
                    ) : null}
                    <p className="text-xs text-ink-muted">
                      {[strVal(log, "teacherName"), strVal(log, "className")].filter(Boolean).join(" · ")}
                    </p>
                  </div>
                  <Badge variant={delta >= 0 ? "secondary" : "outline"}>
                    {delta >= 0 ? `+${delta}` : String(delta)} 分
                  </Badge>
                </li>
              );
            })}
          </ul>
        ) : null}

        <CardActionsAndFollowUps
          card={card}
          cardId={cardId}
          actions={actions}
          followUps={followUps}
          invokingActionId={invokingActionId}
          onCardAction={onCardAction}
          onFollowUp={onFollowUp}
        />
      </StickyNoteContent>
      {sources.length > 0 ? (
        <StickyNoteFooter className="flex flex-wrap items-center gap-1.5 pt-2 text-xs text-ink-muted">
          <span>来源：{sources.join(" · ")}</span>
        </StickyNoteFooter>
      ) : null}
    </StickyNote>
  );
}

