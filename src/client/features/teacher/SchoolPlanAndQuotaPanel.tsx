import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Building2,
  Check,
  CheckCircle2,
  Clock,
  CreditCard,
  FileText,
  Printer,
  Receipt,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Upload,
  Users,
  XCircle,
} from "lucide-react";
import type { UserRole } from "@shared/types";
import {
  completeAdminOnlineOrder,
  confirmAdminCorporateOrder,
  createAdminCorporatePO,
  createAdminOnlineCheckout,
  fetchAdminBillingCatalog,
  fetchAdminBillingOrders,
  fetchAdminInvoiceProfile,
  fetchAdminOrderVoucher,
  fetchAdminQuotaExpansionRequests,
  fetchAdminSchoolPlan,
  fetchMyQuotaExpansionRequests,
  reviewAdminQuotaExpansionRequest,
  submitAdminCorporateProof,
  submitQuotaExpansionRequest,
  upsertAdminInvoiceProfile,
  upsertAdminSchoolPlan,
  type AIQuotaPolicy,
  type AIUsageReport,
  type BillingCycle,
  type BillingOrderStatus,
  type BillingPaymentMethod,
  type InvoiceType,
  type MyAIQuotaResponse,
  type QuotaExpansionRequestItem,
  type SchoolBillingOrder,
  type SchoolBillingVoucher,
  type SchoolInvoiceProfile,
  type SchoolPlanCode,
  type SchoolPlanOverviewResponse,
  type SchoolPlanPricingTier,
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
  /** 仅用于测试或离线首屏预注入初始套餐概览 */
  initialPlanOverview?: SchoolPlanOverviewResponse | null;
  /** 仅用于测试或离线首屏预注入初始订单 */
  initialOrders?: SchoolBillingOrder[];
}

