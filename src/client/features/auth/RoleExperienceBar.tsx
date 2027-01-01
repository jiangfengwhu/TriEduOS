import { useState } from "react";
import { ArrowLeftRight, BookOpen, Eye, GraduationCap, HeartHandshake, Sparkles } from "lucide-react";
import type { WorkspaceRole } from "@shared/types";
import { useI18nNamespace } from "@/core";
import { Button } from "@/components/ui/button";
import { Paper } from "@/components/ui/paper";
import { PeelCorner, PeelCornerPage, PeelCornerUnder } from "@/components/ui/peel-corner";

export interface RoleExperienceBarProps {
  sandboxTourEnabled: boolean;
  demoLoginEnabled: boolean;
  busyKey: string | null;
  onStartSandbox: (role: WorkspaceRole) => void;
  onDemoLogin: (role: WorkspaceRole) => void;
}

export function RoleExperienceBar({
  sandboxTourEnabled,
  demoLoginEnabled,
  busyKey,
  onStartSandbox,
  onDemoLogin,
}: RoleExperienceBarProps) {
  const { t, tn } = useI18nNamespace("auth");
  const [preferredMode, setPreferredMode] = useState<"sandbox" | "demo" | null>(null);

  const bothEnabled = sandboxTourEnabled && demoLoginEnabled;
  const effectiveMode: "sandbox" | "demo" | null = bothEnabled
    ? (preferredMode ?? "sandbox")
    : sandboxTourEnabled
      ? "sandbox"
      : demoLoginEnabled
        ? "demo"
        : null;

  if (!effectiveMode) {
    return null;
  }

  const isBusy = busyKey !== null;

  if (effectiveMode === "sandbox") {
    return (
      <PeelCorner
        seed="auth-sandbox-peel"
        corner="bottom-right"
        data-testid="auth-sandbox-card"
        className="w-full"
      >
        <PeelCornerPage stock="index-card" rules="none" className="p-4 pb-5">
          <div className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="space-y-0.5">
                <div className="flex items-center gap-1.5">
                  <Eye className="size-4 shrink-0 text-ink-you" />
                  <h2 className="font-hand text-base font-bold text-ink">
                    {t.auth.sandboxTitle}
                  </h2>
                </div>
                <p className="text-xs text-ink-muted">{t.auth.sandboxSubtitle}</p>
              </div>
              {bothEnabled ? (
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  className="min-h-9 shrink-0 px-2 py-1 text-xs font-medium text-ink-you sm:min-h-0 sm:h-auto"
                  data-testid="auth-demo-accounts-toggle"
                  disabled={isBusy}
                  onClick={() => setPreferredMode("demo")}
                >
                  <ArrowLeftRight className="size-3.5 shrink-0" />
                  <span>{t.auth.sandboxSwitchToDemo}</span>
                </Button>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-2 pr-8 sm:flex-nowrap">
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="min-h-9 flex-1 shrink-0 whitespace-nowrap sm:min-h-0"
                data-testid="auth-sandbox-teacher"
                disabled={isBusy}
                onClick={() => onStartSandbox("teacher")}
              >
                <GraduationCap className="size-4 shrink-0" />
                <span>
                  {busyKey === "sandbox:teacher"
                    ? tn("sandboxEntering", "进入中...")
                    : tn("sandboxRoleTeacher", "教师沙盒")}
                </span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="min-h-9 flex-1 shrink-0 whitespace-nowrap sm:min-h-0"
                data-testid="auth-sandbox-student"
                disabled={isBusy}
                onClick={() => onStartSandbox("student")}
              >
                <BookOpen className="size-4 shrink-0" />
                <span>
                  {busyKey === "sandbox:student"
                    ? tn("sandboxEntering", "进入中...")
                    : tn("sandboxRoleStudent", "学生沙盒")}
                </span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                className="min-h-9 flex-1 shrink-0 whitespace-nowrap sm:min-h-0"
                data-testid="auth-sandbox-parent"
                disabled={isBusy}
                onClick={() => onStartSandbox("parent")}
              >
                <HeartHandshake className="size-4 shrink-0" />
                <span>
                  {busyKey === "sandbox:parent"
                    ? tn("sandboxEntering", "进入中...")
                    : tn("sandboxRoleParent", "家长沙盒")}
                </span>
              </Button>
            </div>
          </div>
        </PeelCornerPage>
        <PeelCornerUnder className="flex items-end justify-end p-3 text-xs font-bold text-ink-you">
          {tn("sandboxPeelNote", "只读体验模式 · 安全只读保护")}
        </PeelCornerUnder>
      </PeelCorner>
    );
  }

  return (
    <Paper
      stock="kraft"
      seed="auth-demo-folder"
      data-testid="auth-demo-folder"
      className="w-full p-4"
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="space-y-0.5">
            <div className="flex items-center gap-1.5">
              <Sparkles className="size-4 shrink-0 text-marker" />
              <h2 className="font-hand text-base font-bold text-ink">
                {t.auth.demoTitle}
              </h2>
            </div>
            <p className="text-xs text-ink-soft">{t.auth.demoSubtitle}</p>
          </div>
          {bothEnabled ? (
            <Button
              type="button"
              size="xs"
              variant="ghost"
              className="min-h-9 shrink-0 px-2 py-1 text-xs font-medium text-ink-you sm:min-h-0 sm:h-auto"
              data-testid="auth-sandbox-mode-toggle"
              disabled={isBusy}
              onClick={() => setPreferredMode("sandbox")}
            >
              <ArrowLeftRight className="size-3.5 shrink-0" />
              <span>{t.auth.demoSwitchToSandbox}</span>
            </Button>
          ) : null}
        </div>

        <div className="grid grid-cols-3 gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-9 shrink-0 whitespace-nowrap sm:min-h-0"
            data-testid="auth-demo-teacher"
            disabled={isBusy}
            onClick={() => onDemoLogin("teacher")}
          >
            <GraduationCap className="size-4 shrink-0" />
            <span>
              {busyKey === "demo:teacher"
                ? tn("demoSigningIn", "登录中...")
                : tn("demoRoleTeacher", "林老师")}
            </span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-9 shrink-0 whitespace-nowrap sm:min-h-0"
            data-testid="auth-demo-student"
            disabled={isBusy}
            onClick={() => onDemoLogin("student")}
          >
            <BookOpen className="size-4 shrink-0" />
            <span>
              {busyKey === "demo:student"
                ? tn("demoSigningIn", "登录中...")
                : tn("demoRoleStudent", "陈同学")}
            </span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="min-h-9 shrink-0 whitespace-nowrap sm:min-h-0"
            data-testid="auth-demo-parent"
            disabled={isBusy}
            onClick={() => onDemoLogin("parent")}
          >
            <HeartHandshake className="size-4 shrink-0" />
            <span>
              {busyKey === "demo:parent"
                ? tn("demoSigningIn", "登录中...")
                : tn("demoRoleParent", "陈家长")}
            </span>
          </Button>
        </div>
      </div>
    </Paper>
  );
}
