package mail

import (
	"context"
	"errors"
	"fmt"
	"html"
	"net/url"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

// ErrNotConfigured is returned when attempting to send mail without a configured provider.
var ErrNotConfigured = errors.New("mail service is not configured")

// Message represents an outbound transactional email message.
type Message struct {
	To       string
	Subject  string
	TextBody string
	HTMLBody string
}

// PasswordResetEmailParams holds parameters for rendering a password reset email.
type PasswordResetEmailParams struct {
	To               string
	DisplayName      string
	Token            string
	ResetURL         string
	Locale           string
	ExpiresInMinutes int
}

// Mailer is the pluggable outbound email gateway interface.
type Mailer interface {
	Provider() string
	IsConfigured() bool
	Send(ctx context.Context, msg Message) error
}

type noopMailer struct{}

func (noopMailer) Provider() string {
	return "none"
}

func (noopMailer) IsConfigured() bool {
	return false
}

func (noopMailer) Send(context.Context, Message) error {
	return ErrNotConfigured
}

// NewMailer constructs a Mailer implementation from MailConfig.
// Returns a non-configured NoopMailer if no valid provider is configured.
func NewMailer(cfg config.MailConfig) Mailer {
	if !cfg.IsConfigured() {
		return noopMailer{}
	}
	switch strings.ToLower(strings.TrimSpace(cfg.Provider)) {
	case "smtp":
		return NewSMTPMailer(cfg)
	case "resend":
		return NewResendMailer(cfg)
	default:
		return noopMailer{}
	}
}

// BuildResetURL constructs the direct password reset link for the SPA using a URL fragment
// so browsers do not transmit the plaintext reset token to server access logs or Referer headers.
func BuildResetURL(baseURL, token string) string {
	trimmedBase := strings.TrimRight(strings.TrimSpace(baseURL), "/")
	if trimmedBase == "" {
		trimmedBase = "https://" + config.DefaultAppDomain
	}
	return trimmedBase + "/#resetToken=" + url.QueryEscape(strings.TrimSpace(token))
}

// BuildPasswordResetMessage renders a localized (zh-CN or en) password reset email
// containing the clickable reset link, plaintext one-time token, and expiry notice.
func BuildPasswordResetMessage(params PasswordResetEmailParams) Message {
	expiresMins := params.ExpiresInMinutes
	if expiresMins <= 0 {
		expiresMins = 30
	}
	name := strings.TrimSpace(params.DisplayName)
	resetURL := strings.TrimSpace(params.ResetURL)
	token := strings.TrimSpace(params.Token)
	isEnglish := strings.EqualFold(strings.TrimSpace(params.Locale), "en")

	if isEnglish {
		greeting := "Hello,"
		if name != "" {
			greeting = fmt.Sprintf("Hello %s,", name)
		}
		subject := "TriEduOS Password Reset Instructions"
		textBody := fmt.Sprintf(
			"%s\n\nWe received a request to reset your TriEduOS password.\n\n"+
				"Open the link below to set a new password (valid for %d minutes):\n%s\n\n"+
				"Or paste this one-time reset token on the sign-in recovery page:\n%s\n\n"+
				"If you did not request a password reset, you can safely ignore this email.\n",
			greeting, expiresMins, resetURL, token,
		)
		htmlBody := fmt.Sprintf(
			`<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; color: #0f172a; line-height: 1.6; max-width: 560px; margin: 0 auto;">`+
				`<h2 style="margin: 0 0 12px;">TriEduOS Password Reset</h2>`+
				`<p>%s</p>`+
				`<p>We received a request to reset your TriEduOS password. This one-time reset link and token will expire in <strong>%d minutes</strong>.</p>`+
				`<p style="margin: 20px 0;"><a href="%s" style="display: inline-block; background: #4f46e5; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-weight: 600;">Reset Password</a></p>`+
				`<p style="font-size: 13px; color: #475569;">If the button does not work, copy this link into your browser:<br><a href="%s">%s</a></p>`+
				`<p style="font-size: 13px; color: #475569;">One-time reset token:<br><code style="display: inline-block; margin-top: 6px; padding: 6px 10px; background: #f1f5f9; border-radius: 6px; font-family: monospace;">%s</code></p>`+
				`<p style="font-size: 12px; color: #64748b; margin-top: 24px;">If you did not request this reset, you can safely ignore this message.</p>`+
				`</div>`,
			html.EscapeString(greeting),
			expiresMins,
			html.EscapeString(resetURL),
			html.EscapeString(resetURL),
			html.EscapeString(resetURL),
			html.EscapeString(token),
		)
		return Message{
			To:       strings.TrimSpace(params.To),
			Subject:  subject,
			TextBody: textBody,
			HTMLBody: htmlBody,
		}
	}

	greeting := "您好，"
	if name != "" {
		greeting = fmt.Sprintf("%s，您好：", name)
	}
	subject := "TriEduOS 密码重置指引"
	textBody := fmt.Sprintf(
		"%s\n\n我们收到了您的 TriEduOS 账号密码重置请求。\n\n"+
			"请点击以下链接设置新密码（有效期 %d 分钟，仅可使用一次）：\n%s\n\n"+
			"您也可以在登录页“已有重置口令”入口中手动输入以下一次性重置口令：\n%s\n\n"+
			"如果这不是您本人的操作，请忽略此邮件，您的账号密码不会被修改。\n",
		greeting, expiresMins, resetURL, token,
	)
	htmlBody := fmt.Sprintf(
		`<div style="font-family: -apple-system, BlinkMacSystemFont, 'PingFang SC', 'Microsoft YaHei', sans-serif; color: #0f172a; line-height: 1.65; max-width: 560px; margin: 0 auto;">`+
			`<h2 style="margin: 0 0 12px;">TriEduOS 密码重置指引</h2>`+
			`<p>%s</p>`+
			`<p>我们收到了您的 TriEduOS 账号密码重置请求。以下一次性重置链接与口令将在 <strong>%d 分钟</strong>内有效：</p>`+
			`<p style="margin: 20px 0;"><a href="%s" style="display: inline-block; background: #4f46e5; color: #ffffff; text-decoration: none; padding: 10px 18px; border-radius: 8px; font-weight: 600;">立即重置密码</a></p>`+
			`<p style="font-size: 13px; color: #475569;">如果按钮无法点击，请复制以下链接到浏览器打开：<br><a href="%s">%s</a></p>`+
			`<p style="font-size: 13px; color: #475569;">一次性重置口令：<br><code style="display: inline-block; margin-top: 6px; padding: 6px 10px; background: #f1f5f9; border-radius: 6px; font-family: monospace;">%s</code></p>`+
			`<p style="font-size: 12px; color: #64748b; margin-top: 24px;">如果这不是您本人的操作，请忽略此邮件，您的账号密码不会被修改。</p>`+
			`</div>`,
		html.EscapeString(greeting),
		expiresMins,
		html.EscapeString(resetURL),
		html.EscapeString(resetURL),
		html.EscapeString(resetURL),
		html.EscapeString(token),
	)
	return Message{
		To:       strings.TrimSpace(params.To),
		Subject:  subject,
		TextBody: textBody,
		HTMLBody: htmlBody,
	}
}

// MaskEmail returns a desensitized email string safe for application logs.
func MaskEmail(email string) string {
	trimmed := strings.TrimSpace(email)
	parts := strings.Split(trimmed, "@")
	if len(parts) != 2 || parts[0] == "" || parts[1] == "" {
		return "***"
	}
	local := []rune(parts[0])
	if len(local) <= 1 {
		return "*@" + parts[1]
	}
	return string(local[0]) + "***@" + parts[1]
}

func sanitizeHeader(value string) string {
	v := strings.ReplaceAll(value, "\r", "")
	v = strings.ReplaceAll(v, "\n", "")
	return strings.TrimSpace(v)
}
