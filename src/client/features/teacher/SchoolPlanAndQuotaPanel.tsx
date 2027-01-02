import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18nNamespace } from "@/i18n/context";
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  Printer,
  Receipt,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Upload,
  Users,
  XCircle,
} from "lucide-react";
import type { UserRole } from "@shared/types";
import {
  cancelAdminBillingOrder,
  completeAdminOnlineOrder,
  createAdminCorporatePO,
  createAdminOnlineCheckout,
  fetchAdminBillingCatalog,
  fetchAdminBillingOrder,
  fetchAdminBillingOrders,
  fetchAdminInvoiceProfile,
  fetchAdminOrderVoucher,
  fetchAdminQuotaExpansionRequests,
  fetchAdminSchoolPlan,
  previewAdminBillingCheckout,
  refundAdminBillingOrder,
  reviewAdminQuotaExpansionRequest,
  revokeAdminPlanChange,
  scheduleAdminPlanChange,
  submitAdminCorporateProof,
  upsertAdminInvoiceProfile,
  upsertAdminSchoolPlan,
  type AIQuotaPolicy,
  type AIUsageReport,
  type BillingCycle,
  type BillingOrderStatus,
  type BillingPaymentMethod,
  type InvoiceType,
  type MyAIQuotaResponse,
  type PaymentGatewayMeta,
  type QuotaExpansionRequestItem,
  type SchoolBillingOrder,
  type SchoolBillingVoucher,
  type SchoolInvoiceProfile,
  type SchoolOrderPreview,
  type SchoolPlanCode,
  type SchoolPlanOverviewResponse,
  type SchoolPlanPricingTier,
  type SchoolPlanRecord,
} from "@/api";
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
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { useLazyOverlayMount, useRetainedOverlayData } from "@/hooks/use-lazy-overlay-mount";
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
import { formatShortMonthDayTime } from "@/lib/datetime";

const LazyInAppWebPreviewDialog = lazy(() =>
  import("@/features/shared/InAppWebPreviewDialog").then((m) => ({
    default: m.InAppWebPreviewDialog,
  })),
);

export type SchoolGovernancePanelSection = "all" | "plans" | "expansions";

export interface SchoolPlanAndQuotaPanelProps {
  userRole: UserRole;
  myQuota: MyAIQuotaResponse | null;
  usageReport: AIUsageReport | null;
  quotas: AIQuotaPolicy[];
  guardWrite: (actionLabel: string) => boolean;
  onRefreshParent: () => Promise<void>;
  /** 按子视图按需渲染：plans（套餐与发票）、expansions（扩容审批）或 all（全量兼容） */
  section?: SchoolGovernancePanelSection;
  /** 仅用于测试或 SSR 预注入初始套餐概览 */
  initialPlanOverview?: SchoolPlanOverviewResponse | null;
  /** 仅用于测试或 SSR 预注入初始订单 */
  initialOrders?: SchoolBillingOrder[];
  /** 仅用于测试或 SSR 预注入服务端目录（生产运行时严格从 /api/admin/ai/billing/catalog 拉取） */
  initialPricingTiers?: SchoolPlanPricingTier[];
  /** 仅用于测试或 SSR 预注入支付网关能力元数据 */
  initialGatewayMeta?: PaymentGatewayMeta | null;
}

export interface PlanStatusMeta {
  label: string;
  variant: "secondary" | "outline" | "destructive";
  needsRenewal: boolean;
  bannerMessage?: string;
}

export function getPlanStatusMeta(status?: string): PlanStatusMeta {
  switch (status) {
    case "trialing":
      return { label: "试用中", variant: "outline", needsRenewal: false };
    case "expired":
      return {
        label: "已过期",
        variant: "destructive",
        needsRenewal: true,
        bannerMessage:
          "当前学校试用或订阅已过期，新建教师、学生扫码入班与批量导入已被拦截；存量师生登录与教学不受影响，请完成续费或升级以恢复扩容。",
      };
    case "suspended":
      return {
        label: "已暂停",
        variant: "destructive",
        needsRenewal: true,
        bannerMessage:
          "当前学校订阅已暂停，新增师生席位功能已锁定；请完成续费或联系财务确认对公到账以恢复服务。",
      };
    default:
      return { label: "生效中", variant: "secondary", needsRenewal: false };
  }
}

/** 计算试用剩余天数（仅在 trialing 状态且剩余 0~7 天内返回正整数/0，用于顶部倒计时横幅）。 */
export function getTrialCountdownDays(
  plan?: SchoolPlanRecord | null,
  now: Date = new Date(),
): number | null {
  if (!plan || plan.status !== "trialing" || !plan.trialEndsAt) {
    return null;
  }
  const endMs = Date.parse(plan.trialEndsAt);
  if (!Number.isFinite(endMs)) return null;
  const diffMs = endMs - now.getTime();
  if (diffMs < 0) return null;
  const days = Math.ceil(diffMs / 86_400_000);
  return days <= 7 ? days : null;
}

export function formatCnyFromCents(cents?: number): string {
  const safe = typeof cents === "number" && Number.isFinite(cents) ? cents : 0;
  return `¥${(safe / 100).toLocaleString("zh-CN", {
    minimumFractionDigits: safe % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  })}`;
}

export function calculateSchoolOrderPreview(
  tier: SchoolPlanPricingTier,
  billingCycle: BillingCycle,
  seatCount: number,
) {
  const seats = Math.max(
    tier.minSeats,
    Math.min(tier.maxAllowedSeats, Math.floor(seatCount || tier.defaultSeats)),
  );
  const months = billingCycle === "annual" ? 12 : 1;
  const unitPriceCents =
    billingCycle === "annual" ? tier.annualPricePerSeatCents : tier.monthlyPricePerSeatCents;
  const subtotalCents = tier.monthlyPricePerSeatCents * seats * months;
  const totalCents = unitPriceCents * seats * months;
  const discountCents = Math.max(0, subtotalCents - totalCents);
  const dailyTokenLimit = Math.max(
    tier.defaultDailyTokenLimit,
    seats * tier.includedDailyTokensPerSeat,
  );
  return {
    seats,
    months,
    unitPriceCents,
    subtotalCents,
    discountCents,
    totalCents,
    dailyTokenLimit,
  };
}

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

