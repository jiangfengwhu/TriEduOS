import { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  Check,
  Copy,
  CreditCard,
  ShieldCheck,
  Users,
} from "lucide-react";
import type { Locale, UserRole } from "@shared/types";
import {
  openSchoolBillingCenter,
  type SeatLimitErrorDetails,
} from "@/lib/errors";
import { useI18n } from "@/i18n/context";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollCueContainer, useScrollCue } from "@/components/ui/scroll-cue-container";
import { toast } from "@/components/ui/sonner";
import { cn } from "@/lib/utils";

export interface SeatLimitUpgradeDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  details: SeatLimitErrorDetails | null;
  userRole?: UserRole | string;
  /** 触发该拦截的上下文操作说明（例如「单条开通教职工账号」「班级花名册批量导入」） */
  actionContext?: string;
  /** 管理员点击主按钮时的应用内直达回调；未传入时默认派发 OPEN_SCHOOL_BILLING_EVENT */
  onNavigateToBilling?: () => void;
}

export interface SeatLimitDialogPresentation {
  mode: "expired" | "exceeded";
  isAdmin: boolean;
  badgeText: string;
  title: string;
  description: string;
  existingUsersNotice: string;
  primaryAdminLabel: string;
  copyButtonLabel: string;
  hasNumericMetrics: boolean;
  utilizationPct: number | null;
  formattedTrialEndsAt: string | null;
}

function formatTrialEndDisplay(raw?: string, locale: Locale = "zh-CN"): string | null {
  if (!raw || !raw.trim()) return null;
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    return raw.trim();
  }
  const yyyy = parsed.getFullYear();
  const mm = String(parsed.getMonth() + 1).padStart(2, "0");
  const dd = String(parsed.getDate()).padStart(2, "0");
  if (locale === "en") {
    return `${yyyy}-${mm}-${dd}`;
  }
  return `${yyyy}年${mm}月${dd}日`;
}

export function resolveSeatLimitDialogPresentation(
  details: SeatLimitErrorDetails,
  userRole?: UserRole | string,
  locale: Locale = "zh-CN",
): SeatLimitDialogPresentation {
  const isEn = locale === "en";
  const mode: "expired" | "exceeded" =
    details.code === "PLAN_EXPIRED" ? "expired" : "exceeded";
  const isAdmin = (userRole ?? "").toLowerCase() === "admin";

  const hasNumericMetrics =
    typeof details.activeSeats === "number" &&
    Number.isFinite(details.activeSeats) &&
    typeof details.maxSeats === "number" &&
    Number.isFinite(details.maxSeats) &&
    details.maxSeats > 0;

  let utilizationPct: number | null = null;
  if (typeof details.utilizationPct === "number" && Number.isFinite(details.utilizationPct)) {
    utilizationPct = Math.max(0, Math.min(100, Math.round(details.utilizationPct)));
  } else if (hasNumericMetrics && details.activeSeats !== undefined && details.maxSeats) {
    utilizationPct = Math.max(
      0,
      Math.min(100, Math.round((details.activeSeats * 100) / details.maxSeats)),
    );
  }

  const formattedTrialEndsAt = formatTrialEndDisplay(details.trialEndsAt, locale);

  if (mode === "expired") {
    return {
      mode,
      isAdmin,
      badgeText: isEn ? "Plan Expired" : "套餐已到期",
      title: isEn ? "School Plan Has Expired" : "当前学校套餐已到期，暂无法新增席位",
      description:
        details.upgradeHint ||
        details.message ||
        (isEn
          ? "Your school trial or subscription period has ended. Existing teachers and students are unaffected."
          : "当前学校套餐试用期或付费周期已到期，存量师生可正常教学，如需新增席位请前往套餐与账单中心续费。"),
      existingUsersNotice: isEn
        ? "Existing teachers and students can continue teaching and learning normally without interruption."
        : "存量师生账号与日常教学不受影响，仅暂停开通新教师与导入新学生席位。",
      primaryAdminLabel: isEn ? "Renew in Billing & Plans" : "前往套餐与账单中心续费",
      copyButtonLabel: isEn ? "Copy Renewal Request" : "复制扩容申请说明",
      hasNumericMetrics,
      utilizationPct,
      formattedTrialEndsAt,
    };
  }

  return {
    mode,
    isAdmin,
    badgeText: isEn ? "Seat Limit Reached" : "席位已达上限",
    title: isEn ? "Active School Seat Limit Reached" : "学校活跃席位不足，需扩容后继续",
    description:
      details.upgradeHint ||
      details.message ||
      (isEn
        ? "Your school has reached its active seat limit. Upgrade or add seats in Billing & Plans to continue."
        : "当前学校活跃师生席位已达套餐上限，请前往套餐与账单中心增购席位。"),
    existingUsersNotice: isEn
      ? "Existing teachers and students remain unaffected. Adding seats takes effect immediately."
      : "存量师生可正常使用，完成席位扩容后即可立即继续本次开通或导入。",
    primaryAdminLabel: isEn ? "Upgrade in Billing & Plans" : "前往套餐与账单中心扩容",
    copyButtonLabel: isEn ? "Copy Seat Upgrade Request" : "复制扩容申请说明",
    hasNumericMetrics,
    utilizationPct,
    formattedTrialEndsAt,
  };
}

