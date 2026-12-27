import { useCallback, useEffect, useState } from "react";
import { Bot, CheckCircle2, KeyRound, Lock, School, Ticket as TicketIcon } from "lucide-react";
import type {
  AIProviderId,
  AgentPendingActionItem,
  AgentResultCard,
  AgentResultCardAction,
} from "@shared/types";
import {
  fetchMyAIQuota,
  joinClassByCode,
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
import { Paper } from "@/components/ui/paper";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";

export type StudentTabId =
  | "overview"
  | "assignments"
  | "mistakes"
  | "knowledge-graph"
  | "tutor"
  | "textbooks"
  | "schedule";

const VALID_STUDENT_TABS: ReadonlySet<string> = new Set<StudentTabId>([
  "overview",
  "assignments",
  "mistakes",
  "knowledge-graph",
  "tutor",
  "textbooks",
  "schedule",
]);

export function handleStudentAgentCardAction(
  _card: AgentResultCard,
  action: AgentResultCardAction,
  onNavigateTab?: (tab: StudentTabId) => void,
  onOpenAssignment?: (assignmentId: string) => void,
): boolean {
  if (action.kind !== "navigate" || !action.payload || typeof action.payload !== "object") {
    return false;
  }
  const rawTab = typeof action.payload.tab === "string" ? action.payload.tab.trim() : "";
  const assignmentId =
    typeof action.payload.assignmentId === "string" ? action.payload.assignmentId.trim() : "";
  if (rawTab === "assignments" && assignmentId && onOpenAssignment) {
    onOpenAssignment(assignmentId);
    return true;
  }
  const normalizedTab = rawTab === "timetable" ? "schedule" : rawTab;
  if (onNavigateTab && VALID_STUDENT_TABS.has(normalizedTab)) {
    onNavigateTab(normalizedTab as StudentTabId);
    return true;
  }
  return false;
}

export function shouldRefreshOnStudentActionUpdate(action: AgentPendingActionItem): boolean {
  return action.status === "executed" || action.status === "confirmed";
}

export interface TutorLaunchContext {
  subject?: string;
  knowledgePoint?: string;
  mistakeId?: string | null;
  prompt?: string;
}

export function useStudentSandboxWriteGuard() {
  const isSandbox = useIsSandbox();

  const guardWrite = useCallback(
    (actionLabel = "此操作"): boolean => {
      if (!isSandbox) return true;
      toast.warning(
        `当前处于 30 秒只读沙盒模式（SANDBOX_READ_ONLY），已拦截「${actionLabel}」。请登录正式学生账号后继续。`,
      );
      return false;
    },
    [isSandbox],
  );

  return { isSandbox, guardWrite };
}

export function formatShortDate(value?: string | null): string {
  if (!value) return "灵活安排";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value.slice(0, 16);
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const h = String(d.getHours()).padStart(2, "0");
  const min = String(d.getMinutes()).padStart(2, "0");
  return `${m}-${day} ${h}:${min}`;
}

export function formatSecondsClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, "0");
  const ss = String(secs).padStart(2, "0");
  return hrs > 0 ? `${String(hrs).padStart(2, "0")}:${mm}:${ss}` : `${mm}:${ss}`;
}

export function masteryBandLabel(band: "mastered" | "developing" | "weak"): string {
  if (band === "mastered") return "已掌握";
  if (band === "developing") return "巩固中";
  return "待加强";
}

export function StudentSectionSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <Paper stock="paper" seed="student-skeleton-sheet" className="space-y-4 p-6">
      <Skeleton className="h-7 w-52" />
      <Skeleton className="h-4 w-80 max-w-full" />
      <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2 lg:grid-cols-3">
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="space-y-2.5 rounded-sm border border-line-soft p-4">
            <Skeleton className="h-5 w-36" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        ))}
      </div>
    </Paper>
  );
}

export interface JoinClassDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onJoined?: () => void;
}

export function JoinClassDialog({ open, onOpenChange, onJoined }: JoinClassDialogProps) {
  const { isSandbox, guardWrite } = useStudentSandboxWriteGuard();
  const [inviteCode, setInviteCode] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const cleaned = inviteCode.trim().toUpperCase();
    if (!cleaned) {
      toast.error("请先输入老师发放的班级邀请码");
      return;
    }
    if (!guardWrite("加入班级")) return;

    setSubmitting(true);
    try {
      const res = await joinClassByCode(cleaned);
      toast.success(`已成功加入「${res.class.className}」`);
      setInviteCode("");
      onOpenChange(false);
      onJoined?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "加入班级失败，请核对邀请码");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl">
            <School className="size-5 text-ink-you" />
            <span>凭邀请码加入班级</span>
          </DialogTitle>
          <DialogDescription>
            输入任课老师在课堂上公布的 6~8 位班级邀请码，即可同步班级作业、课表与公告。
          </DialogDescription>
        </DialogHeader>

        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="student-join-class-code">班级邀请码</Label>
            <Input
              id="student-join-class-code"
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value.toUpperCase())}
              placeholder="例如：MATH9A 或 8F2K9P"
              autoComplete="off"
              maxLength={24}
              disabled={submitting}
            />
          </div>

          {isSandbox ? (
            <div className="flex items-center gap-2 rounded-sm border border-line-soft bg-paper-shade/50 px-3 py-2 text-xs text-ink-muted">
              <Lock className="size-3.5 shrink-0" />
              <span>当前处于只读沙盒模式，加入班级写操作将在提交时被安全拦截。</span>
            </div>
          ) : null}

          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button type="submit" disabled={submitting}>
              <TicketIcon className="size-4" />
              <span>{submitting ? "正在验证..." : "确认加入班级"}</span>
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

