import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import { Check, Copy, Eye, Link2, Lock, Share2, Trash2 } from "lucide-react";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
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
import { useLazyOverlayMount, useRetainedOverlayData } from "@/hooks/use-lazy-overlay-mount";
import {
  buildAbsoluteShareUrl,
  copyTextToClipboard,
  createShareLinkApi,
  formatWeChatAnnouncementText,
  formatWeChatAssignmentText,
  formatWeChatWeeklyReportText,
  listShareLinksApi,
  revokeShareLinkApi,
  type ShareLinkItem,
  type ShareResourceType,
} from "@/lib/wechat-share";

const LazyPublicSharePage = lazy(() =>
  import("./PublicSharePage").then((m) => ({ default: m.PublicSharePage })),
);

export interface ShareLinkDialogTarget {
  resourceType: ShareResourceType;
  resourceId: string;
  title: string;
  body?: string;
  className?: string;
  subject?: string;
  priority?: string;
  dueDate?: string;
  studentName?: string;
  periodLabel?: string;
}

export interface ShareLinkDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  target: ShareLinkDialogTarget | null;
}

function formatShortExpiry(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function ShareLinkDialog({ open, onOpenChange, target }: ShareLinkDialogProps) {
  const [links, setLinks] = useState<ShareLinkItem[]>([]);
  const [loadingLinks, setLoadingLinks] = useState(false);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [expiresInDays, setExpiresInDays] = useState("7");
  const [passcode, setPasscode] = useState("");
  const [lastCreatedPasscode, setLastCreatedPasscode] = useState("");
  const [copiedMode, setCopiedMode] = useState<"wechat" | "url" | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);

  const loadLinks = useCallback(async () => {
    if (!target) return;
    setLoadingLinks(true);
    try {
      const items = await listShareLinksApi({
        resourceType: target.resourceType,
        resourceId: target.resourceId,
      });
      setLinks(items);
    } catch {
      setLinks([]);
    } finally {
      setLoadingLinks(false);
    }
  }, [target]);

  useEffect(() => {
    if (open && target) {
      setPasscode("");
      setLastCreatedPasscode("");
      setCopiedMode(null);
      setPreviewOpen(false);
      void loadLinks();
    }
  }, [open, target, loadLinks]);

  const activeLink = useMemo(() => links.find((l) => l.isActive) ?? null, [links]);
  const retainedActiveLink = useRetainedOverlayData(activeLink);
  const previewDialogOpen = previewOpen && Boolean(activeLink);
  const previewDialogMounted = useLazyOverlayMount(previewDialogOpen);

  const activeShareUrl = useMemo(() => {
    if (!activeLink) return "";
    return buildAbsoluteShareUrl(activeLink.sharePath);
  }, [activeLink]);

  const buildWeChatCopy = useCallback(
    (shareUrl: string, code?: string) => {
      if (!target) return "";
      if (target.resourceType === "announcement") {
        return formatWeChatAnnouncementText({
          title: target.title,
          body: target.body,
          className: target.className,
          priority: target.priority,
          shareUrl,
          passcode: code,
        });
      }
      if (target.resourceType === "assignment") {
        return formatWeChatAssignmentText({
          title: target.title,
          subject: target.subject,
          className: target.className,
          dueDate: target.dueDate,
          summary: target.body,
          shareUrl,
          passcode: code,
        });
      }
      return formatWeChatWeeklyReportText({
        studentName: target.studentName || "孩子",
        periodLabel: target.periodLabel || "本周",
        summary: target.body,
        shareUrl,
        passcode: code,
      });
    },
    [target],
  );

  const ensureLinkAndCopy = async (mode: "wechat" | "url") => {
    if (!target) return;
    setCreating(true);
    try {
      let link = activeLink;
      let usedPasscode = lastCreatedPasscode;
      if (!link) {
        const trimmedCode = passcode.trim();
        link = await createShareLinkApi({
          resourceType: target.resourceType,
          resourceId: target.resourceId,
          expiresInDays: Number(expiresInDays) || 7,
          passcode: trimmedCode || undefined,
        });
        usedPasscode = trimmedCode;
        setLastCreatedPasscode(trimmedCode);
        setLinks((prev) => [link!, ...prev]);
      }
      const shareUrl = buildAbsoluteShareUrl(link.sharePath);
      const text = mode === "wechat" ? buildWeChatCopy(shareUrl, usedPasscode) : shareUrl;
      const ok = await copyTextToClipboard(text);
      if (ok) {
        setCopiedMode(mode);
        toast.success(
          mode === "wechat"
            ? "已复制微信群通知文案（含免登录链接），可直接粘贴到家长群"
            : "已复制免登录分享链接",
        );
      } else {
        toast.error("复制失败，请手动选中链接复制");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "生成分享链接失败");
    } finally {
      setCreating(false);
    }
  };

  const handleCreateNewLink = async () => {
    if (!target) return;
    setCreating(true);
    try {
      const trimmedCode = passcode.trim();
      const created = await createShareLinkApi({
        resourceType: target.resourceType,
        resourceId: target.resourceId,
        expiresInDays: Number(expiresInDays) || 7,
        passcode: trimmedCode || undefined,
      });
      setLastCreatedPasscode(trimmedCode);
      setLinks((prev) => [created, ...prev]);
      toast.success("已生成新的免登录只读分享链接");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "生成分享链接失败");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (linkId: string) => {
    setRevokingId(linkId);
    try {
      await revokeShareLinkApi(linkId);
      setLinks((prev) => prev.filter((item) => item.id !== linkId));
      toast.success("已撤销该分享链接，外部打开将立即失效");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "撤销链接失败");
    } finally {
      setRevokingId(null);
    }
  };

  const resourceLabel =
    target?.resourceType === "announcement"
      ? "班级公告（支持家长免登录一键确认收到）"
      : target?.resourceType === "assignment"
        ? "作业单（仅展示题目与截止时间，不含答案与成绩）"
        : "成长周报（仅展示当前孩子脱敏总结，不含排名）";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Share2 className="size-4 text-ink" />
            <span>微信群分享与免登录链接</span>
          </DialogTitle>
          <DialogDescription>
            {target?.title ? `「${target.title}」 · ${resourceLabel}` : resourceLabel}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {/* 一键复制主操作 */}
          <div className="rounded-lg border border-hair bg-desk p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-ink">一键复制到微信群</span>
              <Badge variant="outline">
                {activeLink ? `有效至 ${formatShortExpiry(activeLink.expiresAt)}` : "点击自动生成 7 天链接"}
              </Badge>
            </div>
            <p className="text-xs text-ink-muted">
              自动组装结构化微信群文案{target?.resourceType === "announcement" ? "（含接龙提示与免登录回执链接）" : "（含免登录只读卡片链接）"}，未注册家长在微信内点开即可查看。
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                type="button"
                disabled={creating || !target}
                onClick={() => void ensureLinkAndCopy("wechat")}
                className="flex-1"
              >
                {copiedMode === "wechat" ? (
                  <Check className="mr-1.5 size-4" />
                ) : (
                  <Copy className="mr-1.5 size-4" />
                )}
                {creating ? "生成中..." : "复制微信群文案"}
              </Button>
              <Button
                type="button"
                variant="outline"
                disabled={creating || !target}
                onClick={() => void ensureLinkAndCopy("url")}
              >
                {copiedMode === "url" ? (
                  <Check className="mr-1.5 size-4" />
                ) : (
                  <Link2 className="mr-1.5 size-4" />
                )}
                仅复制链接
              </Button>
            </div>
            {activeShareUrl && activeLink ? (
              <div className="flex items-center justify-between gap-2 rounded border border-hair bg-paper px-3 py-1.5 text-xs text-ink-muted">
                <span className="truncate font-mono">{activeShareUrl}</span>
                <button
                  type="button"
                  data-testid="share-link-in-app-preview-btn"
                  onClick={() => setPreviewOpen(true)}
                  className="inline-flex shrink-0 items-center gap-1 text-ink underline-offset-2 hover:underline"
                >
                  <Eye className="size-3.5" />
                  <span>站内预览</span>
                </button>
              </div>
            ) : null}
          </div>

          <Separator />

          {/* 生成新链接配置（有效期与可选口令） */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="share-expiry-select">链接有效期</Label>
              <Select value={expiresInDays} onValueChange={setExpiresInDays}>
                <SelectTrigger id="share-expiry-select">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="3">3 天</SelectItem>
                  <SelectItem value="7">7 天（推荐）</SelectItem>
                  <SelectItem value="14">14 天</SelectItem>
                  <SelectItem value="30">30 天（最长）</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="share-passcode-optional">访问口令（选填）</Label>
              <Input
                id="share-passcode-optional"
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="4-16 位，留空则直接查看"
                maxLength={16}
              />
            </div>
          </div>

          <div className="flex justify-end">
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={creating || !target}
              onClick={() => void handleCreateNewLink()}
            >
              生成新链接
            </Button>
          </div>

          {/* 有效链接列表与撤销 */}
          <div className="space-y-2">
            <p className="text-xs font-medium text-ink-muted">
              当前有效分享链接（{links.length}）
            </p>
            {loadingLinks ? (
              <p className="text-xs text-ink-muted">正在加载分享记录...</p>
            ) : links.length === 0 ? (
              <p className="text-xs text-ink-muted">暂无有效链接，点击上方「复制微信群文案」将自动创建。</p>
            ) : (
              <ScrollCueContainer
                direction="vertical"
                showScrollButtons={false}
                className="max-h-36"
                viewportClassName="space-y-2 pr-1"
              >
                {links.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 rounded-md border border-hair bg-paper px-3 py-2 text-xs"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex items-center gap-1.5">
                        <span className="truncate font-mono text-ink">{item.sharePath}</span>
                        {item.hasPasscode ? (
                          <Badge variant="secondary" className="inline-flex items-center gap-1">
                            <Lock className="size-3" />
                            口令保护
                          </Badge>
                        ) : null}
                      </div>
                      <p className="text-ink-muted">
                        有效期至 {formatShortExpiry(item.expiresAt)}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={revokingId === item.id}
                      onClick={() => void handleRevoke(item.id)}
                      className="shrink-0 text-vermilion hover:text-vermilion"
                    >
                      <Trash2 className="mr-1 size-3.5" />
                      撤销
                    </Button>
                  </div>
                ))}
              </ScrollCueContainer>
            )}
          </div>
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>

      {previewDialogMounted && retainedActiveLink ? (
        <Dialog open={previewDialogOpen} onOpenChange={setPreviewOpen}>
          <DialogContent
            data-testid="share-link-in-app-preview-dialog"
            data-layout-mode="workspace"
            className="flex max-h-[90vh] w-[min(96vw,64rem)] max-w-[min(96vw,64rem)] flex-col overflow-hidden p-4 sm:p-5"
          >
            <DialogHeader className="shrink-0 pr-8">
              <DialogTitle className="flex items-center gap-2 text-base">
                <Eye className="size-4 text-ink-you" />
                <span>分享卡片站内预览</span>
              </DialogTitle>
              <DialogDescription className="truncate font-mono text-xs text-ink-muted">
                {activeShareUrl || buildAbsoluteShareUrl(retainedActiveLink.token)}
              </DialogDescription>
            </DialogHeader>
            <ScrollCueContainer
              direction="vertical"
              showScrollButtons={false}
              className="min-h-0 flex-1"
            >
              <Suspense
                fallback={
                  <div className="py-12 text-center text-xs text-ink-muted">
                    正在站内加载分享卡片...
                  </div>
                }
              >
                <LazyPublicSharePage
                  token={retainedActiveLink.token}
                  embedded
                  onBackToLogin={() => setPreviewOpen(false)}
                />
              </Suspense>
            </ScrollCueContainer>
          </DialogContent>
        </Dialog>
      ) : null}
    </Dialog>
  );
}