export function buildSeatUpgradeRequestText(
  details: SeatLimitErrorDetails,
  options?: { actionContext?: string; locale?: Locale },
): string {
  const locale = options?.locale ?? "zh-CN";
  const isEn = locale === "en";
  const isExpired = details.code === "PLAN_EXPIRED";
  const lines: string[] = [];

  lines.push(
    isEn
      ? isExpired
        ? "[TriEduOS School Plan Renewal Request]"
        : "[TriEduOS School Seat Upgrade Request]"
      : isExpired
        ? "【TriEduOS 学校套餐续费申请】"
        : "【TriEduOS 学校席位扩容申请】",
  );

  if (options?.actionContext?.trim()) {
    lines.push(
      isEn
        ? `Blocked Action: ${options.actionContext.trim()}`
        : `受阻操作：${options.actionContext.trim()}`,
    );
  }

  if (details.planName) {
    lines.push(
      isEn ? `Current Plan: ${details.planName}` : `当前套餐：${details.planName}`,
    );
  }

  if (
    typeof details.activeSeats === "number" &&
    Number.isFinite(details.activeSeats) &&
    typeof details.maxSeats === "number" &&
    Number.isFinite(details.maxSeats)
  ) {
    const remainingPart =
      typeof details.remainingSeats === "number" && Number.isFinite(details.remainingSeats)
        ? isEn
          ? ` (Remaining: ${details.remainingSeats})`
          : `（剩余 ${details.remainingSeats} 个）`
        : "";
    lines.push(
      isEn
        ? `Seat Usage: ${details.activeSeats} / ${details.maxSeats}${remainingPart}`
        : `当前活跃席位：${details.activeSeats} / ${details.maxSeats}${remainingPart}`,
    );
  }

  if (typeof details.requestedSeats === "number" && Number.isFinite(details.requestedSeats)) {
    lines.push(
      isEn
        ? `Requested New Seats: ${details.requestedSeats}`
        : `本次请求新增人数：${details.requestedSeats} 人`,
    );
  }

  if (
    !isExpired &&
    typeof details.deficitSeats === "number" &&
    Number.isFinite(details.deficitSeats) &&
    details.deficitSeats > 0
  ) {
    lines.push(
      isEn
        ? `Seat Deficit: ${details.deficitSeats} seats needed`
        : `席位缺口：需至少增购 ${details.deficitSeats} 个席位`,
    );
  }

  if (isExpired && details.trialEndsAt) {
    const formattedDate = formatTrialEndDisplay(details.trialEndsAt, locale);
    if (formattedDate) {
      lines.push(
        isEn ? `Plan Expired At: ${formattedDate}` : `套餐到期时间：${formattedDate}`,
      );
    }
  }

  const hintText = details.upgradeHint || details.message;
  if (hintText) {
    lines.push(isEn ? `Details: ${hintText}` : `说明：${hintText}`);
  }

  lines.push(
    isEn
      ? "Action Needed: Please renew or add seats in Teacher Workbench -> System Settings -> AI Quota & Plan Management -> Plans & Invoices."
      : "处理建议：请学校管理员前往「系统管理 -> AI 配额与套餐管理 -> 套餐与发票」完成续费或增购席位，完成后通知我重新导入。",
  );

  return lines.join("\n");
}

