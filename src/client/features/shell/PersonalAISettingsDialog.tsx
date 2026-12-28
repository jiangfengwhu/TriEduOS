import { useEffect, useState } from "react";
import {
  Bot,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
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
import { AIInstructionsAndPromptsTab } from "./AIInstructionsAndPromptsTab";
import { useIsSandbox } from "@/core";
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

export function canRoleConfigurePersonalByok(role?: UserRole | string): boolean {
  return role === "teacher" || role === "admin";
}

function formatQuotaResetTime(resetAt?: string): string {
  if (!resetAt) return "明日 00:00（UTC）";
  const d = new Date(resetAt);
  if (Number.isNaN(d.getTime())) return resetAt;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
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
  const isSandbox = useIsSandbox();
  const canUseByok = canRoleConfigurePersonalByok(userRole);
  const isStudentOrParent = userRole === "student" || userRole === "parent";

  const [provider, setProvider] = useState<ExternalBYOKProvider>("openai");
  const [model, setModel] = useState("gpt-4o-mini");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [testing, setTesting] = useState(false);
  const [quota, setQuota] = useState<MyAIQuotaResponse | null>(null);
  const [showTeacherByok, setShowTeacherByok] = useState(userRole === "admin");
  const [activeTab, setActiveTab] = useState<"quota" | "instructions">(initialTab);
  const [instructionsDirty, setInstructionsDirty] = useState(false);
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);

  // 扩容申请状态
  const [expansionReason, setExpansionReason] = useState("");
  const [submittingExpansion, setSubmittingExpansion] = useState(false);
  const [pendingRequest, setPendingRequest] = useState<QuotaExpansionRequestItem | null>(null);

  // 由外部目标页签与递增请求序号直接驱动页签切换（包括弹窗已打开时的即时切换）
  useEffect(() => {
    if (!open) return;
    setActiveTab(initialTab === "instructions" ? "instructions" : "quota");
  }, [open, initialTab, tabRequestId]);

  useEffect(() => {
    if (!open) {
      setCloseConfirmOpen(false);
      setInstructionsDirty(false);
      return;
    }
    setShowTeacherByok(userRole === "admin");
    setExpansionReason("");

    if (canUseByok) {
      const saved = loadClientAISettings(userId);
      const active: ExternalBYOKProvider =
        saved.activeProvider === "mock" ? "openai" : saved.activeProvider;
      setProvider(active);
      const cfg = saved.providers[active];
      setModel(cfg?.model || getDefaultModelForProvider(active));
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
  }, [open, userId, userRole, canUseByok]);

  const handleRequestOpenChange = (nextOpen: boolean) => {
    if (!nextOpen && instructionsDirty) {
      setCloseConfirmOpen(true);
      return;
    }
    onOpenChange(nextOpen);
  };

  const handleConfirmDiscardAndClose = () => {
    setCloseConfirmOpen(false);
    setInstructionsDirty(false);
    onOpenChange(false);
  };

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
      onOpenChange(false);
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
    onOpenChange(false);
  };

  const handleTest = async () => {
    if (isSandbox) {
      toast.warning("当前处于只读沙盒模式（SANDBOX_READ_ONLY），已拦截连通性测试。");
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

  const usedTokens = quota?.todayPlatformTokens ?? 0;
  const dailyLimit = quota?.dailyTokenLimit ?? 0;
  const usagePercent =
    quota && !quota.unlimited && dailyLimit > 0
      ? Math.min(100, Math.round((usedTokens / dailyLimit) * 100))
      : 0;
  const schoolPlanName = quota?.schoolPlan?.planName || "校园试用版";

  return (
    <>
      <Dialog open={open} onOpenChange={handleRequestOpenChange}>
      <DialogContent
        className="max-h-[88vh] overflow-y-auto sm:max-w-2xl"
        data-testid="personal-ai-settings-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl">
            <Bot className="size-5 text-ink-you" />
            <span>
              {isStudentOrParent ? "学校 AI 额度与个性化设置" : "个人 AI 配额、指令与提示词"}
            </span>
          </DialogTitle>
          <DialogDescription>
            {isStudentOrParent
              ? "查看今日学校 AI 额度、申请扩容，或配置个人学习偏好与自定义 / 快捷提示词。"
              : "查看所属学校套餐与今日 AI 配额，配置个人与班级级教学人设、自定义 / 提示词库或个人密钥。"}
          </DialogDescription>
        </DialogHeader>

        {/* 页签切换：配额与模型 / 指令与提示词 */}
        <div
          className="flex items-center gap-1.5 rounded-sm border border-line-soft bg-paper-shade/40 p-1"
          role="tablist"
          aria-label="AI 设置页签"
        >
          <Button
            type="button"
            variant="ghost"
            size="xs"
            role="tab"
            aria-selected={activeTab === "quota"}
            data-testid="ai-dialog-tab-quota"
            onClick={() => setActiveTab("quota")}
            className={
              activeTab === "quota"
                ? "flex h-auto flex-1 items-center justify-center gap-1.5 rounded-sm bg-paper px-3 py-1.5 text-xs font-medium text-ink shadow-xs"
                : "flex h-auto flex-1 items-center justify-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-normal text-ink-muted hover:text-ink"
            }
          >
            <Sparkles className="size-3.5" />
            <span>配额与模型</span>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            role="tab"
            aria-selected={activeTab === "instructions"}
            data-testid="ai-dialog-tab-instructions"
            onClick={() => setActiveTab("instructions")}
            className={
              activeTab === "instructions"
                ? "flex h-auto flex-1 items-center justify-center gap-1.5 rounded-sm bg-paper px-3 py-1.5 text-xs font-medium text-ink shadow-xs"
                : "flex h-auto flex-1 items-center justify-center gap-1.5 rounded-sm px-3 py-1.5 text-xs font-normal text-ink-muted hover:text-ink"
            }
          >
            <SlidersHorizontal className="size-3.5" />
            <span>指令与提示词</span>
          </Button>
        </div>

        {/* 页签内容保活：通过 CSS hidden 切换显隐，避免切页卸载导致未保存指令丢失 */}
        <div
          className={activeTab === "instructions" ? "block" : "hidden"}
          aria-hidden={activeTab !== "instructions"}
          data-testid="ai-dialog-panel-instructions"
        >
          {open ? (
            <AIInstructionsAndPromptsTab
              userRole={userRole}
              isSandbox={isSandbox}
              onDirtyChange={setInstructionsDirty}
            />
          ) : null}
        </div>

        <div
          className={activeTab === "quota" ? "space-y-4" : "hidden"}
          aria-hidden={activeTab !== "quota"}
          data-testid="ai-dialog-panel-quota"
        >
          {/* 全角色透明额度进度条与所属学校套餐 */}
          <div
            className="space-y-2.5 rounded-sm border border-line-soft bg-paper-shade/40 px-3.5 py-3 text-xs"
            data-testid="ai-dialog-quota-summary"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Sparkles className="size-4 text-ink-you" />
                <span className="font-hand text-sm font-bold text-ink">今日学校 AI 配额</span>
              </div>
              <div className="flex items-center gap-1.5">
                <Badge variant="outline" data-testid="ai-dialog-school-plan-badge">
                  {schoolPlanName}
                </Badge>
                <Badge variant={quota?.exceeded ? "destructive" : "secondary"}>
                  {quota?.unlimited
                    ? "无限额度"
                    : quota?.exceeded
                      ? "今日已达上限"
                      : "正常可用"}
                </Badge>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-ink-muted tabular-nums">
                <span>
                  今日已用 <strong className="font-mono text-ink">{usedTokens.toLocaleString()}</strong> Tokens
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
          </div>

          {/* 校内扩容申请区块（学生/家长/教师） */}
          {userRole !== "admin" ? (
            <div
              className="space-y-2.5 rounded-sm border border-dashed border-line bg-paper px-3.5 py-3 text-xs"
              data-testid="ai-dialog-expansion-section"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-hand text-sm font-bold text-ink">向学校申请扩容</span>
                {pendingRequest ? (
                  <Badge variant="secondary" data-testid="ai-dialog-pending-request-badge">
                    今日已提交 · 待管理员审批
                  </Badge>
                ) : null}
              </div>

              {pendingRequest ? (
                <p className="leading-relaxed text-ink-muted">
                  已通知学校管理员（申请单号 <span className="font-mono">{pendingRequest.id}</span>）。审批通过后额度将实时生效，在此之前您可先继续离线浏览作业与教材。
                </p>
              ) : (
                <div className="space-y-2">
                  <Input
                    value={expansionReason}
                    onChange={(e) => setExpansionReason(e.target.value)}
                    placeholder={
                      isStudentOrParent
                        ? "选填说明（例如：期末复习需要更多错题辅导额度）"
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

          {/* 仅教师与管理员可见个人 BYOK 配置；学生与家长彻底收口隐藏底层凭据 */}
          {canUseByok ? (
            <div className="space-y-3" data-testid="ai-dialog-byok-section">
              {userRole === "teacher" ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="flex h-auto w-full items-center justify-between rounded-sm border border-line-soft bg-paper-shade/30 px-3 py-2 text-left text-xs font-medium text-ink"
                  onClick={() => setShowTeacherByok((prev) => !prev)}
                  data-testid="ai-dialog-teacher-byok-toggle"
                >
                  <span className="flex items-center gap-1.5">
                    <KeyRound className="size-3.5 text-ink-muted" />
                    <span>高级设置：个人浏览器 BYOK 临时密钥（选填）</span>
                  </span>
                  {showTeacherByok ? (
                    <ChevronUp className="size-4 text-ink-muted" />
                  ) : (
                    <ChevronDown className="size-4 text-ink-muted" />
                  )}
                </Button>
              ) : null}

              {showTeacherByok ? (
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

                  <Separator />

                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Stamp
                      text="BYOK LOCAL"
                      shape="rect"
                      ink="green"
                      w={88}
                      h={26}
                      tilt={-2}
                      seed="global-byok-stamp"
                    />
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
                  </div>
                </div>
              ) : null}
            </div>
          ) : null}

          {isSandbox ? (
            <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
              <Lock className="size-3.5 shrink-0" />
              <span>只读沙盒模式下可预览额度界面，远程连通性测试与扩容提交已暂停。</span>
            </div>
          ) : null}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => handleRequestOpenChange(false)}>
            {activeTab === "instructions" ? "关闭" : isStudentOrParent ? "返回继续学习" : "取消"}
          </Button>
          {activeTab === "quota" && canUseByok && showTeacherByok ? (
            <Button type="button" onClick={handleSave}>
              <CheckCircle2 className="size-4" />
              <span>保存个人配置</span>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>

    <AlertDialog open={closeConfirmOpen} onOpenChange={setCloseConfirmOpen}>
      <AlertDialogContent data-testid="ai-settings-dirty-close-dialog">
        <AlertDialogHeader>
          <AlertDialogTitle>放弃未保存的指令修改？</AlertDialogTitle>
          <AlertDialogDescription>
            您在「指令与提示词」页签中仍有未保存的编辑内容。关闭弹窗后这些更改将会丢失。
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel data-testid="ai-settings-dirty-close-cancel">
            继续编辑
          </AlertDialogCancel>
          <AlertDialogAction
            data-testid="ai-settings-dirty-close-confirm"
            onClick={handleConfirmDiscardAndClose}
          >
            放弃并关闭
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
    </>
  );
}
