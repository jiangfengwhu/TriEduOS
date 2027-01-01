import { useEffect, useMemo, useState } from "react";
import { AlertCircle, Check, Copy, CreditCard, Globe, Loader2, RotateCcw, ShieldAlert, Video } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  evaluateInAppWebPreviewUrl,
  type WebPreviewBlockReason,
} from "./web-preview-security";

export type InAppWebPreviewMode = "reference" | "conference" | "checkout";

export const WEB_PREVIEW_LOAD_TIMEOUT_MS = 8000;

type WebPreviewLoadState = "loading" | "loaded" | "timeout" | "error";

export interface InAppWebPreviewDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  url: string | null;
  title?: string;
  subtitle?: string;
  mode?: InAppWebPreviewMode;
  testId?: string;
}

function getSecurityBlockCopy(
  reason: WebPreviewBlockReason | undefined,
  mode: InAppWebPreviewMode,
  displayHost: string,
): { badge: string; title: string; detail: string } {
  switch (reason) {
    case "same_origin":
      return {
        badge: "禁止同源嵌入",
        title: "已拦截本站同源地址的外部预览请求",
        detail:
          "为防止沙箱逃逸风险，外部网页预览工作台禁止嵌套加载当前站点同源路径。请直接在应用内导航访问对应页面。",
      };
    case "credentials_not_allowed":
      return {
        badge: "凭据段已拦截",
        title: "已拦截包含账号凭据的链接",
        detail:
          "目标链接中包含内嵌用户名或密码片段，存在安全风险，系统已禁止在站内嵌入加载。",
      };
    case "private_or_ip_host":
      return {
        badge: "内网/IP 已拦截",
        title: "暂不支持在站内嵌入 IP 或本地地址",
        detail:
          mode === "conference"
            ? "线上会议入口仅支持受信任的公网 HTTPS 会议平台域名，请联系教师在站内更新为规范的会议链接。"
            : "安全收银台仅支持受信任的公网 HTTPS 支付网关域名，系统已拦截当前地址。",
      };
    case "untrusted_conference_domain":
      return {
        badge: "非受信任会议域名",
        title: "该会议域名不在学校受信任白名单内",
        detail: `目标站点（${displayHost || "外部站点"}）尚未加入学校认可的线上会议域名白名单。为保障隐私与防屏幕窃取，系统已拦截高权限内嵌；请联系教师在站内更新为受信任会议平台链接，或复制链接自行核验。`,
      };
    case "untrusted_checkout_domain":
      return {
        badge: "非受信任支付域名",
        title: "该支付域名不在受信任收银台白名单内",
        detail: `目标站点（${displayHost || "外部站点"}）不在平台受信任支付网关白名单内，系统已拦截站内收银台加载。请联系学校管理员核实支付通道配置。`,
      };
    case "unsupported_protocol":
    default:
      return {
        badge: "协议受限",
        title: "暂不支持直接内嵌该协议地址",
        detail:
          mode === "conference"
            ? "线上会议仅支持通过安全 HTTPS 协议加载受信任会议平台页面，请联系教师更新会议链接。"
            : mode === "checkout"
              ? "站内收银台仅支持通过安全 HTTPS 协议加载受信任支付网关页面。"
              : "站内网页预览仅支持安全的 http/https 外部网页地址。",
      };
  }
}

