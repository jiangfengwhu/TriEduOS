import { useEffect, useState } from "react";
import {
  ArrowUpRight,
  Bot,
  CheckCircle2,
  Clock,
  KeyRound,
  Lock,
  Send,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import type { AIProviderId, UserRole } from "@shared/types";
import {
  fetchMyAIQuota,
  loadClientAISettings,
  saveClientAISettings,
  submitQuotaExpansionRequest,
  testAIConnection,
  type MyAIQuotaResponse,
  type QuotaExpansionRequestItem,
} from "@/api";
import { useIsSandbox } from "@/core";
import { openAIAutomationHub } from "@/features/shell/ai-automation-hub-events";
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
import { Stamp } from "@/components/ui/stamp";

export type ExternalBYOKProvider = Exclude<AIProviderId, "mock">;

export const AI_SETTINGS_UPDATED_EVENT = "trieduos:ai-settings-updated";

export const BYOK_PROVIDERS: Array<{
  id: ExternalBYOKProvider;
  label: string;
  defaultModel: string;
}> = [
  { id: "openai", label: "OpenAI", defaultModel: "gpt-4o-mini" },
  { id: "gemini", label: "Google Gemini", defaultModel: "gemini-2.5-flash" },
  { id: "anthropic", label: "Anthropic Claude", defaultModel: "claude-3-5-sonnet-latest" },
  {
    id: "custom",
    label: "自定义兼容接口 (DeepSeek / Qwen / GLM)",
    defaultModel: "deepseek-chat",
  },
];

export function getDefaultModelForProvider(provider: ExternalBYOKProvider): string {
  return BYOK_PROVIDERS.find((p) => p.id === provider)?.defaultModel ?? "gpt-4o-mini";
}

/**
 * 默认仅向校级管理员开放个人 BYOK 模型密钥配置，减轻一线教师与学生/家长的心智负担。
 */
export function canRoleConfigurePersonalByok(role?: UserRole | string): boolean {
  return role === "admin";
}

function formatQuotaResetTime(resetAt?: string): string {
  if (!resetAt) return "明日 00:00";
  const d = new Date(resetAt);
  if (Number.isNaN(d.getTime())) return resetAt;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export interface PersonalAISettingsPanelProps {
  active: boolean;
  userId: string;
  userRole?: UserRole;
  onClose?: () => void;
  onSaved?: () => void;
  /** "embedded" renders inline save button inside UnifiedPreferencesDrawer; "dialog" renders DialogFooter */
  footerMode?: "embedded" | "dialog";
}

export function PersonalAISettingsPanel({
  active,
  userId,
  userRole = "teacher",
  onClose,
  onSaved,
  footerMode = "embedded",
}: PersonalAISettingsPanelProps) {
  const isSandbox = useIsSandbox();
  const canUseByok = canRoleConfigurePersonalByok(userRole);
  const isStudentOrParent = userRole === "student" || userRole === "parent";
  const canManageAssistantInstructions = userRole === "teacher" || userRole === "admin";

  const [provider, setProvider] = useState<ExternalBYOKProvider>("openai");
  const [model, setModel] = useState("gpt-4o-mini");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [testing, setTesting] = useState(false);
  const [quota, setQuota] = useState<MyAIQuotaResponse | null>(null);

  // 扩容申请状态
  const [expansionReason, setExpansionReason] = useState("");
  const [submittingExpansion, setSubmittingExpansion] = useState(false);
  const [pendingRequest, setPendingRequest] = useState<QuotaExpansionRequestItem | null>(null);

  useEffect(() => {
    if (!active) return;
    setExpansionReason("");

    if (canUseByok) {
      const saved = loadClientAISettings(userId);
      const activeProvider: ExternalBYOKProvider =
        saved.activeProvider === "mock" ? "openai" : saved.activeProvider;
      setProvider(activeProvider);
      const cfg = saved.providers[activeProvider];
      setModel(cfg?.model || getDefaultModelForProvider(activeProvider));
      setApiKey(cfg?.apiKey || "");
      setBaseUrl(cfg?.baseUrl || "");
    }

    void fetchMyAIQuota()
      .then((res) => {
        setQuota(res);
        setPendingRequest(res.pendingExpansionRequest ?? null);
      })
      .catch(() => {
        // optional quota endpoint
      });
  }, [active, userId, userRole, canUseByok]);

  const handleProviderChange = (next: ExternalBYOKProvider) => {
    setProvider(next);
    const saved = loadClientAISettings(userId);
    const cfg = saved.providers[next];
    setModel(cfg?.model || getDefaultModelForProvider(next));
    setApiKey(cfg?.apiKey || "");
    setBaseUrl(cfg?.baseUrl || "");
  };

  const handleSave = () => {
    if (!canUseByok) {
      onClose?.();
      return;
    }
    const saved = loadClientAISettings(userId);
    saveClientAISettings(
      {
        activeProvider: provider,
        providers: {
          ...saved.providers,
          [provider]: {
            apiKey: apiKey.trim(),
            model: model.trim() || getDefaultModelForProvider(provider),
            baseUrl: provider === "custom" ? baseUrl.trim() : "",
          },
        },
      },
      userId,
    );
    if (typeof window !== "undefined") {
      window.dispatchEvent(
        new CustomEvent<{ userId: string }>(AI_SETTINGS_UPDATED_EVENT, {
          detail: { userId },
        }),
      );
    }
    toast.success("已按当前账号隔离保存个人 AI 模型配置");
    onSaved?.();
  };

  const handleTest = async () => {
    if (isSandbox) {
      toast.warning("当前处于只读体验模式，已拦截连通性测试。");
      return;
    }
    setTesting(true);
    try {
      const res = await testAIConnection({
        provider,
        model: model.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
        baseUrl: baseUrl.trim() || undefined,
      });
      if (res.ok) {
        toast.success(`连接成功：${res.provider} / ${res.model}`);
      } else {
        toast.error(res.error || "模型接口连通性测试未通过");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "模型接口测试失败");
    } finally {
      setTesting(false);
    }
  };

  const handleSubmitExpansion = async () => {
    if (isSandbox) {
      toast.warning("当前处于只读沙盒模式，暂不支持提交学校扩容申请。");
      return;
    }
    setSubmittingExpansion(true);
    try {
      const res = await submitQuotaExpansionRequest({
        reason: expansionReason.trim() || undefined,
      });
      setPendingRequest(res.request);
      if (res.deduplicated) {
        toast.info("您今日已提交过扩容申请，学校管理员正在处理中。");
      } else {
        toast.success("已通知学校管理员，您可先继续离线浏览作业与教材。");
      }
      setExpansionReason("");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "提交扩容申请失败，请稍后重试");
    } finally {
      setSubmittingExpansion(false);
    }
  };

  const handleOpenAssistantInstructions = () => {
    onClose?.();
    openAIAutomationHub({ section: "instructions" });
  };

  const usedTokens = quota?.todayPlatformTokens ?? 0;
  const dailyLimit = quota?.dailyTokenLimit ?? 0;
  const usagePercent =
    quota && !quota.unlimited && dailyLimit > 0
      ? Math.min(100, Math.round((usedTokens / dailyLimit) * 100))
      : 0;
  const schoolPlanName = quota?.schoolPlan?.planName || "校园试用版";

  const k12StatusHeadline = quota?.unlimited
    ? "当前状态：校园不限额，可随时使用 AI 辅导"
    : quota?.exceeded
      ? "当前状态：今日已达上限，将于明日自动重置"
      : usagePercent >= 80
        ? "当前状态：今日额度即将用完，建议合理安排提问"
        : "当前状态：正常可用，可放心向 AI 助教提问";

  const bodyContent = (
    <div className="space-y-4" data-testid="ai-dialog-panel-quota">
      {/* 额度摘要卡：学生与家长展示通俗中文状态，教师与管理员展示配额进度 */}
      <div
        className="space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/40 px-3.5 py-3 text-xs"
        data-testid="ai-dialog-quota-summary"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <Sparkles className="size-4 text-ink-you" />
            <span className="font-hand text-sm font-bold text-ink">
              {isStudentOrParent ? "今日 AI 辅导状态" : "今日学校 AI 配额"}
            </span>
          </div>
          <div className="flex items-center gap-1.5">
            <Badge variant="outline" data-testid="ai-dialog-school-plan-badge">
              {schoolPlanName}
            </Badge>
            <Badge variant={quota?.exceeded ? "destructive" : "secondary"}>
              {quota?.unlimited
                ? "不限额"
                : quota?.exceeded
                  ? "今日已达上限"
                  : "正常可用"}
            </Badge>
          </div>
        </div>

        {isStudentOrParent ? (
          <div className="space-y-1.5" data-testid="ai-dialog-k12-friendly-status">
            <p className="text-sm font-medium text-ink">{k12StatusHeadline}</p>
            <p className="leading-relaxed text-ink-muted">
              AI 辅导额度由学校统一提供，每日自动恢复。离线浏览作业、错题本与课表不受影响。
            </p>
            <div className="flex items-center gap-1.5 text-ink-muted">
              <Clock className="size-3.5 shrink-0" />
              <span>下次自动恢复：{formatQuotaResetTime(quota?.resetAt)}</span>
            </div>
          </div>
        ) : (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-ink-muted tabular-nums">
              <span>
                今日已用{" "}
                <strong className="font-mono text-ink">{usedTokens.toLocaleString()}</strong>{" "}
                Tokens
              </span>
              <span>
                {quota?.unlimited
                  ? "不限额"
                  : `上限 ${dailyLimit.toLocaleString()} Tokens (${usagePercent}%)`}
              </span>
            </div>
            {quota && !quota.unlimited && dailyLimit > 0 ? (
              <div className="h-2 w-full overflow-hidden rounded-full bg-paper-shade">
                <div
                  className={
                    usagePercent >= 95
                      ? "h-full rounded-full bg-red"
                      : usagePercent >= 75
                        ? "h-full rounded-full bg-marker"
                        : "h-full rounded-full bg-green"
                  }
                  style={{ width: `${usagePercent}%` }}
                />
              </div>
            ) : null}
            <div className="flex items-center gap-1.5 text-ink-muted">
              <Clock className="size-3.5 shrink-0" />
              <span>下次自动重置：{formatQuotaResetTime(quota?.resetAt)}</span>
            </div>
          </div>
        )}
      </div>

      {/* 校内扩容申请区块（学生/家长/教师） */}
      {userRole !== "admin" ? (
        <div
          className="space-y-2.5 rounded-sm border border-dashed border-line bg-paper px-3.5 py-3 text-xs"
          data-testid="ai-dialog-expansion-section"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-hand text-sm font-bold text-ink">
              {isStudentOrParent ? "需要更多 AI 辅导额度？" : "向学校申请扩容"}
            </span>
            {pendingRequest ? (
              <Badge variant="secondary" data-testid="ai-dialog-pending-request-badge">
                今日已提交 · 待管理员审批
              </Badge>
            ) : null}
          </div>

          {pendingRequest ? (
            <p className="leading-relaxed text-ink-muted">
              已通知学校管理员（申请单号{" "}
              <span className="font-mono">{pendingRequest.id}</span>
              ）。审批通过后将实时生效，在此之前您可先继续离线浏览作业与教材。
            </p>
          ) : (
            <div className="space-y-2">
              <Input
                value={expansionReason}
                onChange={(e) => setExpansionReason(e.target.value)}
                placeholder={
                  isStudentOrParent
                    ? "选填说明（例如：期末复习需要更多错题讲解帮助）"
                    : "选填说明（例如：期中备课与作文批改高峰期需要临时提额）"
                }
                maxLength={200}
                data-testid="ai-dialog-expansion-reason"
              />
              <Button
                type="button"
                size="sm"
                disabled={submittingExpansion}
                data-testid="ai-dialog-request-expansion-btn"
                onClick={() => void handleSubmitExpansion()}
              >
                <Send className="size-3.5" />
                <span>{submittingExpansion ? "正在通知管理员..." : "向学校申请扩容"}</span>
              </Button>
            </div>
          )}
        </div>
      ) : null}

      {/* 教师与管理员快捷跳转入口：前往 AI 自动化中心管理指令与 / 模板 */}
      {canManageAssistantInstructions ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper px-3.5 py-2.5 text-xs">
          <div className="min-w-0 flex-1 space-y-0.5">
            <p className="flex items-center gap-1.5 font-medium text-ink">
              <SlidersHorizontal className="size-3.5 text-ink-you" />
              <span>教学指令、班级人设与自定义 / 模板</span>
            </p>
            <p className="text-ink-muted">
              已收编至全局个人助手与 AI 自动化中心「指令与模板」，支持对话中一键沉淀并同步至 ⌘K。
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            data-testid="ai-dialog-go-assistant-instructions"
            onClick={handleOpenAssistantInstructions}
          >
            <span>前往助手管理</span>
            <ArrowUpRight className="size-3.5" />
          </Button>
        </div>
      ) : null}

      {/* 个人 BYOK 配置默认仅向校级管理员开放 */}
      {canUseByok ? (
        <div className="space-y-3" data-testid="ai-dialog-byok-section">
          <Separator />
          <div className="flex items-center gap-1.5 text-xs font-medium text-ink">
            <KeyRound className="size-3.5 text-ink-muted" />
            <span>校级管理员个人模型密钥（仅存本机，选填）</span>
          </div>

          <div className="space-y-3">
            <div className="space-y-2">
              <Label htmlFor="global-ai-provider">模型提供商</Label>
              <Select
                value={provider}
                onValueChange={(v) => handleProviderChange(v as ExternalBYOKProvider)}
              >
                <SelectTrigger id="global-ai-provider">
                  <SelectValue placeholder="选择 AI 提供商" />
                </SelectTrigger>
                <SelectContent>
                  {BYOK_PROVIDERS.map((p) => (
                    <SelectItem key={p.id} value={p.id}>
                      {p.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-2">
                <Label htmlFor="global-ai-model">模型名称</Label>
                <Input
                  id="global-ai-model"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="例如：gpt-4o-mini"
                />
              </div>
              <div className="space-y-2">
                <Label htmlFor="global-ai-key">个人 API Key（选填）</Label>
                <Input
                  id="global-ai-key"
                  type="password"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder="sk-..."
                  autoComplete="off"
                />
              </div>
            </div>

            {provider === "custom" ? (
              <div className="space-y-2">
                <Label htmlFor="global-ai-baseurl">自定义 Base URL</Label>
                <Input
                  id="global-ai-baseurl"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="https://api.deepseek.com/v1"
                />
              </div>
            ) : null}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <Stamp
                text="本地密钥"
                shape="rect"
                ink="green"
                w={88}
                h={26}
                tilt={-2}
                seed="global-byok-stamp"
              />
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={testing}
                  onClick={() => void handleTest()}
                >
                  <KeyRound className="size-3.5" />
                  <span>{testing ? "正在测试..." : "测试连通性"}</span>
                </Button>
                {footerMode === "embedded" ? (
                  <Button
                    type="button"
                    size="sm"
                    data-testid="ai-panel-save-byok-btn"
                    onClick={handleSave}
                  >
                    <CheckCircle2 className="size-4" />
                    <span>保存个人配置</span>
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </div>
      ) : null}

      {isSandbox ? (
        <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
          <Lock className="size-3.5 shrink-0" />
          <span>只读沙盒模式下可预览状态界面，远程连通性测试与扩容提交已暂停。</span>
        </div>
      ) : null}
    </div>
  );

  if (footerMode === "dialog") {
    return (
      <>
        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="min-h-0 flex-1"
          viewportClassName="pr-1"
        >
          {bodyContent}
        </ScrollCueContainer>

        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" onClick={() => onClose?.()}>
            {isStudentOrParent ? "返回继续学习" : "关闭"}
          </Button>
          {canUseByok ? (
            <Button type="button" onClick={handleSave}>
              <CheckCircle2 className="size-4" />
              <span>保存个人配置</span>
            </Button>
          ) : null}
        </DialogFooter>
      </>
    );
  }

  return bodyContent;
}

export interface PersonalAISettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string;
  userRole?: UserRole;
  initialTab?: "quota" | "instructions";
  tabRequestId?: number;
}

export function PersonalAISettingsDialog({
  open,
  onOpenChange,
  userId,
  userRole = "teacher",
  initialTab = "quota",
  tabRequestId = 0,
}: PersonalAISettingsDialogProps) {
  const canUseByok = canRoleConfigurePersonalByok(userRole);
  const isStudentOrParent = userRole === "student" || userRole === "parent";
  const canManageAssistantInstructions = userRole === "teacher" || userRole === "admin";

  // 若旧入口以 initialTab="instructions" 打开且为教师/管理员，自动收编跳转至宽幅「AI 自动化与指令中心」
  useEffect(() => {
    if (!open) return;
    if (initialTab === "instructions" && canManageAssistantInstructions) {
      onOpenChange(false);
      openAIAutomationHub({ section: "instructions" });
    }
  }, [open, initialTab, tabRequestId, canManageAssistantInstructions, onOpenChange]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[88vh] flex-col overflow-hidden sm:max-w-lg"
        data-testid="personal-ai-settings-dialog"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2 font-hand text-xl">
            <Bot className="size-5 text-ink-you" />
            <span>{isStudentOrParent ? "AI 辅导可用状态" : "学校 AI 配额与模型配置"}</span>
          </DialogTitle>
          <DialogDescription>
            {isStudentOrParent
              ? "查看今日校园 AI 辅导是否可用；若额度紧张，可一键向学校申请支持。"
              : canUseByok
                ? "查看所属学校套餐与今日配额，并可按需配置校级管理员个人模型密钥。"
                : "查看所属学校套餐与今日教学 AI 配额；教学人设与自定义 / 模板已收编至全局个人助手与 AI 自动化中心管理。"}
          </DialogDescription>
        </DialogHeader>

        <PersonalAISettingsPanel
          active={open}
          userId={userId}
          userRole={userRole}
          onClose={() => onOpenChange(false)}
          onSaved={() => onOpenChange(false)}
          footerMode="dialog"
        />
      </DialogContent>
    </Dialog>
  );
}
