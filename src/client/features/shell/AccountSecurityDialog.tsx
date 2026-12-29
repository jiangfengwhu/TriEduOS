import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import {
  Globe,
  KeyRound,
  Link2,
  Link2Off,
  Loader2,
  LogOut,
  Monitor,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Smartphone,
  Tablet,
} from "lucide-react";
import type {
  AuthUser,
  OAuthProviderInfo,
  SessionDeviceType,
  UserIdentitySummary,
  UserSessionSummary,
} from "@shared/types";
import {
  changePasswordApi,
  fetchActiveSessionsApi,
  fetchUserIdentitiesApi,
  getLocalizedErrorInfo,
  getOAuthProviderDisplayName,
  revokeAllSessionsApi,
  revokeSessionApi,
  startOAuthBindApi,
  unbindUserIdentityApi,
} from "@/api";
import { useI18n, useIsSandbox } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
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
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

export interface AccountSecurityDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  user: AuthUser;
  onLogout: () => void;
}

const DEVICE_TYPE_LABELS: Record<SessionDeviceType, string> = {
  desktop: "桌面端",
  mobile: "手机端",
  tablet: "平板",
  unknown: "未知设备",
};

function renderDeviceIcon(deviceType?: SessionDeviceType) {
  switch (deviceType) {
    case "desktop":
      return <Monitor className="size-4 text-ink" aria-hidden="true" />;
    case "mobile":
      return <Smartphone className="size-4 text-ink" aria-hidden="true" />;
    case "tablet":
      return <Tablet className="size-4 text-ink" aria-hidden="true" />;
    default:
      return <Globe className="size-4 text-ink-muted" aria-hidden="true" />;
  }
}

