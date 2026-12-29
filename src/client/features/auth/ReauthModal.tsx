import { useEffect, useState } from "react";
import { AlertCircle, KeyRound, Loader2, LogOut, ShieldCheck, Users } from "lucide-react";
import type { AuthUser, SavedAccountItem, WorkspaceRole } from "@shared/types";
import { loginAccount, startSandboxTour, switchSavedAccount } from "@/api";
import { Alert, AlertDescription } from "@/components/ui/alert";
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

export interface ReauthModalProps {
  open: boolean;
  currentUser: AuthUser;
  savedAccounts: SavedAccountItem[];
  onReauthenticated: (nextUser: AuthUser) => void;
  onSignOut: () => void;
}

function getDefaultIdentifier(user: AuthUser): string {
  if (user.email && !user.email.endsWith("@sandbox.trieduos.local")) {
    return user.email;
  }
  if (user.phone) {
    return user.phone;
  }
  return user.email || "";
}

function toRoleLabel(role: string): string {
  switch (role) {
    case "admin":
      return "管理员";
    case "teacher":
      return "教师";
    case "student":
      return "学生";
    case "parent":
      return "家长";
    default:
      return role;
  }
}

export function ReauthModal({
  open,
  currentUser,
  savedAccounts,
  onReauthenticated,
  onSignOut,
}: ReauthModalProps) {
  const [identifier, setIdentifier] = useState(() => getDefaultIdentifier(currentUser));
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [switchingAccountId, setSwitchingAccountId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setIdentifier(getDefaultIdentifier(currentUser));
      setPassword("");
      setErrorMsg(null);
      setSubmitting(false);
      setSwitchingAccountId(null);
    }
  }, [open, currentUser]);

  const otherActiveAccounts = savedAccounts.filter(
    (acc) => acc.userId !== currentUser.id && acc.status === "active",
  );

  const handleSubmit = async (e: { preventDefault: () => void }) => {
    e.preventDefault();
    const trimmedIdentifier = identifier.trim();
    if (!trimmedIdentifier || !password) {
      setErrorMsg("请输入账号标识与密码后再继续。");
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const res = await loginAccount({
        identifier: trimmedIdentifier,
        password,
      });
      setPassword("");
      onReauthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "身份验证失败，请检查账号或密码。");
    } finally {
      setSubmitting(false);
    }
  };

  const handleQuickSwitch = async (userId: string) => {
    setSwitchingAccountId(userId);
    setErrorMsg(null);
    try {
      const res = await switchSavedAccount(userId);
      onReauthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "切换已保存账号失败，请使用密码登录。");
    } finally {
      setSwitchingAccountId(null);
    }
  };

  const handleRestartSandbox = async () => {
    setSubmitting(true);
    setErrorMsg(null);
    try {
      const sandboxRole: WorkspaceRole =
        currentUser.role === "student" || currentUser.role === "parent"
          ? currentUser.role
          : "teacher";
      const res = await startSandboxTour(sandboxRole);
      onReauthenticated(res.user);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "重新开启沙盒体验失败，请退出后重试。");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} modal>
      <DialogContent
        showCloseButton={false}
        stock="paper"
        seed="session-reauth-modal"
        data-testid="session-reauth-modal"
        className="max-w-md gap-5"
        onInteractOutside={(e) => e.preventDefault()}
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        <DialogHeader>
          <div className="flex items-center gap-2">
            <KeyRound className="size-5 shrink-0 text-ink-you" aria-hidden="true" />
            <DialogTitle className="font-hand text-xl font-bold text-ink">
              登录状态已过期，请验证身份继续
            </DialogTitle>
          </div>
          <DialogDescription className="text-xs leading-relaxed text-ink-muted">
            当前页面与未保存的编辑内容已完整保留。验证通过后将自动继续提交刚才的操作，不会中断您的工作。
          </DialogDescription>
        </DialogHeader>

        <div className="flex items-center justify-between gap-2 rounded-md border border-line-soft bg-paper-shade px-3 py-2 text-xs">
          <div className="flex min-w-0 items-center gap-2">
            <ShieldCheck className="size-4 shrink-0 text-green" aria-hidden="true" />
            <span className="truncate font-medium text-ink">
              当前书桌：{currentUser.displayName}
            </span>
          </div>
          <Badge variant="outline" className="shrink-0 text-xs">
            {toRoleLabel(currentUser.role)}
          </Badge>
        </div>

        {errorMsg ? (
          <Alert variant="destructive" data-testid="session-reauth-error">
            <AlertCircle className="size-4" aria-hidden="true" />
            <AlertDescription className="text-xs">{errorMsg}</AlertDescription>
          </Alert>
        ) : null}

        {currentUser.isSandbox ? (
          <div className="space-y-3">
            <p className="text-xs leading-relaxed text-ink-muted">
              当前只读体验会话已结束。您可以一键续期体验会话，或退出后使用正式账号登录。
            </p>
            <Button
              type="button"
              className="w-full"
              disabled={submitting}
              data-testid="session-reauth-sandbox-btn"
              onClick={() => void handleRestartSandbox()}
            >
              {submitting ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
              ) : null}
              <span>继续只读体验</span>
            </Button>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="reauth-identifier" className="text-xs font-medium text-ink">
                账号（邮箱 / 手机号 / 学号）
              </Label>
              <Input
                id="reauth-identifier"
                data-testid="session-reauth-identifier"
                type="text"
                autoComplete="username"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                disabled={submitting}
                placeholder="请输入邮箱、手机号或学号"
              />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="reauth-password" className="text-xs font-medium text-ink">
                登录密码
              </Label>
              <Input
                id="reauth-password"
                data-testid="session-reauth-password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                disabled={submitting}
                placeholder="请输入登录密码以恢复会话"
                autoFocus
              />
            </div>

            <Button
              type="submit"
              className="w-full"
              disabled={submitting || switchingAccountId !== null}
              data-testid="session-reauth-submit"
            >
              {submitting ? (
                <Loader2 className="mr-1.5 size-4 animate-spin" aria-hidden="true" />
              ) : null}
              <span>{submitting ? "正在验证..." : "验证并继续"}</span>
            </Button>
          </form>
        )}

        {otherActiveAccounts.length > 0 ? (
          <div className="space-y-2 border-t border-line-soft pt-3">
            <div className="flex items-center gap-1.5 text-xs font-medium text-ink-muted">
              <Users className="size-3.5" aria-hidden="true" />
              <span>或切换至本机其他已保存账号（将清空当前工作台缓存）</span>
            </div>
            <div className="flex flex-wrap gap-2">
              {otherActiveAccounts.slice(0, 3).map((acc) => (
                <Button
                  key={acc.userId}
                  type="button"
                  size="sm"
                  variant="outline"
                  className="h-8 text-xs"
                  disabled={submitting || switchingAccountId !== null}
                  data-testid={`session-reauth-switch-${acc.userId}`}
                  onClick={() => void handleQuickSwitch(acc.userId)}
                >
                  {switchingAccountId === acc.userId ? (
                    <Loader2 className="mr-1 size-3 animate-spin" aria-hidden="true" />
                  ) : null}
                  <span>
                    {acc.displayName.includes(toRoleLabel(acc.role))
                      ? acc.displayName
                      : `${acc.displayName}（${toRoleLabel(acc.role)}）`}
                  </span>
                </Button>
              ))}
            </div>
          </div>
        ) : null}

        <DialogFooter className="border-t border-line-soft pt-3 sm:justify-between">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-xs text-ink-muted hover:text-red"
            disabled={submitting || switchingAccountId !== null}
            data-testid="session-reauth-signout"
            onClick={onSignOut}
          >
            <LogOut className="mr-1.5 size-3.5" aria-hidden="true" />
            <span>切换账号 / 退出登录</span>
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
