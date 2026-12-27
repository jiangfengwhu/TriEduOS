import { useEffect, useState } from "react";
import { Bot, CheckCircle2, KeyRound, Lock } from "lucide-react";
import type { AIProviderId } from "@shared/types";
import {
  fetchMyAIQuota,
  loadClientAISettings,
  saveClientAISettings,
  testAIConnection,
  type MyAIQuotaResponse,
} from "@/api";
import { useIsSandbox } from "@/core";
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

export interface PersonalAISettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string;
}

export function PersonalAISettingsDialog({
  open,
  onOpenChange,
  userId,
}: PersonalAISettingsDialogProps) {
  const isSandbox = useIsSandbox();
  const [provider, setProvider] = useState<ExternalBYOKProvider>("openai");
  const [model, setModel] = useState("gpt-4o-mini");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [testing, setTesting] = useState(false);
  const [quota, setQuota] = useState<MyAIQuotaResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    const saved = loadClientAISettings(userId);
    const active: ExternalBYOKProvider =
      saved.activeProvider === "mock" ? "openai" : saved.activeProvider;
    setProvider(active);
    const cfg = saved.providers[active];
    setModel(cfg?.model || getDefaultModelForProvider(active));
    setApiKey(cfg?.apiKey || "");
    setBaseUrl(cfg?.baseUrl || "");

    void fetchMyAIQuota()
      .then((res) => setQuota(res))
      .catch(() => {
        // optional quota endpoint
      });
  }, [open, userId]);

  const handleProviderChange = (next: ExternalBYOKProvider) => {
    setProvider(next);
    const saved = loadClientAISettings(userId);
    const cfg = saved.providers[next];
    setModel(cfg?.model || getDefaultModelForProvider(next));
    setApiKey(cfg?.apiKey || "");
    setBaseUrl(cfg?.baseUrl || "");
  };

  const handleSave = () => {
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

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg" data-testid="personal-ai-settings-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl">
            <Bot className="size-5 text-ink-you" />
            <span>个人 BYOK AI 配置与配额</span>
          </DialogTitle>
          <DialogDescription>
            密钥仅按当前账号隔离保存在本机浏览器中，不写入学校公共配置；不填时自动使用学校默认 AI 通道。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {quota ? (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/40 px-3.5 py-2.5 text-xs">
              <div className="space-y-0.5">
                <p className="font-hand text-sm font-bold text-ink">学校每日 AI 配额</p>
                <p className="text-ink-muted">
                  今日已用 {quota.todayPlatformTokens ?? 0} Tokens
                  {quota.unlimited ? " · 不限额" : ` / 上限 ${quota.dailyTokenLimit} Tokens`}
                </p>
              </div>
              <Badge variant="secondary">
                {quota.unlimited ? "无限额度" : "学校配额"}
              </Badge>
            </div>
          ) : null}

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

          {isSandbox ? (
            <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
              <Lock className="size-3.5 shrink-0" />
              <span>只读沙盒模式下可预览配置界面，远程连通性测试已暂停。</span>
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

        <DialogFooter>
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button type="button" onClick={handleSave}>
            <CheckCircle2 className="size-4" />
            <span>保存个人配置</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