function formatDateTime(iso?: string): string {
  if (!iso) return "未知时间";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export interface AccountSecurityPanelProps {
  active: boolean;
  user: AuthUser;
  onClose?: () => void;
  onLogout: () => void;
}

export function AccountSecurityPanel({
  active,
  user,
  onClose,
  onLogout,
}: AccountSecurityPanelProps) {
  const { t } = useI18n();
  const isSandbox = useIsSandbox();
  const [activeTab, setActiveTab] = useState<"devices" | "password">("devices");

  // Active sessions state
  const [sessions, setSessions] = useState<UserSessionSummary[]>([]);
  const [sessionsLoading, setSessionsLoading] = useState(false);
  const [isDemoAccount, setIsDemoAccount] = useState(Boolean(user.isDemo || isSandbox));
  const [revokingId, setRevokingId] = useState<string | null>(null);
  const [batchRevoking, setBatchRevoking] = useState<"others" | "all" | null>(null);
  const [confirmRevokeAllOpen, setConfirmRevokeAllOpen] = useState(false);

  // Third-party identities state
  const [identities, setIdentities] = useState<UserIdentitySummary[]>([]);
  const [enabledProviders, setEnabledProviders] = useState<OAuthProviderInfo[]>([]);
  const [hasLocalPassword, setHasLocalPassword] = useState(true);
  const [identityBusyProvider, setIdentityBusyProvider] = useState<string | null>(null);

  // Change password state
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [passwordBusy, setPasswordBusy] = useState(false);
  const [passwordError, setPasswordError] = useState<string | null>(null);

  const isReadOnly = isDemoAccount || isSandbox || Boolean(user.isDemo);

  const loadSecurityData = useCallback(async () => {
    setSessionsLoading(true);
    try {
      const [sessRes, identRes] = await Promise.all([
        fetchActiveSessionsApi(),
        fetchUserIdentitiesApi().catch(() => null),
      ]);
      setSessions(sessRes.sessions ?? []);
      setIsDemoAccount(Boolean(sessRes.isDemo || user.isDemo || isSandbox));
      if (identRes) {
        setIdentities(identRes.identities ?? []);
        setEnabledProviders(identRes.enabledProviders ?? []);
        setHasLocalPassword(identRes.hasLocalPassword !== false);
      }
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, "加载活跃设备列表失败，请稍后重试。");
      toast.error(info.message);
    } finally {
      setSessionsLoading(false);
    }
  }, [isSandbox, t, user.isDemo]);

  useEffect(() => {
    if (!active) return;
    void loadSecurityData();
  }, [active, loadSecurityData]);

  async function handleRevokeSingle(session: UserSessionSummary) {
    if (isReadOnly) return;
    setRevokingId(session.id);
    try {
      const res = await revokeSessionApi(session.id);
      setSessions((prev) => prev.filter((item) => item.id !== session.id));
      toast.success(`已下线设备「${session.deviceLabel || "未知设备"}」`);
      if (res.isCurrent) {
        onClose?.();
        onLogout();
      }
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, "下线设备失败，请稍后重试。");
      toast.error(info.message);
    } finally {
      setRevokingId(null);
    }
  }

  async function handleRevokeBatch(keepCurrent: boolean) {
    if (isReadOnly) return;
    setBatchRevoking(keepCurrent ? "others" : "all");
    try {
      await revokeAllSessionsApi(keepCurrent);
      if (keepCurrent) {
        setSessions((prev) => prev.filter((item) => item.isCurrent));
        toast.success("已注销其他所有设备的登录态");
      } else {
        toast.success("已注销全部设备，即将返回登录页");
        onClose?.();
        onLogout();
      }
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, "批量注销设备失败，请稍后重试。");
      toast.error(info.message);
    } finally {
      setBatchRevoking(null);
    }
  }

  async function handleStartBind(providerId: string) {
    if (isReadOnly) return;
    setIdentityBusyProvider(providerId);
    try {
      const returnTo =
        typeof window !== "undefined"
          ? `${window.location.pathname}${window.location.search}`
          : "/";
      const res = await startOAuthBindApi(providerId, returnTo);
      if (res.authUrl && typeof window !== "undefined") {
        window.location.assign(res.authUrl);
      }
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, "发起第三方账号绑定失败，请稍后重试。");
      toast.error(info.message);
      setIdentityBusyProvider(null);
    }
  }

  async function handleUnbind(providerId: string) {
    if (isReadOnly) return;
    setIdentityBusyProvider(providerId);
    try {
      await unbindUserIdentityApi(providerId);
      setIdentities((prev) => prev.filter((item) => item.provider !== providerId));
      toast.success(`已解绑 ${getOAuthProviderDisplayName(providerId)} 账号`);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, "解绑第三方账号失败，请稍后重试。");
      toast.error(info.message);
    } finally {
      setIdentityBusyProvider(null);
    }
  }

  async function handleChangePassword(e: SyntheticEvent<HTMLFormElement>) {
    e.preventDefault();
    if (isReadOnly) return;
    if (newPassword.length < 8) {
      setPasswordError("新密码长度至少需要 8 位。");
      return;
    }
    if (newPassword !== confirmPassword) {
      setPasswordError("两次输入的新密码不一致。");
      return;
    }
    setPasswordError(null);
    setPasswordBusy(true);
    const isInitialSetup = !hasLocalPassword;
    try {
      await changePasswordApi({
        currentPassword: isInitialSetup ? "" : currentPassword,
        newPassword,
      });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setHasLocalPassword(true);
      toast.success(
        isInitialSetup
          ? "本地密码已设置，其他设备的登录态已自动注销。"
          : "密码已更新，其他设备的登录态已自动注销。",
      );
      void loadSecurityData();
    } catch (err) {
      const info = getLocalizedErrorInfo(
        err,
        t,
        isInitialSetup
          ? "设置本地密码失败，请稍后重试。"
          : "修改密码失败，请检查当前密码是否正确。",
      );
      setPasswordError(info.message);
    } finally {
      setPasswordBusy(false);
    }
  }

  const showOAuthSection = enabledProviders.length > 0 || identities.length > 0;
  const boundByProvider = new Map(identities.map((item) => [item.provider, item]));
  const enabledProviderIds = new Set(enabledProviders.map((provider) => provider.id));
  const displayProviders: Array<{ id: string; displayName: string; isDisabled: boolean }> = [
    ...enabledProviders.map((provider) => ({
      id: provider.id,
      displayName: provider.displayName || getOAuthProviderDisplayName(provider.id),
      isDisabled: false,
    })),
    ...identities
      .filter((identity) => !enabledProviderIds.has(identity.provider))
      .map((identity) => ({
        id: identity.provider,
        displayName: getOAuthProviderDisplayName(identity.provider),
        isDisabled: true,
      })),
  ];
  const otherSessionsCount = sessions.filter((s) => !s.isCurrent).length;

  return (
    <div className="space-y-4" data-testid="account-security-panel">
        {isReadOnly ? (
          <Alert data-testid="account-security-readonly-alert">
            <ShieldAlert className="size-4" />
            <AlertTitle>演示 / 沙盒账号只读保护</AlertTitle>
            <AlertDescription>
              当前账号为共享只读体验账号，禁止执行设备下线、第三方账号绑定/解绑或修改密码操作。
            </AlertDescription>
          </Alert>
        ) : null}

        <Tabs
          value={activeTab}
          onValueChange={(v) => setActiveTab(v as "devices" | "password")}
        >
          <TabsList className="w-full">
            <TabsTrigger value="devices" className="flex-1" data-testid="security-tab-devices">
              <Monitor className="size-4" />
              <span>活跃设备{sessions.length > 0 ? ` (${sessions.length})` : ""}</span>
            </TabsTrigger>
            <TabsTrigger value="password" className="flex-1" data-testid="security-tab-password">
              <KeyRound className="size-4" />
              <span>{hasLocalPassword ? "修改密码" : "设置本地密码"}</span>
            </TabsTrigger>
          </TabsList>

          <TabsContent value="devices" className="mt-4 space-y-5">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-ink">已登录设备列表</h3>
                  <p className="text-xs text-ink-muted">
                    若在教室讲台或公共电脑遗忘退出，可在此精准下线对应设备，不影响当前设备使用。
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={sessionsLoading}
                  onClick={() => void loadSecurityData()}
                >
                  <RefreshCw className={`size-3.5 ${sessionsLoading ? "animate-spin" : ""}`} />
                  <span>刷新</span>
                </Button>
              </div>

              {sessionsLoading && sessions.length === 0 ? (
                <div className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-line-soft py-8 text-sm text-ink-muted">
                  <Loader2 className="size-4 animate-spin" />
                  <span>正在加载活跃设备...</span>
                </div>
              ) : sessions.length === 0 ? (
                <div className="rounded-lg border border-dashed border-line-soft py-8 text-center text-sm text-ink-muted">
                  暂无活跃登录设备记录
                </div>
              ) : (
                <div className="space-y-2.5" data-testid="active-sessions-list">
                  {sessions.map((session) => {
                    const deviceType = (session.deviceType || "unknown") as SessionDeviceType;
                    const deviceLabel = session.deviceLabel?.trim() || "未知设备";
                    const typeLabel = DEVICE_TYPE_LABELS[deviceType] ?? "未知设备";
                    const isRevokingThis = revokingId === session.id;

                    return (
                      <div
                        key={session.id}
                        data-testid={`session-card-${session.id}`}
                        className={`flex flex-col gap-3 rounded-lg border p-3.5 sm:flex-row sm:items-center sm:justify-between ${
                          session.isCurrent
                            ? "border-green/50 bg-green/5"
                            : "border-line-soft bg-paper"
                        }`}
                      >
                        <div className="flex min-w-0 items-start gap-3">
                          <div className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-md border border-line-soft bg-paper-shade">
                            {renderDeviceIcon(deviceType)}
                          </div>
                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-ink">{deviceLabel}</span>
                              <Badge variant="outline" className="text-xs">
                                {typeLabel}
                              </Badge>
                              {session.isCurrent ? (
                                <Badge
                                  variant="outline"
                                  className="border-green/40 bg-sticky-green text-xs text-ink"
                                  data-testid="current-device-badge"
                                >
                                  当前设备
                                </Badge>
                              ) : null}
                            </div>
                            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-ink-muted">
                              <span>
                                登录 IP：{session.maskedIp ? session.maskedIp : "未记录"}
                              </span>
                              <span>登录时间：{formatDateTime(session.createdAt)}</span>
                              <span>
                                最近活跃：{formatDateTime(session.lastActiveAt || session.createdAt)}
                              </span>
                            </div>
                          </div>
                        </div>

                        {!session.isCurrent ? (
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            className="shrink-0 text-red hover:text-red"
                            data-testid={`revoke-session-${session.id}`}
                            disabled={isReadOnly || isRevokingThis || batchRevoking !== null}
                            onClick={() => void handleRevokeSingle(session)}
                          >
                            {isRevokingThis ? (
                              <Loader2 className="size-3.5 animate-spin" />
                            ) : (
                              <LogOut className="size-3.5" />
                            )}
                            <span>{isRevokingThis ? "下线中..." : "下线此设备"}</span>
                          </Button>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  data-testid="revoke-other-sessions-btn"
                  disabled={
                    isReadOnly ||
                    otherSessionsCount === 0 ||
                    batchRevoking !== null ||
                    revokingId !== null
                  }
                  onClick={() => void handleRevokeBatch(true)}
                >
                  {batchRevoking === "others" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : null}
                  <span>注销其他设备</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  data-testid="revoke-all-sessions-btn"
                  disabled={isReadOnly || batchRevoking !== null || revokingId !== null}
                  onClick={() => setConfirmRevokeAllOpen(true)}
                >
                  {batchRevoking === "all" ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <LogOut className="size-3.5" />
                  )}
                  <span>全部注销</span>
                </Button>
              </div>
            </div>

            {showOAuthSection ? (
              <>
                <Separator />
                <div className="space-y-3" data-testid="oauth-identities-section">
                  <div>
                    <h3 className="text-sm font-bold text-ink">第三方免登账号绑定</h3>
                    <p className="text-xs text-ink-muted">
                      绑定校园或社交账号后，可在登录页一键免登并安全复用当前账号数据。
                    </p>
                  </div>

                  {!hasLocalPassword && identities.length <= 1 ? (
                    <Alert data-testid="oauth-anti-lockout-hint">
                      <ShieldAlert className="size-4" />
                      <AlertTitle>防锁死安全提示</AlertTitle>
                      <AlertDescription className="space-y-2">
                        <p>
                          您尚未设置本地密码，需先设置密码后再解绑最后一个第三方登录方式。
                        </p>
                        <Button
                          type="button"
                          size="sm"
                          variant="outline"
                          data-testid="oauth-goto-set-password-btn"
                          disabled={isReadOnly}
                          onClick={() => setActiveTab("password")}
                        >
                          <KeyRound className="size-3.5" />
                          <span>前往设置本地密码</span>
                        </Button>
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  <div className="space-y-2">
                    {displayProviders.map((provider) => {
                      const bound = boundByProvider.get(provider.id);
                      const isBusy = identityBusyProvider === provider.id;
                      const blockedByLockout = !hasLocalPassword && identities.length <= 1;

                      return (
                        <div
                          key={provider.id}
                          data-testid={`oauth-identity-row-${provider.id}`}
                          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line-soft bg-paper p-3"
                        >
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-bold text-ink">
                                {provider.displayName}
                              </span>
                              <Badge variant={bound ? "default" : "outline"} className="text-xs">
                                {bound ? "已绑定" : "未绑定"}
                              </Badge>
                              {provider.isDisabled ? (
                                <Badge
                                  variant="secondary"
                                  className="text-xs"
                                  data-testid={`oauth-provider-disabled-badge-${provider.id}`}
                                >
                                  渠道已停用
                                </Badge>
                              ) : null}
                            </div>
                            {bound ? (
                              <p className="truncate text-xs text-ink-muted">
                                {bound.email || bound.displayName || "已关联外部身份"} · 绑定于{" "}
                                {formatDateTime(bound.createdAt)}
                              </p>
                            ) : (
                              <p className="text-xs text-ink-muted">
                                尚未绑定，点击右侧按钮授权关联
                              </p>
                            )}
                          </div>

                          {bound ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid={`unbind-identity-${provider.id}`}
                              disabled={isReadOnly || isBusy || blockedByLockout}
                              onClick={() => void handleUnbind(provider.id)}
                            >
                              {isBusy ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : (
                                <Link2Off className="size-3.5" />
                              )}
                              <span>解绑</span>
                            </Button>
                          ) : !provider.isDisabled ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              data-testid={`bind-identity-${provider.id}`}
                              disabled={isReadOnly || isBusy}
                              onClick={() => void handleStartBind(provider.id)}
                            >
                              {isBusy ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : (
                                <Link2 className="size-3.5" />
                              )}
                              <span>绑定账号</span>
                            </Button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </>
            ) : null}
          </TabsContent>

          <TabsContent value="password" className="mt-4">
            <form className="space-y-4" onSubmit={(e) => void handleChangePassword(e)}>
              {!hasLocalPassword ? (
                <Alert data-testid="security-initial-password-hint">
                  <KeyRound className="size-4" />
                  <AlertTitle>首次设置本地密码</AlertTitle>
                  <AlertDescription>
                    当前账号尚未设置本地密码，无需输入当前密码。设置至少 8 位本地密码后即可使用邮箱密码登录，并可安全解绑第三方账号。
                  </AlertDescription>
                </Alert>
              ) : null}

              {passwordError ? (
                <Alert variant="destructive">
                  <AlertTitle>{hasLocalPassword ? "修改失败" : "设置失败"}</AlertTitle>
                  <AlertDescription>{passwordError}</AlertDescription>
                </Alert>
              ) : null}

              {hasLocalPassword ? (
                <div className="space-y-1.5">
                  <Label htmlFor="sec-current-password">当前密码</Label>
                  <Input
                    id="sec-current-password"
                    type="password"
                    autoComplete="current-password"
                    value={currentPassword}
                    onChange={(e) => setCurrentPassword(e.target.value)}
                    disabled={isReadOnly || passwordBusy}
                    required
                  />
                </div>
              ) : null}

              <div className="space-y-1.5">
                <Label htmlFor="sec-new-password">
                  {hasLocalPassword ? "新密码（至少 8 位）" : "首次设置本地密码（至少 8 位）"}
                </Label>
                <Input
                  id="sec-new-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  disabled={isReadOnly || passwordBusy}
                  required
                />
              </div>

              <div className="space-y-1.5">
                <Label htmlFor="sec-confirm-password">
                  {hasLocalPassword ? "确认新密码" : "确认本地密码"}
                </Label>
                <Input
                  id="sec-confirm-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  disabled={isReadOnly || passwordBusy}
                  required
                />
              </div>

              <Button
                type="submit"
                className="w-full"
                disabled={isReadOnly || passwordBusy}
                data-testid="security-change-password-submit"
              >
                {passwordBusy ? <Loader2 className="size-4 animate-spin" /> : <KeyRound className="size-4" />}
                <span>
                  {passwordBusy
                    ? hasLocalPassword
                      ? "正在更新密码..."
                      : "正在设置本地密码..."
                    : hasLocalPassword
                      ? "保存新密码并注销其他设备"
                      : "设置本地密码并注销其他设备"}
                </span>
              </Button>
            </form>
          </TabsContent>
        </Tabs>

      <AlertDialog open={confirmRevokeAllOpen} onOpenChange={setConfirmRevokeAllOpen}>
        <AlertDialogContent tone="danger" data-testid="revoke-all-confirm-dialog">
          <AlertDialogHeader>
            <AlertDialogTitle>确认注销全部设备？</AlertDialogTitle>
            <AlertDialogDescription>
              此操作将立即下线包括当前设备在内的所有活跃登录会话，您将被退出登录并返回登录页。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel data-testid="revoke-all-cancel-btn">取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              data-testid="revoke-all-confirm-btn"
              onClick={() => {
                setConfirmRevokeAllOpen(false);
                void handleRevokeBatch(false);
              }}
            >
              确认全部注销
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

export function AccountSecurityDialog({
  open,
  onOpenChange,
  user,
  onLogout,
}: AccountSecurityDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[88vh] flex-col overflow-hidden sm:max-w-2xl"
        data-testid="account-security-dialog"
      >
        <DialogHeader className="shrink-0">
          <DialogTitle className="flex items-center gap-2 font-hand text-xl">
            <ShieldCheck className="size-5 text-green" />
            <span>账号安全与登录设备</span>
          </DialogTitle>
          <DialogDescription>
            管理当前账号的活跃登录设备、一键下线教室公用电脑，以及绑定第三方免登账号与修改密码。
          </DialogDescription>
        </DialogHeader>
        <ScrollCueContainer
          direction="vertical"
          showScrollButtons={false}
          className="min-h-0 flex-1"
          viewportClassName="pr-1"
        >
          <AccountSecurityPanel
            active={open}
            user={user}
            onClose={() => onOpenChange(false)}
            onLogout={onLogout}
          />
        </ScrollCueContainer>
        <DialogFooter className="shrink-0">
          <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
            关闭
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
