import { useCallback, useEffect, useState } from "react";
import {
  CheckCircle2,
  Clock,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Users,
  XCircle,
} from "lucide-react";
import type { UserRole } from "@shared/types";
import {
  fetchAdminQuotaExpansionRequests,
  fetchAdminSchoolPlan,
  fetchMyQuotaExpansionRequests,
  reviewAdminQuotaExpansionRequest,
  submitQuotaExpansionRequest,
  upsertAdminSchoolPlan,
  type AIQuotaPolicy,
  type AIUsageReport,
  type MyAIQuotaResponse,
  type QuotaExpansionRequestItem,
  type SchoolPlanCode,
  type SchoolPlanOverviewResponse,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatShortDate } from "./shared";

export interface SchoolPlanAndQuotaPanelProps {
  userRole: UserRole;
  myQuota: MyAIQuotaResponse | null;
  usageReport: AIUsageReport | null;
  quotas: AIQuotaPolicy[];
  guardWrite: (actionLabel: string) => boolean;
  onRefreshParent: () => Promise<void>;
}

const PLAN_PRESETS: Array<{
  code: SchoolPlanCode;
  label: string;
  maxSeats: number;
  dailyTokenLimit: number;
}> = [
  { code: "free", label: "校园免费版", maxSeats: 60, dailyTokenLimit: 150000 },
  { code: "trial", label: "校园试用版", maxSeats: 200, dailyTokenLimit: 500000 },
  { code: "campus_standard", label: "智慧校园标准版", maxSeats: 600, dailyTokenLimit: 1500000 },
  { code: "campus_pro", label: "智慧校园旗舰版", maxSeats: 2000, dailyTokenLimit: 5000000 },
];

function roleLabelZh(role: string): string {
  switch (role) {
    case "student":
      return "学生";
    case "parent":
      return "家长";
    case "teacher":
      return "教师";
    case "admin":
      return "管理员";
    default:
      return "全校";
  }
}

function requestStatusBadge(status: QuotaExpansionRequestItem["status"]) {
  switch (status) {
    case "approved":
      return <Badge variant="secondary">已批准</Badge>;
    case "rejected":
      return <Badge variant="destructive">已驳回</Badge>;
    default:
      return <Badge variant="outline">待审批</Badge>;
  }
}

function formatEstimatedUsd(micros?: number): string {
  if (!micros || micros <= 0) return "$0.00";
  return `$${(micros / 1_000_000).toFixed(4)}`;
}