function planCodeLabelZh(code?: string | null): string {
  switch (code) {
    case "campus_pro":
      return "智慧校园旗舰版";
    case "campus_standard":
      return "智慧校园标准版";
    case "trial":
      return "校园试用版";
    case "free":
      return "校园免费版";
    default:
      return code || "校园免费版";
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

function orderStatusBadge(status: BillingOrderStatus) {
  switch (status) {
    case "paid":
      return <Badge variant="secondary">已支付生效</Badge>;
    case "proof_submitted":
      return <Badge variant="outline">待平台财务核验</Badge>;
    case "proof_rejected":
      return <Badge variant="destructive">回单已驳回</Badge>;
    case "quote_issued":
      return <Badge variant="outline">待对公打款</Badge>;
    case "pending_payment":
      return <Badge variant="outline">待在线支付</Badge>;
    case "cancelled":
      return <Badge variant="destructive">已取消</Badge>;
    case "refunded":
      return <Badge variant="destructive">已退款</Badge>;
    default:
      return <Badge variant="outline">{status}</Badge>;
  }
}

function invoiceTypeLabel(type: InvoiceType): string {
  switch (type) {
    case "vat_special":
      return "增值税专用发票";
    case "vat_normal":
      return "增值税普通发票";
    default:
      return "电子收据凭证";
  }
}

function formatEstimatedUsd(micros?: number): string {
  if (!micros || micros <= 0) return "$0.00";
  return `$${(micros / 1_000_000).toFixed(4)}`;
}

export function SchoolPlanAndQuotaPanel({
  userRole,
  usageReport,
  quotas,
  guardWrite,
  onRefreshParent,
  section = "all",
  initialPlanOverview = null,
  initialOrders = [],
  initialPricingTiers = [],
  initialGatewayMeta = null,
}: SchoolPlanAndQuotaPanelProps) {
  const { tn } = useI18nNamespace("teacher");
  const isAdmin = userRole === "admin";
  const showPlansSection = section === "all" || section === "plans";
  const showExpansionsSection = section === "all" || section === "expansions";

  // Admin plan & billing state (single source of truth from server catalog)
  const [planOverview, setPlanOverview] = useState<SchoolPlanOverviewResponse | null>(
    initialPlanOverview,
  );
  const [pricingTiers, setPricingTiers] = useState<SchoolPlanPricingTier[]>(initialPricingTiers);
  const [catalogLoading, setCatalogLoading] = useState(
    showPlansSection && initialPricingTiers.length === 0,
  );
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [gatewayMeta, setGatewayMeta] = useState<PaymentGatewayMeta | null>(initialGatewayMeta);
  const [billingCycle, setBillingCycle] = useState<BillingCycle>("annual");
  const [orders, setOrders] = useState<SchoolBillingOrder[]>(initialOrders);

  // In-plan daily token adjustment (strictly within purchased plan/seats)
  const [inPlanDailyLimit, setInPlanDailyLimit] = useState(
    String(initialPlanOverview?.plan.defaultDailyTokenLimit ?? 500000),
  );
  const [savingPlan, setSavingPlan] = useState(false);

  // Dual-track Checkout dialog state
  const [checkoutOpen, setCheckoutOpen] = useState(false);
  const [selectedTierCode, setSelectedTierCode] = useState<SchoolPlanCode>("campus_standard");
  const [checkoutMethod, setCheckoutMethod] = useState<BillingPaymentMethod>("online");
  const [checkoutSeats, setCheckoutSeats] = useState("600");
  const [submittingCheckout, setSubmittingCheckout] = useState(false);
  const [serverPreview, setServerPreview] = useState<SchoolOrderPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Hosted checkout polling banner & in-app checkout modal state
  const [checkoutPreviewOpen, setCheckoutPreviewOpen] = useState(false);
  const [pollingOrder, setPollingOrder] = useState<{
    orderId: string;
    orderNo: string;
    planName?: string;
    checkoutUrl?: string;
    isSandbox: boolean;
  } | null>(null);
  const activeCheckoutPreview =
    checkoutPreviewOpen && pollingOrder?.checkoutUrl && !pollingOrder.isSandbox
      ? {
          orderId: pollingOrder.orderId,
          orderNo: pollingOrder.orderNo,
          planName: pollingOrder.planName,
          checkoutUrl: pollingOrder.checkoutUrl,
        }
      : null;
  const retainedCheckoutPreview = useRetainedOverlayData(activeCheckoutPreview);
  const checkoutPreviewMounted = useLazyOverlayMount(Boolean(activeCheckoutPreview));
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const terminalHandledOrderRef = useRef<string | null>(null);

  // Scheduled period-end downgrade / cancel dialog state
  const [scheduleDialogOpen, setScheduleDialogOpen] = useState(false);
  const [scheduleTargetTier, setScheduleTargetTier] = useState<SchoolPlanCode>("free");
  const [scheduleTargetSeats, setScheduleTargetSeats] = useState("300");
  const [submittingSchedule, setSubmittingSchedule] = useState(false);
  const [revokingSchedule, setRevokingSchedule] = useState(false);

  // Corporate PO proof upload dialog
  const [proofOrder, setProofOrder] = useState<SchoolBillingOrder | null>(null);
  const [proofRef, setProofRef] = useState("");
  const [proofNote, setProofNote] = useState("");
  const [submittingProof, setSubmittingProof] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);

  // Refund confirmation dialog
  const [refundOrder, setRefundOrder] = useState<SchoolBillingOrder | null>(null);
  const [refundReason, setRefundReason] = useState("");
  const [submittingRefund, setSubmittingRefund] = useState(false);

  // Invoice profile state
  const [invoiceTitle, setInvoiceTitle] = useState("");
  const [invoiceTaxId, setInvoiceTaxId] = useState("");
  const [invoiceType, setInvoiceType] = useState<InvoiceType>("vat_normal");
  const [invoiceBankName, setInvoiceBankName] = useState("");
  const [invoiceBankAccount, setInvoiceBankAccount] = useState("");
  const [invoiceAddressPhone, setInvoiceAddressPhone] = useState("");
  const [invoiceEmail, setInvoiceEmail] = useState("");
  const [savingInvoice, setSavingInvoice] = useState(false);

  // Voucher preview dialog
  const [voucherDetail, setVoucherDetail] = useState<{
    voucher: SchoolBillingVoucher | null;
    order: SchoolBillingOrder;
    invoiceProfile: SchoolInvoiceProfile | null;
  } | null>(null);

  // Quota expansion requests state
  const [requests, setRequests] = useState<QuotaExpansionRequestItem[]>([]);
  const [loadingRequests, setLoadingRequests] = useState(false);
  const [reviewingId, setReviewingId] = useState<string | null>(null);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => stopPolling();
  }, [stopPolling]);

  const loadData = useCallback(async () => {
    if (!isAdmin) return;
    setLoadingRequests(true);
    if (showPlansSection) {
      setCatalogLoading(true);
      setCatalogError(null);
    }
    try {
      const [planRes, reqRes, catalogRes, ordersRes, invoiceRes] = await Promise.allSettled([
        showPlansSection ? fetchAdminSchoolPlan() : Promise.resolve(null),
        fetchAdminQuotaExpansionRequests("all"),
        showPlansSection ? fetchAdminBillingCatalog() : Promise.resolve(null),
        showPlansSection ? fetchAdminBillingOrders() : Promise.resolve(null),
        showPlansSection ? fetchAdminInvoiceProfile() : Promise.resolve(null),
      ]);
      if (planRes.status === "fulfilled" && planRes.value) {
        setPlanOverview(planRes.value);
        setInPlanDailyLimit(String(planRes.value.plan.defaultDailyTokenLimit));
      }
      if (reqRes.status === "fulfilled") {
        setRequests(reqRes.value.requests ?? []);
      }
      if (showPlansSection) {
        if (catalogRes.status === "fulfilled" && catalogRes.value?.tiers?.length) {
          setPricingTiers(catalogRes.value.tiers);
          if (catalogRes.value.gateway) {
            setGatewayMeta(catalogRes.value.gateway);
          }
          setCatalogError(null);
        } else if (catalogRes.status === "rejected") {
          setCatalogError("无法加载服务端定价目录，请检查网络后重试。");
        }
      }
      if (ordersRes.status === "fulfilled" && ordersRes.value) {
        setOrders(ordersRes.value.orders ?? []);
      }
      if (invoiceRes.status === "fulfilled" && invoiceRes.value?.invoiceProfile) {
        const prof = invoiceRes.value.invoiceProfile;
        setInvoiceTitle(prof.title || "");
        setInvoiceTaxId(prof.taxId || "");
        setInvoiceType(prof.invoiceType || "vat_normal");
        setInvoiceBankName(prof.bankName || "");
        setInvoiceBankAccount(prof.bankAccount || "");
        setInvoiceAddressPhone(prof.addressPhone || "");
        setInvoiceEmail(prof.recipientEmail || "");
      }
    } catch {
      if (showPlansSection) {
        setCatalogError("无法加载服务端定价目录，请稍后重试。");
      }
    } finally {
      setLoadingRequests(false);
      setCatalogLoading(false);
    }
  }, [isAdmin, showPlansSection]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const selectedTier = useMemo<SchoolPlanPricingTier | null>(
    () =>
      pricingTiers.find((t) => t.planCode === selectedTierCode) ??
      pricingTiers.find((t) => t.planCode === "campus_standard") ??
      pricingTiers[0] ??
      null,
    [pricingTiers, selectedTierCode],
  );

  const fallbackCheckoutPreview = useMemo(() => {
    if (!selectedTier) return null;
    return calculateSchoolOrderPreview(
      selectedTier,
      billingCycle,
      Number.parseInt(checkoutSeats, 10),
    );
  }, [selectedTier, billingCycle, checkoutSeats]);

  // 实时请求服务端按日折算预估（防抖 250ms）
  useEffect(() => {
    if (!checkoutOpen || !selectedTier || !selectedTier.requiresCheckout) {
      setServerPreview(null);
      return;
    }
    const seats = Number.parseInt(checkoutSeats, 10);
    if (
      !Number.isInteger(seats) ||
      seats < selectedTier.minSeats ||
      seats > selectedTier.maxAllowedSeats
    ) {
      setServerPreview(null);
      return;
    }
    let cancelled = false;
    setPreviewLoading(true);
    const timer = setTimeout(() => {
      void previewAdminBillingCheckout({
        planCode: selectedTier.planCode,
        billingCycle,
        seatCount: seats,
      })
        .then((res) => {
          if (!cancelled) {
            setServerPreview(res.preview);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setServerPreview(null);
          }
        })
        .finally(() => {
          if (!cancelled) {
            setPreviewLoading(false);
          }
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [checkoutOpen, selectedTier, billingCycle, checkoutSeats]);

  const onlineCheckoutEnabled = gatewayMeta ? gatewayMeta.onlineCheckoutEnabled : true;
  const isSandboxGateway = gatewayMeta ? gatewayMeta.isSandbox : false;

  const syncOrderStatusOnce = useCallback(
    async (orderId: string) => {
      try {
        const res = await fetchAdminBillingOrder(orderId);
        if (res.order.status === "paid") {
          if (terminalHandledOrderRef.current === orderId) return;
          terminalHandledOrderRef.current = orderId;
          stopPolling();
          setPollingOrder(null);
          setCheckoutPreviewOpen(false);
          toast.success(`订单 ${res.order.orderNo} 已通过支付网关回调确认并实时生效`);
          await loadData();
          await onRefreshParent();
        } else if (res.order.status === "cancelled" || res.order.status === "refunded") {
          if (terminalHandledOrderRef.current === orderId) return;
          terminalHandledOrderRef.current = orderId;
          stopPolling();
          setPollingOrder(null);
          setCheckoutPreviewOpen(false);
          await loadData();
        }
      } catch {
        // 忽略单次轮询网络抖动
      }
    },
    [loadData, onRefreshParent, stopPolling],
  );

  const startOrderPolling = useCallback(
    (orderId: string, orderNo: string, checkoutUrl?: string, planName?: string) => {
      stopPolling();
      if (terminalHandledOrderRef.current === orderId) {
        terminalHandledOrderRef.current = null;
      }
      setPollingOrder({ orderId, orderNo, planName, checkoutUrl, isSandbox: false });
      let attempts = 0;
      pollTimerRef.current = setInterval(() => {
        attempts += 1;
        if (attempts > 40) {
          stopPolling();
          return;
        }
        void syncOrderStatusOnce(orderId);
      }, 3000);
    },
    [stopPolling, syncOrderStatusOnce],
  );

  const openCheckoutForTier = (tier: SchoolPlanPricingTier | null) => {
    if (!tier || !isAdmin || !guardWrite("发起学校套餐升级与结账")) return;
    setSelectedTierCode(tier.planCode);
    const currentSeats = planOverview?.activeSeats ?? 0;
    const suggestedSeats = Math.max(tier.defaultSeats, tier.minSeats, currentSeats);
    setCheckoutSeats(String(Math.min(tier.maxAllowedSeats, suggestedSeats)));
    setCheckoutMethod(onlineCheckoutEnabled ? "online" : "corporate_po");
    setServerPreview(null);
    setCheckoutOpen(true);
  };

  const handleConfirmCheckout = async () => {
    if (!selectedTier || !isAdmin || !guardWrite("提交学校套餐订单")) return;
    const seats = Number.parseInt(checkoutSeats, 10);
    if (
      !Number.isInteger(seats) ||
      seats < selectedTier.minSeats ||
      seats > selectedTier.maxAllowedSeats
    ) {
      toast.error(`席位数须在 ${selectedTier.minSeats} ~ ${selectedTier.maxAllowedSeats} 之间`);
      return;
    }
    setSubmittingCheckout(true);
    try {
      if (checkoutMethod === "online") {
        // 统一走托管收银台 + 异步验签 Webhook 闭环，不在前端自动完单
        const res = await createAdminOnlineCheckout({
          planCode: selectedTier.planCode,
          billingCycle,
          seatCount: seats,
        });
        setCheckoutOpen(false);
        await loadData();
        const checkoutUrl = res.session?.checkoutUrl || res.order.checkoutUrl;
        const sandboxMode = res.session?.mode === "sandbox" || isSandboxGateway;
        if (sandboxMode) {
          setPollingOrder({
            orderId: res.order.id,
            orderNo: res.order.orderNo,
            planName: res.order.planName || selectedTier.planName,
            checkoutUrl,
            isSandbox: true,
          });
          setCheckoutPreviewOpen(false);
          toast.info(
            `已创建待支付订单 ${res.order.orderNo}（沙盒测试通道），请点击「沙盒支付确认」模拟 Webhook 激活。`,
          );
        } else if (checkoutUrl) {
          startOrderPolling(
            res.order.id,
            res.order.orderNo,
            checkoutUrl,
            res.order.planName || selectedTier.planName,
          );
          setCheckoutPreviewOpen(true);
          toast.info(
            `已在站内收银台打开订单 ${res.order.orderNo}，完成支付后系统将自动同步状态。`,
          );
        } else {
          startOrderPolling(
            res.order.id,
            res.order.orderNo,
            undefined,
            res.order.planName || selectedTier.planName,
          );
          toast.info(`订单 ${res.order.orderNo} 已创建，等待支付网关回调确认。`);
        }
      } else {
        const res = await createAdminCorporatePO({
          planCode: selectedTier.planCode,
          billingCycle,
          seatCount: seats,
        });
        toast.success(
          `已生成对公采购报价单 ${res.order.quoteNo || res.order.orderNo}，请在下方历史账单中上传银行回单凭证`,
        );
        setCheckoutOpen(false);
        await loadData();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交套餐订单失败");
    } finally {
      setSubmittingCheckout(false);
    }
  };

  const handleCompletePendingOnlineOrder = async (order: SchoolBillingOrder) => {
    if (!isAdmin || !guardWrite("完成在线支付确认")) return;
    setBusyOrderId(order.id);
    try {
      await completeAdminOnlineOrder(order.id);
      terminalHandledOrderRef.current = order.id;
      stopPolling();
      setPollingOrder(null);
      setCheckoutPreviewOpen(false);
      toast.success(`订单 ${order.orderNo} 已完成支付并激活学校套餐`);
      await loadData();
      await onRefreshParent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "支付确认失败");
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleCancelOrder = async (order: SchoolBillingOrder) => {
    if (!isAdmin || !guardWrite("取消未支付账单订单")) return;
    setBusyOrderId(order.id);
    try {
      await cancelAdminBillingOrder(order.id, "管理员主动取消未支付订单");
      if (pollingOrder?.orderId === order.id) {
        terminalHandledOrderRef.current = order.id;
        stopPolling();
        setPollingOrder(null);
        setCheckoutPreviewOpen(false);
      }
      toast.success(`订单 ${order.orderNo} 已取消`);
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "取消订单失败");
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleConfirmRefund = async () => {
    if (!refundOrder || !isAdmin || !guardWrite("发起学校账单原路退款")) return;
    setSubmittingRefund(true);
    try {
      await refundAdminBillingOrder(
        refundOrder.id,
        refundReason.trim() || "学校管理员申请原路退款",
      );
      toast.success(`订单 ${refundOrder.orderNo} 已完成原路退款，关联电子凭证已作废`);
      setRefundOrder(null);
      setRefundReason("");
      await loadData();
      await onRefreshParent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发起退款失败");
    } finally {
      setSubmittingRefund(false);
    }
  };

  const handleSchedulePlanChange = async () => {
    if (!isAdmin || !guardWrite("预约周期末降级或取消续费")) return;
    setSubmittingSchedule(true);
    try {
      const seatsNum = Number.parseInt(scheduleTargetSeats, 10);
      await scheduleAdminPlanChange({
        cancelAtPeriodEnd: true,
        targetPlanCode: scheduleTargetTier,
        targetSeatLimit:
          scheduleTargetTier === "free" ? undefined : Number.isInteger(seatsNum) ? seatsNum : 300,
      });
      toast.success("已预约在当前订阅周期结束时生效变更，周期内权益不受影响");
      setScheduleDialogOpen(false);
      await loadData();
      await onRefreshParent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "预约周期末变更失败");
    } finally {
      setSubmittingSchedule(false);
    }
  };

  const handleRevokeScheduledChange = async () => {
    if (!isAdmin || !guardWrite("撤销已预约的周期末变更")) return;
    setRevokingSchedule(true);
    try {
      await revokeAdminPlanChange();
      toast.success("已撤销周期末降级/取消续费预约，当前订阅将继续保持");
      await loadData();
      await onRefreshParent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "撤销预约失败");
    } finally {
      setRevokingSchedule(false);
    }
  };

  const handleSubmitCorporateProof = async () => {
    if (!proofOrder || !isAdmin || !guardWrite("提交对公付款回单凭证")) return;
    if (!proofRef.trim()) {
      toast.error("请填写银行回单流水号或凭证编号");
      return;
    }
    setSubmittingProof(true);
    try {
      await submitAdminCorporateProof(proofOrder.id, {
        proofRef: proofRef.trim(),
        proofNote: proofNote.trim() || undefined,
      });
      toast.success("已提交对公付款回单，等待平台财务核验到账后自动激活套餐");
      setProofOrder(null);
      setProofRef("");
      setProofNote("");
      await loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交回单失败");
    } finally {
      setSubmittingProof(false);
    }
  };

  const handleOpenVoucher = async (order: SchoolBillingOrder) => {
    setBusyOrderId(order.id);
    try {
      const res = await fetchAdminOrderVoucher(order.id);
      setVoucherDetail(res);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加载电子凭证失败");
    } finally {
      setBusyOrderId(null);
    }
  };

  const handleSaveInvoiceProfile = async () => {
    if (!isAdmin || !guardWrite("保存学校发票抬头信息")) return;
    if (!invoiceTitle.trim()) {
      toast.error("请填写单位/学校发票抬头");
      return;
    }
    setSavingInvoice(true);
    try {
      await upsertAdminInvoiceProfile({
        title: invoiceTitle.trim(),
        taxId: invoiceTaxId.trim() || undefined,
        invoiceType,
        bankName: invoiceBankName.trim() || undefined,
        bankAccount: invoiceBankAccount.trim() || undefined,
        addressPhone: invoiceAddressPhone.trim() || undefined,
        recipientEmail: invoiceEmail.trim() || undefined,
      });
      toast.success("学校发票抬头与收票信息已保存");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存发票抬头失败");
    } finally {
      setSavingInvoice(false);
    }
  };

  const handleSaveInPlanDailyLimit = async () => {
    if (!isAdmin || !guardWrite("调整当前套餐每日默认 AI 额度")) return;
    const dailyLimit = Number.parseInt(inPlanDailyLimit, 10);
    if (!Number.isInteger(dailyLimit) || dailyLimit < 0) {
      toast.error("每日平台 Token 额度必须为非负整数");
      return;
    }
    const currentPlan = planOverview?.plan;
    const currentCode = (currentPlan?.planCode || "trial") as SchoolPlanCode;
    const currentSeats = currentPlan?.maxSeats ?? 200;
    setSavingPlan(true);
    try {
      await upsertAdminSchoolPlan({
        planCode: currentCode,
        planName: currentPlan?.planName,
        maxSeats: currentSeats,
        defaultDailyTokenLimit: dailyLimit,
        status:
          (currentPlan?.status as "active" | "trialing" | "expired" | "suspended") || "trialing",
      });
      toast.success("已更新当前套餐内的每日默认 AI 额度");
      await loadData();
      await onRefreshParent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存每日默认额度失败");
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

  if (!isAdmin) {
    return null;
  }

  const activeSeats = planOverview?.activeSeats ?? 0;
  const maxSeats = planOverview?.plan.maxSeats ?? 200;
  const seatsPct = maxSeats > 0 ? Math.min(100, Math.round((activeSeats / maxSeats) * 100)) : 0;

  const todayTokens = planOverview?.todayPlatformTokens ?? 0;
  const dailyBudget = planOverview?.plan.defaultDailyTokenLimit ?? 500000;
  const tokenPct =
    dailyBudget > 0 ? Math.min(100, Math.round((todayTokens / dailyBudget) * 100)) : 0;

  const statusMeta = getPlanStatusMeta(planOverview?.plan.status);
  const trialCountdownDays = getTrialCountdownDays(planOverview?.plan);
  const currentPlanCode = (planOverview?.plan.planCode || "trial") as SchoolPlanCode;
  const isPaidActivePlan =
    planOverview?.plan.status === "active" &&
    (currentPlanCode === "campus_standard" || currentPlanCode === "campus_pro");
  const hasScheduledChange = Boolean(
    planOverview?.plan.cancelAtPeriodEnd || planOverview?.plan.scheduledPlanTier,
  );
  const recommendedPaidTier =
    pricingTiers.find((t) => t.planCode === "campus_standard") ??
    pricingTiers.find((t) => t.requiresCheckout) ??
    null;
  const pendingRequests = requests.filter((r) => r.status === "pending");

  const effectivePreviewTotalCents =
    serverPreview?.totalCents ?? fallbackCheckoutPreview?.totalCents ?? 0;
  const effectivePreviewDiscountCents =
    serverPreview?.discountCents ?? fallbackCheckoutPreview?.discountCents ?? 0;
  const effectivePreviewUnitCents =
    serverPreview?.unitPriceCents ?? fallbackCheckoutPreview?.unitPriceCents ?? 0;
  const effectivePreviewDailyTokens =
    serverPreview?.dailyTokenLimit ?? fallbackCheckoutPreview?.dailyTokenLimit ?? 0;

  return (
    <div className="space-y-5">
      {showPlansSection ? (
        <>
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
                  <span>学校套餐与账单中心</span>
                </h3>
                <p className="text-xs text-ink-muted">
                  透明校园按席位定价、按日折算升档、期末预约降级与对公采购开票闭环（本校数据严格隔离）
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary" data-testid="admin-plan-name-badge">
                  {planOverview?.plan.planName || "校园试用版"}
                </Badge>
                <Badge variant={statusMeta.variant} data-testid="admin-plan-status-badge">
                  {statusMeta.label}
                </Badge>
                {planOverview?.plan.currentPeriodEnd ? (
                  <Badge variant="outline" className="gap-1">
                    <Clock className="size-3" />
                    <span>周期至 {formatShortMonthDayTime(planOverview.plan.currentPeriodEnd)}</span>
                  </Badge>
                ) : planOverview?.plan.trialEndsAt ? (
                  <Badge variant="outline" className="gap-1">
                    <Clock className="size-3" />
                    <span>试用截止 {formatShortMonthDayTime(planOverview.plan.trialEndsAt)}</span>
                  </Badge>
                ) : null}
                {isPaidActivePlan && !hasScheduledChange ? (
                  <Button
                    type="button"
                    size="sm"
                    variant={scheduleDialogOpen ? "secondary" : "outline"}
                    data-testid="open-schedule-change-btn"
                    onClick={() => {
                      if (scheduleDialogOpen) {
                        setScheduleDialogOpen(false);
                        return;
                      }
                      setScheduleTargetTier(
                        currentPlanCode === "campus_pro" ? "campus_standard" : "free",
                      );
                      setScheduleTargetSeats("300");
                      setScheduleDialogOpen(true);
                    }}
                  >
                    <CalendarClock className="size-3.5" />
                    <span>{scheduleDialogOpen ? "收起预约降级" : "预约期末降级 / 取消续费"}</span>
                  </Button>
                ) : null}
              </div>
            </div>

            {/* 行内展开：预约周期末降级 / 取消续费 */}
            {scheduleDialogOpen ? (
              <div
                data-testid="schedule-plan-change-inline"
                className="space-y-3 rounded-sm border border-line bg-paper-soft/70 p-4"
              >
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <h4 className="font-hand text-base font-bold text-ink">
                      {tn("plan.scheduleTitle", "预约周期末降级 / 取消续费")}
                    </h4>
                    <p className="mt-0.5 text-xs text-ink-muted">
                      变更将在当前付费周期结束（
                      {planOverview?.plan.currentPeriodEnd
                        ? formatShortMonthDayTime(planOverview.plan.currentPeriodEnd)
                        : "本周期末"}
                      ）时自动生效，期间不中断师生正常登录与教学。
                    </p>
                  </div>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end">
                  <div className="space-y-1.5">
                    <Label htmlFor="schedule-target-tier" className="text-xs">
                      {tn("plan.scheduleTargetTier", "周期末目标档位")}
                    </Label>
                    <Select
                      value={scheduleTargetTier}
                      onValueChange={(v) => setScheduleTargetTier(v as SchoolPlanCode)}
                    >
                      <SelectTrigger id="schedule-target-tier" className="h-9 text-xs">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="free">校园免费版（停止自动续费）</SelectItem>
                        {currentPlanCode === "campus_pro" ? (
                          <SelectItem value="campus_standard">智慧校园标准版</SelectItem>
                        ) : null}
                      </SelectContent>
                    </Select>
                  </div>
                  {scheduleTargetTier !== "free" ? (
                    <div className="space-y-1.5">
                      <Label htmlFor="schedule-target-seats" className="text-xs">
                        {tn("plan.scheduleTargetSeats", "周期末目标席位上限")}
                      </Label>
                      <Input
                        id="schedule-target-seats"
                        type="number"
                        min={100}
                        max={5000}
                        value={scheduleTargetSeats}
                        onChange={(e) => setScheduleTargetSeats(e.target.value)}
                        className="h-9 text-xs"
                      />
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center justify-end gap-2 sm:col-start-3">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      onClick={() => setScheduleDialogOpen(false)}
                    >
                      {tn("plan.cancel", "取消")}
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={submittingSchedule}
                      data-testid="confirm-schedule-change-btn"
                      onClick={() => void handleSchedulePlanChange()}
                    >
                      {submittingSchedule
                        ? tn("plan.submitting", "提交中...")
                        : tn("plan.confirmSchedule", "确认预约变更")}
                    </Button>
                  </div>
                </div>
              </div>
            ) : null}

            {/* 试用 ≤7 天到期倒计时横幅 */}
            {trialCountdownDays !== null ? (
              <div
                role="status"
                data-testid="admin-trial-countdown-banner"
                className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-marker bg-paper-shade/60 p-3.5 text-xs text-ink"
              >
                <div className="flex items-start gap-2">
                  <Clock className="mt-0.5 size-4 shrink-0 text-marker" />
                  <p className="leading-relaxed">
                    当前校园试用期剩余{" "}
                    <span className="font-mono font-bold tabular-nums">{trialCountdownDays}</span>{" "}
                    天（截止 {formatShortMonthDayTime(planOverview?.plan.trialEndsAt || "")}
                    ）。到期后存量师生登录与教学不受影响，但新增师生入班将被锁定，建议提前完成正式订阅。
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={!recommendedPaidTier}
                  onClick={() => openCheckoutForTier(recommendedPaidTier)}
                >
                  提前升级正式版
                </Button>
              </div>
            ) : null}

            {/* 过期/暂停续费引导横幅 */}
            {statusMeta.needsRenewal && statusMeta.bannerMessage ? (
              <div
                role="alert"
                data-testid="admin-plan-expiry-banner"
                className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-red/40 bg-paper-shade/60 p-3.5 text-xs text-ink"
              >
                <div className="flex items-start gap-2">
                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-red" />
                  <p className="leading-relaxed">{statusMeta.bannerMessage}</p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={!recommendedPaidTier}
                  onClick={() => openCheckoutForTier(recommendedPaidTier)}
                >
                  立即续费 / 升级
                </Button>
              </div>
            ) : null}

            {/* 已预约期末降级/取消续费横幅 */}
            {hasScheduledChange ? (
              <div
                role="status"
                data-testid="admin-scheduled-change-banner"
                className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-line bg-paper-shade/60 p-3.5 text-xs text-ink"
              >
                <div className="flex items-start gap-2">
                  <CalendarClock className="mt-0.5 size-4 shrink-0 text-ink-you" />
                  <p className="leading-relaxed">
                    已预约在当前周期结束（
                    {planOverview?.plan.currentPeriodEnd
                      ? formatShortMonthDayTime(planOverview.plan.currentPeriodEnd)
                      : "本周期末"}
                    ）时变更为「{planCodeLabelZh(planOverview?.plan.scheduledPlanTier)}」
                    {planOverview?.plan.scheduledSeatLimit
                      ? `（${planOverview.plan.scheduledSeatLimit} 席位）`
                      : ""}
                    。变更生效前，本校全部现有席位与 AI 额度不受影响。
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={revokingSchedule}
                  data-testid="revoke-scheduled-change-btn"
                  onClick={() => void handleRevokeScheduledChange()}
                >
                  <RotateCcw className="size-3.5" />
                  <span>
                    {revokingSchedule
                      ? tn("plan.revoking", "撤销中...")
                      : tn("plan.revokeSchedule", "撤销预约")}
                  </span>
                </Button>
              </div>
            ) : null}

            {/* 托管收银台等待支付回调横幅 */}
            {pollingOrder ? (
              <div
                role="status"
                data-testid="admin-pending-checkout-banner"
                className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-ink-you/40 bg-paper-shade/60 p-3.5 text-xs text-ink"
              >
                <div className="flex items-start gap-2">
                  <CreditCard className="mt-0.5 size-4 shrink-0 text-ink-you" />
                  <p className="leading-relaxed">
                    订单 <span className="font-mono font-semibold">{pollingOrder.orderNo}</span>{" "}
                    {pollingOrder.isSandbox
                      ? "处于沙盒测试模式，请点击右侧按钮显式触发签名回调确认支付。"
                      : "正在等待托管收银台支付完成并接收异步 Webhook 验签回调（每 3 秒自动刷新状态）。"}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {pollingOrder.checkoutUrl && !pollingOrder.isSandbox ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="reopen-school-checkout-btn"
                      onClick={() => {
                        if (!pollTimerRef.current) {
                          startOrderPolling(
                            pollingOrder.orderId,
                            pollingOrder.orderNo,
                            pollingOrder.checkoutUrl,
                            pollingOrder.planName,
                          );
                        }
                        setCheckoutPreviewOpen(true);
                      }}
                    >
                      <CreditCard className="size-3.5" />
                      <span>{tn("plan.reopenCheckout", "重新打开收银台")}</span>
                    </Button>
                  ) : null}
                  {pollingOrder.isSandbox ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={busyOrderId === pollingOrder.orderId}
                      data-testid="sandbox-confirm-pending-order-btn"
                      onClick={() => {
                        const target = orders.find((o) => o.id === pollingOrder.orderId);
                        if (target) {
                          void handleCompletePendingOnlineOrder(target);
                        }
                      }}
                    >
                      {tn("plan.sandboxConfirm", "沙盒支付确认")}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* 席位 & 当日 Token 进度条 + 估算成本 */}
            <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
              <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-ink-muted">
                    <Users className="size-3.5" />
                    <span>{tn("plan.activeSeatsLabel", "活跃师生席位（硬上限保护）")}</span>
                  </span>
                  <span className="font-mono font-semibold text-ink tabular-nums">
                    {activeSeats} / {maxSeats} ({seatsPct}%)
                  </span>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-paper-shade">
                  <div
                    className={
                      seatsPct >= 90
                        ? "h-full rounded-full bg-red"
                        : "h-full rounded-full bg-green"
                    }
                    style={{ width: `${seatsPct}%` }}
                  />
                </div>
              </div>

              <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 text-xs">
                <div className="flex items-center justify-between">
                  <span className="flex items-center gap-1.5 text-ink-muted">
                    <Sparkles className="size-3.5" />
                    <span>{tn("plan.todayAiQuota", "今日平台 AI 额度")}</span>
                  </span>
                  <span className="font-mono font-semibold text-ink tabular-nums">
                    {todayTokens.toLocaleString()} /{" "}
                    {dailyBudget > 0 ? dailyBudget.toLocaleString() : "∞"}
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
                <span className="text-ink-muted">
                  {tn("plan.costAndPending", "周期估算成本 & 待审批扩容")}
                </span>
                <div className="flex items-baseline justify-between pt-1">
                  <span className="font-mono text-base font-bold text-ink tabular-nums">
                    {formatEstimatedUsd(usageReport?.summary?.estimatedCostMicros)}
                  </span>
                  <Badge variant={pendingRequests.length > 0 ? "destructive" : "secondary"}>
                    {tn("plan.pendingCount", "待审批 {count} 条", {
                      count: pendingRequests.length,
                    })}
                  </Badge>
                </div>
              </div>
            </div>

            <Separator />

            {/* 2. 透明四档定价矩阵（严格以服务端 /api/admin/ai/billing/catalog 为单一事实来源） */}
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h4 className="font-hand text-base font-bold text-ink">
                    {tn("plan.pricingTitle", "透明校园套餐方案")}
                  </h4>
                  <p className="text-xs text-ink-muted">
                    {tn(
                      "plan.pricingSubtitle",
                      "所有档位与单价均实时同步自服务端计费目录；升档/增席自动按剩余天数折算差价",
                    )}
                  </p>
                </div>
                <div className="inline-flex items-center gap-1 rounded-sm border border-line-soft bg-paper-shade/40 p-1">
                  <Button
                    type="button"
                    size="sm"
                    variant={billingCycle === "monthly" ? "default" : "ghost"}
                    data-testid="billing-cycle-monthly"
                    onClick={() => setBillingCycle("monthly")}
                  >
                    {tn("plan.cycleMonthly", "按月计费")}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={billingCycle === "annual" ? "default" : "ghost"}
                    data-testid="billing-cycle-annual"
                    onClick={() => setBillingCycle("annual")}
                  >
                    {tn("plan.cycleAnnual", "按年计费（8 折）")}
                  </Button>
                </div>
              </div>

              {catalogError && pricingTiers.length === 0 ? (
                <div
                  role="alert"
                  data-testid="billing-catalog-error"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-red/40 bg-paper-shade/50 p-4 text-xs text-ink"
                >
                  <div className="flex items-center gap-2">
                    <AlertTriangle className="size-4 text-red" />
                    <span>{catalogError}</span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    data-testid="retry-billing-catalog-btn"
                    onClick={() => void loadData()}
                  >
                    <RefreshCw className="size-3.5" />
                    <span>{tn("plan.reloadCatalog", "重新加载定价目录")}</span>
                  </Button>
                </div>
              ) : catalogLoading && pricingTiers.length === 0 ? (
                <div
                  data-testid="billing-catalog-loading"
                  className="rounded-sm border border-line-soft bg-paper-shade/30 p-6 text-center text-xs text-ink-muted"
                >
                  {tn("plan.loadingCatalog", "正在从服务端同步校园套餐定价目录...")}
                </div>
              ) : (
                <div
                  className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-4"
                  data-testid="admin-pricing-tiers-grid"
                >
                  {pricingTiers.map((tier) => {
                    const isCurrent = tier.planCode === currentPlanCode;
                    const unitCents =
                      billingCycle === "annual"
                        ? tier.annualPricePerSeatCents
                        : tier.monthlyPricePerSeatCents;
                    return (
                      <div
                        key={tier.planCode}
                        data-testid={`pricing-tier-${tier.planCode}`}
                        className={
                          tier.recommended
                            ? "flex flex-col justify-between space-y-3 rounded-sm border-2 border-ink-you bg-paper-shade/35 p-4"
                            : "flex flex-col justify-between space-y-3 rounded-sm border border-line-soft bg-paper-shade/20 p-4"
                        }
                      >
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-hand text-base font-bold text-ink">
                              {tier.planName}
                            </span>
                            {tier.recommended ? (
                              <Badge variant="secondary">主力推荐</Badge>
                            ) : isCurrent ? (
                              <Badge variant="outline">当前方案</Badge>
                            ) : null}
                          </div>
                          <p className="text-xs leading-relaxed text-ink-muted">{tier.tagline}</p>
                          <div className="flex items-baseline gap-1 pt-1">
                            <span className="font-mono text-xl font-bold text-ink tabular-nums">
                              {unitCents === 0 ? "¥0" : formatCnyFromCents(unitCents)}
                            </span>
                            <span className="text-xs text-ink-muted">
                              {unitCents === 0 ? "/ 免费" : "/ 席位 / 月"}
                            </span>
                          </div>
                          <ul className="space-y-1.5 pt-1 text-xs text-ink">
                            {tier.features.map((feat) => (
                              <li key={feat} className="flex items-start gap-1.5">
                                <Check className="mt-0.5 size-3.5 shrink-0 text-green" />
                                <span>{feat}</span>
                              </li>
                            ))}
                          </ul>
                        </div>

                        <div className="pt-2">
                          {tier.requiresCheckout ? (
                            <Button
                              type="button"
                              size="sm"
                              variant={tier.recommended ? "default" : "outline"}
                              className="w-full"
                              data-testid={`upgrade-tier-btn-${tier.planCode}`}
                              onClick={() => openCheckoutForTier(tier)}
                            >
                              <CreditCard className="size-3.5" />
                              <span>{isCurrent ? "加购席位 / 续费" : "立即升级 / 对公采购"}</span>
                            </Button>
                          ) : (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="w-full"
                              disabled
                            >
                              {isCurrent ? "当前生效档位" : "基础免费/试用档位"}
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            <Separator />

            {/* 当前套餐内合规微调：仅允许调整每日默认 AI 额度 */}
            <div
              className="grid grid-cols-1 gap-3 sm:grid-cols-3"
              data-testid="admin-inplan-quota-bar"
            >
              <div className="space-y-1.5 sm:col-span-2">
                <Label htmlFor="admin-plan-daily-limit">
                  当前已购套餐内每日默认 AI 额度（Tokens · 不涉及席位越权修改）
                </Label>
                <Input
                  id="admin-plan-daily-limit"
                  type="number"
                  min={0}
                  step={50000}
                  value={inPlanDailyLimit}
                  onChange={(e) => setInPlanDailyLimit(e.target.value)}
                />
              </div>
              <div className="flex items-end">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="w-full"
                  disabled={savingPlan}
                  data-testid="admin-save-plan-btn"
                  onClick={() => void handleSaveInPlanDailyLimit()}
                >
                  {savingPlan ? "保存中..." : "保存当前套餐日配额"}
                </Button>
              </div>
            </div>
          </Paper>

          {/* 3. 历史账单、对公采购核验、取消/退款与发票抬头中心 */}
          <Paper
            stock="paper"
            seed="admin-billing-history-paper"
            className="space-y-4 p-5"
            data-testid="admin-billing-history-card"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
                  <Receipt className="size-5 text-ink-you" />
                  <span>历史账单、对公回单与发票抬头</span>
                </h3>
                <p className="text-xs text-ink-muted">
                  查看全部在线结账与对公采购单，支持取消未支付订单、7 天窗口内原路退款与打印电子凭证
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
                <span>刷新账单</span>
              </Button>
            </div>

            {orders.length === 0 ? (
              <Empty seed="admin-billing-orders-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="book" size={56} />
                  <EmptyTitle>暂无历史账单记录</EmptyTitle>
                  <EmptyDescription>
                    点击上方「智慧校园标准版」或「智慧校园旗舰版」发起在线结账或生成对公采购报价单，所有订单与凭证将归档在此。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ScrollCueContainer direction="horizontal">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>订单号 / 报价单号</TableHead>
                      <TableHead>方案与席位</TableHead>
                      <TableHead>结算方式</TableHead>
                      <TableHead>实付金额</TableHead>
                      <TableHead>状态</TableHead>
                      <TableHead className="text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {orders.map((order) => {
                      const busy = busyOrderId === order.id;
                      const canCancel =
                        order.status === "pending_payment" ||
                        order.status === "quote_issued" ||
                        order.status === "proof_rejected";
                      const canRefund = order.status === "paid";
                      const isProofExpanded = proofOrder?.id === order.id;
                      const isRefundExpanded = refundOrder?.id === order.id;
                      return (
                        <Fragment key={order.id}>
                        <TableRow data-testid={`billing-order-row-${order.id}`}>
                          <TableCell className="font-mono text-xs">
                            <div className="font-semibold text-ink">{order.orderNo}</div>
                            {order.quoteNo ? (
                              <div className="text-ink-muted">报价单：{order.quoteNo}</div>
                            ) : null}
                            {order.prorationCreditCents && order.prorationCreditCents > 0 ? (
                              <div className="text-green">
                                含折算抵扣 -{formatCnyFromCents(order.prorationCreditCents)}
                              </div>
                            ) : null}
                          </TableCell>
                          <TableCell className="text-xs">
                            <div className="font-medium text-ink">
                              {order.planName} · {order.seatCount} 席位
                            </div>
                            <div className="text-ink-muted">
                              {order.billingCycle === "annual" ? "按年订阅" : "按月订阅"} ·{" "}
                              {formatShortMonthDayTime(order.createdAt)}
                            </div>
                          </TableCell>
                          <TableCell className="text-xs">
                            <Badge variant="outline">
                              {order.paymentMethod === "corporate_po" ? "对公采购" : "在线结账"}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono text-xs font-semibold tabular-nums">
                            {formatCnyFromCents(order.totalCents)}
                          </TableCell>
                          <TableCell>
                            <div className="space-y-1">
                              {orderStatusBadge(order.status)}
                              {order.status === "proof_submitted" &&
                              order.paymentMethod === "corporate_po" ? (
                                <p
                                  data-testid={`po-awaiting-finance-hint-${order.id}`}
                                  className="max-w-[240px] whitespace-normal text-xs text-ink-muted"
                                >
                                  等待平台财务复核到账
                                </p>
                              ) : null}
                              {order.status === "proof_rejected" &&
                              order.proofRejectionReason ? (
                                <p
                                  data-testid={`po-rejection-reason-${order.id}`}
                                  className="max-w-[240px] whitespace-normal text-xs text-destructive"
                                >
                                  驳回原因：{order.proofRejectionReason}
                                </p>
                              ) : null}
                            </div>
                          </TableCell>
                          <TableCell className="text-right">
                            <div className="flex flex-wrap items-center justify-end gap-1.5">
                              {order.status === "pending_payment" &&
                              order.paymentMethod === "online" ? (
                                isSandboxGateway ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    disabled={busy}
                                    data-testid={`sandbox-pay-btn-${order.id}`}
                                    onClick={() => void handleCompletePendingOnlineOrder(order)}
                                  >
                                    沙盒支付确认
                                  </Button>
                                ) : order.checkoutUrl ? (
                                  <Button
                                    type="button"
                                    size="sm"
                                    disabled={busy}
                                    data-testid={`open-checkout-url-btn-${order.id}`}
                                    onClick={() => {
                                      startOrderPolling(
                                        order.id,
                                        order.orderNo,
                                        order.checkoutUrl,
                                        order.planName,
                                      );
                                      setCheckoutPreviewOpen(true);
                                    }}
                                  >
                                    <CreditCard className="size-3.5" />
                                    <span>前往收银台</span>
                                  </Button>
                                ) : null
                              ) : null}
                              {(order.status === "quote_issued" ||
                                order.status === "proof_rejected") &&
                              order.paymentMethod === "corporate_po" ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={isProofExpanded ? "secondary" : "outline"}
                                  disabled={busy}
                                  data-testid={`upload-proof-btn-${order.id}`}
                                  onClick={() => {
                                    if (isProofExpanded) {
                                      setProofOrder(null);
                                      return;
                                    }
                                    setRefundOrder(null);
                                    setProofOrder(order);
                                    setProofRef(order.paymentProofRef || "");
                                    setProofNote(order.paymentProofNote || "");
                                  }}
                                >
                                  <Upload className="size-3.5" />
                                  <span>
                                    {isProofExpanded
                                      ? "收起回单"
                                      : order.status === "proof_rejected"
                                        ? "重新上传回单"
                                        : "上传回单"}
                                  </span>
                                </Button>
                              ) : null}
                              {canCancel ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busy}
                                  data-testid={`cancel-order-btn-${order.id}`}
                                  onClick={() => void handleCancelOrder(order)}
                                >
                                  <XCircle className="size-3.5" />
                                  <span>取消订单</span>
                                </Button>
                              ) : null}
                              {canRefund ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant={isRefundExpanded ? "secondary" : "outline"}
                                  disabled={busy}
                                  data-testid={`refund-order-btn-${order.id}`}
                                  onClick={() => {
                                    if (isRefundExpanded) {
                                      setRefundOrder(null);
                                      return;
                                    }
                                    setProofOrder(null);
                                    setRefundOrder(order);
                                    setRefundReason("");
                                  }}
                                >
                                  <RotateCcw className="size-3.5" />
                                  <span>{isRefundExpanded ? "收起退款" : "申请退款"}</span>
                                </Button>
                              ) : null}
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busy}
                                data-testid={`view-voucher-btn-${order.id}`}
                                onClick={() => void handleOpenVoucher(order)}
                              >
                                <FileText className="size-3.5" />
                                <span>电子凭证</span>
                              </Button>
                            </div>
                          </TableCell>
                        </TableRow>
                        {isProofExpanded ? (
                          <TableRow
                            data-testid="proof-order-inline-row"
                            className="bg-paper-soft/70 hover:bg-paper-soft/70"
                          >
                            <TableCell colSpan={6} className="p-3.5">
                              <div className="space-y-3">
                                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                  <span className="font-bold text-ink">
                                    上传对公付款回单凭证 · 采购单 {order.orderNo}（应付{" "}
                                    {formatCnyFromCents(order.totalCents)}）
                                  </span>
                                </div>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end">
                                  <div className="space-y-1 sm:col-span-5">
                                    <Label htmlFor={`po-proof-ref-${order.id}`} className="text-xs">
                                      银行回单流水号 / 凭证编号 *
                                    </Label>
                                    <Input
                                      id={`po-proof-ref-${order.id}`}
                                      value={proofRef}
                                      onChange={(e) => setProofRef(e.target.value)}
                                      placeholder="例如：ICBC-20261228-998811"
                                      className="h-8 text-xs"
                                    />
                                  </div>
                                  <div className="space-y-1 sm:col-span-4">
                                    <Label htmlFor={`po-proof-note-${order.id}`} className="text-xs">
                                      备注说明（选填）
                                    </Label>
                                    <Input
                                      id={`po-proof-note-${order.id}`}
                                      value={proofNote}
                                      onChange={(e) => setProofNote(e.target.value)}
                                      placeholder="例如：学校财务处已完成公对公转账"
                                      className="h-8 text-xs"
                                    />
                                  </div>
                                  <div className="flex items-center justify-end gap-2 sm:col-span-3">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() => setProofOrder(null)}
                                    >
                                      取消
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      disabled={submittingProof}
                                      data-testid="confirm-proof-order-btn"
                                      onClick={() => void handleSubmitCorporateProof()}
                                    >
                                      {submittingProof ? "提交中..." : "提交回单凭证"}
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            </TableCell>
                          </TableRow>
                        ) : null}
                        {isRefundExpanded ? (
                          <TableRow
                            data-testid="refund-order-inline-row"
                            className="bg-paper-soft/70 hover:bg-paper-soft/70"
                          >
                            <TableCell colSpan={6} className="p-3.5">
                              <div className="space-y-2.5">
                                <div className="text-xs text-ink-soft">
                                  <span className="font-bold text-ink">
                                    申请学校账单原路退款 · 订单 {order.orderNo}（实付{" "}
                                    {formatCnyFromCents(order.totalCents)}）
                                  </span>
                                  ：退款完成后关联电子凭证将自动作废，且本校套餐将回退为基础版（存量师生登录与教学数据不受影响）。
                                </div>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-12 sm:items-end">
                                  <div className="space-y-1 sm:col-span-8">
                                    <Label htmlFor={`refund-order-reason-${order.id}`} className="text-xs">
                                      退款原因说明
                                    </Label>
                                    <Input
                                      id={`refund-order-reason-${order.id}`}
                                      value={refundReason}
                                      onChange={(e) => setRefundReason(e.target.value)}
                                      placeholder="例如：采购计划调整，申请 7 天窗口内原路退款"
                                      className="h-8 text-xs"
                                    />
                                  </div>
                                  <div className="flex items-center justify-end gap-2 sm:col-span-4">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      onClick={() => setRefundOrder(null)}
                                    >
                                      取消
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="destructive"
                                      disabled={submittingRefund}
                                      data-testid="confirm-refund-order-btn"
                                      onClick={() => void handleConfirmRefund()}
                                    >
                                      {submittingRefund ? "退款处理中..." : "确认发起原路退款"}
                                    </Button>
                                  </div>
                                </div>
                              </div>
                            </TableCell>
                          </TableRow>
                        ) : null}
                        </Fragment>
                      );
                    })}
                  </TableBody>
                </Table>
              </ScrollCueContainer>
            )}

            <Separator />

            {/* 学校发票抬头管理 */}
            <div className="space-y-3" data-testid="admin-invoice-profile-form">
              <div className="flex items-center gap-2">
                <Building2 className="size-4 text-ink-you" />
                <h4 className="font-hand text-base font-bold text-ink">学校发票抬头与收票信息</h4>
              </div>
              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="space-y-1.5">
                  <Label htmlFor="invoice-title">单位/学校抬头</Label>
                  <Input
                    id="invoice-title"
                    value={invoiceTitle}
                    onChange={(e) => setInvoiceTitle(e.target.value)}
                    placeholder="例如：北京市示范实验中学"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="invoice-tax-id">统一社会信用代码 / 税号</Label>
                  <Input
                    id="invoice-tax-id"
                    value={invoiceTaxId}
                    onChange={(e) => setInvoiceTaxId(e.target.value)}
                    placeholder="18 位纳税人识别号"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="invoice-type">发票类型</Label>
                  <Select
                    value={invoiceType}
                    onValueChange={(v) => setInvoiceType(v as InvoiceType)}
                  >
                    <SelectTrigger id="invoice-type">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="vat_normal">增值税普通发票</SelectItem>
                      <SelectItem value="vat_special">增值税专用发票</SelectItem>
                      <SelectItem value="electronic_receipt">电子收据凭证</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="invoice-bank">开户行（专票选填）</Label>
                  <Input
                    id="invoice-bank"
                    value={invoiceBankName}
                    onChange={(e) => setInvoiceBankName(e.target.value)}
                    placeholder="例如：中国工商银行北京分行"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="invoice-bank-account">对公银行账号（选填）</Label>
                  <Input
                    id="invoice-bank-account"
                    value={invoiceBankAccount}
                    onChange={(e) => setInvoiceBankAccount(e.target.value)}
                    placeholder="银行账号"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="invoice-email">电子发票接收邮箱</Label>
                  <Input
                    id="invoice-email"
                    type="email"
                    value={invoiceEmail}
                    onChange={(e) => setInvoiceEmail(e.target.value)}
                    placeholder="finance@school.edu.cn"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="w-full max-w-md space-y-1.5">
                  <Label htmlFor="invoice-address-phone">注册地址与联系电话（选填）</Label>
                  <Input
                    id="invoice-address-phone"
                    value={invoiceAddressPhone}
                    onChange={(e) => setInvoiceAddressPhone(e.target.value)}
                    placeholder="例如：海淀区中关村大街 1 号 010-88888888"
                  />
                </div>
                <Button
                  type="button"
                  size="sm"
                  disabled={savingInvoice}
                  data-testid="admin-save-invoice-btn"
                  onClick={() => void handleSaveInvoiceProfile()}
                >
                  {savingInvoice ? "保存中..." : "保存发票抬头"}
                </Button>
              </div>
            </div>
          </Paper>
        </>
      ) : null}

      {/* 4. 成员扩容申请审批卡片 */}
      {showExpansionsSection ? (
        <Paper
          stock="paper"
          rules="none"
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
                            {roleLabelZh(item.requesterRole)} · {formatShortMonthDayTime(item.createdAt)}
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
                    {roleLabelZh(q.role)}：
                    {q.dailyTokenLimit > 0
                      ? `${q.dailyTokenLimit.toLocaleString()} Tokens/日`
                      : "不限额"}
                  </Badge>
                ))}
              </div>
            </div>
          ) : null}
        </Paper>
      ) : null}

      {/* 双轨结账对话框（支持实时按日折算预估与生产无密钥降级对公采购） */}
      {showPlansSection && selectedTier ? (
        <>
          <Dialog open={checkoutOpen} onOpenChange={setCheckoutOpen}>
            <DialogContent className="max-w-lg" data-testid="school-checkout-dialog">
              <DialogHeader>
                <DialogTitle>升级与扩容：{selectedTier.planName}</DialogTitle>
                <DialogDescription>
                  选择购买席位数与结算方式。在线结账将跳转托管收银台并通过异步签名回调激活；对公采购生成正式报价单。
                </DialogDescription>
              </DialogHeader>

              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant={checkoutMethod === "online" ? "default" : "outline"}
                    disabled={!onlineCheckoutEnabled}
                    data-testid="checkout-method-online"
                    onClick={() => setCheckoutMethod("online")}
                  >
                    <CreditCard className="size-3.5" />
                    <span>自助在线结账</span>
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant={checkoutMethod === "corporate_po" ? "default" : "outline"}
                    data-testid="checkout-method-po"
                    onClick={() => setCheckoutMethod("corporate_po")}
                  >
                    <Building2 className="size-3.5" />
                    <span>对公采购报价单</span>
                  </Button>
                </div>

                {!onlineCheckoutEnabled ? (
                  <div
                    role="status"
                    data-testid="online-checkout-unavailable-notice"
                    className="rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted"
                  >
                    当前生产环境尚未配置 Stripe / 支付宝密钥，已自动切换为「对公采购报价单」通道。
                  </div>
                ) : null}

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="checkout-seats-input">
                      购买席位数（{selectedTier.minSeats} ~ {selectedTier.maxAllowedSeats}）
                    </Label>
                    <Input
                      id="checkout-seats-input"
                      type="number"
                      min={selectedTier.minSeats}
                      max={selectedTier.maxAllowedSeats}
                      value={checkoutSeats}
                      onChange={(e) => setCheckoutSeats(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="checkout-cycle-select">计费周期</Label>
                    <Select
                      value={billingCycle}
                      onValueChange={(v) => setBillingCycle(v as BillingCycle)}
                    >
                      <SelectTrigger id="checkout-cycle-select">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="monthly">按月计费</SelectItem>
                        <SelectItem value="annual">按年计费（8 折优惠）</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                </div>

                <div
                  className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 text-xs"
                  data-testid="checkout-proration-summary"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-ink-muted">席位单价</span>
                    <span className="font-mono text-ink tabular-nums">
                      {formatCnyFromCents(effectivePreviewUnitCents)} / 席位 / 月
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-ink-muted">赠送每日平台 AI 额度</span>
                    <span className="font-mono text-ink tabular-nums">
                      {effectivePreviewDailyTokens.toLocaleString()} Tokens / 日
                    </span>
                  </div>
                  {effectivePreviewDiscountCents > 0 ? (
                    <div className="flex items-center justify-between text-green">
                      <span>年付 8 折立省</span>
                      <span className="font-mono tabular-nums">
                        -{formatCnyFromCents(effectivePreviewDiscountCents)}
                      </span>
                    </div>
                  ) : null}
                  {serverPreview?.prorationApplied && serverPreview.prorationCreditCents > 0 ? (
                    <div
                      className="flex items-center justify-between text-green"
                      data-testid="checkout-proration-credit-row"
                    >
                      <span>
                        当前周期剩余 {serverPreview.prorationRemainingDays} 天折算抵扣
                      </span>
                      <span className="font-mono tabular-nums">
                        -{formatCnyFromCents(serverPreview.prorationCreditCents)}
                      </span>
                    </div>
                  ) : null}
                  {serverPreview?.keepPeriodEnd && serverPreview.estimatedPeriodEnd ? (
                    <div className="text-ink-muted">
                      同周期升档/增席，沿用原到期日 {formatShortMonthDayTime(serverPreview.estimatedPeriodEnd)}
                    </div>
                  ) : null}
                  <Separator />
                  <div className="flex items-center justify-between text-sm font-bold text-ink">
                    <span>
                      {previewLoading
                        ? "正在实时计算折算金额..."
                        : serverPreview?.prorationApplied
                          ? "本次应付差额"
                          : `应付总额（${billingCycle === "annual" ? 12 : 1} 个月）`}
                    </span>
                    <span className="font-mono tabular-nums" data-testid="checkout-total-price">
                      {formatCnyFromCents(effectivePreviewTotalCents)}
                    </span>
                  </div>
                </div>
              </div>

              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setCheckoutOpen(false)}>
                  取消
                </Button>
                <Button
                  type="button"
                  disabled={submittingCheckout}
                  data-testid="confirm-school-checkout-btn"
                  onClick={() => void handleConfirmCheckout()}
                >
                  {submittingCheckout
                    ? "处理中..."
                    : checkoutMethod === "online"
                      ? isSandboxGateway
                        ? "创建沙盒待支付订单"
                        : "前往托管收银台"
                      : "生成对公采购报价单"}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>

          {/* 可打印电子凭证/发票预览弹窗 */}
          <Dialog
            open={Boolean(voucherDetail)}
            onOpenChange={(open) => !open && setVoucherDetail(null)}
          >
            <DialogContent className="max-w-lg" data-testid="billing-voucher-dialog">
              <DialogHeader>
                <DialogTitle>校园订阅电子凭证 / 财务收据</DialogTitle>
                <DialogDescription>
                  凭证编号：
                  {voucherDetail?.voucher?.voucherNo ||
                    voucherDetail?.order.quoteNo ||
                    voucherDetail?.order.orderNo}
                </DialogDescription>
              </DialogHeader>
              {voucherDetail ? (
                <div className="space-y-3 rounded-sm border border-line bg-paper p-4 text-xs text-ink">
                  <div className="flex items-center justify-between border-b border-line-soft pb-2">
                    <span className="font-hand text-base font-bold">TriEduOS 校园服务账单凭证</span>
                    <div className="flex items-center gap-1.5">
                      {voucherDetail.voucher?.status === "void" ||
                      voucherDetail.voucher?.status === "voided" ||
                      voucherDetail.order.status === "refunded" ? (
                        <Badge variant="destructive">凭证已作废</Badge>
                      ) : null}
                      {orderStatusBadge(voucherDetail.order.status)}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-ink-muted">订单号：</span>
                      <span className="font-mono">{voucherDetail.order.orderNo}</span>
                    </div>
                    <div>
                      <span className="text-ink-muted">订阅方案：</span>
                      <span>
                        {voucherDetail.order.planName}（{voucherDetail.order.seatCount} 席位）
                      </span>
                    </div>
                    <div>
                      <span className="text-ink-muted">发票抬头：</span>
                      <span>
                        {voucherDetail.voucher?.invoiceTitle ||
                          voucherDetail.invoiceProfile?.title ||
                          "待完善学校发票抬头"}
                      </span>
                    </div>
                    <div>
                      <span className="text-ink-muted">纳税人识别号：</span>
                      <span className="font-mono">
                        {voucherDetail.voucher?.taxId ||
                          voucherDetail.invoiceProfile?.taxId ||
                          "—"}
                      </span>
                    </div>
                    <div>
                      <span className="text-ink-muted">开票类型：</span>
                      <span>
                        {invoiceTypeLabel(
                          voucherDetail.invoiceProfile?.invoiceType || "electronic_receipt",
                        )}
                      </span>
                    </div>
                    <div>
                      <span className="text-ink-muted">实付金额：</span>
                      <span className="font-mono font-bold tabular-nums">
                        {formatCnyFromCents(voucherDetail.order.totalCents)}
                      </span>
                    </div>
                  </div>
                </div>
              ) : null}
              <DialogFooter>
                <Button type="button" variant="outline" onClick={() => setVoucherDetail(null)}>
                  关闭
                </Button>
                <Button type="button" onClick={() => window.print()}>
                  <Printer className="size-3.5" />
                  <span>打印 / 另存为 PDF</span>
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      ) : null}

      {checkoutPreviewMounted && retainedCheckoutPreview ? (
        <Suspense fallback={null}>
          <LazyInAppWebPreviewDialog
            open={Boolean(activeCheckoutPreview)}
            onOpenChange={(nextOpen) => {
              setCheckoutPreviewOpen(nextOpen);
              if (!nextOpen) {
                void syncOrderStatusOnce(retainedCheckoutPreview.orderId);
              }
            }}
            url={retainedCheckoutPreview.checkoutUrl}
            title={
              retainedCheckoutPreview.planName
                ? `学校套餐收银台 · ${retainedCheckoutPreview.planName}`
                : "学校套餐站内收银台"
            }
            subtitle={`订单号 ${retainedCheckoutPreview.orderNo}`}
            mode="checkout"
            testId="school-plan-checkout-dialog"
          />
        </Suspense>
      ) : null}
    </div>
  );
}
