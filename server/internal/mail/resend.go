package mail

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

// ResendMailer sends transactional emails via the Resend HTTP API.
type ResendMailer struct {
	cfg        config.MailConfig
	httpClient *http.Client
}

// NewResendMailer creates a ResendMailer with bounded HTTP timeout.
func NewResendMailer(cfg config.MailConfig) *ResendMailer {
	if cfg.Timeout <= 0 {
		cfg.Timeout = config.DefaultMailTimeout
	}
	if strings.TrimSpace(cfg.ResendBaseURL) == "" {
		cfg.ResendBaseURL = config.DefaultMailResendBaseURL
	}
	return &ResendMailer{
		cfg: cfg,
		httpClient: &http.Client{
			Timeout: cfg.Timeout,
		},
	}
}

func (m *ResendMailer) Provider() string {
	return "resend"
}

func (m *ResendMailer) IsConfigured() bool {
	return m.cfg.IsConfigured() && strings.EqualFold(strings.TrimSpace(m.cfg.Provider), "resend")
}

func (m *ResendMailer) Send(ctx context.Context, msg Message) error {
	if !m.IsConfigured() {
		return ErrNotConfigured
	}
	to := sanitizeHeader(msg.To)
	if to == "" {
		return fmt.Errorf("resend recipient address is required")
	}

	sendCtx, cancel := context.WithTimeout(ctx, m.cfg.Timeout)
	defer cancel()

	fromHeader := sanitizeHeader(m.cfg.FromAddress)
	if cleanedName := sanitizeHeader(m.cfg.FromName); cleanedName != "" {
		fromHeader = fmt.Sprintf("%s <%s>", cleanedName, fromHeader)
	}

	payload := map[string]any{
		"from":    fromHeader,
		"to":      []string{to},
		"subject": sanitizeHeader(msg.Subject),
		"text":    msg.TextBody,
	}
	if strings.TrimSpace(msg.HTMLBody) != "" {
		payload["html"] = msg.HTMLBody
	}
	bodyBytes, err := json.Marshal(payload)
	if err != nil {
		return fmt.Errorf("resend payload marshal failed: %w", err)
	}

	endpoint := strings.TrimRight(m.cfg.ResendBaseURL, "/") + "/emails"
	req, err := http.NewRequestWithContext(sendCtx, http.MethodPost, endpoint, bytes.NewReader(bodyBytes))
	if err != nil {
		return fmt.Errorf("resend request build failed: %w", err)
	}
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(m.cfg.ResendAPIKey))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "application/json")

	resp, err := m.httpClient.Do(req)
	if err != nil {
		return fmt.Errorf("resend request failed: %w", err)
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		// Read a bounded snippet for diagnostics without ever exposing credentials.
		snippet, _ := io.ReadAll(io.LimitReader(resp.Body, 256))
		cleanSnippet := strings.TrimSpace(string(snippet))
		if cleanSnippet == "" {
			return fmt.Errorf("resend API returned status %d", resp.StatusCode)
		}
		return fmt.Errorf("resend API returned status %d: %s", resp.StatusCode, cleanSnippet)
	}
	return nil
}
