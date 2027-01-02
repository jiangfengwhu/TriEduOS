import type { AgentResultCardMetric } from "@shared/types";
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  BookOpenCheck,
  CheckCircle2,
  FileText,
  FolderSearch,
  GraduationCap,
  Layers,
  ListChecks,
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
  numVal,
  parseEmbeddedActions,
  parseSingleEmbeddedAction,
  strVal,
} from "../agentCardHelpers";
import {
  CardActionButton,
  CardActionsAndFollowUps,
  CardMetricsGrid,
  CardSourcesFooter,
  type AgentCardRendererProps,
} from "../agentCardPrimitives";

// 4. gradebook_distribution_chart
export function GradebookDistributionChartCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const bands = asArray(payload.bands);
  const atRiskStudents = asArray(payload.atRiskStudents);
  const weakPoints = asArray<unknown>(payload.weakPoints);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "班级均分", value: numVal(payload, "averagePercent"), unit: "%" },
          { label: "中位数", value: numVal(payload, "medianPercent"), unit: "%" },
          { label: "及格率", value: numVal(payload, "passRatePercent"), unit: "%" },
          { label: "参评人数", value: numVal(payload, "evaluatedCount") },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-gb-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="gradebook_distribution_chart"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <BarChart3 className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="GRADEBOOK" shape="rect" ink="ink-you" w={96} h={26} tilt={-2} seed={`stamp-gb-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {bands.length > 0 ? (
        <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 p-3">
          <p className="text-xs font-medium text-ink-muted">分数段分布</p>
          {bands.map((band, bi) => {
            const pct = numVal(band, "percent");
            const tone = strVal(band, "tone");
            return (
              <div key={strVal(band, "key", `band-${bi}`)} className="space-y-1">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-ink">{strVal(band, "label", strVal(band, "key"))}</span>
                  <span className="text-ink-muted">
                    {numVal(band, "count")} 人（{pct}%）
                  </span>
                </div>
                <Progress
                  value={pct}
                  size="sm"
                  tone={tone === "danger" ? "hi" : tone === "success" ? "green" : "marker"}
                  aria-label={strVal(band, "label")}
                />
              </div>
            );
          })}
        </div>
      ) : null}

      {atRiskStudents.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-ink-muted">预警关注学生（{atRiskStudents.length}）</p>
          {atRiskStudents.map((stu, idx) => {
            const drillAction = parseSingleEmbeddedAction(stu.action);
            return (
              <div
                key={strVal(stu, "studentId", `risk-${idx}`)}
                className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/35 px-3 py-1.5 text-sm"
              >
                <div className="flex items-center gap-2">
                  <AlertTriangle className="size-3.5 text-red" />
                  <span className="font-medium text-ink">{strVal(stu, "displayName")}</span>
                  <Badge variant="destructive">{numVal(stu, "average")} 分</Badge>
                </div>
                {drillAction ? (
                  <CardActionButton
                    card={card}
                    cardId={cardId}
                    action={drillAction}
                    invokingActionId={invokingActionId}
                    onCardAction={onCardAction}
                    compact
                  />
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {weakPoints.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">薄弱知识点：</span>
          {weakPoints.map((wp, wi) => {
            const label =
              typeof wp === "string"
                ? wp
                : strVal(asRecord(wp), "nameZh") || strVal(asRecord(wp), "knowledgePoint") || strVal(asRecord(wp), "label");
            if (!label) return null;
            return (
              <Badge key={`wp-${wi}`} variant="outline">
                {label}
              </Badge>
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
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}


// 6. assignment_grading_list
export function AssignmentGradingListCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const assignment = asRecord(payload.assignment);
  const counts = asRecord(payload.counts);
  const submissions = asArray(payload.submissions);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "已批改", value: numVal(counts, "graded") },
          { label: "待批改", value: numVal(counts, "submitted") },
          { label: "已打回", value: numVal(counts, "returned") },
          { label: "未提交", value: numVal(counts, "pending") },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-asg-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="assignment_grading_list"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <GraduationCap className="size-4 text-ink-you" />
            <span>{strVal(assignment, "titleZh", title)}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="GRADING" shape="rect" ink="ink-you" w={86} h={26} tilt={-2} seed={`stamp-asg-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {submissions.length > 0 ? (
        <ScrollCueContainer direction="horizontal">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>学生</TableHead>
                <TableHead>状态</TableHead>
                <TableHead>得分 / AI 建议</TableHead>
                <TableHead>快捷操作</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {submissions.map((sub, idx) => {
                const subActions = parseEmbeddedActions(sub.actions);
                const status = strVal(sub, "status", "pending");
                const isExtended = sub.isExtended === true;
                const effectiveDueAt = strVal(sub, "effectiveDueAt");
                const originalDueAt = strVal(sub, "originalDueAt");
                const waiveLatePenalty = sub.waiveLatePenalty === true;
                const extensionReason = strVal(sub, "extensionReason");
                return (
                  <TableRow key={strVal(sub, "submissionId", `sub-${idx}`)}>
                    <TableCell className="font-medium">
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span>{strVal(sub, "studentName", "学生")}</span>
                          {isExtended ? <Badge variant="secondary">已延期</Badge> : null}
                          {isExtended && waiveLatePenalty ? <Badge variant="outline">免逾期扣分</Badge> : null}
                        </div>
                        {isExtended && effectiveDueAt ? (
                          <p className="text-xs font-normal text-ink-muted">
                            生效截止 {effectiveDueAt}
                            {originalDueAt && originalDueAt !== effectiveDueAt ? `（原截止 ${originalDueAt}）` : ""}
                            {extensionReason ? ` · ${extensionReason}` : ""}
                          </p>
                        ) : null}
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={status === "graded" ? "default" : status === "pending" ? "destructive" : "secondary"}>
                        {status}
                      </Badge>
                    </TableCell>
                    <TableCell className="text-xs text-ink-muted">
                      {sub.score !== undefined && sub.score !== null ? `${String(sub.score)} 分` : "待评分"}
                      {sub.aiSuggestedScore !== undefined ? ` · AI 建议 ${String(sub.aiSuggestedScore)} 分` : ""}
                    </TableCell>
                    <TableCell>
                      <div className="flex flex-wrap gap-1.5">
                        {subActions.map((act) => (
                          <CardActionButton
                            key={act.id}
                            card={card}
                            cardId={cardId}
                            action={act}
                            invokingActionId={invokingActionId}
                            onCardAction={onCardAction}
                            compact
                          />
                        ))}
                      </div>
                    </TableCell>
                  </TableRow>
                );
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


// 8. question_analytics
export function QuestionAnalyticsCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const questions = asArray(payload.questions);
  const knowledgePoints = asArray<string>(payload.knowledgePoints);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "提交份数", value: numVal(payload, "totalSubmissions") },
          { label: "题目总数", value: numVal(payload, "totalQuestions", questions.length) },
          { label: "低得分题", value: numVal(payload, "lowScoreCount") },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-qa-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="question_analytics"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <BarChart3 className="size-4 text-ink-you" />
            <span>{strVal(payload, "titleZh", title)}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="ANALYTICS" shape="rect" ink="ink-you" w={96} h={26} tilt={-2} seed={`stamp-qa-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {knowledgePoints.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-ink-muted">涉及知识点：</span>
          {knowledgePoints.map((kp, i) => (
            <Badge key={`qa-kp-${i}`} variant="outline">
              {kp}
            </Badge>
          ))}
        </div>
      ) : null}

      {questions.length > 0 ? (
        <div className="space-y-2">
          {questions.slice(0, 8).map((q, idx) => {
            const rate = numVal(q, "scoreRate");
            const distractor = strVal(q, "mostConfusingDistractor");
            return (
              <div
                key={strVal(q, "questionId", `qa-q-${idx}`)}
                className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">
                    第 {numVal(q, "index", idx + 1)} 题 · {strVal(q, "prompt")}
                  </span>
                  <Badge variant={rate < 60 ? "destructive" : "secondary"}>得分率 {rate}%</Badge>
                </div>
                <Progress value={rate} size="sm" tone={rate < 60 ? "hi" : "green"} aria-label="题目得分率" />
                {distractor ? (
                  <p className="text-xs text-ink-muted">高频干扰项：{distractor}</p>
                ) : null}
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
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}


// 9. question_bank
export function QuestionBankCard(props: AgentCardRendererProps) {
  const { card, cardId, title, summary, sources, actions, followUps, invokingActionId, onCardAction, onFollowUp } =
    props;
  const payload = asRecord(card.uiPayload);
  const questions = asArray(payload.questions);

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "匹配总数", value: numVal(payload, "totalCount", questions.length) },
          { label: "当前展示", value: numVal(payload, "displayCount", questions.length) },
          { label: "涉及学科", value: numVal(payload, "subjectCount") },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-qb-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="question_bank"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <BookOpenCheck className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="BANK" shape="rect" ink="ink-you" w={76} h={26} tilt={-2} seed={`stamp-qb-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {questions.length > 0 ? (
        <div className="space-y-2">
          {questions.slice(0, 8).map((q, idx) => {
            const kps = asArray<string>(q.knowledgePoints);
            return (
              <div
                key={strVal(q, "id", `qb-${idx}`)}
                className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium text-ink">{strVal(q, "prompt")}</span>
                  <div className="flex items-center gap-1.5">
                    {strVal(q, "difficulty") ? <Badge variant="secondary">{strVal(q, "difficulty")}</Badge> : null}
                    <Badge variant="outline">复用 {numVal(q, "usageCount")} 次</Badge>
                  </div>
                </div>
                {kps.length > 0 ? (
                  <div className="flex flex-wrap gap-1">
                    {kps.map((kp, ki) => (
                      <Badge key={`qb-kp-${idx}-${ki}`} variant="outline" className="text-xs font-normal">
                        {kp}
                      </Badge>
                    ))}
                  </div>
                ) : null}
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
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}


// 14. lesson_plan_card
export function LessonPlanCard(props: AgentCardRendererProps) {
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
  const stageLabel = strVal(payload, "stageLabel", "初中");
  const gradeLevel = numVal(payload, "gradeLevel");
  const subject = strVal(payload, "subject", "学科");
  const topic = strVal(payload, "topic", title);
  const durationMinutes = numVal(payload, "durationMinutes", 45);
  const objectives = asArray<string>(payload.objectives).filter((s) => typeof s === "string" && s.trim());
  const keyPoints = asArray<string>(payload.keyPoints).filter((s) => typeof s === "string" && s.trim());
  const difficultPoints = asArray<string>(payload.difficultPoints).filter((s) => typeof s === "string" && s.trim());
  const teachingFlow = asArray(payload.teachingFlow);
  const exercises = asArray(payload.differentiatedExercises);
  const notes = strVal(payload, "notes");

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "学段/年级", value: gradeLevel > 0 ? `${stageLabel} · ${gradeLevel}年级` : stageLabel },
          { label: "学科", value: subject },
          { label: "课时时长", value: durationMinutes, unit: "分钟" },
          { label: "教学环节", value: teachingFlow.length },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-lp-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="lesson_plan_card"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <FileText className="size-4 text-green" />
            <span>{title || `教案：《${topic}》`}</span>
          </h4>
          {summary ? (
            <p className="text-sm text-ink-soft">{summary}</p>
          ) : (
            <p className="text-xs text-ink-muted">
              {stageLabel} · {gradeLevel > 0 ? `${gradeLevel} 年级 · ` : ""}
              {subject} · {durationMinutes} 分钟
            </p>
          )}
        </div>
        <Stamp text="LESSON" shape="rect" ink="green" w={82} h={26} tilt={-2} seed={`stamp-lp-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {objectives.length > 0 ? (
        <div className="rounded-sm border border-line-soft bg-paper-shade/30 p-3 text-sm">
          <p className="mb-1.5 text-xs font-semibold text-ink-muted">教学目标（{objectives.length}）</p>
          <ul className="space-y-1 text-xs leading-relaxed text-ink">
            {objectives.map((obj, idx) => (
              <li key={`${cardId}-obj-${idx}`} className="flex items-start gap-1.5">
                <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-green" />
                <span>{obj}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {keyPoints.length > 0 || difficultPoints.length > 0 ? (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {keyPoints.length > 0 ? (
            <div className="rounded-sm border border-line-soft bg-paper-shade/25 p-2.5 text-xs">
              <p className="mb-1 font-semibold text-ink-you">教学重点</p>
              <div className="flex flex-wrap gap-1">
                {keyPoints.map((kp, i) => (
                  <Badge key={`${cardId}-kp-${i}`} variant="secondary">
                    {kp}
                  </Badge>
                ))}
              </div>
            </div>
          ) : null}
          {difficultPoints.length > 0 ? (
            <div className="rounded-sm border border-line-soft bg-paper-shade/25 p-2.5 text-xs">
              <p className="mb-1 font-semibold text-hi">教学难点</p>
              <div className="flex flex-wrap gap-1">
                {difficultPoints.map((dp, i) => (
                  <Badge key={`${cardId}-dp-${i}`} variant="destructive">
                    {dp}
                  </Badge>
                ))}
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {teachingFlow.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-ink-muted">教学环节时间轴</p>
          <div className="space-y-1.5 border-l-2 border-line-soft pl-3">
            {teachingFlow.map((step, idx) => {
              const mins = numVal(step, "durationMinutes");
              return (
                <div
                  key={`${cardId}-flow-${idx}`}
                  className="rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="font-semibold text-ink">
                      {idx + 1}. {strVal(step, "title", `环节 ${idx + 1}`)}
                    </span>
                    {mins > 0 ? <Badge variant="outline">{mins} 分钟</Badge> : null}
                  </div>
                  {strVal(step, "activity") ? (
                    <p className="mt-0.5 text-ink-soft">{strVal(step, "activity")}</p>
                  ) : null}
                </div>
              );
            })}
          </div>
        </div>
      ) : null}

      {exercises.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-ink-muted">分层练习设计（{exercises.length}）</p>
          <div className="space-y-1.5">
            {exercises.map((ex, idx) => (
              <div
                key={`${cardId}-ex-${idx}`}
                className="flex items-start gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-2.5 py-1.5 text-xs"
              >
                <Badge variant="outline" className="shrink-0">
                  {strVal(ex, "level", "分层")}
                </Badge>
                <span className="text-ink">{strVal(ex, "prompt")}</span>
              </div>
            ))}
          </div>
        </div>
      ) : null}

      {notes ? (
        <Callout direction="left" tone="marker" arrow={false} seed={`callout-lp-${cardId}`}>
          <span className="font-medium">板书与反思备注：</span>
          {notes}
        </Callout>
      ) : null}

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


// 15. textbook_courseware_search
export function TextbookCoursewareSearchCard(props: AgentCardRendererProps) {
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
  const mode = strVal(payload, "mode", "textbook");
  const bindings = asArray(payload.bindings);
  const documents = asArray(payload.documents);
  const chapterContext = asRecord(payload.chapterContext);
  const chapters = asArray(chapterContext.chapters);
  const aiExcerpt = strVal(payload, "aiExcerpt");

  return (
    <Paper
      stock="index-card"
      seed={`genui-tb-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="textbook_courseware_search"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            {mode === "courseware" ? (
              <FolderSearch className="size-4 text-ink-you" />
            ) : (
              <BookOpen className="size-4 text-ink-you" />
            )}
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp
          text={mode === "courseware" ? "COURSEWARE" : "TEXTBOOK"}
          shape="rect"
          ink="ink-you"
          w={96}
          h={26}
          tilt={-2}
          seed={`stamp-tb-${cardId}`}
        />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={props.metrics} />

      {bindings.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-ink-muted">教材版本绑定（{bindings.length}）</p>
          {bindings.map((b, idx) => {
            const locateAct = parseSingleEmbeddedAction(b.locateAction);
            const prepAct = parseSingleEmbeddedAction(b.prepAction);
            return (
              <div
                key={strVal(b, "id", `tb-${idx}`)}
                className="flex flex-wrap items-start justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="font-medium text-ink">{strVal(b, "titleZh", "教材")}</span>
                    {strVal(b, "subjectZh") ? <Badge variant="secondary">{strVal(b, "subjectZh")}</Badge> : null}
                    {strVal(b, "semester") ? <Badge variant="outline">{strVal(b, "semester")}</Badge> : null}
                  </div>
                  <p className="text-xs text-ink-muted">
                    {[strVal(b, "className"), strVal(b, "editionName")].filter(Boolean).join(" · ")}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {locateAct ? (
                    <CardActionButton
                      card={card}
                      cardId={cardId}
                      action={locateAct}
                      invokingActionId={invokingActionId}
                      cardActionStates={cardActionStates}
                      onCardAction={onCardAction}
                      compact
                    />
                  ) : null}
                  {prepAct ? (
                    <CardActionButton
                      card={card}
                      cardId={cardId}
                      action={prepAct}
                      invokingActionId={invokingActionId}
                      cardActionStates={cardActionStates}
                      onCardAction={onCardAction}
                      compact
                    />
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {strVal(chapterContext, "curriculumStandard") || chapters.length > 0 ? (
        <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/25 p-3 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-semibold text-ink">
              课标与章节要点：{strVal(chapterContext, "titleZh", "当前教材")}
            </span>
            {strVal(chapterContext, "editionName") ? (
              <Badge variant="outline">{strVal(chapterContext, "editionName")}</Badge>
            ) : null}
          </div>
          {strVal(chapterContext, "curriculumStandard") ? (
            <p className="leading-relaxed text-ink-soft">{strVal(chapterContext, "curriculumStandard")}</p>
          ) : null}
          {chapters.length > 0 ? (
            <div className="space-y-1 pt-1">
              {chapters.map((ch, i) => (
                <div key={strVal(ch, "id", `ch-${i}`)} className="rounded-sm bg-paper px-2.5 py-1.5">
                  <span className="font-medium text-ink">{strVal(ch, "titleZh")}</span>
                  {strVal(ch, "keyPoints") ? (
                    <span className="ml-2 text-ink-muted">{strVal(ch, "keyPoints")}</span>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {documents.length > 0 ? (
        <div className="space-y-2">
          <p className="text-xs font-semibold text-ink-muted">命中课件与教材文档（{documents.length}）</p>
          {documents.map((doc, idx) => {
            const locateAct = parseSingleEmbeddedAction(doc.locateAction);
            const prepAct = parseSingleEmbeddedAction(doc.prepAction);
            return (
              <div
                key={strVal(doc, "id", `doc-${idx}`)}
                className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-ink">{strVal(doc, "filename", "未命名文档")}</span>
                      <Badge variant="outline">{strVal(doc, "sourceType", "courseware")}</Badge>
                      <Badge variant="secondary">{numVal(doc, "wordCount")} 字</Badge>
                    </div>
                    {strVal(doc, "summaryText") ? (
                      <p className="mt-1 text-xs leading-relaxed text-ink-soft">{strVal(doc, "summaryText")}</p>
                    ) : null}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {locateAct ? (
                      <CardActionButton
                        card={card}
                        cardId={cardId}
                        action={locateAct}
                        invokingActionId={invokingActionId}
                        cardActionStates={cardActionStates}
                        onCardAction={onCardAction}
                        compact
                      />
                    ) : null}
                    {prepAct ? (
                      <CardActionButton
                        card={card}
                        cardId={cardId}
                        action={prepAct}
                        invokingActionId={invokingActionId}
                        cardActionStates={cardActionStates}
                        onCardAction={onCardAction}
                        compact
                      />
                    ) : null}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : null}

      {aiExcerpt ? (
        <Callout direction="left" tone="green" arrow={false} seed={`callout-cw-${cardId}`}>
          <span className="font-medium">AI 上下文摘要：</span>
          {aiExcerpt}
        </Callout>
      ) : null}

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


// 16. class_assignment_list
export function ClassAssignmentListCard(props: AgentCardRendererProps) {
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
    role,
    onCardAction,
    onFollowUp,
  } = props;
  const payload = asRecord(card.uiPayload);
  const assignments = asArray(payload.assignments);
  const effectiveRole = (strVal(payload, "userRole") || role || "").toLowerCase();
  const isStudent = effectiveRole === "student";

  const statusBadge = (status: string): { label: string; variant: "default" | "secondary" | "destructive" | "outline" } => {
    switch (status.toLowerCase()) {
      case "published":
        return { label: "已发布", variant: "default" };
      case "draft":
        return { label: "草稿", variant: "outline" };
      case "closed":
        return { label: "已截止", variant: "secondary" };
      case "submitted":
        return { label: "已提交", variant: "secondary" };
      case "graded":
        return { label: "已批改", variant: "default" };
      case "returned":
        return { label: "待订正", variant: "destructive" };
      case "pending":
        return { label: "待完成", variant: "destructive" };
      default:
        return { label: status || "进行中", variant: "secondary" };
    }
  };

  return (
    <Paper
      stock="index-card"
      seed={`genui-asglist-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="class_assignment_list"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <ListChecks className="size-4 text-ink-you" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="HOMEWORK" shape="rect" ink="ink-you" w={92} h={26} tilt={-2} seed={`stamp-asgl-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={props.metrics} />

      {assignments.length > 0 ? (
        <div className="space-y-2">
          {assignments.map((asg, idx) => {
            const itemActions = parseEmbeddedActions(asg.actions);
            const rawStatus = isStudent
              ? strVal(asg, "submissionStatus", strVal(asg, "status", "pending"))
              : strVal(asg, "status", "published");
            const badge = statusBadge(rawStatus);
            const submitted = numVal(asg, "submittedCount");
            const graded = numVal(asg, "gradedCount");
            const totalStu = numVal(asg, "totalStudents");
            const submitPct = totalStu > 0 ? Math.round((submitted / totalStu) * 100) : 0;
            const maxScore = numVal(asg, "maxScore", 100);
            const hasScore = asg.score !== null && asg.score !== undefined && asg.score !== "";
            const isExtended = asg.isExtended === true;
            const effectiveDueAt = strVal(asg, "effectiveDueAt") || strVal(asg, "dueAt", "未设截止时间");
            const originalDueAt = strVal(asg, "originalDueAt");
            const waiveLatePenalty = asg.waiveLatePenalty === true;
            const extensionReason = strVal(asg, "extensionReason");

            return (
              <div
                key={strVal(asg, "id", `asg-${idx}`)}
                className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2.5 text-sm"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium text-ink">{strVal(asg, "titleZh", "未命名作业")}</span>
                      <Badge variant={badge.variant}>{badge.label}</Badge>
                      <Badge variant="outline">
                        {strVal(asg, "assignmentType") === "quiz" ? "随堂测验" : "课后作业"}
                      </Badge>
                      {isExtended ? <Badge variant="secondary">已延期</Badge> : null}
                      {isExtended && waiveLatePenalty ? <Badge variant="outline">免逾期扣分</Badge> : null}
                    </div>
                    <p className="text-xs text-ink-muted">
                      {isExtended ? `已延期至 ${effectiveDueAt}` : `截止 ${effectiveDueAt}`}
                      {isExtended && originalDueAt && originalDueAt !== effectiveDueAt
                        ? `（原截止 ${originalDueAt}）`
                        : ""}
                      {" · 满分 "}
                      {maxScore}
                      {isStudent && hasScore ? ` · 得分 ${String(asg.score)}/${maxScore}` : ""}
                    </p>
                    {isExtended && extensionReason ? (
                      <p className="text-xs text-ink-muted">延期说明：{extensionReason}</p>
                    ) : null}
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
                          cardActionStates={cardActionStates}
                          onCardAction={onCardAction}
                          compact
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
                {!isStudent && totalStu > 0 ? (
                  <div className="space-y-1">
                    <div className="flex items-center justify-between text-xs text-ink-muted">
                      <span>
                        已提交 {submitted}/{totalStu}（已批改 {graded}）
                      </span>
                      <span>{submitPct}%</span>
                    </div>
                    <Progress
                      value={submitPct}
                      size="sm"
                      tone={submitPct >= 80 ? "green" : submitPct >= 50 ? "marker" : "hi"}
                      aria-label={`${strVal(asg, "titleZh")} 提交进度`}
                    />
                  </div>
                ) : null}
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
        cardActionStates={cardActionStates}
        onCardAction={onCardAction}
        onFollowUp={onFollowUp}
      />
      <CardSourcesFooter cardId={cardId} sources={sources} />
    </Paper>
  );
}


// 17. class_mistakes_cluster
export function ClassMistakesClusterCard(props: AgentCardRendererProps) {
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
  const groups = asArray(payload.knowledgeGroups);
  const frequentMistakes = asArray(payload.frequentMistakes);
  const totalStudents = numVal(payload, "totalStudents");

  const computedMetrics: AgentResultCardMetric[] =
    props.metrics.length > 0
      ? props.metrics
      : [
          { label: "未掌握错题", value: numVal(payload, "totalUnmasteredMistakes") },
          {
            label: "涉及学生",
            value:
              totalStudents > 0
                ? `${numVal(payload, "affectedStudents")}/${totalStudents}`
                : numVal(payload, "affectedStudents"),
          },
          { label: "涉及比例", value: `${Math.round(numVal(payload, "affectedRatio") * 100)}%` },
          { label: "薄弱知识点", value: groups.length },
        ];

  return (
    <Paper
      stock="index-card"
      seed={`genui-cmc-${cardId}`}
      className="space-y-3 p-4"
      data-genui-component="class_mistakes_cluster"
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <h4 className="flex items-center gap-2 font-hand text-base font-bold text-ink">
            <Layers className="size-4 text-green" />
            <span>{title}</span>
          </h4>
          {summary ? <p className="text-sm text-ink-soft">{summary}</p> : null}
        </div>
        <Stamp text="TEACHING" shape="rect" ink="green" w={90} h={26} tilt={-2} seed={`stamp-cmc-${cardId}`} />
      </div>

      <CardMetricsGrid cardId={cardId} metrics={computedMetrics} />

      {groups.length > 0 ? (
        <div className="divide-y divide-line-soft border-y border-line-soft">
          {groups.map((g, idx) => {
            const kp = strVal(g, "knowledgePoint", "薄弱知识点");
            const subj = strVal(g, "subject");
            const stuCount = numVal(g, "studentCount");
            const groupTotalStu = numVal(g, "totalStudents", totalStudents);
            const ratioPct = Math.round(numVal(g, "studentRatio") * 100);
            const hasPKnow = typeof g.avgPKnow === "number" && Number.isFinite(g.avgPKnow);
            const masteryPct = hasPKnow ? Math.round((g.avgPKnow as number) * 100) : Math.max(0, 100 - ratioPct);
            const reasons = asArray<string>(g.topErrorReasons).filter((r) => typeof r === "string" && r.trim());

            return (
              <div key={`${cardId}-grp-${idx}`} className="space-y-2 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {subj ? <Badge variant="secondary">{subj}</Badge> : null}
                    <span className="text-sm font-semibold text-ink">{kp}</span>
                    <Badge variant="outline">{numVal(g, "mistakeCount")} 题</Badge>
                  </div>
                  <span className="text-xs text-ink-muted">
                    涉及 {groupTotalStu > 0 ? `${stuCount}/${groupTotalStu}` : stuCount} 名学生 · {ratioPct}%
                  </span>
                </div>

                <div className="flex items-center gap-3">
                  <div className="flex-1">
                    <Progress
                      value={masteryPct}
                      size="sm"
                      tone={masteryPct < 55 ? "hi" : masteryPct < 75 ? "marker" : "green"}
                      aria-label={`${kp} 掌握度`}
                    />
                  </div>
                  <span className="w-20 text-right text-xs font-semibold text-hi">掌握度 {masteryPct}%</span>
                </div>

                {reasons.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-xs text-ink-muted">高频错因：</span>
                    {reasons.map((r, ri) => (
                      <Badge key={`${cardId}-rsn-${idx}-${ri}`} variant="destructive" className="font-normal">
                        {r}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      ) : null}

      {frequentMistakes.length > 0 ? (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold text-ink-muted">典型高频错题（{frequentMistakes.length}）</p>
          {frequentMistakes.slice(0, 3).map((fm, idx) => (
            <div
              key={strVal(fm, "id", `fm-${idx}`)}
              className="rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-xs"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-ink">{strVal(fm, "knowledgePoint")}</span>
                <Badge variant="destructive">{numVal(fm, "mistakeCount")} 人次出错</Badge>
              </div>
              <p className="mt-1 text-ink-soft">{strVal(fm, "questionText")}</p>
            </div>
          ))}
        </div>
      ) : null}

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

