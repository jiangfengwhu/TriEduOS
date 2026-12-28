import { useCallback, useEffect, useMemo, useState } from "react";
import { Lock, Receipt, ShoppingBag, Sparkles } from "lucide-react";
import type { WorkspaceRole } from "@shared/types";
import {
  fetchFamilyAIPackCatalog,
  fetchMyFamilyAIPacks,
  purchaseFamilyAIPack,
  type FamilyAIPackOffer,
  type FamilyAIPackRecord,
} from "@/api";
import { useIsSandbox } from "@/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { toast } from "@/components/ui/sonner";

export const OPEN_FAMILY_AI_PACK_EVENT = "trieduos:open-family-ai-pack";

export interface OpenFamilyAIPackEventDetail {
  studentId?: string | null;
}

export function requestOpenFamilyAIPackDialog(detail?: OpenFamilyAIPackEventDetail): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<OpenFamilyAIPackEventDetail>(OPEN_FAMILY_AI_PACK_EVENT, {
      detail: detail ?? {},
    }),
  );
}

export interface FamilyAIPackDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: WorkspaceRole;
  studentId?: string | null;
  isSandbox?: boolean;
  onPurchased?: (pack: FamilyAIPackRecord) => void;
}

export function FamilyAIPackDialog({
  open,
  onOpenChange,
  role,
  studentId,
  isSandbox: isSandboxProp,
  onPurchased,
}: FamilyAIPackDialogProps) {
  const sandboxFromCtx = useIsSandbox();
  const isSandbox = isSandboxProp ?? sandboxFromCtx;

  const [loading, setLoading] = useState(false);
  const [offers, setOffers] = useState<FamilyAIPackOffer[]>([]);
  const [myPacks, setMyPacks] = useState<FamilyAIPackRecord[]>([]);
  const [purchasingPackCode, setPurchasingPackCode] = useState<string | null>(null);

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
      }
      if (myPacksRes.status === "fulfilled") {
        setMyPacks(myPacksRes.value.packs ?? []);
      }
    } catch {
      // 保留对话框可用
    } finally {
      setLoading(false);
    }
  }, [role]);

  useEffect(() => {
    if (!open || role !== "parent") return;
    void loadFamilyPacks();
  }, [loadFamilyPacks, open, role]);

  const totalRemainingTokens = useMemo(() => {
    return myPacks
      .filter((pack) => pack.status === "active")
      .reduce((sum, pack) => sum + Math.max(0, pack.remainingTokens ?? 0), 0);
  }, [myPacks]);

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
        toast.success(
          `已成功开通「${offer.packName}」（订单 ${res.pack.orderNo}），+${offer.totalTokens.toLocaleString()} Tokens 已实时生效！`,
        );
        setMyPacks((prev) => [res.pack, ...prev]);
        onPurchased?.(res.pack);
        onOpenChange(false);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "开通家庭 AI 加量包失败");
      } finally {
        setPurchasingPackCode(null);
      }
    },
    [isSandbox, onOpenChange, onPurchased, role, studentId],
  );

  // K-12 支付合规红线：绝对禁止在非家长角色界面渲染任何加量包支付弹窗
  if (role !== "parent" || !open) {
    return null;
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid="family-ai-pack-dialog"
        className="max-w-xl space-y-4 p-5"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-lg text-ink">
            <ShoppingBag className="size-4 text-ink-you" />
            <span>家庭 AI 加量包（家长专属 · K-12 合规）</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-muted">
            加量包由家长按需自愿开通，购买后立即生效并与绑定子女共享使用；系统严格禁止未成年学生端拉起支付。
          </DialogDescription>
        </DialogHeader>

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
                    disabled={Boolean(purchasingPackCode)}
                    data-testid={`buy-family-pack-${offer.packCode}`}
                    onClick={() => void handlePurchase(offer)}
                  >
                    {busy ? "开通中..." : "立即开通"}
                  </Button>
                </div>
              );
            })}
          </div>
        )}

        {myPacks.length > 0 ? (
          <div className="space-y-2 border-t border-line-soft pt-3">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-ink">
              <Receipt className="size-3.5 text-ink-you" />
              <span>已购家庭加量包与电子收据</span>
            </div>
            <div className="max-h-40 space-y-1.5 overflow-y-auto">
              {myPacks.map((pack) => (
                <div
                  key={pack.id}
                  data-testid={`family-pack-receipt-${pack.id}`}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-xs"
                >
                  <div>
                    <p className="font-medium text-ink">
                      {pack.packName} · 单号 {pack.orderNo}
                    </p>
                    <p className="font-mono text-ink-muted tabular-nums">
                      剩余 {pack.remainingTokens.toLocaleString()} /{" "}
                      {pack.totalTokens.toLocaleString()} Tokens · 实付 ¥
                      {(pack.priceCents / 100).toFixed(pack.priceCents % 100 === 0 ? 0 : 2)}
                    </p>
                  </div>
                  <Badge variant={pack.status === "active" ? "secondary" : "outline"}>
                    {pack.status === "active" ? "生效中" : pack.status}
                  </Badge>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
