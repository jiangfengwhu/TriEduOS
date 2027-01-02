import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CreditCard,
  Lock,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShoppingBag,
  Sparkles,
  XCircle,
} from "lucide-react";
import type { WorkspaceRole } from "@shared/types";
import {
  confirmSandboxFamilyAIPack,
  fetchFamilyAIPackCatalog,
  fetchMyFamilyAIPacks,
  purchaseFamilyAIPack,
  refundFamilyAIPack,
  type FamilyAIPackOffer,
  type FamilyAIPackRecord,
  type PaymentGatewayMeta,
} from "@/api";
import { cancelFamilyAIPack } from "./family-ai-pack-api";
import { useIsSandbox } from "@/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { toast } from "@/components/ui/sonner";
import { useLazyOverlayMount, useRetainedOverlayData } from "@/hooks/use-lazy-overlay-mount";

const LazyInAppWebPreviewDialog = lazy(() =>
  import("@/features/shared/InAppWebPreviewDialog").then((m) => ({
    default: m.InAppWebPreviewDialog,
  })),
);

export {
  OPEN_FAMILY_AI_PACK_EVENT,
  requestOpenFamilyAIPackDialog,
  type OpenFamilyAIPackEventDetail,
} from "./family-ai-pack-events";

export interface FamilyAIPackPanelProps {
  active: boolean;
  role: WorkspaceRole;
  studentId?: string | null;
  isSandbox?: boolean;
  onPurchased?: (pack: FamilyAIPackRecord) => void;
}

export interface FamilyAIPackDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: WorkspaceRole;
  studentId?: string | null;
  isSandbox?: boolean;
  onPurchased?: (pack: FamilyAIPackRecord) => void;
}

export const FAMILY_PACK_REFUND_WINDOW_DAYS = 7;
const FAMILY_PACK_REFUND_WINDOW_MS = FAMILY_PACK_REFUND_WINDOW_DAYS * 24 * 60 * 60 * 1000;

export interface FamilyPackRefundEligibility {
  canRefund: boolean;
  expiredWindow: boolean;
}

export function evaluateFamilyPackRefundEligibility(
  pack: Pick<FamilyAIPackRecord, "status" | "usedTokens" | "paidAt" | "createdAt">,
  nowMs: number = Date.now(),
): FamilyPackRefundEligibility {
  if (pack.status !== "active" || pack.usedTokens !== 0) {
    return { canRefund: false, expiredWindow: false };
  }
  const paidMs = pack.paidAt ? Date.parse(pack.paidAt) : Number.NaN;
  const createdMs = pack.createdAt ? Date.parse(pack.createdAt) : Number.NaN;
  const referenceMs = Number.isFinite(paidMs) ? paidMs : createdMs;
  if (Number.isFinite(referenceMs) && nowMs - referenceMs > FAMILY_PACK_REFUND_WINDOW_MS) {
    return { canRefund: false, expiredWindow: true };
  }
  return { canRefund: true, expiredWindow: false };
}

function formatPriceYuan(priceCents: number): string {
  return `¥${(priceCents / 100).toFixed(priceCents % 100 === 0 ? 0 : 2)}`;
}

export type FamilyPackScopeFilter = "all" | "current";

export function resolveFamilyPackChildLabel(
  pack: Pick<FamilyAIPackRecord, "studentUserId" | "studentName">,
): string {
  const sid = (pack.studentUserId ?? "").trim();
  if (!sid) {
    return "全家庭共享";
  }
  const name = (pack.studentName ?? "").trim();
  return name || "指定孩子";
}

export function filterFamilyPacksByScope(
  packs: ReadonlyArray<FamilyAIPackRecord>,
  scope: FamilyPackScopeFilter,
  currentStudentId?: string | null,
): FamilyAIPackRecord[] {
  const sid = (currentStudentId ?? "").trim();
  if (scope !== "current" || !sid) {
    return [...packs];
  }
  return packs.filter((pack) => (pack.studentUserId ?? "").trim() === sid);
}

