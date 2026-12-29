import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  CreditCard,
  KeyRound,
  ListChecks,
  RotateCcw,
  ShieldAlert,
  Trash2,
  Users,
} from "lucide-react";
import type { AIProviderId, UserRole } from "@shared/types";
import {
  fetchAdminAIQuotas,
  fetchAdminAIUsageSummary,
  fetchMyAIQuota,
  fetchSchoolAISettings,
  listRecycleBin,
  openAISettingsModal,
  permanentDeleteRecycleBinItem,
  purgeExpiredRecycleBin,
  restoreRecycleBinItem,
  saveSchoolAISettings,
  testSchoolAISettings,
  type AIQuotaPolicy,
  type AIUsageReport,
  type MyAIQuotaResponse,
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
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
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
import { formatShortMonthDayTime } from "@/lib/datetime";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { SchoolPlanAndQuotaPanel } from "./SchoolPlanAndQuotaPanel";
import { SchoolStaffManagementPanel } from "./SchoolStaffManagementPanel";

export type GovernanceSubView = "plans" | "expansions";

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
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const isAdmin = userRole === "admin";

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

  // AI Quota & School Plan Management
  const [myQuota, setMyQuota] = useState<MyAIQuotaResponse | null>(null);
  const [usageReport, setUsageReport] = useState<AIUsageReport | null>(null);
  const [quotas, setQuotas] = useState<AIQuotaPolicy[]>([]);
  const [governanceSubTab, setGovernanceSubTab] = useState<GovernanceSubView>("plans");

  const loadSystemData = useCallback(async () => {
    const [binRes, quotaRes] = await Promise.allSettled([
      listRecycleBin("all"),
      fetchMyAIQuota(),
    ]);
    if (binRes.status === "fulfilled") setRecycleItems(binRes.value.items ?? []);
    if (quotaRes.status === "fulfilled") setMyQuota(quotaRes.value);

    if (isAdmin) {
      const [schRes, useRes, polRes] = await Promise.allSettled([
        fetchSchoolAISettings(),
        fetchAdminAIUsageSummary({}),
        fetchAdminAIQuotas(),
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
    }
  }, [isAdmin]);

  useEffect(() => {
    void loadSystemData();
  }, [loadSystemData]);

  const refreshRecycleBin = useCallback(async () => {
    try {
      const binRes = await listRecycleBin("all");
      setRecycleItems(binRes.items ?? []);
    } catch {
      // 静默忽略后台刷新失败，保留当前列表状态
    }
  }, []);

  useAgentWorkspaceRefresh(["recycle_bin"], () => {
    void refreshRecycleBin();
  });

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
            <h2 className="font-hand text-2xl font-bold text-ink">回收站、AI 模型配置与校务管理</h2>
            <p className="text-xs text-ink-muted">
              管理教职工账号、个人与学校级 AI 密钥、恢复误删教案/作业/公告，以及管理全校 AI 配额与套餐
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="teacher-manage-personal-ai-btn"
              onClick={() => openAISettingsModal("personal")}
            >
              <KeyRound className="size-3.5" />
              <span>管理个人 AI 配置</span>
            </Button>
            <Stamp
              text={isAdmin ? "管理员" : "教师"}
              shape="rect"
              ink={isAdmin ? "red" : "ink-you"}
              w={74}
              h={26}
              tilt={-2}
              seed="sys-role-stamp"
            />
          </div>
        </div>
      </Paper>

      <Tabs defaultValue={isAdmin ? "staff" : "ai-settings"} className="w-full">
        <TabsList className="w-full flex-wrap sm:w-auto">
          {isAdmin ? (
            <TabsTrigger value="staff" className="gap-1.5" data-testid="system-tab-staff">
              <Users className="size-4" />
              <span>教职工管理与开通交接</span>
            </TabsTrigger>
          ) : null}
          <TabsTrigger value="ai-settings" className="gap-1.5" data-testid="system-tab-ai-settings">
            <KeyRound className="size-4" />
            <span>学校 AI 引擎配置</span>
          </TabsTrigger>
          <TabsTrigger value="recycle-bin" className="gap-1.5" data-testid="system-tab-recycle-bin">
            <Trash2 className="size-4" />
            <span>回收站 ({recycleItems.length})</span>
          </TabsTrigger>
          <TabsTrigger value="governance" className="gap-1.5" data-testid="system-tab-governance">
            <Activity className="size-4" />
            <span>AI 配额与套餐管理</span>
          </TabsTrigger>
        </TabsList>

        {isAdmin ? (
          <TabsContent value="staff" className="mt-4">
            <SchoolStaffManagementPanel currentUserId={userId} guardWrite={guardWrite} />
          </TabsContent>
        ) : null}

        {/* 学校级 AI 引擎配置 */}
        <TabsContent value="ai-settings" className="mt-4">
          <div className="max-w-2xl">
            {isAdmin ? (
              <Paper
                stock="paper"
                seed="school-ai-paper"
                data-testid="admin-school-ai-card"
                className="space-y-4 p-5"
              >
                <div className="flex items-center justify-between">
                  <h3 className="flex items-center gap-1.5 font-hand text-lg font-bold text-ink">
                    <ShieldAlert className="size-5 text-marker" />
                    <span>学校级 AI 引擎配置</span>
                  </h3>
                  <Badge variant={schoolAI?.configured ? "secondary" : "outline"}>
                    {schoolAI?.configured ? `已配置 (${schoolAI.keyHint || "加密"})` : "未配置"}
                  </Badge>
                </div>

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
              </Paper>
            ) : null}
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
                  <EmptyMedia doodle="leaf" size={56} />
                  <EmptyTitle>回收站空空如也</EmptyTitle>
                  <EmptyDescription>目前没有待恢复或待清理的删除项。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <ScrollCueContainer direction="horizontal">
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
                          {formatShortMonthDayTime(item.deletedAt)}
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
              </ScrollCueContainer>
            )}
          </Paper>
        </TabsContent>

        {/* AI 配额与套餐管理（移除研发监控台，收敛二级切换为轻量胶囊） */}
        <TabsContent value="governance" className="mt-4 space-y-5">
          <div className={isAdmin ? "grid grid-cols-1 gap-4 md:grid-cols-2" : "grid grid-cols-1 gap-4 md:max-w-sm"}>
            <IndexCard seed="gov-my-quota" hole>
              <IndexCardHeader>
                <IndexCardTitle className="text-sm text-ink-muted">我的今日 AI 请求</IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
                {myQuota?.todayPlatformTokens ?? 0} / {myQuota?.unlimited ? "∞" : (myQuota?.dailyTokenLimit ?? "∞")}
              </IndexCardContent>
            </IndexCard>

            {isAdmin ? (
              <IndexCard seed="gov-total-req" hole data-testid="admin-kpi-total-ai-requests">
                <IndexCardHeader>
                  <IndexCardTitle className="text-sm text-ink-muted">全校周期 AI 调用</IndexCardTitle>
                </IndexCardHeader>
                <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
                  {usageReport?.summary?.totalRequests ?? 0}
                </IndexCardContent>
              </IndexCard>
            ) : null}
          </div>

          {isAdmin ? (
            <div className="space-y-4">
              <div
                role="group"
                aria-label="AI 配额与套餐视图切换"
                data-testid="governance-subtabs"
                className="inline-flex flex-wrap items-center gap-1.5 rounded-sm border border-line-soft bg-paper-shade/60 p-1"
              >
                <Button
                  type="button"
                  size="sm"
                  variant={governanceSubTab === "plans" ? "default" : "ghost"}
                  aria-pressed={governanceSubTab === "plans"}
                  data-testid="governance-subtab-plans"
                  onClick={() => setGovernanceSubTab("plans")}
                  className="h-8 gap-1.5 text-xs"
                >
                  <CreditCard className="size-3.5" />
                  <span>套餐与发票</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant={governanceSubTab === "expansions" ? "default" : "ghost"}
                  aria-pressed={governanceSubTab === "expansions"}
                  data-testid="governance-subtab-expansions"
                  onClick={() => setGovernanceSubTab("expansions")}
                  className="h-8 gap-1.5 text-xs"
                >
                  <ListChecks className="size-3.5" />
                  <span>扩容审批</span>
                </Button>
              </div>

              {governanceSubTab === "plans" ? (
                <div data-testid="governance-panel-plans">
                  <SchoolPlanAndQuotaPanel
                    userRole={userRole}
                    myQuota={myQuota}
                    usageReport={usageReport}
                    quotas={quotas}
                    guardWrite={guardWrite}
                    onRefreshParent={loadSystemData}
                    section="plans"
                  />
                </div>
              ) : (
                <div data-testid="governance-panel-expansions">
                  <SchoolPlanAndQuotaPanel
                    userRole={userRole}
                    myQuota={myQuota}
                    usageReport={usageReport}
                    quotas={quotas}
                    guardWrite={guardWrite}
                    onRefreshParent={loadSystemData}
                    section="expansions"
                  />
                </div>
              )}
            </div>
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
