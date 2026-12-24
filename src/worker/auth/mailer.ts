import type { Env } from "../env";

export interface PasswordResetEmailPayload {
  to: string;
  displayName: string;
  resetUrl: string;
  token: string;
  expiresMinutes: number;
}

export interface EmailDeliveryResult {
  delivered: boolean;
  provider: "resend" | "log-only";
  reason?: string;
}

export async function sendPasswordResetEmail(
  env: Env,
  payload: PasswordResetEmailPayload,
): Promise<EmailDeliveryResult> {
  const provider = (env.EMAIL_PROVIDER || "").trim().toLowerCase();
  const resendApiKey = env.RESEND_API_KEY?.trim();
  const fromAddress = env.EMAIL_FROM?.trim() || "TriEduOS <noreply@trieduos.edu>";

  if ((provider === "resend" || (!provider && resendApiKey)) && resendApiKey) {
    const subject = "TriEduOS 密码重置 / Password Reset";
    const html = [
      `<p>您好 ${payload.displayName}，</p>`,
      `<p>我们收到了您的密码重置请求。请在 ${payload.expiresMinutes} 分钟内点击下方链接重设密码，或在登录页输入一次性重置口令：</p>`,
      `<p><a href="${payload.resetUrl}">${payload.resetUrl}</a></p>`,
      `<p>一次性重置口令：<code>${payload.token}</code></p>`,
      `<p>如果这不是您本人操作，请忽略此邮件。</p>`,
    ].join("");

    const response = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromAddress,
        to: [payload.to],
        subject,
        html,
      }),
    });

    if (!response.ok) {
      console.error(`[TriEduOS Mailer] Resend API error: status=${response.status}`);
      return {
        delivered: false,
        provider: "resend",
        reason: `HTTP_${response.status}`,
      };
    }

    return {
      delivered: true,
      provider: "resend",
    };
  }

  console.info(
    `[TriEduOS Mailer] Email provider not configured; password reset link prepared (expires in ${payload.expiresMinutes}m).`,
  );
  return {
    delivered: false,
    provider: "log-only",
    reason: "EMAIL_PROVIDER_NOT_CONFIGURED",
  };
}
