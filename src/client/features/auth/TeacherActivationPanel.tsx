import { useEffect, useState, type SyntheticEvent } from "react";
import { ArrowLeft, CheckCircle2 } from "lucide-react";
import type { AuthUser } from "@shared/types";
import {
  completeTeacherActivation,
  getLocalizedErrorInfo,
  inspectTeacherActivationToken,
  type TeacherActivationPreview,
} from "@/api";
import { useI18n } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

export interface TeacherActivationPanelProps {
  token: string;
  onAuthenticated: (user: AuthUser) => void;
  onBackToLogin: () => void;
}

export function TeacherActivationPanel({
  token,
  onAuthenticated,
  onBackToLogin,
}: TeacherActivationPanelProps) {
  const { t } = useI18n();
  const [preview, setPreview] = useState<TeacherActivationPreview | null>(null);
  const [inspecting, setInspecting] = useState(Boolean(token));
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setInspecting(false);
      setPreview(null);
      return;
    }
    let active = true;
    setInspecting(true);
    setErrorMsg(null);
    void inspectTeacherActivationToken(token)
      .then((res) => {
        if (active) {
          setPreview(res);
        }
      })
      .catch((err) => {
        if (active) {
          const info = getLocalizedErrorInfo(err, t, t.staffOnboarding.activateInvalidLink);
          setPreview(null);
          setErrorMsg(info.message);
        }
      })
      .finally(() => {
        if (active) setInspecting(false);
      });
    return () => {
      active = false;
    };
  }, [token, t]);

  async function handleSubmit(event: SyntheticEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token) {
      setErrorMsg(t.staffOnboarding.activateInvalidLink);
      return;
    }
    if (password.length < 8) {
      setErrorMsg("密码至少需要 8 位字符。");
      return;
    }
    if (password !== confirmPassword) {
      setErrorMsg(t.staffOnboarding.activatePasswordMismatch);
      return;
    }
    setErrorMsg(null);
    setSubmitting(true);
    try {
      const res = await completeTeacherActivation({
        token,
        password,
      });
      onAuthenticated(res.user);
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, t.staffOnboarding.activateInvalidLink);
      setErrorMsg(info.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-4" data-testid="auth-teacher-activate-panel">
      <div className="flex items-start justify-between gap-2">
        <div>
          <h2 className="font-hand text-xl font-bold text-ink">
            {t.staffOnboarding.activateTitle}
          </h2>
          <p className="text-xs text-ink-muted">
            {t.staffOnboarding.activateSubtitle}
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={onBackToLogin}
        >
          <ArrowLeft className="size-3.5" />
          <span>{t.staffOnboarding.activateBackToLogin}</span>
        </Button>
      </div>

      {errorMsg ? (
        <Alert variant="destructive" data-testid="auth-error-alert">
          <AlertTitle>操作未完成</AlertTitle>
          <AlertDescription>{errorMsg}</AlertDescription>
        </Alert>
      ) : null}

      {inspecting ? (
        <div className="rounded-md border border-dashed border-ink/20 bg-paper-soft/50 p-4 text-sm text-ink-muted">
          {t.staffOnboarding.activateLoading}
        </div>
      ) : preview ? (
        <form
          className="flex flex-col gap-3.5"
          data-testid="auth-teacher-activate-form"
          onSubmit={(e) => void handleSubmit(e)}
        >
          <div className="space-y-1 rounded-md border border-ink/15 bg-paper-soft/60 p-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-muted">{t.staffOnboarding.activateSchoolLabel}</span>
              <span className="font-semibold text-ink">
                {preview.schoolName} ({preview.schoolCode})
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-muted">{t.staffOnboarding.activateNameLabel}</span>
              <span className="font-semibold text-ink">{preview.displayName}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-ink-muted">{t.staffOnboarding.activateEmailLabel}</span>
              <span className="font-mono text-ink">{preview.email}</span>
            </div>
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="auth-activate-password">
              {t.staffOnboarding.activatePasswordLabel}
            </Label>
            <Input
              id="auth-activate-password"
              type="password"
              autoComplete="new-password"
              data-testid="auth-activate-password-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              minLength={8}
              required
            />
          </div>

          <div className="flex flex-col gap-1.5">
            <Label htmlFor="auth-activate-confirm-password">
              {t.staffOnboarding.activateConfirmPasswordLabel}
            </Label>
            <Input
              id="auth-activate-confirm-password"
              type="password"
              autoComplete="new-password"
              data-testid="auth-activate-confirm-password-input"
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
            data-testid="auth-activate-submit-btn"
            disabled={submitting}
          >
            <CheckCircle2 className="size-4" />
            <span>
              {submitting
                ? t.staffOnboarding.activateSubmittingBtn
                : t.staffOnboarding.activateSubmitBtn}
            </span>
          </Button>
        </form>
      ) : (
        <div className="rounded-md border border-dashed border-destructive/40 bg-destructive/5 p-4 text-sm text-destructive">
          {t.staffOnboarding.activateInvalidLink}
        </div>
      )}
    </div>
  );
}

export default TeacherActivationPanel;