export function familyPackStatusLabel(status: FamilyAIPackRecord["status"]): string {
  switch (status) {
    case "pending":
      return "待支付确认";
    case "active":
      return "生效中";
    case "exhausted":
      return "已用尽";
    case "expired":
      return "已过期";
    case "refund_pending":
      return "退款处理中";
    case "refunded":
      return "已退款";
    case "cancelled":
      return "已取消";
    default:
      return status;
  }
}

export function FamilyAIPackPanel({
  active,
  role,
  studentId,
  isSandbox: isSandboxProp,
  onPurchased,
}: FamilyAIPackPanelProps) {
  const sandboxFromCtx = useIsSandbox();
  const isSandbox = isSandboxProp ?? sandboxFromCtx;

  const [loading, setLoading] = useState(false);
  const [offers, setOffers] = useState<FamilyAIPackOffer[]>([]);
  const [gatewayMeta, setGatewayMeta] = useState<PaymentGatewayMeta | null>(null);
  const [myPacks, setMyPacks] = useState<FamilyAIPackRecord[]>([]);
  const [packScopeFilter, setPackScopeFilter] = useState<FamilyPackScopeFilter>("all");
  const [purchasingPackCode, setPurchasingPackCode] = useState<string | null>(null);
  const [busyPackId, setBusyPackId] = useState<string | null>(null);
  const [refreshingPacks, setRefreshingPacks] = useState(false);
  const [pollTimedOut, setPollTimedOut] = useState(false);
  const [pendingRefundPack, setPendingRefundPack] = useState<FamilyAIPackRecord | null>(null);
  const [pendingCancelPack, setPendingCancelPack] = useState<FamilyAIPackRecord | null>(null);
  const [checkoutPreviewOpen, setCheckoutPreviewOpen] = useState(false);
  const [pendingCheckout, setPendingCheckout] = useState<{
    pack: FamilyAIPackRecord;
    checkoutUrl?: string;
    isSandboxGateway: boolean;
  } | null>(null);
  const activeCheckoutPreview =
    checkoutPreviewOpen && pendingCheckout?.checkoutUrl && !pendingCheckout.isSandboxGateway
      ? {
          url: pendingCheckout.checkoutUrl,
          packName: pendingCheckout.pack.packName,
          orderNo: pendingCheckout.pack.orderNo,
        }
      : null;
  const retainedCheckoutPreview = useRetainedOverlayData(activeCheckoutPreview);
  const checkoutPreviewMounted = useLazyOverlayMount(Boolean(activeCheckoutPreview));
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const normalizedStudentId = (studentId ?? "").trim();
  const visiblePacks = useMemo(
    () => filterFamilyPacksByScope(myPacks, packScopeFilter, normalizedStudentId),
    [myPacks, packScopeFilter, normalizedStudentId],
  );
  const showChildScopeFilter = Boolean(normalizedStudentId) && myPacks.length > 0;

  useEffect(() => {
    setPackScopeFilter("all");
  }, [normalizedStudentId]);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  const loadFamilyPacks = useCallback(async () => {
    if (role !== "parent") return;
    setLoading(true);
    try {
      const [catalogRes, myPacksRes] = await Promise.allSettled([
        fetchFamilyAIPackCatalog(),
        fetchMyFamilyAIPacks(),
      ]);
      if (catalogRes.status === "fulfilled") {
        setOffers(catalogRes.value.packs ?? []);
        if (catalogRes.value.gateway) {
          setGatewayMeta(catalogRes.value.gateway);
        }
      }
      if (myPacksRes.status === "fulfilled") {
        setMyPacks(myPacksRes.value.packs ?? []);
      }
    } catch {
      // 保留面板可用
    } finally {
      setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    if (!active || role !== "parent") {
      stopPolling();
      setPollTimedOut(false);
      setPendingRefundPack(null);
      setPendingCancelPack(null);
      setCheckoutPreviewOpen(false);
      return;
    }
    void loadFamilyPacks();
  }, [active, loadFamilyPacks, role, stopPolling]);

  const totalRemainingTokens = useMemo(() => {
    return myPacks
      .filter((pack) => pack.status === "active")
      .reduce((sum, pack) => sum + Math.max(0, pack.remainingTokens ?? 0), 0);
  }, [myPacks]);

  const startPollingForPack = useCallback(
    (pack: FamilyAIPackRecord, checkoutUrl?: string) => {
      stopPolling();
      setPollTimedOut(false);
      setPendingCheckout({ pack, checkoutUrl, isSandboxGateway: false });
      let attempts = 0;
      pollRef.current = setInterval(() => {
        attempts += 1;
        if (attempts > 40) {
          stopPolling();
          setPollTimedOut(true);
          return;
        }
        void fetchMyFamilyAIPacks()
          .then((res) => {
            const list = res.packs ?? [];
            setMyPacks(list);
            const matched = list.find((p) => p.id === pack.id);
            if (matched && matched.status === "active") {
              stopPolling();
              setPollTimedOut(false);
              setPendingCheckout(null);
              setCheckoutPreviewOpen(false);
              toast.success(
                `「${matched.packName}」（订单 ${matched.orderNo}）已支付激活，+${matched.totalTokens.toLocaleString()} Tokens 已生效！`,
              );
              onPurchased?.(matched);
            } else if (matched && matched.status === "cancelled") {
              stopPolling();
              setPollTimedOut(false);
              setPendingCheckout(null);
              setCheckoutPreviewOpen(false);
            }
          })
          .catch(() => {
            // 忽略单次轮询失败
          });
      }, 3000);
    },
    [onPurchased, stopPolling],
  );

  const handleResumeCheckout = useCallback(
    (pack: FamilyAIPackRecord) => {
      if (role !== "parent" || !pack.checkoutUrl) return;
      startPollingForPack(pack, pack.checkoutUrl);
      setCheckoutPreviewOpen(true);
    },
    [role, startPollingForPack],
  );

  const handleRefreshFamilyPacks = useCallback(
    async (targetPack?: FamilyAIPackRecord) => {
      if (role !== "parent") return;
      setRefreshingPacks(true);
      try {
        const res = await fetchMyFamilyAIPacks();
        const list = res.packs ?? [];
        setMyPacks(list);
        const watchedId = targetPack?.id ?? pendingCheckout?.pack.id;
        if (watchedId) {
          const matched = list.find((p) => p.id === watchedId);
          if (matched && matched.status === "active") {
            stopPolling();
            setPollTimedOut(false);
            setPendingCheckout(null);
            setCheckoutPreviewOpen(false);
            toast.success(
              `「${matched.packName}」（订单 ${matched.orderNo}）已支付激活，+${matched.totalTokens.toLocaleString()} Tokens 已生效！`,
            );
            onPurchased?.(matched);
            return;
          }
          if (matched && matched.status === "cancelled") {
            stopPolling();
            setPollTimedOut(false);
            setPendingCheckout(null);
            setCheckoutPreviewOpen(false);
            toast.info(`订单 ${matched.orderNo} 已取消。`);
            return;
          }
          toast.info("暂未收到支付到账确认，如已完成付款请稍候片刻再次刷新状态。");
        } else {
          toast.success("已刷新家庭 AI 加量包订单状态");
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "刷新家庭 AI 加量包状态失败");
      } finally {
        setRefreshingPacks(false);
      }
    },
    [onPurchased, pendingCheckout?.pack.id, role, stopPolling],
  );

  const handlePurchase = useCallback(
    async (offer: FamilyAIPackOffer) => {
      if (role !== "parent") return;
      if (isSandbox) {
        toast.warning(
          "当前处于 30 秒只读体验模式，已拦截「开通家庭 AI 加量包」。请登录正式家长账号后继续。",
        );
        return;
      }
      setPurchasingPackCode(offer.packCode);
      try {
        const res = await purchaseFamilyAIPack({
          packCode: offer.packCode,
          studentId: studentId || undefined,
        });
        setMyPacks((prev) => [res.pack, ...prev.filter((p) => p.id !== res.pack.id)]);
        const checkoutUrl = res.session?.checkoutUrl || res.pack.checkoutUrl;
        const sandboxGw = res.session?.mode === "sandbox" || Boolean(gatewayMeta?.isSandbox);
        if (sandboxGw) {
          setPendingCheckout({
            pack: res.pack,
            checkoutUrl,
            isSandboxGateway: true,
          });
          toast.info(
            `已创建待支付加量包订单 ${res.pack.orderNo}（沙盒测试通道），请点击「沙盒支付确认」触发签名回调激活。`,
          );
        } else if (checkoutUrl) {
          startPollingForPack(res.pack, checkoutUrl);
          setCheckoutPreviewOpen(true);
          toast.info(
            `已在站内收银台打开订单 ${res.pack.orderNo}，完成支付后将自动激活「${offer.packName}」。`,
          );
        } else {
          startPollingForPack(res.pack);
          toast.info(`订单 ${res.pack.orderNo} 已创建，等待支付回调确认。`);
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "开通家庭 AI 加量包失败");
      } finally {
        setPurchasingPackCode(null);
      }
    },
    [gatewayMeta?.isSandbox, isSandbox, role, startPollingForPack, studentId],
  );

  const handleConfirmSandboxPack = useCallback(
    async (packId: string) => {
      if (role !== "parent") return;
      setBusyPackId(packId);
      try {
        const res = await confirmSandboxFamilyAIPack(packId);
        stopPolling();
        setPendingCheckout(null);
        setCheckoutPreviewOpen(false);
        setMyPacks((prev) => [res.pack, ...prev.filter((p) => p.id !== res.pack.id)]);
        toast.success(
          `「${res.pack.packName}」已通过签名回调激活，+${res.pack.totalTokens.toLocaleString()} Tokens 已实时生效！`,
        );
        onPurchased?.(res.pack);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "沙盒确认支付失败");
      } finally {
        setBusyPackId(null);
      }
    },
    [onPurchased, role, stopPolling],
  );

  const handleRefundPack = useCallback(
    async (pack: FamilyAIPackRecord) => {
      if (role !== "parent") return;
      setBusyPackId(pack.id);
      try {
        const res = await refundFamilyAIPack(pack.id, "家长申请未消耗家庭 AI 加量包原路退款");
        setMyPacks((prev) => prev.map((p) => (p.id === pack.id ? res.pack : p)));
        toast.success(`加量包订单 ${pack.orderNo} 已完成原路退款`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "申请退款失败");
      } finally {
        setBusyPackId(null);
      }
    },
    [role],
  );

  const handleConfirmRefundPack = useCallback(() => {
    if (!pendingRefundPack) return;
    const targetPack = pendingRefundPack;
    setPendingRefundPack(null);
    void handleRefundPack(targetPack);
  }, [handleRefundPack, pendingRefundPack]);

  const handleCancelPack = useCallback(
    async (pack: FamilyAIPackRecord) => {
      if (role !== "parent") return;
      if (isSandbox) {
        toast.warning(
          "当前处于 30 秒只读体验模式，已拦截「取消待支付订单」。请登录正式家长账号后继续。",
        );
        return;
      }
      setBusyPackId(pack.id);
      try {
        const res = await cancelFamilyAIPack(pack.id);
        setMyPacks((prev) => prev.map((p) => (p.id === pack.id ? res.pack : p)));
        if (pendingCheckout?.pack.id === pack.id) {
          stopPolling();
          setPollTimedOut(false);
          setPendingCheckout(null);
          setCheckoutPreviewOpen(false);
        }
        toast.success(`待支付订单 ${pack.orderNo} 已取消`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "取消待支付订单失败");
        // 若与异步 Webhook 激活竞态导致拒绝取消，立即刷新列表同步最新生效状态
        void fetchMyFamilyAIPacks()
          .then((latest) => {
            const list = latest.packs ?? [];
            setMyPacks(list);
            const matched = list.find((p) => p.id === pack.id);
            if (matched && matched.status === "active") {
              if (pendingCheckout?.pack.id === pack.id) {
                stopPolling();
                setPollTimedOut(false);
                setPendingCheckout(null);
                setCheckoutPreviewOpen(false);
              }
              onPurchased?.(matched);
            }
          })
          .catch(() => {
            // 忽略同步失败
          });
      } finally {
        setBusyPackId(null);
      }
    },
    [isSandbox, onPurchased, pendingCheckout?.pack.id, role, stopPolling],
  );

  const handleConfirmCancelPack = useCallback(() => {
    if (!pendingCancelPack) return;
    const targetPack = pendingCancelPack;
    setPendingCancelPack(null);
    void handleCancelPack(targetPack);
  }, [handleCancelPack, pendingCancelPack]);

  // K-12 支付合规红线：绝对禁止在非家长角色界面渲染任何加量包支付面板
  if (role !== "parent") {
    return null;
  }

  const onlineDisabled = gatewayMeta !== null && !gatewayMeta.onlineCheckoutEnabled;

  return (
    <div className="space-y-4" data-testid="family-ai-pack-panel">
      {/* 当前剩余家庭额度摘要 */}
      <div
        data-testid="family-ai-pack-balance-summary"
        className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2 text-xs"
      >
        <span className="flex items-center gap-1.5 font-medium text-ink">
          <Sparkles className="size-3.5 text-marker" />
          <span>当前家庭加量包可用余额</span>
        </span>
        <span className="ll-num font-mono font-bold tabular-nums text-ink">
          {loading ? "查询中..." : `${totalRemainingTokens.toLocaleString()} Tokens`}
        </span>
      </div>

      {isSandbox ? (
        <div
          data-testid="family-ai-pack-sandbox-notice"
          className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted"
        >
          <Lock className="size-3.5 shrink-0" />
          <span>当前处于只读体验模式，可浏览方案与历史收据；购买写操作将被安全拦截。</span>
        </div>
      ) : onlineDisabled ? (
        <div
          data-testid="family-ai-pack-unconfigured-notice"
          className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted"
        >
          <Lock className="size-3.5 shrink-0" />
          <span>当前生产环境尚未配置在线支付通道密钥，暂不支持在线购买家庭 AI 加量包。</span>
        </div>
      ) : null}

      {pendingCheckout ? (
        <div
          role="status"
          data-testid="family-pack-pending-banner"
          className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-ink-you/40 bg-paper-shade/50 px-3 py-2.5 text-xs text-ink"
        >
          <span>
            待支付订单 <span className="font-mono font-semibold">{pendingCheckout.pack.orderNo}</span>
            {pendingCheckout.isSandboxGateway ? (
              "（沙盒通道）"
            ) : pollTimedOut ? (
              <span data-testid="family-pack-poll-timeout-hint">
                {" "}
                · 支付结果确认较慢，如已完成付款请点击刷新状态
              </span>
            ) : (
              " · 等待收银台支付与 Webhook 回调..."
            )}
          </span>
          <div className="flex flex-wrap items-center gap-1.5">
            {pendingCheckout.checkoutUrl && !pendingCheckout.isSandboxGateway ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="open-family-pack-checkout-btn"
                onClick={() => {
                  if (pollTimedOut) {
                    handleResumeCheckout(pendingCheckout.pack);
                  } else {
                    setCheckoutPreviewOpen(true);
                  }
                }}
              >
                <CreditCard className="size-3.5" />
                <span>前往收银台</span>
              </Button>
            ) : null}
            {!pendingCheckout.isSandboxGateway ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={refreshingPacks}
                data-testid="refresh-pending-family-pack-btn"
                onClick={() => void handleRefreshFamilyPacks(pendingCheckout.pack)}
              >
                <RefreshCw className="size-3.5" />
                <span>{refreshingPacks ? "刷新中..." : "刷新状态"}</span>
              </Button>
            ) : null}
            {pendingCheckout.isSandboxGateway ? (
              <Button
                type="button"
                size="sm"
                disabled={busyPackId === pendingCheckout.pack.id}
                data-testid="confirm-sandbox-family-pack-btn"
                onClick={() => void handleConfirmSandboxPack(pendingCheckout.pack.id)}
              >
                {busyPackId === pendingCheckout.pack.id ? "确认中..." : "沙盒支付确认"}
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}

      {loading ? (
        <p className="py-4 text-center text-xs text-ink-muted">正在加载家庭加量包方案...</p>
      ) : (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          {offers.map((offer) => {
            const busy = purchasingPackCode === offer.packCode;
            return (
              <div
                key={offer.packCode}
                data-testid={`family-pack-offer-${offer.packCode}`}
                className={
                  offer.recommended
                    ? "flex flex-col justify-between space-y-2.5 rounded-sm border-2 border-ink-you bg-paper-shade/40 p-3 text-xs"
                    : "flex flex-col justify-between space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/25 p-3 text-xs"
                }
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-1">
                    <span className="font-hand text-sm font-bold text-ink">
                      {offer.packName}
                    </span>
                    {offer.recommended ? <Badge variant="secondary">推荐</Badge> : null}
                  </div>
                  <p className="font-mono text-lg font-bold text-ink tabular-nums">
                    ¥{(offer.priceCents / 100).toFixed(offer.priceCents % 100 === 0 ? 0 : 2)}
                  </p>
                  <p className="font-mono text-ink-muted tabular-nums">
                    +{offer.totalTokens.toLocaleString()} Tokens · {offer.validDays} 天有效
                  </p>
                  <p className="leading-relaxed text-ink-muted">{offer.description}</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant={offer.recommended ? "default" : "outline"}
                  disabled={Boolean(purchasingPackCode) || onlineDisabled}
                  data-testid={`buy-family-pack-${offer.packCode}`}
                  onClick={() => void handlePurchase(offer)}
                >
                  {busy ? "创建订单中..." : "前往开通"}
                </Button>
              </div>
            );
          })}
        </div>
      )}

      {myPacks.length > 0 ? (
        <div className="space-y-2 border-t border-line-soft pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
                <Receipt className="size-3.5 text-ink-you" />
                <span>已购家庭加量包与电子收据</span>
              </div>
              {showChildScopeFilter ? (
                <div
                  className="inline-flex items-center rounded-sm border border-line-soft bg-paper-warm/40 p-0.5"
                  role="group"
                  aria-label="按孩子筛选订单"
                  data-testid="family-packs-scope-filter"
                >
                  <Button
                    type="button"
                    size="xs"
                    variant={packScopeFilter === "current" ? "default" : "ghost"}
                    data-testid="family-packs-filter-current"
                    onClick={() => setPackScopeFilter("current")}
                  >
                    当前孩子
                  </Button>
                  <Button
                    type="button"
                    size="xs"
                    variant={packScopeFilter === "all" ? "default" : "ghost"}
                    data-testid="family-packs-filter-all"
                    onClick={() => setPackScopeFilter("all")}
                  >
                    全部订单
                  </Button>
                </div>
              ) : null}
            </div>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={refreshingPacks}
              data-testid="refresh-family-packs-list-btn"
              onClick={() => void handleRefreshFamilyPacks()}
            >
              <RefreshCw className="size-3.5" />
              <span>{refreshingPacks ? "刷新中..." : "刷新状态"}</span>
            </Button>
          </div>
          {visiblePacks.length === 0 ? (
            <div
              className="rounded-sm border border-dashed border-line-soft bg-paper-shade/20 px-3 py-4 text-center text-xs text-ink-muted"
              data-testid="family-packs-filtered-empty"
            >
              当前孩子暂无专属加量包订单，可切换查看「全部订单」。
            </div>
          ) : (
            <ScrollCueContainer
              direction="vertical"
              showScrollButtons={false}
              viewportClassName="max-h-44 space-y-1.5"
            >
              {visiblePacks.map((pack) => {
                const packBusy = busyPackId === pack.id;
                const { canRefund, expiredWindow } = evaluateFamilyPackRefundEligibility(pack);
                const isLivePending = pack.status === "pending" && !gatewayMeta?.isSandbox;
                const childLabel = resolveFamilyPackChildLabel(pack);
                return (
                  <div
                    key={pack.id}
                    data-testid={`family-pack-receipt-${pack.id}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-xs"
                  >
                    <div className="space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <p className="font-medium text-ink">
                          {pack.packName} · 单号 {pack.orderNo}
                        </p>
                        <Badge
                          variant={pack.studentUserId ? "secondary" : "outline"}
                          className="text-xs"
                          data-testid={`family-pack-child-badge-${pack.id}`}
                        >
                          {childLabel}
                        </Badge>
                      </div>
                      <p className="font-mono text-ink-muted tabular-nums">
                        剩余 {pack.remainingTokens.toLocaleString()} /{" "}
                        {pack.totalTokens.toLocaleString()} Tokens · 实付{" "}
                        {formatPriceYuan(pack.priceCents)}
                      </p>
                    </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {pack.status === "pending" && gatewayMeta?.isSandbox ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={packBusy}
                        data-testid={`confirm-sandbox-pack-${pack.id}`}
                        onClick={() => void handleConfirmSandboxPack(pack.id)}
                      >
                        沙盒确认
                      </Button>
                    ) : null}
                    {isLivePending && pack.checkoutUrl ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={packBusy}
                        data-testid={`resume-family-pack-checkout-btn-${pack.id}`}
                        onClick={() => handleResumeCheckout(pack)}
                      >
                        <CreditCard className="size-3.5" />
                        <span>前往收银台</span>
                      </Button>
                    ) : null}
                    {isLivePending ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={packBusy || refreshingPacks}
                        data-testid={`refresh-family-pack-btn-${pack.id}`}
                        onClick={() => void handleRefreshFamilyPacks(pack)}
                      >
                        <RefreshCw className="size-3.5" />
                        <span>刷新状态</span>
                      </Button>
                    ) : null}
                    {pack.status === "pending" ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={packBusy}
                        data-testid={`cancel-family-pack-btn-${pack.id}`}
                        onClick={() => setPendingCancelPack(pack)}
                      >
                        <XCircle className="size-3.5" />
                        <span>取消订单</span>
                      </Button>
                    ) : null}
                    {canRefund ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={packBusy}
                        data-testid={`refund-family-pack-btn-${pack.id}`}
                        onClick={() => setPendingRefundPack(pack)}
                      >
                        <RotateCcw className="size-3.5" />
                        <span>申请退款</span>
                      </Button>
                    ) : expiredWindow ? (
                      <span
                        data-testid={`refund-window-expired-tag-${pack.id}`}
                        className="inline-flex items-center rounded-sm border border-line-soft bg-paper-shade/50 px-2 py-0.5 text-xs text-ink-muted"
                      >
                        已超 {FAMILY_PACK_REFUND_WINDOW_DAYS} 天自助退款窗口
                      </span>
                    ) : null}
                    <Badge
                      variant={
                        pack.status === "active"
                          ? "secondary"
                          : pack.status === "refunded"
                            ? "destructive"
                            : "outline"
                      }
                    >
                      {familyPackStatusLabel(pack.status)}
                    </Badge>
                  </div>
                </div>
              );
            })}
          </ScrollCueContainer>
          )}
        </div>
      ) : null}

      <AlertDialog
        open={Boolean(pendingRefundPack)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPendingRefundPack(null);
          }
        }}
      >
        {pendingRefundPack ? (
          <AlertDialogContent
            tone="danger"
            data-testid="family-pack-refund-confirm-dialog"
          >
            <AlertDialogHeader>
              <AlertDialogTitle>确认申请家庭 AI 加量包退款？</AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="space-y-2 text-xs leading-relaxed text-ink-muted">
                  <p>
                    即将对以下未消耗家庭 AI 加量包发起原路退款，请核对订单信息：
                  </p>
                  <div className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2 text-ink">
                    <p>
                      加量包名称：<span className="font-semibold">{pendingRefundPack.packName}</span>
                    </p>
                    <p>
                      订单号：
                      <span className="font-mono font-semibold">{pendingRefundPack.orderNo}</span>
                    </p>
                    <p>
                      实付退款金额：
                      <span className="font-mono font-semibold tabular-nums">
                        {formatPriceYuan(pendingRefundPack.priceCents)}
                      </span>
                    </p>
                  </div>
                  <p className="text-stamp">
                    确认退款后，该加量包内 {pendingRefundPack.totalTokens.toLocaleString()} Tokens
                    的子女共享额度将立即作废且不可恢复。
                  </p>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-testid="family-pack-refund-cancel-btn">
                取消
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                data-testid="family-pack-refund-confirm-btn"
                onClick={handleConfirmRefundPack}
              >
                确认退款
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>

      <AlertDialog
        open={Boolean(pendingCancelPack)}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) {
            setPendingCancelPack(null);
          }
        }}
      >
        {pendingCancelPack ? (
          <AlertDialogContent
            tone="danger"
            data-testid="family-pack-cancel-confirm-dialog"
          >
            <AlertDialogHeader>
              <AlertDialogTitle>确认取消待支付家庭 AI 加量包订单？</AlertDialogTitle>
              <AlertDialogDescription asChild>
                <div className="space-y-2 text-xs leading-relaxed text-ink-muted">
                  <p>取消后该笔待支付订单将作废，若需加量请重新选择档位下单：</p>
                  <div className="space-y-1 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2 text-ink">
                    <p>
                      加量包名称：<span className="font-semibold">{pendingCancelPack.packName}</span>
                    </p>
                    <p>
                      订单号：
                      <span className="font-mono font-semibold">{pendingCancelPack.orderNo}</span>
                    </p>
                    <p>
                      待付金额：
                      <span className="font-mono font-semibold tabular-nums">
                        {formatPriceYuan(pendingCancelPack.priceCents)}
                      </span>
                    </p>
                  </div>
                  <p>若您已在收银台完成付款，系统将自动保留已激活订单并拒绝作废。</p>
                </div>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel data-testid="family-pack-cancel-dismiss-btn">
                暂不取消
              </AlertDialogCancel>
              <AlertDialogAction
                variant="destructive"
                data-testid="family-pack-cancel-confirm-btn"
                onClick={handleConfirmCancelPack}
              >
                确认取消
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        ) : null}
      </AlertDialog>

      {checkoutPreviewMounted && retainedCheckoutPreview ? (
        <Suspense fallback={null}>
          <LazyInAppWebPreviewDialog
            open={Boolean(activeCheckoutPreview)}
            onOpenChange={(nextOpen) => {
              setCheckoutPreviewOpen(nextOpen);
            }}
            url={retainedCheckoutPreview.url}
            title={`家庭 AI 加量包收银台 · ${retainedCheckoutPreview.packName}`}
            subtitle={`订单号 ${retainedCheckoutPreview.orderNo}`}
            mode="checkout"
            testId="family-ai-pack-checkout-dialog"
          />
        </Suspense>
      ) : null}
    </div>
  );
}

export function FamilyAIPackDialog({
  open,
  onOpenChange,
  role,
  studentId,
  isSandbox,
  onPurchased,
}: FamilyAIPackDialogProps) {
  // K-12 支付合规红线：绝对禁止在非家长角色界面渲染任何加量包支付弹窗
  if (role !== "parent" || !open) {
    return null;
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-testid="family-ai-pack-dialog" className="max-w-xl space-y-4 p-5">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-lg text-ink">
            <ShoppingBag className="size-4 text-ink-you" />
            <span>家庭 AI 加量包（家长专属 · K-12 合规）</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-muted">
            加量包由家长按需自愿开通，经支付通道签名回调确认后与绑定子女共享；未消耗且在 7 天窗口内支持原路退款。
          </DialogDescription>
        </DialogHeader>

        <FamilyAIPackPanel
          active={open}
          role={role}
          studentId={studentId}
          isSandbox={isSandbox}
          onPurchased={onPurchased}
        />
      </DialogContent>
    </Dialog>
  );
}
