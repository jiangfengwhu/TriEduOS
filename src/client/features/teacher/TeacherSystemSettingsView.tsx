import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  CreditCard,
  KeyRound,
  ListChecks,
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
  OPEN_SCHOOL_BILLING_EVENT,
  openAISettingsModal,
  saveSchoolAISettings,
  testSchoolAISettings,
  type AIQuotaPolicy,
  type AIUsageReport,
  type MyAIQuotaResponse,
  type SchoolAISettingsView,
  type SchoolBillingTargetSubTab,
} from "@/api";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useRoleSandboxWriteGuard } from "@/features/shared/workbench-primitives";
import { useI18nNamespace } from "@/i18n/context";
import { SchoolPlanAndQuotaPanel } from "./SchoolPlanAndQuotaPanel";
import { SchoolStaffManagementPanel } from "./SchoolStaffManagementPanel";
import { TeacherRecycleBinPanel } from "./TeacherRecycleBinPanel";

export type SystemSettingsTab = "staff" | "ai-settings" | "recycle-bin" | "governance";
export type GovernanceSubView = "plans" | "expansions";

export interface SystemSettingsNavigationTarget {
  tab: SystemSettingsTab;
  governanceSubTab?: GovernanceSubView;
  nonce: number;
}

export interface TeacherSystemSettingsViewProps {
  userId: string;
  userRole: UserRole;
  pendingNavigationTarget?: SystemSettingsNavigationTarget | null;
  onClearNavigationTarget?: () => void;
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
  pendingNavigationTarget,
  onClearNavigationTarget,
}: TeacherSystemSettingsViewProps) {
  const { tn } = useI18nNamespace("teacher");
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const isAdmin = userRole === "admin";
  const [activeSystemTab, setActiveSystemTab] = useState<SystemSettingsTab>(() =>
    isAdmin && pendingNavigationTarget
      ? pendingNavigationTarget.tab
      : isAdmin
        ? "staff"
        : "ai-settings",
  );

  // School AI settings (Admin)
  const [schoolAI, setSchoolAI] = useState<SchoolAISettingsView | null>(null);
  const [schoolProvider, setSchoolProvider] = useState<ExternalProvider>("openai");
  const [schoolModel, setSchoolModel] = useState("gpt-4o-mini");
  const [schoolApiKey, setSchoolApiKey] = useState("");
  const [schoolBaseUrl, setSchoolBaseUrl] = useState("");
  const [savingSchoolAI, setSavingSchoolAI] = useState(false);

  // AI Quota & School Plan Management
  const [myQuota, setMyQuota] = useState<MyAIQuotaResponse | null>(null);
  const [usageReport, setUsageReport] = useState<AIUsageReport | null>(null);
  const [quotas, setQuotas] = useState<AIQuotaPolicy[]>([]);
  const [governanceSubTab, setGovernanceSubTab] = useState<GovernanceSubView>(() =>
    isAdmin && pendingNavigationTarget?.governanceSubTab
      ? pendingNavigationTarget.governanceSubTab
      : "plans",
  );

  useEffect(() => {
    if (!isAdmin || !pendingNavigationTarget) return;
    setActiveSystemTab(pendingNavigationTarget.tab);
    if (pendingNavigationTarget.governanceSubTab) {
      setGovernanceSubTab(pendingNavigationTarget.governanceSubTab);
    }
    onClearNavigationTarget?.();
  }, [isAdmin, onClearNavigationTarget, pendingNavigationTarget]);

  useEffect(() => {
    if (!isAdmin || typeof window === "undefined") return;
    const handleOpenBillingEvent = (event: Event) => {
      const detail = (event as CustomEvent<{ subTab?: SchoolBillingTargetSubTab }>).detail;
      setActiveSystemTab("governance");
      setGovernanceSubTab(detail?.subTab === "expansions" ? "expansions" : "plans");
    };
    window.addEventListener(OPEN_SCHOOL_BILLING_EVENT, handleOpenBillingEvent);
    return () => {
      window.removeEventListener(OPEN_SCHOOL_BILLING_EVENT, handleOpenBillingEvent);
    };
  }, [isAdmin]);

  const handleOpenBillingFromStaff = useCallback(() => {
    if (!isAdmin) return;
    setActiveSystemTab("governance");
    setGovernanceSubTab("plans");
  }, [isAdmin]);

  const loadSystemData = useCallback(async () => {
    const [quotaRes] = await Promise.allSettled([fetchMyAIQuota()]);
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

  const handleSaveSchoolAI = async () => {
    if (!isAdmin || !guardWrite(tn("sys.guardSaveAI", "保存学校级 AI 配置"))) return;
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
      toast.success(tn("sys.savedAI", "已加密保存学校级 AI 引擎配置"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("sys.saveAIFailed", "保存学校 AI 配置失败"));
    } finally {
      setSavingSchoolAI(false);
    }
  };

  const handleTestSchoolAI = async () => {
    if (!isAdmin || !guardWrite(tn("sys.guardTestAI", "测试学校级 AI 连通性"))) return;
    try {
      const res = await testSchoolAISettings({
        provider: schoolProvider,
        model: schoolModel.trim() || "gpt-4o-mini",
        apiKey: schoolApiKey.trim() || undefined,
        baseUrl: schoolBaseUrl.trim() || undefined,
      });
      if (res.ok) toast.success(tn("sys.testAIOk", "学校级 AI 引擎连通正常"));
      else toast.error(res.error || tn("sys.testAIFailed", "连通性检测失败"));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tn("sys.detectFailed", "检测失败"));
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <Paper stock="paper" rules="none" seed="system-header-paper" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-hand text-2xl font-bold text-ink">
              {tn("sys.title", "回收站、AI 模型配置与校务管理")}
            </h2>
            <p className="text-xs text-ink-muted">
              {tn(
                "sys.subtitle",
                "管理教职工账号、个人与学校级 AI 密钥、恢复误删教案/作业/公告，以及管理全校 AI 配额与套餐",
              )}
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
              <span>{tn("sys.managePersonalAI", "管理个人 AI 配置")}</span>
            </Button>
            <Stamp
              text={isAdmin ? tn("sys.roleAdmin", "管理员") : tn("sys.roleTeacher", "教师")}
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

      <Tabs
        value={activeSystemTab}
        onValueChange={(value) => setActiveSystemTab(value as SystemSettingsTab)}
        className="w-full"
      >
        <TabsList className="w-full flex-wrap sm:w-auto">
          {isAdmin ? (
            <TabsTrigger value="staff" className="gap-1.5" data-testid="system-tab-staff">
              <Users className="size-4" />
              <span>{tn("sys.tabStaff", "教职工管理与开通交接")}</span>
            </TabsTrigger>
          ) : null}
          <TabsTrigger value="ai-settings" className="gap-1.5" data-testid="system-tab-ai-settings">
            <KeyRound className="size-4" />
            <span>{tn("sys.tabAISettings", "学校 AI 引擎配置")}</span>
          </TabsTrigger>
          <TabsTrigger value="recycle-bin" className="gap-1.5" data-testid="system-tab-recycle-bin">
            <Trash2 className="size-4" />
            <span>{tn("sys.tabRecycleBin", "回收站")}</span>
          </TabsTrigger>
          <TabsTrigger value="governance" className="gap-1.5" data-testid="system-tab-governance">
            <Activity className="size-4" />
            <span>{tn("sys.tabGovernance", "AI 配额与套餐管理")}</span>
          </TabsTrigger>
        </TabsList>

        {isAdmin ? (
          <TabsContent value="staff" className="mt-4">
            <SchoolStaffManagementPanel
              currentUserId={userId}
              userRole={userRole}
              guardWrite={guardWrite}
              onOpenSchoolBilling={handleOpenBillingFromStaff}
            />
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
                    <span>{tn("sys.schoolAICardTitle", "学校级 AI 引擎配置")}</span>
                  </h3>
                  <Badge variant={schoolAI?.configured ? "secondary" : "outline"}>
                    {schoolAI?.configured
                      ? tn("sys.configured", "已配置 ({hint})", {
                          hint: schoolAI.keyHint || tn("sys.encrypted", "加密"),
                        })
                      : tn("sys.unconfigured", "未配置")}
                  </Badge>
                </div>

                <div className="grid gap-3">
                  <div className="grid gap-1.5">
                    <Label>{tn("sys.defaultProvider", "学校默认提供商")}</Label>
                    <Select
                      value={schoolProvider}
                      onValueChange={(v) => setSchoolProvider(v as Exclude<AIProviderId, "mock">)}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        {PROVIDERS.map((p) => (
                          <SelectItem key={p.id} value={p.id}>
                            {p.id === "custom" ? tn("sys.provider.custom", p.label) : p.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="sch-model">{tn("sys.defaultModel", "默认模型")}</Label>
                    <Input id="sch-model" value={schoolModel} onChange={(e) => setSchoolModel(e.target.value)} />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="sch-key">{tn("sys.newApiKey", "新 API Key（后端 AES 加密存储）")}</Label>
                    <Input
                      id="sch-key"
                      type="password"
                      value={schoolApiKey}
                      onChange={(e) => setSchoolApiKey(e.target.value)}
                      placeholder={schoolAI?.keyHint || tn("sys.newApiKeyPlaceholder", "输入新的学校 API Key")}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="sch-url">{tn("sys.baseUrl", "Base URL（选填）")}</Label>
                    <Input
                      id="sch-url"
                      value={schoolBaseUrl}
                      onChange={(e) => setSchoolBaseUrl(e.target.value)}
                    />
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  <Button type="button" size="sm" disabled={savingSchoolAI} onClick={() => void handleSaveSchoolAI()}>
                    {savingSchoolAI
                      ? tn("sys.saving", "保存中...")
                      : tn("sys.saveEncrypted", "加密保存学校配置")}
                  </Button>
                  <Button type="button" size="sm" variant="outline" onClick={() => void handleTestSchoolAI()}>
                    {tn("sys.testConnection", "测试学校连通性")}
                  </Button>
                </div>
              </Paper>
            ) : null}
          </div>
        </TabsContent>

        {/* 回收站：直接复用共享 TeacherRecycleBinPanel，仅向管理员开放清理过期项 */}
        <TabsContent value="recycle-bin" className="mt-4">
          <TeacherRecycleBinPanel showHeader canPurgeExpired={isAdmin} />
        </TabsContent>

        {/* AI 配额与套餐管理（移除研发监控台，收敛二级切换为轻量胶囊） */}
        <TabsContent value="governance" className="mt-4 space-y-5">
          <div className={isAdmin ? "grid grid-cols-1 gap-4 md:grid-cols-2" : "grid grid-cols-1 gap-4 md:max-w-sm"}>
            <IndexCard seed="gov-my-quota" hole>
              <IndexCardHeader>
                <IndexCardTitle className="text-sm text-ink-muted">
                  {tn("sys.myTodayAI", "我的今日 AI 请求")}
                </IndexCardTitle>
              </IndexCardHeader>
              <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
                {myQuota?.todayPlatformTokens ?? 0} / {myQuota?.unlimited ? "∞" : (myQuota?.dailyTokenLimit ?? "∞")}
              </IndexCardContent>
            </IndexCard>

            {isAdmin ? (
              <IndexCard seed="gov-total-req" hole data-testid="admin-kpi-total-ai-requests">
                <IndexCardHeader>
                  <IndexCardTitle className="text-sm text-ink-muted">
                    {tn("sys.schoolTotalAI", "全校周期 AI 调用")}
                  </IndexCardTitle>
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
                aria-label={tn("sys.governanceAria", "AI 配额与套餐视图切换")}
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
                  <span>{tn("sys.subtabPlans", "套餐与发票")}</span>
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
                  <span>{tn("sys.subtabExpansions", "扩容审批")}</span>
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
    </div>
  );
}