type ExternalProvider = Exclude<AIProviderId, "mock">;

const STUDENT_BYOK_PROVIDERS: Array<{
  id: ExternalProvider;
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

export interface StudentSettingsDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userId: string;
}

export function StudentSettingsDialog({
  open,
  onOpenChange,
  userId,
}: StudentSettingsDialogProps) {
  const { isSandbox, guardWrite } = useStudentSandboxWriteGuard();
  const [provider, setProvider] = useState<ExternalProvider>("openai");
  const [model, setModel] = useState("gpt-4o-mini");
  const [apiKey, setApiKey] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [testing, setTesting] = useState(false);
  const [quota, setQuota] = useState<MyAIQuotaResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    const saved = loadClientAISettings(userId);
    const active: ExternalProvider =
      saved.activeProvider === "mock" ? "openai" : saved.activeProvider;
    setProvider(active);
    const cfg = saved.providers[active];
    setModel(cfg?.model || "gpt-4o-mini");
    setApiKey(cfg?.apiKey || "");
    setBaseUrl(cfg?.baseUrl || "");

    void fetchMyAIQuota()
      .then((res) => setQuota(res))
      .catch(() => {
        // optional quota endpoint
      });
  }, [open, userId]);

  const handleProviderChange = (nextVal: string) => {
    const nextProvider = nextVal as ExternalProvider;
    setProvider(nextProvider);
    const saved = loadClientAISettings(userId);
    const existing = saved.providers[nextProvider];
    const preset = STUDENT_BYOK_PROVIDERS.find((p) => p.id === nextProvider);
    setModel(existing?.model || preset?.defaultModel || "gpt-4o-mini");
    setApiKey(existing?.apiKey || "");
    setBaseUrl(existing?.baseUrl || "");
  };

  const handleSave = () => {
    const current = loadClientAISettings(userId);
    saveClientAISettings(
      {
        ...current,
        activeProvider: provider,
        providers: {
          ...current.providers,
          [provider]: {
            apiKey: apiKey.trim(),
            model: model.trim() || "gpt-4o-mini",
            baseUrl: baseUrl.trim(),
          },
        },
      },
      userId,
    );
    toast.success("已保存个人学习 AI 配置（仅保存在本机浏览器）");
    onOpenChange(false);
  };

  const handleTest = async () => {
    if (!guardWrite("测试个人 AI 连接")) return;
    setTesting(true);
    try {
      const res = await testAIConnection({
        provider,
        model: model.trim() || undefined,
        apiKey: apiKey.trim() || undefined,
        baseUrl: baseUrl.trim() || undefined,
      });
      if (res.ok) {
        toast.success(`连接成功：${res.model}（耗时 ${res.latencyMs}ms）`);
      } else {
        toast.error(res.error || "连接未通过，请检查模型与密钥");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "AI 连接测试失败");
    } finally {
      setTesting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl">
            <Bot className="size-5 text-marker" />
            <span>个人学习 AI 配置（BYOK）</span>
          </DialogTitle>
          <DialogDescription>
            默认使用学校配置的启发式助教额度；你也可以在此配置个人 API Key 仅保存在本机浏览器中。
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          {quota ? (
            <Paper stock="slip" seed="student-quota-slip" className="flex flex-wrap items-center justify-between gap-2 p-3">
              <div className="space-y-0.5 text-xs">
                <p className="font-bold text-ink">今日学校 AI 助教配额</p>
                <p className="text-ink-muted">
                  今日已用 {quota.todayPlatformTokens ?? 0} Tokens
                  {quota.unlimited ? " · 不限额" : ` / 上限 ${quota.dailyTokenLimit} Tokens`}
                </p>
              </div>
              <Stamp text="QUOTA" shape="rect" ink="ink-you" w={68} h={26} tilt={-2} seed="student-quota-stamp" />
            </Paper>
          ) : null}

          <div className="space-y-2">
            <Label htmlFor="student-byok-provider">模型服务商</Label>
            <Select value={provider} onValueChange={handleProviderChange}>
              <SelectTrigger id="student-byok-provider">
                <SelectValue placeholder="选择服务商" />
              </SelectTrigger>
              <SelectContent>
                {STUDENT_BYOK_PROVIDERS.map((item) => (
                  <SelectItem key={item.id} value={item.id}>
                    {item.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="student-byok-model">模型名称</Label>
              <Input
                id="student-byok-model"
                value={model}
                onChange={(e) => setModel(e.target.value)}
                placeholder="gpt-4o-mini"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="student-byok-apikey">个人 API Key（选填）</Label>
              <Input
                id="student-byok-apikey"
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder="留空则使用学校托管密钥"
              />
            </div>
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="student-byok-baseurl">自定义 Base URL（选填）</Label>
            <Input
              id="student-byok-baseurl"
              value={baseUrl}
              onChange={(e) => setBaseUrl(e.target.value)}
              placeholder="例如：https://api.deepseek.com/v1"
            />
          </div>

          <Separator />

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-muted">
            <span className="flex items-center gap-1">
              <KeyRound className="size-3.5" />
              密钥仅存于当前浏览器，切换账号时自动隔离
            </span>
            {isSandbox ? <Badge variant="secondary">沙盒模式</Badge> : null}
          </div>
        </div>

        <DialogFooter className="flex flex-wrap gap-2">
          <Button type="button" variant="outline" onClick={() => void handleTest()} disabled={testing}>
            <CheckCircle2 className="size-4" />
            <span>{testing ? "测试中..." : "测试连接"}</span>
          </Button>
          <Button type="button" onClick={handleSave}>
            保存个人配置
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
