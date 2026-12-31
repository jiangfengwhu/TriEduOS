import { useState, type SyntheticEvent } from "react";
import { AlertCircle, ArrowLeft, CheckCircle2, Info, KeyRound, Mail, ShieldAlert } from "lucide-react";
import { getLocalizedErrorInfo, requestPasswordReset, resetPassword } from "@/api";
import { useI18n } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface PasswordRecoveryPanelProps {
  emailResetEnabled: boolean;
  initialToken?: string;
  initialEmail?: string;
  onBackToLogin: (prefillEmail?: string) => void;
}

export function PasswordRecoveryPanel({
  emailResetEnabled,
  initialToken = "",
  initialEmail = "",
  onBackToLogin,
}: PasswordRecoveryPanelProps) {
  const { t, locale } = useI18n();
  const isEn = locale === "en";
  const hasInitialToken = Boolean(initialToken.trim());
  const [step, setStep] = useState<"request" | "reset">(
    hasInitialToken || !emailResetEnabled ? "reset" : "request",
  );
  const [email, setEmail] = useState(initialEmail.includes("@") ? initialEmail : "");
  const [emailSent, setEmailSent] = useState(false);
  const [token, setToken] = useState(initialToken);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [resetDone, setResetDone] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function handleRequestSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedEmail = email.trim();
    if (!trimmedEmail || !trimmedEmail.includes("@")) {
      setErrorMsg(t.errors.INVALID_EMAIL);
      return;
    }
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await requestPasswordReset(trimmedEmail);
      setEmailSent(true);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, t.errors.MAIL_DELIVERY_FAILED);
      setErrorMsg(info.message);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResetSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedToken = token.trim();
    if (!trimmedToken) {
      setErrorMsg(t.errors.INVALID_RESET_TOKEN);
      return;
    }
    if (newPassword.length < 8) {
      setErrorMsg(t.errors.WEAK_PASSWORD);
      return;
    }
    if (newPassword !== confirmPassword) {
      setErrorMsg(t.auth.recoveryPasswordMismatch);
      return;
    }
    setErrorMsg(null);
    setSubmitting(true);
    try {
      await resetPassword({
        token: trimmedToken,
        newPassword,
      });
      setResetDone(true);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, t.errors.INVALID_RESET_TOKEN);
      setErrorMsg(info.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4" data-testid="auth-password-recovery-panel">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-hand text-xl font-bold text-ink">
            {t.auth.recoveryTitle}
          </h2>
          <p className="text-xs leading-relaxed text-ink-muted">
            {t.auth.recoverySubtitle}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          data-testid="auth-recovery-back-btn"
          onClick={() => onBackToLogin(email.trim() || undefined)}
        >
          <ArrowLeft className="size-3.5" />
          <span>{t.auth.recoveryBackToLogin}</span>
        </Button>
      </div>

      {errorMsg ? (
        <Alert
          variant="destructive"
          data-testid="auth-error-alert"
          className="border-red/60 bg-red/10 text-ink"
        >
          <AlertCircle className="size-4 text-red" aria-hidden="true" />
          <AlertTitle className="font-bold text-red">
            {isEn ? "Unable to complete request" : "操作未完成"}
          </AlertTitle>
          <AlertDescription className="text-xs leading-relaxed text-ink">
            {errorMsg}
          </AlertDescription>
        </Alert>
      ) : null}

      {resetDone ? (
        <div className="space-y-4" data-testid="auth-reset-success-alert">
          <Alert>
            <CheckCircle2 className="size-4 text-green" />
            <AlertTitle>{t.auth.recoveryResetSuccessTitle}</AlertTitle>
            <AlertDescription>{t.auth.recoveryResetSuccessDesc}</AlertDescription>
          </Alert>
          <Button
            type="button"
            className="w-full"
            data-testid="auth-reset-success-login-btn"
            onClick={() => onBackToLogin(email.trim() || undefined)}
          >
            <ArrowLeft className="size-4" />
            <span>{t.auth.recoveryBackToLogin}</span>
          </Button>
        </div>
      ) : step === "request" && emailResetEnabled ? (
        <div className="space-y-4">
          {emailSent ? (
            <Alert data-testid="auth-forgot-sent-alert">
              <CheckCircle2 className="size-4 text-green" />
              <AlertTitle>{t.auth.recoverySentTitle}</AlertTitle>
              <AlertDescription>{t.auth.recoverySentDesc}</AlertDescription>
            </Alert>
          ) : null}

          <form
            className="flex flex-col gap-3.5"
            data-testid="auth-forgot-password-form"
            onSubmit={(e) => void handleRequestSubmit(e)}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="auth-forgot-email">{t.auth.recoveryEmailLabel}</Label>
              <Input
                id="auth-forgot-email"
                name="email"
                type="email"
                autoComplete="email"
                data-testid="auth-forgot-email-input"
                placeholder={t.auth.recoveryEmailPlaceholder}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                disabled={submitting}
                required
              />
            </div>

            <Button
              type="submit"
              className="w-full"
              data-testid="auth-forgot-submit-btn"
              disabled={submitting}
            >
              <Mail className="size-4" />
              <span>{submitting ? t.auth.recoverySendingBtn : t.auth.recoverySendBtn}</span>
            </Button>
          </form>

          <div className="flex justify-center pt-1">
            <Button
              type="button"
              variant="link"
              size="xs"
              className="h-auto p-0 text-xs font-medium text-ink-you underline underline-offset-2"
              data-testid="auth-recovery-have-token-btn"
              onClick={() => {
                setErrorMsg(null);
                setStep("reset");
              }}
            >
              {t.auth.recoveryHaveTokenBtn}
            </Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3.5">
          {!hasInitialToken ? (
            <Alert
              data-testid={
                !emailResetEnabled ? "auth-forgot-mail-disabled-notice" : "auth-recovery-code-guide"
              }
              className="border-ink-you/30 bg-paper-shade/70"
            >
              {!emailResetEnabled ? (
                <ShieldAlert className="size-4 text-ink-you" aria-hidden="true" />
              ) : (
                <Info className="size-4 text-ink-you" aria-hidden="true" />
              )}
              <AlertTitle className="text-sm font-bold text-ink">
                {!emailResetEnabled
                  ? t.auth.recoveryMailDisabledTitle
                  : isEn
                    ? "How to get a one-time reset code"
                    : "如何获取一次性密码重置码？"}
              </AlertTitle>
              <AlertDescription
                data-testid="auth-recovery-code-guide-body"
                className="mt-1 space-y-1 text-xs leading-relaxed text-ink-soft"
              >
                {!emailResetEnabled ? <p>{t.auth.recoveryMailDisabledDesc}</p> : null}
                <p>
                  {isEn
                    ? "Students & Parents: Contact your homeroom teacher to issue a one-time reset code from Class Roster."
                    : "· 学生 / 家长：请联系班主任在「班级名册」后台签发一次性密码重置码；"}
                </p>
                <p>
                  {isEn
                    ? "Teachers: Contact your school administrator to issue a one-time reset code in School Admin."
                    : "· 教师：请联系学校管理员在「教务管理后台」签发一次性密码重置码；"}
                </p>
                <p className="text-ink-muted">
                  {isEn
                    ? "Enter the code below and set a new password (at least 8 characters)."
                    : "获取后在下方填写重置码并设置新密码（至少 8 位），提交后即可重新登录。"}
                </p>
              </AlertDescription>
            </Alert>
          ) : null}

          {hasInitialToken ? (
            <Alert data-testid="auth-reset-token-link-notice">
              <KeyRound className="size-4" />
              <AlertDescription>{t.auth.recoveryTokenFromLinkNotice}</AlertDescription>
            </Alert>
          ) : null}

          <form
            className="flex flex-col gap-3.5 rounded-md border border-line-soft bg-paper/70 p-3.5"
            data-testid="auth-reset-password-form"
            onSubmit={(e) => void handleResetSubmit(e)}
          >
            <div className="flex flex-col gap-1.5">
              <Label htmlFor="auth-reset-token">{t.auth.recoveryTokenLabel}</Label>
              <Input
                id="auth-reset-token"
                name="resetToken"
                type="text"
                autoComplete="one-time-code"
                data-testid="auth-reset-token-input"
                placeholder={t.auth.recoveryTokenPlaceholder}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                disabled={submitting}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="auth-reset-password">{t.auth.recoveryNewPasswordLabel}</Label>
              <Input
                id="auth-reset-password"
                name="newPassword"
                type="password"
                autoComplete="new-password"
                data-testid="auth-reset-password-input"
                placeholder={t.auth.recoveryNewPasswordLabel}
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                disabled={submitting}
                minLength={8}
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <Label htmlFor="auth-reset-confirm-password">
                {t.auth.recoveryConfirmPasswordLabel}
              </Label>
              <Input
                id="auth-reset-confirm-password"
                name="confirmPassword"
                type="password"
                autoComplete="new-password"
                data-testid="auth-reset-confirm-password-input"
                placeholder={t.auth.recoveryConfirmPasswordLabel}
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                disabled={submitting}
                minLength={8}
                required
              />
            </div>

            <Button
              type="submit"
              className="mt-1 w-full"
              data-testid="auth-reset-submit-btn"
              disabled={submitting}
            >
              <KeyRound className="size-4" />
              <span>
                {submitting ? t.auth.recoveryResetSubmittingBtn : t.auth.recoveryResetSubmitBtn}
              </span>
            </Button>
          </form>

          {emailResetEnabled ? (
            <div className="flex justify-center pt-1">
              <Button
                type="button"
                variant="link"
                size="xs"
                className="h-auto p-0 text-xs font-medium text-ink-you underline underline-offset-2"
                data-testid="auth-recovery-use-email-btn"
                onClick={() => {
                  setErrorMsg(null);
                  setStep("request");
                }}
              >
                {t.auth.recoveryUseEmailBtn}
              </Button>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}

export default PasswordRecoveryPanel;
