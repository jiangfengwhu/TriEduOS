import { useState, type SyntheticEvent } from "react";
import { ArrowLeft, IdCard, KeyRound } from "lucide-react";
import type { AuthUser } from "@shared/types";
import { claimStudentAccount, getLocalizedErrorInfo } from "@/api";
import { useI18n } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface StudentClaimPanelProps {
  initialJoinCode?: string;
  initialStudentNo?: string;
  prefilledFromLink?: boolean;
  onAuthenticated: (user: AuthUser) => void;
  onBackToLogin: () => void;
  onSwitchToStudentNoLogin: (studentNo: string, classCode: string) => void;
}

export function StudentClaimPanel({
  initialJoinCode = "",
  initialStudentNo = "",
  prefilledFromLink = false,
  onAuthenticated,
  onBackToLogin,
  onSwitchToStudentNoLogin,
}: StudentClaimPanelProps) {
  const { t, locale } = useI18n();
  const [claimCode, setClaimCode] = useState(initialJoinCode);
  const [claimName, setClaimName] = useState("");
  const [claimStudentNo, setClaimStudentNo] = useState(initialStudentNo);
  const [claimPersonalCode, setClaimPersonalCode] = useState("");
  const [claimPassword, setClaimPassword] = useState("");
  const [claimOptionalEmail, setClaimOptionalEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedCode = claimCode.trim().toUpperCase();
    const trimmedName = claimName.trim();
    const trimmedStudentNo = claimStudentNo.trim();
    const normalizedPersonalCode = claimPersonalCode.replace(/\s+/g, "").toUpperCase();
    if (
      !trimmedCode ||
      !trimmedName ||
      !trimmedStudentNo ||
      !normalizedPersonalCode ||
      claimPassword.length < 8
    ) {
      setErrorMsg("请填写班级码/学校码、姓名、学号、专属认领码及至少 8 位登录密码。");
      setErrorCode("VALIDATION_ERROR");
      return;
    }
    setErrorMsg(null);
    setErrorCode(null);
    setSubmitting(true);
    try {
      const isClassJoinCode = trimmedCode.startsWith("CLS-") || trimmedCode.startsWith("CLS");
      const res = await claimStudentAccount({
        joinCode: isClassJoinCode ? trimmedCode : undefined,
        schoolCode: isClassJoinCode ? undefined : trimmedCode,
        displayName: trimmedName,
        studentNo: trimmedStudentNo,
        claimCode: normalizedPersonalCode,
        password: claimPassword,
        email: claimOptionalEmail.trim() || undefined,
        preferredLocale: locale,
      });
      onAuthenticated(res.user);
    } catch (err) {
      const info = getLocalizedErrorInfo(
        err,
        t,
        "无法完成账号认领，请核对班级码/学校码、姓名、学号与专属认领码，或联系班主任重置认领码。",
      );
      setErrorCode(info.code ?? null);
      setErrorMsg(info.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4" data-testid="auth-student-claim-panel">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-hand text-xl font-bold text-ink">
            {t.auth.claimStudentTab}
          </h2>
          <p className="text-xs leading-relaxed text-ink-muted">
            {t.auth.claimStudentSubtitle}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="auth-claim-back-btn"
          onClick={onBackToLogin}
        >
          <ArrowLeft className="size-3.5" />
          <span>{t.auth.claimBackToLogin}</span>
        </Button>
      </div>

      {errorMsg ? (
        <Alert variant="destructive" data-testid="auth-error-alert">
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription className="space-y-2">
            <p>{errorMsg}</p>
            {errorCode === "STUDENT_ALREADY_CLAIMED" || errorCode === "CLAIM_VERIFICATION_FAILED" ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="auth-already-claimed-login-btn"
                onClick={() =>
                  onSwitchToStudentNoLogin(claimStudentNo.trim(), claimCode.trim().toUpperCase())
                }
              >
                <KeyRound className="size-3.5" />
                <span>{t.auth.alreadyClaimedLoginCta}</span>
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ) : null}

      <form className="flex flex-col gap-3.5" onSubmit={(e) => void handleSubmit(e)}>
        {prefilledFromLink ? (
          <Alert data-testid="auth-claim-prefill-notice">
            <IdCard className="size-4" />
            <AlertTitle>已自动识别学生扫码认领信息</AlertTitle>
            <AlertDescription>
              已为您预填班级码与学号，请核对后补充姓名、纸质卡上的一次性专属认领码并设置登录密码。
            </AlertDescription>
          </Alert>
        ) : null}

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="auth-claim-code">{t.auth.claimCodeLabel}</Label>
          <Input
            id="auth-claim-code"
            name="claimCode"
            type="text"
            data-testid="auth-claim-code-input"
            placeholder={t.auth.claimCodePlaceholder}
            value={claimCode}
            onChange={(e) => setClaimCode(e.target.value.toUpperCase())}
            disabled={submitting}
            required
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="auth-claim-name">学生姓名</Label>
            <Input
              id="auth-claim-name"
              name="claimName"
              type="text"
              data-testid="auth-claim-name-input"
              placeholder="请输入花名册姓名"
              value={claimName}
              onChange={(e) => setClaimName(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="auth-claim-student-no">{t.auth.claimStudentNoLabel}</Label>
            <Input
              id="auth-claim-student-no"
              name="claimStudentNo"
              type="text"
              data-testid="auth-claim-student-no-input"
              placeholder={t.auth.claimStudentNoPlaceholder}
              value={claimStudentNo}
              onChange={(e) => setClaimStudentNo(e.target.value)}
              disabled={submitting}
              required
            />
          </div>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="auth-claim-personal-code">{t.auth.claimPersonalCodeLabel}</Label>
          <Input
            id="auth-claim-personal-code"
            name="claimPersonalCode"
            type="text"
            autoComplete="one-time-code"
            data-testid="auth-claim-personal-code-input"
            placeholder={t.auth.claimPersonalCodePlaceholder}
            value={claimPersonalCode}
            onChange={(e) => setClaimPersonalCode(e.target.value.replace(/\s+/g, "").toUpperCase())}
            disabled={submitting}
            required
          />
          <p className="text-xs text-ink-muted">{t.auth.claimPersonalCodeHint}</p>
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="auth-claim-password">设置登录密码（至少 8 位）</Label>
          <Input
            id="auth-claim-password"
            name="claimPassword"
            type="password"
            autoComplete="new-password"
            data-testid="auth-claim-password-input"
            placeholder="请设置登录密码（至少 8 位）"
            value={claimPassword}
            onChange={(e) => setClaimPassword(e.target.value)}
            disabled={submitting}
            minLength={8}
            required
          />
        </div>

        <div className="flex flex-col gap-1.5">
          <Label htmlFor="auth-claim-email">{t.auth.claimOptionalEmailLabel}</Label>
          <Input
            id="auth-claim-email"
            name="claimEmail"
            type="email"
            placeholder="可留空，后续可用学号 + 班级码登录"
            value={claimOptionalEmail}
            onChange={(e) => setClaimOptionalEmail(e.target.value)}
            disabled={submitting}
          />
        </div>

        <Button
          type="submit"
          data-testid="auth-claim-submit"
          className="mt-1 w-full"
          disabled={submitting}
        >
          <IdCard className="size-4" />
          <span>{submitting ? t.auth.claimingButton : t.auth.claimSubmitButton}</span>
        </Button>
      </form>
    </div>
  );
}

export default StudentClaimPanel;