export const DEFAULT_PRICING_TIERS: SchoolPlanPricingTier[] = [
  {
    planCode: "free",
    planName: "校园免费版",
    tagline: "适合小型教研组与体验班级，零成本启用基础教学协同",
    monthlyPricePerSeatCents: 0,
    annualPricePerSeatCents: 0,
    minSeats: 10,
    defaultSeats: 60,
    maxAllowedSeats: 60,
    includedDailyTokensPerSeat: 2500,
    defaultDailyTokenLimit: 150000,
    currency: "CNY",
    requiresCheckout: false,
    features: [
      "最多 60 个活跃师生席位",
      "每日 150,000 平台 AI Tokens",
      "班级作业、测验与家校通知基础闭环",
    ],
  },
  {
    planCode: "trial",
    planName: "校园试用版",
    tagline: "14 天全功能试用，快速验证全校 AI 备课与学情诊断",
    monthlyPricePerSeatCents: 0,
    annualPricePerSeatCents: 0,
    minSeats: 20,
    defaultSeats: 200,
    maxAllowedSeats: 200,
    includedDailyTokensPerSeat: 2500,
    defaultDailyTokenLimit: 500000,
    currency: "CNY",
    requiresCheckout: false,
    features: [
      "最多 200 个活跃师生席位（14 天试用）",
      "每日 500,000 平台 AI Tokens",
      "到期后存量师生登录与教学不受影响",
    ],
  },
  {
    planCode: "campus_standard",
    planName: "智慧校园标准版",
    tagline: "面向整校日常教学、AI 批改与家校共育的透明按席位订阅",
    monthlyPricePerSeatCents: 1200,
    annualPricePerSeatCents: 960,
    minSeats: 50,
    defaultSeats: 600,
    maxAllowedSeats: 5000,
    includedDailyTokensPerSeat: 3000,
    defaultDailyTokenLimit: 1800000,
    currency: "CNY",
    requiresCheckout: true,
    recommended: true,
    features: [
      "50 ~ 5,000 席位弹性按需购买，年付享 8 折",
      "每席位每日 3,000 AI Tokens（自动随席位汇总）",
      "支持自助在线结账与对公采购报价/凭证开票",
    ],
  },
  {
    planCode: "campus_pro",
    planName: "智慧校园旗舰版",
    tagline: "适合集团校与重点校，提供高额 AI 算力与专属财务对账支持",
    monthlyPricePerSeatCents: 2400,
    annualPricePerSeatCents: 1920,
    minSeats: 100,
    defaultSeats: 2000,
    maxAllowedSeats: 20000,
    includedDailyTokensPerSeat: 5000,
    defaultDailyTokenLimit: 10000000,
    currency: "CNY",
    requiresCheckout: true,
    features: [
      "100 ~ 20,000 席位大规模部署，年付享 8 折",
      "每席位每日 5,000 AI Tokens，高并发优先保障",
      "增值税专票/普票抬头管理与电子对账凭证",
    ],
  },
];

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
  const seats = Math.max(tier.minSeats, Math.min(tier.maxAllowedSeats, Math.floor(seatCount || tier.defaultSeats)));
  const months = billingCycle === "annual" ? 12 : 1;
  const unitPriceCents =
    billingCycle === "annual" ? tier.annualPricePerSeatCents : tier.monthlyPricePerSeatCents;
  const subtotalCents = tier.monthlyPricePerSeatCents * seats * months;
  const totalCents = unitPriceCents * seats * months;
  const discountCents = Math.max(0, subtotalCents - totalCents);
  const dailyTokenLimit = Math.max(tier.defaultDailyTokenLimit, seats * tier.includedDailyTokensPerSeat);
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
      return <Badge variant="outline">待财务核验</Badge>;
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
  myQuota,
  usageReport,
  quotas,
  guardWrite,
  onRefreshParent,
  initialPlanOverview = null,
  initialOrders = [],
}: SchoolPlanAndQuotaPanelProps) {
  const isAdmin = userRole === "admin";

  // Admin plan & billing state
  const [planOverview, setPlanOverview] = useState<SchoolPlanOverviewResponse | null>(
    initialPlanOverview,
  );
  const [pricingTiers, setPricingTiers] = useState<SchoolPlanPricingTier[]>(DEFAULT_PRICING_TIERS);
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

  // Corporate PO proof upload dialog
  const [proofOrder, setProofOrder] = useState<SchoolBillingOrder | null>(null);
  const [proofRef, setProofRef] = useState("");
  const [proofNote, setProofNote] = useState("");
  const [submittingProof, setSubmittingProof] = useState(false);
  const [busyOrderId, setBusyOrderId] = useState<string | null>(null);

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

  // Teacher (non-admin) state
  const [myRequests, setMyRequests] = useState<QuotaExpansionRequestItem[]>([]);
  const [teacherReason, setTeacherReason] = useState("");
  const [teacherExtraTokens, setTeacherExtraTokens] = useState("100000");
  const [submittingRequest, setSubmittingRequest] = useState(false);

  const loadData = useCallback(async () => {
    setLoadingRequests(true);
    try {
      if (isAdmin) {
        const [planRes, reqRes, catalogRes, ordersRes, invoiceRes] = await Promise.allSettled([
          fetchAdminSchoolPlan(),
          fetchAdminQuotaExpansionRequests("all"),
          fetchAdminBillingCatalog(),
          fetchAdminBillingOrders(),
          fetchAdminInvoiceProfile(),
        ]);
        if (planRes.status === "fulfilled") {
          setPlanOverview(planRes.value);
          setInPlanDailyLimit(String(planRes.value.plan.defaultDailyTokenLimit));
        }
        if (reqRes.status === "fulfilled") {
          setRequests(reqRes.value.requests ?? []);
        }
        if (catalogRes.status === "fulfilled" && catalogRes.value.tiers?.length) {
          setPricingTiers(catalogRes.value.tiers);
        }
        if (ordersRes.status === "fulfilled") {
          setOrders(ordersRes.value.orders ?? []);
        }
        if (invoiceRes.status === "fulfilled" && invoiceRes.value.invoiceProfile) {
          const prof = invoiceRes.value.invoiceProfile;
          setInvoiceTitle(prof.title || "");
          setInvoiceTaxId(prof.taxId || "");
          setInvoiceType(prof.invoiceType || "vat_normal");
          setInvoiceBankName(prof.bankName || "");
          setInvoiceBankAccount(prof.bankAccount || "");
          setInvoiceAddressPhone(prof.addressPhone || "");
          setInvoiceEmail(prof.recipientEmail || "");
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

  const selectedTier = useMemo(
    () =>
      pricingTiers.find((t) => t.planCode === selectedTierCode) ??
      pricingTiers.find((t) => t.planCode === "campus_standard") ??
      DEFAULT_PRICING_TIERS[2],
    [pricingTiers, selectedTierCode],
  );

  const checkoutPreview = useMemo(
    () => calculateSchoolOrderPreview(selectedTier, billingCycle, Number.parseInt(checkoutSeats, 10)),
    [selectedTier, billingCycle, checkoutSeats],
  );

  const openCheckoutForTier = (tier: SchoolPlanPricingTier) => {
    if (!isAdmin || !guardWrite("发起学校套餐升级与结账")) return;
    setSelectedTierCode(tier.planCode);
    const currentSeats = planOverview?.activeSeats ?? 0;
    const suggestedSeats = Math.max(tier.defaultSeats, tier.minSeats, currentSeats);
    setCheckoutSeats(String(Math.min(tier.maxAllowedSeats, suggestedSeats)));
    setCheckoutMethod("online");
    setCheckoutOpen(true);
  };

  const handleConfirmCheckout = async () => {
    if (!isAdmin || !guardWrite("提交学校套餐订单")) return;
    const seats = Number.parseInt(checkoutSeats, 10);
    if (!Number.isInteger(seats) || seats < selectedTier.minSeats || seats > selectedTier.maxAllowedSeats) {
      toast.error(`席位数须在 ${selectedTier.minSeats} ~ ${selectedTier.maxAllowedSeats} 之间`);
      return;
    }
    setSubmittingCheckout(true);
    try {
      if (checkoutMethod === "online") {
        const res = await createAdminOnlineCheckout({
          planCode: selectedTier.planCode,
          billingCycle,
          seatCount: seats,
          autoComplete: true,
        });
        toast.success(
          `订单 ${res.order.orderNo} 支付成功，${selectedTier.planName}（${seats} 席位）已实时生效`,
        );
        setCheckoutOpen(false);
        await loadData();
        await onRefreshParent();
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
      toast.success(`订单 ${order.orderNo} 已完成支付并激活学校套餐`);
      await loadData();
      await onRefreshParent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "支付确认失败");
    } finally {
      setBusyOrderId(null);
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
      toast.success("已提交对公付款回单，请确认到账以激活套餐");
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

  const handleConfirmCorporateOrder = async (order: SchoolBillingOrder) => {
    if (!isAdmin || !guardWrite("确认对公采购单到账")) return;
    setBusyOrderId(order.id);
    try {
      await confirmAdminCorporateOrder(order.id);
      toast.success(`对公采购单 ${order.orderNo} 已确认到账，学校套餐与席位已自动生效`);
      await loadData();
      await onRefreshParent();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "确认对公到账失败");
    } finally {
      setBusyOrderId(null);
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
        status: (currentPlan?.status as "active" | "trialing" | "expired" | "suspended") || "trialing",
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

  // ==================== 学校管理员视图：套餐与计费账单中心 + 扩容审批队列 ====================
  const activeSeats = planOverview?.activeSeats ?? 0;
  const maxSeats = planOverview?.plan.maxSeats ?? 200;
  const seatsPct = maxSeats > 0 ? Math.min(100, Math.round((activeSeats / maxSeats) * 100)) : 0;

  const todayTokens = planOverview?.todayPlatformTokens ?? 0;
  const dailyBudget = planOverview?.plan.defaultDailyTokenLimit ?? 500000;
  const tokenPct =
    dailyBudget > 0 ? Math.min(100, Math.round((todayTokens / dailyBudget) * 100)) : 0;

  const statusMeta = getPlanStatusMeta(planOverview?.plan.status);
  const currentPlanCode = (planOverview?.plan.planCode || "trial") as SchoolPlanCode;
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
              <span>学校套餐与账单中心</span>
            </h3>
            <p className="text-xs text-ink-muted">
              透明校园按席位定价、自助在线结账与对公采购开票闭环（本校数据严格隔离，席位超限服务端硬拦截）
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
                <span>周期至 {formatShortDate(planOverview.plan.currentPeriodEnd)}</span>
              </Badge>
            ) : planOverview?.plan.trialEndsAt ? (
              <Badge variant="outline" className="gap-1">
                <Clock className="size-3" />
                <span>试用截止 {formatShortDate(planOverview.plan.trialEndsAt)}</span>
              </Badge>
            ) : null}
          </div>
        </div>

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
              onClick={() => openCheckoutForTier(pricingTiers[2] ?? DEFAULT_PRICING_TIERS[2])}
            >
              立即续费 / 升级
            </Button>
          </div>
        ) : null}

        {/* 席位 & 当日 Token 进度条 + 估算成本 */}
        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 text-xs">
            <div className="flex items-center justify-between">
              <span className="flex items-center gap-1.5 text-ink-muted">
                <Users className="size-3.5" />
                <span>活跃师生席位（硬上限保护）</span>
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

        {/* 2. 透明四档定价矩阵与月付/年付切换 */}
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="font-hand text-base font-bold text-ink">透明校园套餐方案</h4>
              <p className="text-xs text-ink-muted">
                套餐升级与席位扩容均通过规范订单与财务凭证生效，不支持未经结账越权修改席位上限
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
                按月计费
              </Button>
              <Button
                type="button"
                size="sm"
                variant={billingCycle === "annual" ? "default" : "ghost"}
                data-testid="billing-cycle-annual"
                onClick={() => setBillingCycle("annual")}
              >
                按年计费（8 折）
              </Button>
            </div>
          </div>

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
                      <span className="font-hand text-base font-bold text-ink">{tier.planName}</span>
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
                      <Button type="button" size="sm" variant="outline" className="w-full" disabled>
                        {isCurrent ? "当前生效档位" : "基础免费/试用档位"}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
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

      {/* 3. 历史账单、对公采购核验与发票抬头中心 */}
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
              查看全部在线结账与对公采购单，上传银行打款回单、一键确认到账并打印电子收据/发票凭证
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
                  return (
                    <TableRow key={order.id} data-testid={`billing-order-row-${order.id}`}>
                      <TableCell className="font-mono text-xs">
                        <div className="font-semibold text-ink">{order.orderNo}</div>
                        {order.quoteNo ? (
                          <div className="text-ink-muted">报价单：{order.quoteNo}</div>
                        ) : null}
                      </TableCell>
                      <TableCell className="text-xs">
                        <div className="font-medium text-ink">
                          {order.planName} · {order.seatCount} 席位
                        </div>
                        <div className="text-ink-muted">
                          {order.billingCycle === "annual" ? "按年订阅" : "按月订阅"} ·{" "}
                          {formatShortDate(order.createdAt)}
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
                      <TableCell>{orderStatusBadge(order.status)}</TableCell>
                      <TableCell className="text-right">
                        <div className="flex items-center justify-end gap-1.5">
                          {order.status === "pending_payment" && order.paymentMethod === "online" ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy}
                              onClick={() => void handleCompletePendingOnlineOrder(order)}
                            >
                              完成支付
                            </Button>
                          ) : null}
                          {order.status === "quote_issued" && order.paymentMethod === "corporate_po" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              disabled={busy}
                              data-testid={`upload-proof-btn-${order.id}`}
                              onClick={() => {
                                setProofOrder(order);
                                setProofRef(order.paymentProofRef || "");
                                setProofNote(order.paymentProofNote || "");
                              }}
                            >
                              <Upload className="size-3.5" />
                              <span>上传回单</span>
                            </Button>
                          ) : null}
                          {order.status === "proof_submitted" && order.paymentMethod === "corporate_po" ? (
                            <Button
                              type="button"
                              size="sm"
                              disabled={busy}
                              data-testid={`confirm-po-btn-${order.id}`}
                              onClick={() => void handleConfirmCorporateOrder(order)}
                            >
                              <CheckCircle2 className="size-3.5" />
                              <span>确认到账</span>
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

      {/* 4. 成员扩容申请审批卡片 */}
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

      {/* 双轨结账对话框（在线结账 / 对公采购报价单） */}
      <Dialog open={checkoutOpen} onOpenChange={setCheckoutOpen}>
        <DialogContent className="max-w-lg" data-testid="school-checkout-dialog">
          <DialogHeader>
            <DialogTitle>升级与扩容：{selectedTier.planName}</DialogTitle>
            <DialogDescription>
              选择购买席位数与结算方式。在线结账立即生效；对公采购将生成正式报价单，上传回单并确认到账后自动生效。
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              <Button
                type="button"
                size="sm"
                variant={checkoutMethod === "online" ? "default" : "outline"}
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

            <div className="space-y-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-ink-muted">席位单价</span>
                <span className="font-mono text-ink tabular-nums">
                  {formatCnyFromCents(checkoutPreview.unitPriceCents)} / 席位 / 月
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-ink-muted">赠送每日平台 AI 额度</span>
                <span className="font-mono text-ink tabular-nums">
                  {checkoutPreview.dailyTokenLimit.toLocaleString()} Tokens / 日
                </span>
              </div>
              {checkoutPreview.discountCents > 0 ? (
                <div className="flex items-center justify-between text-green">
                  <span>年付 8 折立省</span>
                  <span className="font-mono tabular-nums">
                    -{formatCnyFromCents(checkoutPreview.discountCents)}
                  </span>
                </div>
              ) : null}
              <Separator />
              <div className="flex items-center justify-between text-sm font-bold text-ink">
                <span>应付总额（{checkoutPreview.months} 个月）</span>
                <span className="font-mono tabular-nums" data-testid="checkout-total-price">
                  {formatCnyFromCents(checkoutPreview.totalCents)}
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
                  ? "立即支付并生效"
                  : "生成对公采购报价单"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 上传对公银行回单弹窗 */}
      <Dialog open={Boolean(proofOrder)} onOpenChange={(open) => !open && setProofOrder(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>上传对公付款回单凭证</DialogTitle>
            <DialogDescription>
              采购单 {proofOrder?.orderNo} · 应付 {formatCnyFromCents(proofOrder?.totalCents)}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1.5">
              <Label htmlFor="po-proof-ref">银行回单流水号 / 凭证编号</Label>
              <Input
                id="po-proof-ref"
                value={proofRef}
                onChange={(e) => setProofRef(e.target.value)}
                placeholder="例如：ICBC-20261228-998811"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="po-proof-note">备注说明（选填）</Label>
              <Input
                id="po-proof-note"
                value={proofNote}
                onChange={(e) => setProofNote(e.target.value)}
                placeholder="例如：学校财务处已完成公对公转账"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setProofOrder(null)}>
              取消
            </Button>
            <Button
              type="button"
              disabled={submittingProof}
              onClick={() => void handleSubmitCorporateProof()}
            >
              {submittingProof ? "提交中..." : "提交回单凭证"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 可打印电子凭证/发票预览弹窗 */}
      <Dialog open={Boolean(voucherDetail)} onOpenChange={(open) => !open && setVoucherDetail(null)}>
        <DialogContent className="max-w-lg" data-testid="billing-voucher-dialog">
          <DialogHeader>
            <DialogTitle>校园订阅电子凭证 / 财务收据</DialogTitle>
            <DialogDescription>
              凭证编号：{voucherDetail?.voucher?.voucherNo || voucherDetail?.order.quoteNo || voucherDetail?.order.orderNo}
            </DialogDescription>
          </DialogHeader>
          {voucherDetail ? (
            <div className="space-y-3 rounded-sm border border-line bg-paper p-4 text-xs text-ink">
              <div className="flex items-center justify-between border-b border-line-soft pb-2">
                <span className="font-hand text-base font-bold">TriEduOS 校园服务账单凭证</span>
                {orderStatusBadge(voucherDetail.order.status)}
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
                    {voucherDetail.voucher?.taxId || voucherDetail.invoiceProfile?.taxId || "—"}
                  </span>
                </div>
                <div>
                  <span className="text-ink-muted">开票类型：</span>
                  <span>
                    {invoiceTypeLabel(voucherDetail.invoiceProfile?.invoiceType || "electronic_receipt")}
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
    </div>
  );
}
