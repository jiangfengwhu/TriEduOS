import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  Bot,
  CheckCircle2,
  KeyRound,
  RotateCcw,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type { AIProviderId, UserRole } from "@shared/types";
import {
  fetchAdminAIQuotas,
  fetchAdminAIUsageSummary,
  fetchMyAIQuota,
  fetchObservabilityErrorGroupsApi,
  fetchSchoolAISettings,
  listRecycleBin,
  loadClientAISettings,
  permanentDeleteRecycleBinItem,
  purgeExpiredRecycleBin,
  restoreRecycleBinItem,
  saveClientAISettings,
  saveSchoolAISettings,
  testAIConnection,
  testSchoolAISettings,
  type AIQuotaPolicy,
  type AIUsageReport,
  type MyAIQuotaResponse,
  type ObservabilityErrorGroup,
  type RecycleBinItem,
  type SchoolAISettingsView,
} from "@/api";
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
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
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
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { formatShortDate, useSandboxWriteGuard } from "./shared";

export interface TeacherSystemSettingsViewProps {
  userId: string;
  userRole: UserRole;
}

type ExternalProvider = Exclude<AIProviderId, "mock">;

const PROVIDERS: Array<{ id: ExternalProvider; label: string; defaultModel: string }> = [
  { id: "openai", label: "OpenAI", defaultModel: "gpt-4o-mini" },
  { id: "gemini", label: "Google Gemini", defaultModel: "gemini-2.5-flash" },
  { id: "anthropic", label: "Anthropic Claude", defaultModel: "claude-3-5-sonnet-latest" },
  { id: "custom", label: "自定义兼容接口 (DeepSeek / Qwen / GLM)", defaultModel: "deepseek-chat" },
];

