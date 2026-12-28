import { useState, type SyntheticEvent } from "react";
import { ArrowLeft, Building2 } from "lucide-react";
import type { AuthUser } from "@shared/types";
import {
  bootstrapSchool,
  getLocalizedErrorInfo,
  type SchoolOnboardingStatus,
} from "@/api";
import { useI18n } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";

export interface SchoolBootstrapPanelProps {
  onboardingStatus: SchoolOnboardingStatus | null;
  onAuthenticated: (user: AuthUser) => void;
  onBackToLogin: () => void;
}

export function SchoolBootstrapPanel({
  onboardingStatus,
  onAuthenticated,
  onBackToLogin,
}: SchoolBootstrapPanelProps) {
  const { t, locale } = useI18n();
  const [bootSchoolName, setBootSchoolName] = useState("");
  const [bootSchoolNameEn, setBootSchoolNameEn] = useState("");
  const [bootSchoolCode, setBootSchoolCode] = useState("");
  const [bootStageRange, setBootStageRange] = useState<"elementary" | "middle" | "high" | "k12">("k12");
  const [bootTimezone, setBootTimezone] = useState("Asia/Shanghai");
  const [bootDefaultLocale, setBootDefaultLocale] = useState<"zh-CN" | "en">("zh-CN");
  const [bootToken, setBootToken] = useState("");
  const [bootAdminName, setBootAdminName] = useState("");
  const [bootAdminEmail, setBootAdminEmail] = useState("");
  const [bootAdminPassword, setBootAdminPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (
      !bootSchoolName.trim() ||
      !bootSchoolCode.trim() ||
      !bootAdminName.trim() ||
      !bootAdminEmail.trim() ||
      bootAdminPassword.length < 8
    ) {
      setErrorMsg("请完整填写学校名称、唯一学校代码、管理员姓名、邮箱及至少 8 位密码。");
      return;
    }
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await bootstrapSchool({
        schoolName: bootSchoolName.trim(),
        schoolNameEn: bootSchoolNameEn.trim() || undefined,
        schoolCode: bootSchoolCode.trim().toUpperCase(),
        stageRange: bootStageRange,
        timezone: bootTimezone.trim() || "Asia/Shanghai",
        defaultLocale: bootDefaultLocale,
        adminName: bootAdminName.trim(),
        adminEmail: bootAdminEmail.trim(),
        adminPassword: bootAdminPassword,
        bootstrapToken: bootToken.trim() || undefined,
      });
      onAuthenticated(res.user);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, "建校初始化失败，请核对填写信息后重试。");
      setErrorMsg(info.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4" data-testid="auth-school-bootstrap-panel">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-hand text-xl font-bold text-ink">
            {t.staffOnboarding.bootstrapTitle}
          </h2>
          <p className="text-xs text-ink-muted">
            {t.staffOnboarding.bootstrapSubtitle}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={onBackToLogin}
        >
          <ArrowLeft className="size-3.5" />
          <span>{t.staffOnboarding.bootstrapBackToLogin}</span>
        </Button>
      </div>

      {errorMsg ? (
        <Alert variant="destructive" data-testid="auth-error-alert">
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      ) : null}

      <form
        className="flex flex-col gap-3"
        data-testid="auth-school-bootstrap-form"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="boot-school-name">{t.staffOnboarding.schoolNameLabel}</Label>
            <Input
              id="boot-school-name"
              data-testid="boot-school-name-input"
              placeholder={locale === "en" ? "e.g. Maple Leaf School" : "例如：星河实验中学"}
              value={bootSchoolName}
              onChange={(e) => setBootSchoolName(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="boot-school-code">{t.staffOnboarding.schoolCodeLabel}</Label>
            <Input
              id="boot-school-code"
              data-testid="boot-school-code-input"
              placeholder="e.g. XHSY01"
              value={bootSchoolCode}
              onChange={(e) => setBootSchoolCode(e.target.value.toUpperCase())}
              disabled={submitting}
              required
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="boot-school-name-en">{t.staffOnboarding.schoolNameEnLabel}</Label>
            <Input
              id="boot-school-name-en"
              placeholder="Optional English Name"
              value={bootSchoolNameEn}
              onChange={(e) => setBootSchoolNameEn(e.target.value)}
              disabled={submitting}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="boot-stage-range">{t.staffOnboarding.stageRangeLabel}</Label>
            <select
              id="boot-stage-range"
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={bootStageRange}
              onChange={(e) =>
                setBootStageRange(e.target.value as "elementary" | "middle" | "high" | "k12")
              }
              disabled={submitting}
            >
              <option value="k12">K-12 全学段</option>
              <option value="elementary">小学 (Elementary)</option>
              <option value="middle">初中 (Middle School)</option>
              <option value="high">高中 (High School)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="boot-timezone">{t.staffOnboarding.timezoneLabel}</Label>
            <Input
              id="boot-timezone"
              value={bootTimezone}
              onChange={(e) => setBootTimezone(e.target.value)}
              disabled={submitting}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="boot-default-locale">{t.staffOnboarding.defaultLocaleLabel}</Label>
            <select
              id="boot-default-locale"
              className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm"
              value={bootDefaultLocale}
              onChange={(e) => setBootDefaultLocale(e.target.value as "zh-CN" | "en")}
              disabled={submitting}
            >
              <option value="zh-CN">简体中文 (zh-CN)</option>
              <option value="en">English (en)</option>
            </select>
          </div>
        </div>

        {onboardingStatus?.requiresBootstrapToken ? (
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="boot-token">{t.staffOnboarding.bootstrapTokenLabel}</Label>
            <Input
              id="boot-token"
              type="password"
              data-testid="boot-token-input"
              placeholder={t.staffOnboarding.bootstrapTokenHint}
              value={bootToken}
              onChange={(e) => setBootToken(e.target.value)}
              disabled={submitting}
              required
            />
            <p className="text-xs text-ink-muted">{t.staffOnboarding.bootstrapTokenHint}</p>
          </div>
        ) : null}

        <Separator className="my-1" />

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="boot-admin-name">{t.staffOnboarding.adminNameLabel}</Label>
            <Input
              id="boot-admin-name"
              data-testid="boot-admin-name-input"
              value={bootAdminName}
              onChange={(e) => setBootAdminName(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="boot-admin-email">{t.staffOnboarding.adminEmailLabel}</Label>
            <Input
              id="boot-admin-email"
              type="email"
              data-testid="boot-admin-email-input"
              value={bootAdminEmail}
              onChange={(e) => setBootAdminEmail(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="boot-admin-password">{t.staffOnboarding.adminPasswordLabel}</Label>
          <Input
            id="boot-admin-password"
            type="password"
            autoComplete="new-password"
            data-testid="boot-admin-password-input"
            value={bootAdminPassword}
            onChange={(e) => setBootAdminPassword(e.target.value)}
            disabled={submitting}
            minLength={8}
            required
          />
        </div>

        <Button
          type="submit"
          className="mt-1 w-full"
          data-testid="boot-submit-btn"
          disabled={submitting}
        >
          <Building2 className="size-4" />
          <span>
            {submitting
              ? t.staffOnboarding.bootstrapSubmittingBtn
              : t.staffOnboarding.bootstrapSubmitBtn}
          </span>
        </Button>
      </form>
    </div>
  );
}

export default SchoolBootstrapPanel;