export function SeatLimitUpgradeDialog({
  open,
  onOpenChange,
  details,
  userRole,
  actionContext,
  onNavigateToBilling,
}: SeatLimitUpgradeDialogProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";
  const [copied, setCopied] = useState(false);

  const presentation = useMemo(
    () => (details ? resolveSeatLimitDialogPresentation(details, userRole, locale) : null),
    [details, locale, userRole],
  );

  const requestText = useMemo(
    () =>
      details
        ? buildSeatUpgradeRequestText(details, { actionContext, locale })
        : "",
    [actionContext, details, locale],
  );
  const requestPreScrollCue = useScrollCue<HTMLPreElement>("vertical", {
    fallbackDependency: requestText,
  });

  if (!details || !presentation) {
    return null;
  }

  const handleGoToBilling = () => {
    if (!presentation.isAdmin) return;
    onOpenChange(false);
    if (onNavigateToBilling) {
      onNavigateToBilling();
    } else {
      openSchoolBillingCenter("plans");
    }
  };

  const handleCopyRequest = async () => {
    if (!requestText) return;
    if (typeof navigator === "undefined" || !navigator.clipboard?.writeText) {
      toast.error(
        isEn
          ? "Clipboard is unavailable in this browser. Please select and copy the summary manually."
          : "当前浏览器暂不支持一键复制，请手动选中下方报备说明复制。",
      );
      return;
    }
    try {
      await navigator.clipboard.writeText(requestText);
      setCopied(true);
      toast.success(
        isEn
          ? "Seat upgrade request copied. Send it to your school administrator."
          : "已复制扩容申请说明，可直接发送给学校管理员处理。",
      );
      setTimeout(() => setCopied(false), 2000);
    } catch {
      toast.error(
        isEn
          ? "Failed to copy automatically. Please select and copy the summary manually."
          : "自动复制失败，请手动选中下方报备说明复制。",
      );
    }
  };

  const isExpired = presentation.mode === "expired";
  const showDeficitMetric =
    !isExpired &&
    typeof details.deficitSeats === "number" &&
    Number.isFinite(details.deficitSeats);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        rules="none"
        seed="seat-limit-upgrade-dialog"
        data-testid="seat-limit-upgrade-dialog"
        data-seat-error-code={details.code}
        data-seat-role={presentation.isAdmin ? "admin" : "teacher"}
        className="w-full max-w-2xl sm:max-w-2xl"
      >
        <DialogHeader className="space-y-2 text-start">
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant={isExpired ? "destructive" : "outline"}
              className={
                isExpired
                  ? "gap-1 text-xs"
                  : "gap-1 border-orange-text/45 bg-orange-text/10 text-xs text-orange-text"
              }
              data-testid="seat-limit-status-badge"
            >
              {isExpired ? (
                <CalendarClock className="size-3.5" />
              ) : (
                <AlertTriangle className="size-3.5" />
              )}
              <span>{presentation.badgeText}</span>
            </Badge>
            {details.planName ? (
              <Badge variant="secondary" className="text-xs" data-testid="seat-limit-plan-badge">
                {details.planName}
              </Badge>
            ) : null}
            {isExpired && presentation.formattedTrialEndsAt ? (
              <span className="text-xs text-ink-muted" data-testid="seat-limit-expired-at">
                {isEn
                  ? `Expired: ${presentation.formattedTrialEndsAt}`
                  : `到期时间：${presentation.formattedTrialEndsAt}`}
              </span>
            ) : null}
          </div>

          <DialogTitle className="font-hand text-2xl font-bold leading-snug text-ink">
            {presentation.title}
          </DialogTitle>
          <DialogDescription className="text-sm leading-relaxed text-ink-muted">
            {presentation.description}
          </DialogDescription>
        </DialogHeader>

        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="max-h-[min(58dvh,30rem)] min-h-0"
          viewportClassName="space-y-4 pr-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
        >
          {actionContext ? (
            <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/60 px-3 py-2 text-xs text-ink-soft">
              <Users className="size-3.5 shrink-0 text-ink-muted" />
              <span className="truncate">
                {isEn ? `Blocked action: ${actionContext}` : `当前操作：${actionContext}`}
              </span>
            </div>
          ) : null}

          {presentation.hasNumericMetrics ? (
            <div
              className="space-y-3 rounded-sm border border-line-soft bg-paper-soft/80 p-4"
              data-testid="seat-limit-metrics-section"
            >
              <div className="flex items-center justify-between gap-2 text-xs">
                <span className="font-medium text-ink">
                  {isEn ? "School Active Seat Occupancy" : "学校活跃席位占用情况"}
                </span>
                <span className="font-mono font-semibold tabular-nums text-ink">
                  {details.activeSeats} / {details.maxSeats}
                  {presentation.utilizationPct !== null ? ` (${presentation.utilizationPct}%)` : ""}
                </span>
              </div>

              <div
                className="h-2.5 w-full overflow-hidden rounded-full bg-paper-shade"
                role="progressbar"
                aria-valuenow={presentation.utilizationPct ?? 0}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-label={isEn ? "Active seat usage percentage" : "活跃席位占用率"}
              >
                <div
                  className={
                    isExpired || (presentation.utilizationPct ?? 0) >= 95
                      ? "h-full rounded-full bg-red transition-all"
                      : "h-full rounded-full bg-ink-you transition-all"
                  }
                  style={{ width: `${presentation.utilizationPct ?? 0}%` }}
                />
              </div>

              <div
                className={
                  showDeficitMetric
                    ? "grid grid-cols-2 gap-2.5 sm:grid-cols-4"
                    : "grid grid-cols-2 gap-2.5 sm:grid-cols-3"
                }
              >
                <div className="rounded-sm border border-line-soft bg-paper px-3 py-2.5">
                  <div className="text-xs text-ink-muted">
                    {isEn ? "Active Seats" : "当前已用席位"}
                  </div>
                  <div
                    className="mt-1 font-hand text-xl font-bold tabular-nums text-ink"
                    data-testid="seat-metric-active"
                  >
                    {details.activeSeats}
                  </div>
                </div>

                <div className="rounded-sm border border-line-soft bg-paper px-3 py-2.5">
                  <div className="text-xs text-ink-muted">
                    {isEn ? "Plan Limit" : "套餐席位上限"}
                  </div>
                  <div
                    className="mt-1 font-hand text-xl font-bold tabular-nums text-ink"
                    data-testid="seat-metric-max"
                  >
                    {details.maxSeats}
                  </div>
                </div>

                <div className="rounded-sm border border-line-soft bg-paper px-3 py-2.5">
                  <div className="text-xs text-ink-muted">
                    {isEn ? "Requested Now" : "本次请求人数"}
                  </div>
                  <div
                    className="mt-1 font-hand text-xl font-bold tabular-nums text-ink"
                    data-testid="seat-metric-requested"
                  >
                    {typeof details.requestedSeats === "number" ? details.requestedSeats : "—"}
                  </div>
                </div>

                {showDeficitMetric ? (
                  <div className="rounded-sm border border-red/35 bg-red/5 px-3 py-2.5">
                    <div className="text-xs text-red">
                      {isEn ? "Seat Deficit" : "缺口席位数"}
                    </div>
                    <div
                      className="mt-1 font-hand text-xl font-bold tabular-nums text-red"
                      data-testid="seat-metric-deficit"
                    >
                      +{details.deficitSeats}
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
          ) : (
            <Alert data-testid="seat-limit-fallback-notice">
              <AlertTriangle className="size-4" />
              <AlertTitle className="text-sm font-semibold">
                {isExpired
                  ? isEn
                    ? "Plan Renewal Required"
                    : "套餐续费提示"
                  : isEn
                    ? "Seat Capacity Notice"
                    : "席位配额提示"}
              </AlertTitle>
              <AlertDescription className="text-xs leading-relaxed">
                {details.upgradeHint || details.message}
              </AlertDescription>
            </Alert>
          )}

          <div
            className="flex items-start gap-2.5 rounded-sm border border-line-soft bg-paper px-3.5 py-3 text-xs leading-relaxed text-ink-soft"
            data-testid="seat-limit-existing-users-notice"
          >
            <ShieldCheck className="mt-0.5 size-4 shrink-0 text-check-ink" />
            <span>{presentation.existingUsersNotice}</span>
          </div>

          {!presentation.isAdmin ? (
            <div
              className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/60 p-3.5"
              data-testid="seat-limit-teacher-escalation-box"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-semibold text-ink">
                  {isEn
                    ? "Contact School Administrator"
                    : "联系学校管理员扩容 / 续费"}
                </span>
                <span className="text-xs text-ink-muted">
                  {isEn
                    ? "Billing is managed by school admins"
                    : "套餐计费由学校管理员统一管理"}
                </span>
              </div>
              <pre
                ref={requestPreScrollCue.ref}
                {...requestPreScrollCue.scrollCueProps}
                className={cn(
                  requestPreScrollCue.scrollCueProps.className,
                  "max-h-40 overflow-y-auto whitespace-pre-wrap break-words rounded-sm border border-line-soft bg-paper p-3 font-sans text-xs leading-relaxed text-ink-soft",
                )}
                data-testid="seat-limit-request-summary-text"
              >
                {requestText}
              </pre>
            </div>
          ) : null}
        </ScrollCueContainer>

        <DialogFooter className="flex-wrap gap-2 sm:justify-between">
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="seat-limit-dismiss-btn"
            onClick={() => onOpenChange(false)}
          >
            {isEn ? "Close" : "暂不处理"}
          </Button>

          {presentation.isAdmin ? (
            <Button
              type="button"
              size="sm"
              data-testid="seat-limit-go-billing-btn"
              onClick={handleGoToBilling}
              className="gap-1.5"
            >
              <CreditCard className="size-4" />
              <span>{presentation.primaryAdminLabel}</span>
              <ArrowRight className="size-3.5" />
            </Button>
          ) : (
            <Button
              type="button"
              size="sm"
              data-testid="seat-limit-copy-request-btn"
              onClick={() => void handleCopyRequest()}
              className="gap-1.5"
            >
              {copied ? <Check className="size-4" /> : <Copy className="size-4" />}
              <span>
                {copied
                  ? isEn
                    ? "Request Copied"
                    : "已复制申请说明"
                  : presentation.copyButtonLabel}
              </span>
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