export function TeacherSystemSettingsView({
  userId,
  userRole,
}: TeacherSystemSettingsViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const isAdmin = userRole === "admin";

  // Personal BYOK
  const [byokProvider, setByokProvider] = useState<ExternalProvider>("openai");
  const [byokModel, setByokModel] = useState("gpt-4o-mini");
  const [byokApiKey, setByokApiKey] = useState("");
  const [byokBaseUrl, setByokBaseUrl] = useState("");
  const [testingByok, setTestingByok] = useState(false);

  // School AI settings (Admin)
  const [schoolAI, setSchoolAI] = useState<SchoolAISettingsView | null>(null);
  const [schoolProvider, setSchoolProvider] = useState<ExternalProvider>("openai");
  const [schoolModel, setSchoolModel] = useState("gpt-4o-mini");
  const [schoolApiKey, setSchoolApiKey] = useState("");
  const [schoolBaseUrl, setSchoolBaseUrl] = useState("");
  const [savingSchoolAI, setSavingSchoolAI] = useState(false);

  // Recycle Bin
  const [recycleItems, setRecycleItems] = useState<RecycleBinItem[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<RecycleBinItem | null>(null);

  // AI Governance & Diagnostics
  const [myQuota, setMyQuota] = useState<MyAIQuotaResponse | null>(null);
  const [usageReport, setUsageReport] = useState<AIUsageReport | null>(null);
  const [quotas, setQuotas] = useState<AIQuotaPolicy[]>([]);
  const [errorGroups, setErrorGroups] = useState<ObservabilityErrorGroup[]>([]);

  useEffect(() => {
    const saved = loadClientAISettings(userId);
    const active: ExternalProvider =
      saved.activeProvider === "mock" ? "openai" : saved.activeProvider;
    setByokProvider(active);
    const cfg = saved.providers[active];
    setByokModel(cfg?.model || "gpt-4o-mini");
    setByokApiKey(cfg?.apiKey || "");
    setByokBaseUrl(cfg?.baseUrl || "");
  }, [userId]);

  const loadSystemData = useCallback(async () => {
    const [binRes, quotaRes] = await Promise.allSettled([
      listRecycleBin("all"),
      fetchMyAIQuota(),
    ]);
    if (binRes.status === "fulfilled") setRecycleItems(binRes.value.items ?? []);
    if (quotaRes.status === "fulfilled") setMyQuota(quotaRes.value);

    if (isAdmin) {
      const [schRes, useRes, polRes, errRes] = await Promise.allSettled([
        fetchSchoolAISettings(),
        fetchAdminAIUsageSummary({}),
        fetchAdminAIQuotas(),
        fetchObservabilityErrorGroupsApi({ status: "open", limit: 10 }),
      ]);
      if (schRes.status === "fulfilled") {
        setSchoolAI(schRes.value);
        if (
          schRes.value.provider === "openai" ||
          schRes.value.provider === "gemini" ||
          schRes.value.provider === "anthropic" ||
          schRes.value.provider === "custom"
        ) {
          setSchoolProvider(schRes.value.provider);
        }
        if (schRes.value.model) setSchoolModel(schRes.value.model);
        if (schRes.value.baseUrl) setSchoolBaseUrl(schRes.value.baseUrl);
      }
      if (useRes.status === "fulfilled") setUsageReport(useRes.value);
      if (polRes.status === "fulfilled") setQuotas(polRes.value.policies ?? []);
      if (errRes.status === "fulfilled") setErrorGroups(errRes.value.groups ?? []);
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadSystemData();
  }, [loadSystemData]);

  const handleSavePersonalByok = () => {
    const current = loadClientAISettings(userId);
    const next = {
      ...current,
      activeProvider: byokProvider,
      providers: {
        ...current.providers,
        [byokProvider]: {
          apiKey: byokApiKey.trim(),
          model: byokModel.trim(),
          baseUrl: byokBaseUrl.trim(),
        },
      },
    };
    saveClientAISettings(next, userId);
    toast.success(`已保存个人 BYOK 模型配置（${byokProvider} / ${byokModel}）`);
  };

  const handleTestPersonalByok = async () => {
    if (!guardWrite("测试个人 AI 引擎连通性")) return;
    setTestingByok(true);
    try {
      const res = await testAIConnection({
        provider: byokProvider,
        model: byokModel.trim() || undefined,
        apiKey: byokApiKey.trim() || undefined,
        baseUrl: byokBaseUrl.trim() || undefined,
      });
      if (res.ok) {
        toast.success(`连通性测试通过（延迟 ${res.latencyMs ?? 0}ms）`);
      } else {
        toast.error(res.error || "连通性测试未通过");
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "测试失败");
    } finally {
      setTestingByok(false);
    }
  };

  const handleSaveSchoolAI = async () => {
    if (!isAdmin || !guardWrite("保存学校级 AI 配置")) return;
    setSavingSchoolAI(true);
    try {
      const updated = await saveSchoolAISettings({
        provider: schoolProvider,
        model: schoolModel.trim(),
        apiKey: schoolApiKey.trim(),
        baseUrl: schoolBaseUrl.trim(),
        isEnabled: true,
      });
      setSchoolAI(updated);
      setSchoolApiKey("");
      toast.success("已加密保存学校级 AI 引擎配置");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存学校 AI 配置失败");
    } finally {
      setSavingSchoolAI(false);
    }
  };

  const handleTestSchoolAI = async () => {
    if (!isAdmin || !guardWrite("测试学校级 AI 连通性")) return;
    try {
      const res = await testSchoolAISettings({
        provider: schoolProvider,
        model: schoolModel.trim() || "gpt-4o-mini",
        apiKey: schoolApiKey.trim() || undefined,
        baseUrl: schoolBaseUrl.trim() || undefined,
      });
      if (res.ok) toast.success("学校级 AI 引擎连通正常");
      else toast.error(res.error || "连通性检测失败");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "检测失败");
    }
  };

  const handleRestoreRecycle = async (item: RecycleBinItem) => {
    if (!guardWrite("从回收站恢复项目")) return;
    try {
      await restoreRecycleBinItem(item.entityType, item.id);
      setRecycleItems((prev) => prev.filter((i) => !(i.id === item.id && i.entityType === item.entityType)));
      toast.success(`已恢复「${item.titleZh}」`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "恢复失败");
    }
  };

  const handlePermanentDelete = async () => {
    if (!deleteTarget || !guardWrite("彻底删除回收站项目")) return;
    try {
      await permanentDeleteRecycleBinItem(deleteTarget.entityType, deleteTarget.id);
      setRecycleItems((prev) =>
        prev.filter((i) => !(i.id === deleteTarget.id && i.entityType === deleteTarget.entityType)),
      );
      toast.success("已彻底删除该项目");
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "删除失败");
    }
  };

  const handlePurgeExpired = async () => {
    if (!guardWrite("清理回收站过期项目")) return;
    try {
      const res = await purgeExpiredRecycleBin();
      toast.success(`已清理 ${res.total ?? 0} 条过期记录`);
      await loadSystemData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "清理失败");
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <Paper stock="paper" rules="ruled" seed="system-header-paper" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-hand text-2xl font-bold text-ink">回收站、BYOK AI 引擎与治理中心</h2>
            <p className="text-xs text-ink-muted">
              管理个人与学校级 AI 密钥、恢复误删教案/作业/公告，以及查看配额与运行诊断
            </p>
          </div>
          <Stamp
            text={isAdmin ? "ADMIN" : "TEACHER"}
            shape="rect"
            ink={isAdmin ? "red" : "ink-you"}
            w={74}
            h={26}
            tilt={-2}
            seed="sys-role-stamp"
          />
        </div>
      </Paper>

      <Tabs defaultValue="ai-settings" className="w-full">
        <TabsList className="w-full flex-wrap sm:w-auto">
          <TabsTrigger value="ai-settings" className="gap-1.5">
            <KeyRound className="size-4" />
            <span>BYOK 与学校 AI 配置</span>
          </TabsTrigger>
          <TabsTrigger value="recycle-bin" className="gap-1.5">
            <Trash2 className="size-4" />
            <span>回收站 ({recycleItems.length})</span>
          </TabsTrigger>
          <TabsTrigger value="governance" className="gap-1.5">
            <Activity className="size-4" />
            <span>AI 配额与系统诊断</span>
          </TabsTrigger>
        </TabsList>

        {/* BYOK 与学校 AI 配置 */}
        <TabsContent value="ai-settings" className="mt-4">
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
            <Paper stock="paper" seed="byok-personal-paper" className="space-y-4 p-5">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
                  <Bot className="size-5 text-ink-you" />
                  <span>个人浏览器 BYOK 配置</span>
                </h3>
                <Badge variant="outline">仅存本地浏览器</Badge>
              </div>
              <div className="grid gap-3">
                <div className="grid gap-1.5">
                  <Label>模型提供商</Label>
                  <Select
                    value={byokProvider}
                    onValueChange={(v) => {
                      const p = v as Exclude<AIProviderId, "mock">;
                      setByokProvider(p);
                      const spec = PROVIDERS.find((x) => x.id === p);
                      if (spec) setByokModel(spec.defaultModel);
                    }}
                  >
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {PROVIDERS.map((p) => (
                        <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="byok-model">模型名称</Label>
                  <Input id="byok-model" value={byokModel} onChange={(e) => setByokModel(e.target.value)} />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="byok-key">API Key（留空则优先使用学校配置）</Label>
                  <Input
                    id="byok-key"
                    type="password"
                    value={byokApiKey}
                    onChange={(e) => setByokApiKey(e.target.value)}
                    placeholder="sk-..."
                  />
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="byok-url">自定义 Base URL（选填）</Label>
                  <Input
                    id="byok-url"
                    value={byokBaseUrl}
                    onChange={(e) => setByokBaseUrl(e.target.value)}
                    placeholder="https://api.deepseek.com/v1"
                  />
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <Button type="button" size="sm" onClick={handleSavePersonalByok}>
                  保存个人配置
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={testingByok}
                  onClick={() => void handleTestPersonalByok()}
                >
                  <CheckCircle2 className="size-3.5" />
                  <span>{testingByok ? "检测中..." : "测试连通性"}</span>
                </Button>
              </div>
            </Paper>

            <Paper stock="paper" seed="school-ai-paper" className="space-y-4 p-5">
              <div className="flex items-center justify-between">
                <h3 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
                  <ShieldAlert className="size-5 text-marker" />
                  <span>学校级 AI 引擎配置</span>
                </h3>
                <Badge variant={schoolAI?.configured ? "secondary" : "outline"}>
                  {schoolAI?.configured ? `已配置 (${schoolAI.keyHint || "加密"})` : "未配置"}
                </Badge>
              </div>

              {!isAdmin ? (
                <p className="text-sm leading-relaxed text-ink-muted">
                  学校级统一 AI 密钥由校级管理员在后端加密维护；您可在左侧配置个人 BYOK 密钥，或直接使用学校分配的默认教学配额。
                </p>
              ) : (
                <>
                  <div className="grid gap-3">
                    <div className="grid gap-1.5">
                      <Label>学校默认提供商</Label>
                      <Select
                        value={schoolProvider}
                        onValueChange={(v) => setSchoolProvider(v as Exclude<AIProviderId, "mock">)}
                      >
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {PROVIDERS.map((p) => (
                            <SelectItem key={p.id} value={p.id}>{p.label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="sch-model">默认模型</Label>
                      <Input id="sch-model" value={schoolModel} onChange={(e) => setSchoolModel(e.target.value)} />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="sch-key">新 API Key（后端 AES 加密存储）</Label>
                      <Input
                        id="sch-key"
                        type="password"
                        value={schoolApiKey}
                        onChange={(e) => setSchoolApiKey(e.target.value)}
                        placeholder={schoolAI?.keyHint || "输入新的学校 API Key"}
                      />
                    </div>
                    <div className="grid gap-1.5">
                      <Label htmlFor="sch-url">Base URL（选填）</Label>
                      <Input
                        id="sch-url"
                        value={schoolBaseUrl}
                        onChange={(e) => setSchoolBaseUrl(e.target.value)}
                      />
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <Button type="button" size="sm" disabled={savingSchoolAI} onClick={() => void handleSaveSchoolAI()}>
                      {savingSchoolAI ? "保存中..." : "加密保存学校配置"}
                    </Button>
                    <Button type="button" size="sm" variant="outline" onClick={() => void handleTestSchoolAI()}>
                      测试学校连通性
                    </Button>
                  </div>
                </>
              )}
            </Paper>
          </div>
        </TabsContent>

        {/* 回收站 Table + AlertDialog */}
        <TabsContent value="recycle-bin" className="mt-4">
          <Paper stock="ledger" rules="ledger" seed="recycle-bin-paper" className="p-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div>
                <h3 className="font-hand text-xl font-bold text-ink">教务回收站</h3>
                <p className="text-xs text-ink-muted">误删的教案、作业、公告与附件均可一键恢复</p>
              </div>
              <Button type="button" size="sm" variant="outline" onClick={() => void handlePurgeExpired()}>
                清理过期项
              </Button>
            </div>
            <Separator className="my-4" />

            {recycleItems.length === 0 ? (
              <Empty seed="recycle-empty">
                <EmptyHeader>
                  <EmptyTitle>回收站空空如也</EmptyTitle>
                  <EmptyDescription>目前没有待恢复或待清理的删除项。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>类型</TableHead>
                      <TableHead>名称</TableHead>
                      <TableHead>删除时间</TableHead>
                      <TableHead className="text-right">操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {recycleItems.map((item) => (
                      <TableRow key={`${item.entityType}-${item.id}`}>
                        <TableCell>
                          <Badge variant="outline">{item.entityType}</Badge>
                        </TableCell>
                        <TableCell className="font-hand font-bold text-ink">{item.titleZh}</TableCell>
                        <TableCell className="text-xs text-ink-muted">
                          {formatShortDate(item.deletedAt)}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1.5">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              onClick={() => void handleRestoreRecycle(item)}
                            >
                              <RotateCcw className="size-3.5" />
                              <span>恢复</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="text-red"
                              onClick={() => setDeleteTarget(item)}
                            >
                              <Trash2 className="size-3.5" />
                              <span>彻底删除</span>
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </Paper>
        </TabsContent>

        {/* AI 配额治理与管理员诊断 */}
        <TabsContent value="governance" className="mt-4 space-y-5">
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <IndexCard seed="gov-my-quota" hole>
              <IndexCardHeader>
                <IndexCardTitle className="text-sm text-ink-muted">我的今日 AI 请求</IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
                {myQuota?.todayPlatformTokens ?? 0} / {myQuota?.unlimited ? "∞" : (myQuota?.dailyTokenLimit ?? "∞")}
              </IndexCardContent>
            </IndexCard>

            <IndexCard seed="gov-total-req" hole>
              <IndexCardHeader>
                <IndexCardTitle className="text-sm text-ink-muted">全校周期 AI 调用</IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
                {usageReport?.summary?.totalRequests ?? 0}
              </IndexCardContent>
            </IndexCard>

            <IndexCard seed="gov-open-errs" hole>
              <IndexCardHeader>
                <IndexCardTitle className="text-sm text-ink-muted">待排查运行异常</IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
                {errorGroups.length}
              </IndexCardContent>
            </IndexCard>
          </div>

          {isAdmin ? (
            <Paper stock="paper" seed="admin-diag-paper" className="space-y-3 p-5">
              <h3 className="font-hand text-lg font-bold text-ink">管理员 AI 配额策略与错误诊断</h3>
              <p className="text-xs text-ink-muted">
                当前生效配额策略 {quotas.length} 条 · 未解决可观测性错误分组 {errorGroups.length} 条
              </p>
              {errorGroups.length > 0 ? (
                <div className="space-y-2">
                  {errorGroups.slice(0, 5).map((g) => (
                    <Paper key={g.id} stock="slip" edge="cut" tilt={false} seed={`err-${g.id}`} className="flex items-center justify-between gap-2 p-3 text-xs">
                      <span className="truncate font-mono text-ink">{g.sampleMessage || g.normalizedMessage}</span>
                      <Badge variant="outline" className="tabular-nums">{g.occurrenceCount} 次</Badge>
                    </Paper>
                  ))}
                </div>
              ) : (
                <p className="text-sm text-green">系统运行健康，当前无未处理异常。</p>
              )}
            </Paper>
          ) : null}
        </TabsContent>
      </Tabs>

      {/* 彻底删除确认 AlertDialog */}
      <AlertDialog open={Boolean(deleteTarget)} onOpenChange={(open) => !open && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认彻底删除该项目？</AlertDialogTitle>
            <AlertDialogDescription>
              彻底删除「{deleteTarget?.titleZh}」后将无法恢复，请谨慎确认。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handlePermanentDelete()}>
              确认彻底删除
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