export function SchoolPlanAndQuotaPanel({
  userRole,
  myQuota,
  usageReport,
  quotas,
  guardWrite,
  onRefreshParent,
}: SchoolPlanAndQuotaPanelProps) {
  const isAdmin = userRole === "admin";

  // Admin state
  const [planOverview, setPlanOverview] = useState<SchoolPlanOverviewResponse | null>(null);
  const [planCode, setPlanCode] = useState<SchoolPlanCode>("trial");
  const [planSeats, setPlanSeats] = useState("200");
  const [planDailyLimit, setPlanDailyLimit] = useState("500000");
  const [savingPlan, setSavingPlan] = useState(false);

  const [requests, setRequests] = useState<QuotaExpansionRequestItem[]>([]);
  const [loadingRequests, setLoadingRequests] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  // Teacher (non-admin) state
  const [myRequests, setMyRequests] = useState<QuotaExpansionRequestItem[]>([]);
  const [teacherReason, setTeacherReason] = useState("");
  const [teacherExtraTokens, setTeacherExtraTokens] = useState("100000");
  const [submittingRequest, setSubmittingRequest] = useState(false);

  const loadData = useCallback(async () => {
    setLoadingRequests(true);
    try {
      if (isAdmin) {
        const [planRes, reqRes] = await Promise.allSettled([
          fetchAdminSchoolPlan(),
          fetchAdminQuotaExpansionRequests("all"),
        ]);
        if (planRes.status === "fulfilled") {
          setPlanOverview(planRes.value);
          const p = planRes.value.plan;
          if (
            p.planCode === "free" ||
            p.planCode === "trial" ||
            p.planCode === "campus_standard" ||
            p.planCode === "campus_pro"
          ) {
            setPlanCode(p.planCode);
          }
          setPlanSeats(String(p.maxSeats));
          setPlanDailyLimit(String(p.defaultDailyTokenLimit));
        }
        if (reqRes.status === "fulfilled") {
          setRequests(reqRes.value.requests ?? []);
        }
      } else {
        const res = await fetchMyQuotaExpansionRequests();
        setMyRequests(res.requests ?? []);
      }
    } catch {
      // 容忍初始化加载失败，保留界面可用
    } finally {
      setLoadingRequests(false);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const handlePlanPresetChange = (nextCode: SchoolPlanCode) => {
    setPlanCode(nextCode);
    const preset = PLAN_PRESETS.find((p) => p.code === nextCode);
    if (preset) {
      setPlanSeats(String(preset.maxSeats));
      setPlanDailyLimit(String(preset.dailyTokenLimit));
    }
  };

  const handleSavePlan = async () => {
    if (!isAdmin || !guardWrite("更新学校套餐与容量配置")) return;
    const seats = Number.parseInt(planSeats, 10);
    const dailyLimit = Number.parseInt(planDailyLimit, 10);
    if (!Number.isInteger(seats) || seats < 1) {
      toast.error("最大席位数必须为正整数");
      return;
    }
    if (!Number.isInteger(dailyLimit) || dailyLimit < 0) {
      toast.error("每日平台 Token 额度必须为非负整数");
      return;
    }
    setSavingPlan(true);
    try {
      const preset = PLAN_PRESETS.find((p) => p.code === planCode);
      await upsertAdminSchoolPlan({
        planCode,
        planName: preset?.label,
        maxSeats: seats,
        defaultDailyTokenLimit: dailyLimit,
        status: planCode === "trial" ? "trialing" : "active",
      });
      toast.success("已更新学校套餐档位与容量配置");
      await loadData();
      await onRefreshParent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存学校套餐失败");
    } finally {
      setSavingPlan(false);
    }
  };

  const handleReviewRequest = async (
    item: QuotaExpansionRequestItem,
    decision: "approved" | "rejected",
  ) => {
    if (!isAdmin || !guardWrite(decision === "approved" ? "批准扩容并提额" : "驳回扩容申请")) {
      return;
    }
    setReviewingId(item.id);
    try {
      const res = await reviewAdminQuotaExpansionRequest(item.id, {
        status: decision,
        applyQuotaUpdate: decision === "approved",
        reviewerNote:
          decision === "approved"
            ? "管理员已批准临时提额并实时生效"
            : "当前教学周期暂维持默认限额，明日 00:00（UTC）自动重置",
      });
      if (decision === "approved") {
        const limitLabel = res.updatedPolicy?.dailyTokenLimit?.toLocaleString() ?? "";
        toast.success(
          limitLabel
            ? `已批准扩容，${roleLabelZh(item.targetRole)}日配额已实时调整为 ${limitLabel} Tokens`
            : "已批准扩容申请并实时生效",
        );
      } else {
        toast.info("已驳回该扩容申请并通知申请人");
      }
      await loadData();
      await onRefreshParent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "处理扩容申请失败");
    } finally {
      setReviewingId(null);
    }
  };

  const handleTeacherSubmitRequest = async () => {
    if (!guardWrite("提交学校 AI 扩容申请")) return;
    const extra = Number.parseInt(teacherExtraTokens, 10);
    setSubmittingRequest(true);
    try {
      const res = await submitQuotaExpansionRequest({
        requestedExtraTokens: Number.isInteger(extra) && extra >= 1000 ? extra : 100000,
        reason: teacherReason.trim() || undefined,
      });
      if (res.deduplicated) {
        toast.info("您今日已提交过扩容申请，管理员正在处理中。");
      } else {
        toast.success("扩容申请已提交并通知学校管理员");
      }
      setTeacherReason("");
      await loadData();
      await onRefreshParent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交扩容申请失败");
    } finally {
      setSubmittingRequest(false);
    }
  };

  // ==================== 非管理员教师视图：我的套餐额度与一键扩容申请 ====================
  if (!isAdmin) {
    const used = myQuota?.todayPlatformTokens ?? 0;
    const limit = myQuota?.dailyTokenLimit ?? 0;
    const pct =
      myQuota && !myQuota.unlimited && limit > 0
        ? Math.min(100, Math.round((used / limit) * 100))
        : 0;
    const hasPendingToday = Boolean(myQuota?.pendingExpansionRequest);

    return (
      <Paper
        stock="paper"
        seed="teacher-quota-expansion-paper"
        className="space-y-4 p-5"
        data-testid="teacher-quota-expansion-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="flex items-center gap-1.5 font-hand text-xl font-bold text-ink">
              <Sparkles className="size-5 text-ink-you" />
              <span>学校套餐与教师 AI 扩容申请</span>
            </h3>
            <p className="text-xs text-ink-muted">
              备课或作业批改高峰期额度紧张时，可一键向学校管理员申请临时提升当日 AI 额度
            </p>
          </div>
          <Badge variant="outline">
            {myQuota?.schoolPlan?.planName || "校园试用版"}
          </Badge>
        </div>

        {myQuota && !myQuota.unlimited && limit > 0 ? (
          <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper-shade/40 p-3 text-xs">
            <div className="flex items-center justify-between tabular-nums">
              <span className="text-ink-muted">今日已用 {used.toLocaleString()} Tokens</span>
              <span className="font-mono text-ink">
                上限 {limit.toLocaleString()} Tokens ({pct}%)
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-paper-shade">
              <div
                className={
                  pct >= 95
                    ? "h-full rounded-full bg-red"
                    : pct >= 75
                      ? "h-full rounded-full bg-marker"
                      : "h-full rounded-full bg-green"
                }
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        ) : null}

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label htmlFor="teacher-extra-tokens">期望新增每日额度（Tokens）</Label>
            <Input
              id="teacher-extra-tokens"
              type="number"
              min={1000}
              step={50000}
              value={teacherExtraTokens}
              onChange={(e) => setTeacherExtraTokens(e.target.value)}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="teacher-expansion-reason">申请说明（选填）</Label>
            <Input
              id="teacher-expansion-reason"
              value={teacherReason}
              onChange={(e) => setTeacherReason(e.target.value)}
              placeholder="例如：期中试卷解析与批量作文评语生成需要临时扩容"
              maxLength={200}
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            disabled={submittingRequest || hasPendingToday}
            data-testid="teacher-submit-expansion-btn"
            onClick={() => void handleTeacherSubmitRequest()}
          >
            <Send className="size-3.5" />
            <span>
              {hasPendingToday
                ? "今日已提交扩容申请 · 待审批"
                : submittingRequest
                  ? "正在提交..."
                  : "一键向管理员申请扩容"}
            </span>
          </Button>
        </div>

        {myRequests.length > 0 ? (
          <div className="space-y-2 pt-2">
            <Separator />
            <h4 className="font-hand text-sm font-bold text-ink">我的近期扩容申请记录</h4>
            <div className="space-y-2">
              {myRequests.slice(0, 5).map((req) => (
                <div
                  key={req.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-xs"
                >
                  <div className="space-y-0.5">
                    <p className="font-medium text-ink">
                      申请增加 +{req.requestedExtraTokens.toLocaleString()} Tokens · {req.reason}
                    </p>
                    <p className="text-ink-muted">
                      提交于 {formatShortDate(req.createdAt)}
                      {req.reviewerNote ? ` · 审批备注：${req.reviewerNote}` : ""}
                    </p>
                  </div>
                  {requestStatusBadge(req.status)}
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </Paper>
    );
  }

  // ==================== 学校管理员视图：学校套餐概览 + 扩容审批队列 ====================
  const activeSeats = planOverview?.activeSeats ?? 0;
  const maxSeats = planOverview?.plan.maxSeats ?? 200;
  const seatsPct = maxSeats > 0 ? Math.min(100, Math.round((activeSeats / maxSeats) * 100)) : 0;

  const todayTokens = planOverview?.todayPlatformTokens ?? 0;
  const dailyBudget = planOverview?.plan.defaultDailyTokenLimit ?? 500000;
  const tokenPct =
    dailyBudget > 0 ? Math.min(100, Math.round((todayTokens / dailyBudget) * 100)) : 0;

  const pendingRequests = requests.filter((r) => r.status === "pending");

  return (
    <div className="space-y-5">
      {/* 1. 学校套餐与容量概览卡片 */}
      <Paper
        stock="paper"
        seed="admin-school-plan-paper"
        className="space-y-4 p-5"
        data-testid="admin-school-plan-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
              <ShieldCheck className="size-5 text-ink-you" />
              <span>学校套餐与容量概览</span>
            </h3>
            <p className="text-xs text-ink-muted">
              当前学校套餐档位、活跃师生席位、当日平台 AI Token 进度与估算成本（本校数据严格隔离）
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="secondary" data-testid="admin-plan-name-badge">
              {planOverview?.plan.planName || "校园试用版"}
            </Badge>
            <Badge variant="outline">
              {planOverview?.plan.status === "trialing" ? "试用中" : "生效中"}
            </Badge>
            {planOverview?.plan.trialEndsAt ? (
              <Badge variant="outline" className="gap-1">
                <Clock className="size-3" />
                <span>试用截止 {formatShortDate(planOverview.plan.trialEndsAt)}</span>
              </Badge>
            ) : null}
          </div>
        </div>

        {/* 席位 & 当日 Token 进度条 + 估算成本 */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-ink-muted">
                <Users className="size-3.5" />
                <span>活跃师生席位</span>
              </span>
              <span className="font-mono font-semibold text-ink tabular-nums">
                {activeSeats} / {maxSeats} ({seatsPct}%)
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-paper-shade">
              <div
                className={seatsPct >= 90 ? "h-full rounded-full bg-red" : "h-full rounded-full bg-green"}
                style={{ width: `${seatsPct}%` }}
              />
            </div>
          </div>

          <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-ink-muted">
                <Sparkles className="size-3.5" />
                <span>今日平台 AI 额度</span>
              </span>
              <span className="font-mono font-semibold text-ink tabular-nums">
                {todayTokens.toLocaleString()} / {dailyBudget > 0 ? dailyBudget.toLocaleString() : "∞"}
              </span>
            </div>
            <div className="h-2 w-full overflow-hidden rounded-full bg-paper-shade">
              <div
                className={
                  tokenPct >= 90
                    ? "h-full rounded-full bg-red"
                    : tokenPct >= 75
                      ? "h-full rounded-full bg-marker"
                      : "h-full rounded-full bg-green"
                }
                style={{ width: `${tokenPct}%` }}
              />
            </div>
          </div>

          <div className="flex flex-col justify-between rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 text-xs">
            <span className="text-ink-muted">周期估算成本 & 待审批扩容</span>
            <div className="flex items-baseline justify-between pt-1">
              <span className="font-mono text-base font-bold text-ink tabular-nums">
                {formatEstimatedUsd(usageReport?.summary?.estimatedCostMicros)}
              </span>
              <Badge variant={pendingRequests.length > 0 ? "destructive" : "secondary"}>
                待审批 {pendingRequests.length} 条
              </Badge>
            </div>
          </div>
        </div>

        <Separator />

        {/* 轻量套餐档位切换 */}
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
          <div className="space-y-1.5">
            <Label htmlFor="admin-plan-code">学校套餐档位</Label>
            <Select
              value={planCode}
              onValueChange={(v) => handlePlanPresetChange(v as SchoolPlanCode)}
            >
              <SelectTrigger id="admin-plan-code">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PLAN_PRESETS.map((p) => (
                  <SelectItem key={p.code} value={p.code}>
                    {p.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="admin-plan-seats">最大席位数</Label>
            <Input
              id="admin-plan-seats"
              type="number"
              min={1}
              value={planSeats}
              onChange={(e) => setPlanSeats(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="admin-plan-daily-limit">每日默认 Token 上限</Label>
            <Input
              id="admin-plan-daily-limit"
              type="number"
              min={0}
              step={50000}
              value={planDailyLimit}
              onChange={(e) => setPlanDailyLimit(e.target.value)}
            />
          </div>
          <div className="flex items-end">
            <Button
              type="button"
              size="sm"
              className="w-full"
              disabled={savingPlan}
              data-testid="admin-save-plan-btn"
              onClick={() => void handleSavePlan()}
            >
              {savingPlan ? "保存中..." : "更新学校套餐"}
            </Button>
          </div>
        </div>
      </Paper>

      {/* 2. 成员扩容申请审批卡片 */}
      <Paper
        stock="ledger"
        rules="ledger"
        seed="admin-quota-requests-paper"
        className="space-y-4 p-5"
        data-testid="admin-quota-requests-card"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="font-hand text-xl font-bold text-ink">成员扩容申请审批队列</h3>
            <p className="text-xs text-ink-muted">
              一键批准后自动更新对应角色的 AI 日配额策略并实时失效缓存，受限成员无需重新登录即可恢复使用
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={loadingRequests}
            onClick={() => void loadData()}
          >
            <RefreshCw className="size-3.5" />
            <span>{loadingRequests ? "刷新中..." : "刷新队列"}</span>
          </Button>
        </div>

        {requests.length === 0 ? (
          <Empty seed="admin-quota-requests-empty">
            <EmptyHeader>
              <EmptyMedia doodle="star" size={56} />
              <EmptyTitle>暂无成员扩容申请</EmptyTitle>
              <EmptyDescription>
                当师生或家长触达当日平台 AI 配额并点击「向学校申请扩容」时，申请会实时出现在此处并推送站内通知。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ScrollCueContainer direction="horizontal">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>申请人与角色</TableHead>
                  <TableHead>目标策略</TableHead>
                  <TableHead>申请新增额度</TableHead>
                  <TableHead>申请说明</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead className="text-right">审批操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {requests.map((item) => {
                  const busy = reviewingId === item.id;
                  return (
                    <TableRow key={item.id} data-testid={`quota-request-row-${item.id}`}>
                      <TableCell>
                        <div className="font-hand font-bold text-ink">{item.requesterName}</div>
                        <div className="text-xs text-ink-muted">
                          {roleLabelZh(item.requesterRole)} · {formatShortDate(item.createdAt)}
                        </div>
                      </TableCell>
                      <TableCell>
                        <Badge variant="outline">{roleLabelZh(item.targetRole)}</Badge>
                      </TableCell>
                      <TableCell className="font-mono text-xs tabular-nums">
                        +{item.requestedExtraTokens.toLocaleString()} Tokens
                      </TableCell>
                      <TableCell className="max-w-xs text-xs text-ink-muted">
                        {item.reason}
                      </TableCell>
                      <TableCell>{requestStatusBadge(item.status)}</TableCell>
                      <TableCell className="text-right">
                        {item.status === "pending" ? (
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy}
                              data-testid={`approve-quota-request-${item.id}`}
                              onClick={() => void handleReviewRequest(item, "approved")}
                            >
                              <CheckCircle2 className="size-3.5" />
                              <span>批准并提额</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              data-testid={`reject-quota-request-${item.id}`}
                              onClick={() => void handleReviewRequest(item, "rejected")}
                            >
                              <XCircle className="size-3.5" />
                              <span>驳回</span>
                            </Button>
                          </div>
                        ) : (
                          <span className="text-xs text-ink-muted">
                            {item.approvedDailyLimit != null
                              ? `已调至 ${item.approvedDailyLimit.toLocaleString()}`
                              : "已处理"}
                          </span>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </ScrollCueContainer>
        )}

        {quotas.length > 0 ? (
          <div className="space-y-1.5 pt-2 text-xs text-ink-muted">
            <Separator />
            <div className="flex flex-wrap items-center gap-2 pt-1">
              <span>当前生效角色配额：</span>
              {quotas.map((q) => (
                <Badge key={q.id} variant="outline" className="font-mono tabular-nums">
                  {roleLabelZh(q.role)}：{q.dailyTokenLimit > 0 ? `${q.dailyTokenLimit.toLocaleString()} Tokens/日` : "不限额"}
                </Badge>
              ))}
            </div>
          </div>
        ) : null}
      </Paper>
    </div>
  );
}