export function InAppWebPreviewDialog({
  open,
  onOpenChange,
  url,
  title,
  subtitle,
  mode = "reference",
  testId = "in-app-web-preview-dialog",
}: InAppWebPreviewDialogProps) {
  const resolvedUrl = url?.trim() || "";
  const previewPolicy = useMemo(
    () => evaluateInAppWebPreviewUrl(resolvedUrl, mode),
    [resolvedUrl, mode],
  );
  const safeToEmbed = previewPolicy.allowed;
  const displayHost = previewPolicy.displayHost;
  const securityBlockCopy = useMemo(
    () => getSecurityBlockCopy(previewPolicy.blockReason, mode, displayHost),
    [previewPolicy.blockReason, mode, displayHost],
  );
  const [frameKey, setFrameKey] = useState(0);
  const [loadState, setLoadState] = useState<WebPreviewLoadState>("loading");
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !resolvedUrl) return;
    setLoadState("loading");
    setCopied(false);
    setFrameKey(0);
  }, [open, resolvedUrl]);

  useEffect(() => {
    if (!open || !resolvedUrl || !safeToEmbed || loadState !== "loading") return;
    const timer = window.setTimeout(() => {
      setLoadState("timeout");
    }, WEB_PREVIEW_LOAD_TIMEOUT_MS);
    return () => window.clearTimeout(timer);
  }, [open, resolvedUrl, safeToEmbed, loadState, frameKey]);

  const handleReload = () => {
    setLoadState("loading");
    setFrameKey((k) => k + 1);
  };

  const handleCopyUrl = async () => {
    if (!resolvedUrl) return;
    try {
      await navigator.clipboard.writeText(resolvedUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      // 忽略剪贴板权限受限时的静默回退
    }
  };

  const resolvedTitle =
    title?.trim() ||
    (mode === "conference"
      ? "线上会议站内入口"
      : mode === "checkout"
        ? "站内安全收银台"
        : "站内参考内容预览");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-testid={testId}
        data-layout-mode="workspace"
        className="flex max-h-[92vh] w-[min(96vw,72rem)] max-w-[min(96vw,72rem)] flex-col gap-3 overflow-hidden p-4 sm:p-5"
      >
        <DialogHeader className="shrink-0 space-y-1 pr-8">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              {mode === "conference" ? (
                <Video className="size-4 shrink-0 text-ink-you" />
              ) : mode === "checkout" ? (
                <CreditCard className="size-4 shrink-0 text-ink-you" />
              ) : (
                <Globe className="size-4 shrink-0 text-ink-you" />
              )}
              <DialogTitle className="truncate text-base font-semibold text-ink">
                {resolvedTitle}
              </DialogTitle>
              <Badge variant="outline" className="shrink-0 text-xs">
                {mode === "conference" ? "站内会议" : mode === "checkout" ? "站内支付" : "站内预览"}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              {safeToEmbed ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1 px-2.5 text-xs"
                  data-testid={`${testId}-reload-btn`}
                  onClick={handleReload}
                >
                  <RotateCcw className="size-3.5" />
                  <span>刷新</span>
                </Button>
              ) : null}
              {resolvedUrl ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 gap-1 px-2.5 text-xs"
                  data-testid={`${testId}-copy-btn`}
                  onClick={() => void handleCopyUrl()}
                >
                  {copied ? <Check className="size-3.5 text-green" /> : <Copy className="size-3.5" />}
                  <span>
                    {copied
                      ? "已复制链接"
                      : mode === "conference"
                        ? "复制会议链接"
                        : mode === "checkout"
                          ? "复制支付链接"
                          : "复制链接"}
                  </span>
                </Button>
              ) : null}
            </div>
          </div>
          <DialogDescription className="truncate text-xs text-ink-muted">
            {subtitle ? `${subtitle} · ` : ""}
            {displayHost || "站内安全预览工作台"}
          </DialogDescription>
        </DialogHeader>

        <div className="relative flex min-h-[60vh] flex-1 flex-col overflow-hidden rounded-sm border border-line-soft bg-paper-soft">
          {!resolvedUrl || !safeToEmbed ? (
            <div
              role="alert"
              data-testid={`${testId}-security-blocked`}
              data-block-reason={previewPolicy.blockReason || "empty"}
              className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center"
            >
              <ShieldAlert className="size-8 text-ink-you" />
              <Badge variant="outline" className="text-xs">
                {securityBlockCopy.badge}
              </Badge>
              <div className="max-w-lg space-y-1.5">
                <p className="text-sm font-semibold text-ink">{securityBlockCopy.title}</p>
                <p className="text-xs leading-relaxed text-ink-muted">{securityBlockCopy.detail}</p>
                {resolvedUrl ? (
                  <p className="break-all rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 font-mono text-xs text-ink-soft">
                    {resolvedUrl}
                  </p>
                ) : null}
              </div>
              {resolvedUrl ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid={`${testId}-blocked-copy-btn`}
                  onClick={() => void handleCopyUrl()}
                >
                  {copied ? <Check className="size-3.5 text-green" /> : <Copy className="size-3.5" />}
                  <span>
                    {copied
                      ? "已复制链接"
                      : mode === "conference"
                        ? "复制会议链接"
                        : mode === "checkout"
                          ? "复制支付链接"
                          : "复制链接"}
                  </span>
                </Button>
              ) : null}
            </div>
          ) : (
            <>
              {loadState === "loading" ? (
                <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center bg-paper-soft/80">
                  <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper px-3.5 py-2 text-xs text-ink-soft">
                    <Loader2 className="size-4 animate-spin text-ink-you motion-reduce:animate-none" />
                    <span>
                      {mode === "conference"
                        ? "正在站内连接线上会议..."
                        : mode === "checkout"
                          ? "正在站内加载安全收银台..."
                          : "正在站内加载网页内容..."}
                    </span>
                  </div>
                </div>
              ) : null}
              {loadState === "timeout" || loadState === "error" ? (
                <div
                  role="alert"
                  data-testid={`${testId}-fallback`}
                  data-fallback-reason={loadState}
                  className="absolute inset-0 z-20 flex flex-col items-center justify-center gap-3 bg-paper-soft/95 p-6 text-center"
                >
                  <AlertCircle className="size-8 text-ink-you" />
                  <div className="max-w-lg space-y-1.5">
                    <p className="text-sm font-semibold text-ink">
                      {loadState === "timeout"
                        ? "页面加载超时或目标站点拒绝站内嵌入"
                        : "目标页面无法在站内直接嵌入"}
                    </p>
                    <p className="text-xs leading-relaxed text-ink-muted">
                      {mode === "conference"
                        ? `目标会议站点（${displayHost || "外部站点"}）可能配置了禁止内嵌策略（X-Frame-Options / CSP）或要求使用桌面会议客户端打开。您可以刷新重试，或一键复制会议链接至客户端加入。`
                        : mode === "checkout"
                          ? `支付网关（${displayHost || "外部支付站点"}）可能基于 PCI-DSS 安全策略限制 iframe 内嵌（X-Frame-Options / CSP frame-ancestors），或当前网络连接较慢。您可以点击「刷新重试」，或「一键复制支付链接」后继续完成支付，支付完成后系统将自动同步订单状态。`
                          : `目标站点（${displayHost || "外部站点"}）可能配置了禁止 iframe 内嵌策略（X-Frame-Options / CSP frame-ancestors）或当前网络连接较慢。您可以点击刷新重试，或一键复制链接查看。`}
                    </p>
                    <p className="break-all rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 font-mono text-xs text-ink-soft">
                      {resolvedUrl}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid={`${testId}-fallback-reload-btn`}
                      onClick={handleReload}
                    >
                      <RotateCcw className="size-3.5" />
                      <span>刷新重试</span>
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="default"
                      data-testid={`${testId}-fallback-copy-btn`}
                      onClick={() => void handleCopyUrl()}
                    >
                      {copied ? <Check className="size-3.5" /> : <Copy className="size-3.5" />}
                      <span>
                        {copied
                          ? "已复制链接"
                          : mode === "conference"
                            ? "一键复制会议链接"
                            : mode === "checkout"
                              ? "一键复制支付链接"
                              : "一键复制链接"}
                      </span>
                    </Button>
                  </div>
                </div>
              ) : null}
              <iframe
                key={`${previewPolicy.normalizedUrl}-${frameKey}`}
                src={previewPolicy.normalizedUrl}
                title={resolvedTitle}
                data-testid={`${testId}-iframe`}
                className="h-full min-h-[60vh] w-full flex-1 border-0 bg-paper"
                referrerPolicy="no-referrer"
                allow={previewPolicy.allow}
                sandbox={previewPolicy.sandbox}
                onLoad={() => setLoadState("loaded")}
                onError={() => setLoadState("error")}
              />
            </>
          )}
        </div>

        <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/40 px-3 py-2 text-xs text-ink-muted">
          <span className="truncate font-mono">{resolvedUrl}</span>
          <span className="shrink-0">
            {mode === "conference"
              ? "如遇桌面会议客户端专属链接无法内嵌，可点击上方「复制会议链接」粘贴至会议客户端加入。"
              : mode === "checkout"
                ? "如支付网关因 PCI-DSS 策略限制站内嵌入，可点击上方「复制支付链接」完成支付，支付后系统自动生效。"
                : "若目标站点设置了禁止内嵌策略（X-Frame-Options），可点击上方「复制链接」查看。"}
          </span>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export default InAppWebPreviewDialog;
