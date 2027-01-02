import type { AgentResultCardMetric } from "@shared/types";
import { useContext } from "react";
import {
  CalendarClock,
  CalendarDays,
  ClipboardCheck,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { Paper } from "@/components/ui/paper";
import { Progress } from "@/components/ui/progress";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Stamp } from "@/components/ui/stamp";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  asArray,
  asRecord,
  buildCardActionKey,
  numVal,
  parseEmbeddedActions,
  parseSingleEmbeddedAction,
  resolveLeaveStatusDisplay,
  strVal,
} from "../agentCardHelpers";
import {
  CardActionButton,
  CardActionsAndFollowUps,
  CardActionStatesContext,
  CardMetricsGrid,
  CardSourcesFooter,
  type AgentCardRendererProps,
} from "../agentCardPrimitives";

// 1. timetable_conflict_preview
export function TimetableConflictPreviewCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const totalSlots = numVal(payload, "totalSlots");
  const conflictCount = numVal(payload, "conflictCount");
  const conflictsByType = asRecord(payload.conflictsByType);
  const classConflicts = asArray(conflictsByType.class);
  const teacherConflicts = asArray(conflictsByType.teacher);
  const roomConflicts = asArray(conflictsByType.room);
  const days = asArray(payload.days);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "排课节次", value: totalSlots },
          { label: "冲突总数", value: conflictCount },
          { label: "教师冲突", value: teacherConflicts.length },
          { label: "教室冲突", value: roomConflicts.length },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-tt-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="timetable_conflict_preview"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <CalendarDays className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp
          text={conflictCount > 0 ? "CONFLICT" : "TIMETABLE"}
          shape="rect"
          ink={conflictCount > 0 ? "red" : "green"}
          w={92}
          h={26}
          tilt={-2}
          seed={`stamp-tt-${cardId}`}
        />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {conflictCount > 0 ? (
        <Callout direction="left" tone="red" arrow={false} seed={`callout-tt-${cardId}`}>
          检测到 {conflictCount} 处排课冲突（班级 {classConflicts.length} · 教师 {teacherConflicts.length} · 教室{" "}
          {roomConflicts.length}）
        </Callout>
      ) : null}

      {days.length > 0 ? (
        <ScrollCueContainer direction="horizontal">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>星期</TableHead>
                <TableHead>时段</TableHead>
                <TableHead>学科 / 班级</TableHead>
                <TableHead>教师 / 教室</TableHead>
                <TableHead>状态</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {days.flatMap((dayRec) => {
                const dayLabel = strVal(dayRec, "dayOfWeek", "—");
                return asArray(dayRec.slots).map((slot, si) => {
                  const hasConflict = Boolean(slot.hasConflict);
                  return (
                    <TableRow key={strVal(slot, "id", `${dayLabel}-${si}`)}>
                      <TableCell className="font-medium">{dayLabel}</TableCell>
                      <TableCell className="text-xs text-ink-muted">
                        {strVal(slot, "startTime")}–{strVal(slot, "endTime")}
                      </TableCell>
                      <TableCell>
                        {strVal(slot, "subject", "课程")}
                        {strVal(slot, "className") ? ` · ${strVal(slot, "className")}` : ""}
                      </TableCell>
                      <TableCell className="text-xs text-ink-muted">
                        {[strVal(slot, "teacherName"), strVal(slot, "room")].filter(Boolean).join(" / ") || "—"}
                      </TableCell>
                      <TableCell>
                        <Badge variant={hasConflict ? "destructive" : "secondary"}>
                          {hasConflict ? "冲突" : "正常"}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  );
                });
              })}
            </TableBody>
          </Table>
        </ScrollCueContainer>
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


// 3. approval_and_reminder_list
export function ApprovalAndReminderListCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    onCardAction,
    onFollowUp,
  } = props;
  const ctxStates = useContext(CardActionStatesContext);
  const resolvedStates = cardActionStates ?? ctxStates;
  const payload = asRecord(card.uiPayload);
  const leaves = asArray(payload.leaves);
  const announcements = asArray(payload.announcements);

  return (
    <Paper
      stock="index-card"
      seed={`genui-approval-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="approval_and_reminder_list"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <ClipboardCheck className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="APPROVAL" shape="rect" ink="ink-you" w={90} h={26} tilt={-2} seed={`stamp-appr-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={props.metrics} />

      {leaves.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-ink-muted">请假审批清单（{leaves.length}）</p>
          {leaves.map((lv, idx) => {
            const itemActions = parseEmbeddedActions(lv.actions);
            const rawStatus = strVal(lv, "status", "pending");
            let effectiveStatus = rawStatus;
            for (const act of itemActions) {
              const stLock = resolvedStates?.[buildCardActionKey(cardId, act.id)];
              if (stLock?.status === "completed") {
                effectiveStatus = stLock.decision || "completed";
                break;
              }
              if (stLock?.status === "awaiting_confirmation") {
                effectiveStatus = "awaiting_confirmation";
              }
            }
            const statusDisplay = resolveLeaveStatusDisplay(effectiveStatus);
            return (
              <div
                key={strVal(lv, "requestId", `lv-${idx}`)}
                className="flex flex-wrap items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/35 px-3 py-2 text-sm"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-ink">{strVal(lv, "studentName", "学生")}</span>
                    <Badge variant="outline">{strVal(lv, "leaveType", "请假")}</Badge>
                    <Badge variant={statusDisplay.variant} data-leave-status={effectiveStatus}>
                      {statusDisplay.label}
                    </Badge>
                  </div>
                  <p className="text-xs text-ink-muted">
                    {strVal(lv, "startDate")} ~ {strVal(lv, "endDate")} · {strVal(lv, "reason", "无事由说明")}
                  </p>
                </div>
                {itemActions.length > 0 ? (
                  <div className="flex flex-wrap gap-1.5">
                    {itemActions.map((act) => (
                      <CardActionButton
                        key={act.id}
                        card={card}
                        cardId={cardId}
                        action={act}
                        invokingActionId={invokingActionId}
                        cardActionStates={resolvedStates}
                        onCardAction={onCardAction}
                        compact
                      />
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {announcements.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-medium text-ink-muted">公告回执催读（{announcements.length}）</p>
          {announcements.map((ann, idx) => {
            const itemActions = parseEmbeddedActions(ann.actions);
            const ack = numVal(ann, "acknowledgedCount");
            const total = numVal(ann, "totalParents");
            const unread = numVal(ann, "unreadParents");
            const pct = total > 0 ? Math.round((ack / total) * 100) : 100;
            return (
              <div
                key={strVal(ann, "announcementId", `ann-${idx}`)}
                className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">{strVal(ann, "titleZh", "班级公告")}</span>
                  <div className="flex items-center gap-1.5">
                    <Badge variant={unread > 0 ? "destructive" : "secondary"}>
                      已读 {ack}/{total}
                    </Badge>
                    {itemActions.map((act) => (
                      <CardActionButton
                        key={act.id}
                        card={card}
                        cardId={cardId}
                        action={act}
                        invokingActionId={invokingActionId}
                        cardActionStates={resolvedStates}
                        onCardAction={onCardAction}
                        compact
                      />
                    ))}
                  </div>
                </div>
                <Progress value={pct} size="sm" tone={unread > 0 ? "marker" : "green"} aria-label="公告已读率" />
              </div>
            );
          })}
        </div>
      ) : null}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={resolvedStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}


// 12. timetable_overrides
export function TimetableOverridesCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const overrides = asArray(payload.overrides);
  const fromDate = strVal(payload, "fromDate");
  const toDate = strVal(payload, "toDate");

  const handoverStatusBadge = (
    status: string,
  ): { label: string; variant: "default" | "secondary" | "destructive" | "outline" } | null => {
    switch (status.trim().toLowerCase()) {
      case "accepted":
        return { label: "已接单", variant: "default" };
      case "declined":
        return { label: "已拒单", variant: "destructive" };
      case "pending":
        return { label: "待接单", variant: "outline" };
      default:
        return null;
    }
  };

  const hasRowActions = overrides.some((ov) => parseEmbeddedActions(ov.actions).length > 0);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "变动总数", value: numVal(payload, "totalCount", overrides.length) },
          { label: "调/代课", value: numVal(payload, "adjustCount") },
          { label: "停课", value: numVal(payload, "cancelCount") },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-tov-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="timetable_overrides"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <CalendarClock className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? (
            <p className="text-sm text-ink-soft">{summary}</p>
          ) : fromDate || toDate ? (
            <p className="text-sm text-ink-soft">
              周期：{fromDate || "—"} 至 {toDate || "—"}
            </p>
          ) : null}
        </div>
        <Stamp text="OVERRIDE" shape="rect" ink="ink-you" w={90} h={26} tilt={-2} seed={`stamp-tov-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {overrides.length > 0 ? (
        <ScrollCueContainer direction="horizontal">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>日期</TableHead>
                <TableHead>类型 / 交接</TableHead>
                <TableHead>课程 / 时段</TableHead>
                <TableHead>说明 / 交接备注</TableHead>
                {hasRowActions ? <TableHead>操作</TableHead> : null}
              </TableRow>
            </TableHeader>
            <TableBody>
              {overrides.map((ov, idx) => {
                const isCancel = strVal(ov, "overrideType").toLowerCase().includes("cancel");
                const hsBadge = handoverStatusBadge(strVal(ov, "handoverStatus"));
                const handoverNote = strVal(ov, "handoverNote");
                const postClassProgress = strVal(ov, "postClassProgress");
                const lessonPlanId = strVal(ov, "lessonPlanId");
                const rowActions = parseEmbeddedActions(ov.actions);
                const baseNote =
                  strVal(ov, "reason") ||
                  [strVal(ov, "teacherName"), strVal(ov, "room")].filter(Boolean).join(" / ");
                return (
                  <TableRow key={strVal(ov, "id", `ov-${idx}`)}>
                    <TableCell className="font-medium">{strVal(ov, "overrideDate", "—")}</TableCell>
                    <TableCell>
                      <div className="flex flex-wrap items-center gap-1">
                        <Badge variant={isCancel ? "destructive" : "secondary"}>
                          {strVal(ov, "typeLabel", strVal(ov, "overrideType", "调整"))}
                        </Badge>
                        {hsBadge ? <Badge variant={hsBadge.variant}>{hsBadge.label}</Badge> : null}
                        {lessonPlanId ? <Badge variant="outline">已关联教案</Badge> : null}
                      </div>
                    </TableCell>
                    <TableCell className="text-xs text-ink">
                      {strVal(ov, "subject", "课程")}
                      {strVal(ov, "startTime") ? ` (${strVal(ov, "startTime")}–${strVal(ov, "endTime")})` : ""}
                    </TableCell>
                    <TableCell className="text-xs text-ink-muted">
                      <div className="space-y-0.5">
                        <p>{baseNote || "—"}</p>
                        {handoverNote ? <p className="text-ink-soft">交接备注：{handoverNote}</p> : null}
                        {postClassProgress ? <p className="text-ink-soft">课后进度：{postClassProgress}</p> : null}
                      </div>
                    </TableCell>
                    {hasRowActions ? (
                      <TableCell>
                        <div className="flex flex-wrap gap-1.5">
                          {rowActions.map((act) => (
                            <CardActionButton
                              key={act.id}
                              card={card}
                              cardId={cardId}
                              action={act}
                              invokingActionId={invokingActionId}
                              cardActionStates={cardActionStates}
                              onCardAction={onCardAction}
                              compact
                            />
                          ))}
                        </div>
                      </TableCell>
                    ) : null}
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </ScrollCueContainer>
      ) : (
        <p className="text-xs text-ink-muted">当前周期暂无临时调代课或停课记录，按常规课表上课即可。</p>
      )}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}


// 20. recycle_bin_manager
export function RecycleBinManagerCard(props: AgentCardRendererProps) {
  const {
    card,
    cardId,
    title,
    summary,
    sources,
    actions,
    followUps,
    invokingActionId,
    cardActionStates,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const groups = asArray(payload.groups);
  const retentionDays = numVal(payload, "retentionDays", 30);

  return (
    <Paper
      stock="index-card"
      seed={`genui-rb-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="recycle_bin_manager"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <Trash2 className="size-4 text-hi" />
            <span>{title}</span>
          </h4>
          {summary ? (
            <p className="text-sm text-ink-soft">{summary}</p>
          ) : (
            <p className="text-xs text-ink-muted">回收站保留期 {retentionDays} 天，恢复前需人工确认。</p>
          )}
        </div>
        <Stamp text="RECYCLE" shape="rect" ink="red" w={86} h={26} tilt={-2} seed={`stamp-rb-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={props.metrics} />

      {groups.length > 0 ? (
        <div className="space-y-2.5">
          {groups.map((grp, gi) => {
            const grpItems = asArray(grp.items);
            return (
              <div key={strVal(grp, "entityType", `rb-grp-${gi}`)} className="space-y-1.5">
                <div className="flex items-center gap-2 text-xs font-semibold text-ink-muted">
                  <span>{strVal(grp, "label", "教学资产")}</span>
                  <Badge variant="outline">{numVal(grp, "count", grpItems.length)} 项</Badge>
                </div>
                {grpItems.map((it, ii) => {
                  const restoreAct = parseSingleEmbeddedAction(it.restoreAction);
                  const remaining = numVal(it, "remainingDays");
                  return (
                    <div
                      key={strVal(it, "id", `rb-it-${gi}-${ii}`)}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
                    >
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium text-ink">{strVal(it, "titleZh", "已删除资产")}</span>
                          <Badge variant={remaining <= 5 ? "destructive" : "secondary"}>
                            剩余 {remaining} 天
                          </Badge>
                        </div>
                        <p className="text-xs text-ink-muted">
                          {[strVal(it, "className"), strVal(it, "deletedAt") ? `删除于 ${strVal(it, "deletedAt")}` : ""]
                            .filter(Boolean)
                            .join(" · ") || strVal(it, "entityTypeLabel")}
                        </p>
                      </div>
                      {restoreAct ? (
                        <CardActionButton
                          card={card}
                          cardId={cardId}
                          action={restoreAct}
                          invokingActionId={invokingActionId}
                          cardActionStates={cardActionStates}
                          onCardAction={onCardAction}
                          compact
                        />
                      ) : null}
                    </div>
                  );
                })}
              </div>
            );
          })}
        </div>
      ) : (
        <p className="rounded-sm border border-dashed border-line-soft px-3 py-2 text-xs text-ink-muted">
          当前回收站为空，暂无待恢复的教学资产。
        </p>
      )}

      <CardActionsAndFollowUps
        card={card}
        cardId={cardId}
        actions={actions}
        followUps={followUps}
        invokingActionId={invokingActionId}
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}
