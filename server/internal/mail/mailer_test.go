package mail

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"html"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

func TestNoopMailerAndHelpers(t *testing.T) {
	m := NewMailer(config.MailConfig{})
	if m.IsConfigured() {
		t.Fatalf("expected noop mailer to be unconfigured")
	}
	if err := m.Send(context.Background(), Message{To: "a@b.com"}); !errors.Is(err, ErrNotConfigured) {
		t.Fatalf("expected ErrNotConfigured, got %v", err)
	}

	if got := BuildResetURL("https://eduos.example.com/", "tok+123/="); got != "https://eduos.example.com/#resetToken=tok%2B123%2F%3D" {
		t.Fatalf("unexpected reset URL: %q", got)
	}

	if got := MaskEmail("teacher@school.edu"); got != "t***@school.edu" {
		t.Fatalf("unexpected masked email: %q", got)
	}
	if got := MaskEmail("a@school.edu"); got != "*@school.edu" {
		t.Fatalf("unexpected masked single-char email: %q", got)
	}

	zhMsg := BuildPasswordResetMessage(PasswordResetEmailParams{
		To:               "student@school.edu",
		DisplayName:      "张小明",
		Token:            "rst_token_abc",
		ResetURL:         "https://eduos.example.com/?resetToken=rst_token_abc",
		Locale:           "zh-CN",
		ExpiresInMinutes: 30,
	})
	if !strings.Contains(zhMsg.Subject, "密码重置") || !strings.Contains(zhMsg.TextBody, "30 分钟") || !strings.Contains(zhMsg.TextBody, "rst_token_abc") {
		t.Fatalf("unexpected zh-CN email content: %+v", zhMsg)
	}

	enMsg := BuildPasswordResetMessage(PasswordResetEmailParams{
		To:               "student@school.edu",
		DisplayName:      "<Alex>",
		Token:            "rst_token_xyz",
		ResetURL:         "https://eduos.example.com/?resetToken=rst_token_xyz",
		Locale:           "en",
		ExpiresInMinutes: 30,
	})
	if !strings.Contains(enMsg.Subject, "Password Reset") || !strings.Contains(enMsg.TextBody, "30 minutes") {
		t.Fatalf("unexpected en email content: %+v", enMsg)
	}
	if strings.Contains(enMsg.HTMLBody, "<Alex>") || !strings.Contains(enMsg.HTMLBody, "&lt;Alex&gt;") {
		t.Fatalf("expected HTML escaping for DisplayName in HTMLBody")
	}
}

func TestResendMailerSuccessAndError(t *testing.T) {
	var (
		mu         sync.Mutex
		authHeader string
		payload    map[string]any
		statusCode = http.StatusOK
	)

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/emails" || r.Method != http.MethodPost {
			w.WriteHeader(http.StatusNotFound)
			return
		}
		raw, _ := io.ReadAll(r.Body)
		mu.Lock()
		authHeader = r.Header.Get("Authorization")
		_ = json.Unmarshal(raw, &payload)
		code := statusCode
		mu.Unlock()

		w.WriteHeader(code)
		if code >= 400 {
			_, _ = w.Write([]byte(`{"message":"rate limit exceeded"}`))
			return
		}
		_, _ = w.Write([]byte(`{"id":"email_123"}`))
	}))
	defer srv.Close()

	cfg := config.MailConfig{
		Provider:      "resend",
		FromAddress:   "noreply@school.edu",
		FromName:      "TriEduOS",
		ResendAPIKey:  "re_secret_api_key_999",
		ResendBaseURL: srv.URL,
		Timeout:       5 * time.Second,
	}
	m := NewMailer(cfg)
	if !m.IsConfigured() || m.Provider() != "resend" {
		t.Fatalf("expected configured resend mailer, got provider=%q configured=%v", m.Provider(), m.IsConfigured())
	}

	err := m.Send(context.Background(), Message{
		To:       "teacher@school.edu",
		Subject:  "Reset",
		TextBody: "Link: https://eduos.example.com/?resetToken=abc",
		HTMLBody: "<p>Link</p>",
	})
	if err != nil {
		t.Fatalf("expected Resend Send to succeed, got %v", err)
	}

	mu.Lock()
	gotAuth := authHeader
	gotSubject, _ := payload["subject"].(string)
	mu.Unlock()
	if gotAuth != "Bearer re_secret_api_key_999" {
		t.Fatalf("unexpected Authorization header: %q", gotAuth)
	}
	if gotSubject != "Reset" {
		t.Fatalf("unexpected subject in payload: %q", gotSubject)
	}

	// Simulate API failure and ensure secret key is never leaked in error text
	mu.Lock()
	statusCode = http.StatusBadGateway
	mu.Unlock()
	err = m.Send(context.Background(), Message{
		To:       "teacher@school.edu",
		Subject:  "Reset",
		TextBody: "Body",
	})
	if err == nil {
		t.Fatalf("expected error on 502 from Resend")
	}
	if strings.Contains(err.Error(), "re_secret_api_key_999") {
		t.Fatalf("Resend API key leaked into error message: %v", err)
	}
}

func TestSMTPMailerSend(t *testing.T) {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen failed: %v", err)
	}
	defer func() { _ = ln.Close() }()

	var (
		mu       sync.Mutex
		received strings.Builder
	)

	done := make(chan struct{})
	go func() {
		defer close(done)
		conn, acceptErr := ln.Accept()
		if acceptErr != nil {
			return
		}
		defer func() { _ = conn.Close() }()

		reader := bufio.NewReader(conn)
		writeLine := func(s string) {
			_, _ = conn.Write([]byte(s + "\r\n"))
		}
		writeLine("220 localhost ESMTP test")

		inData := false
		for {
			line, readErr := reader.ReadString('\n')
			if readErr != nil {
				return
			}
			trimmed := strings.TrimRight(line, "\r\n")
			if inData {
				if trimmed == "." {
					inData = false
					writeLine("250 OK queued")
					continue
				}
				mu.Lock()
				received.WriteString(line)
				mu.Unlock()
				continue
			}

			upper := strings.ToUpper(trimmed)
			switch {
			case strings.HasPrefix(upper, "EHLO") || strings.HasPrefix(upper, "HELO"):
				writeLine("250-localhost")
				writeLine("250 SIZE 10485760")
			case strings.HasPrefix(upper, "MAIL FROM:"):
				writeLine("250 OK")
			case strings.HasPrefix(upper, "RCPT TO:"):
				writeLine("250 OK")
			case upper == "DATA":
				inData = true
				writeLine("354 End data with <CR><LF>.<CR><LF>")
			case upper == "QUIT":
				writeLine("221 Bye")
				return
			default:
				writeLine("250 OK")
			}
		}
	}()

	host, portStr, _ := net.SplitHostPort(ln.Addr().String())
	port, _ := strconv.Atoi(portStr)

	cfg := config.MailConfig{
		Provider:     "smtp",
		FromAddress:  "noreply@school.edu",
		FromName:     "TriEduOS",
		SMTPHost:     host,
		SMTPPort:     port,
		SMTPStartTLS: false,
		SMTPUseTLS:   false,
		Timeout:      5 * time.Second,
	}
	m := NewMailer(cfg)
	if !m.IsConfigured() || m.Provider() != "smtp" {
		t.Fatalf("expected configured smtp mailer")
	}

	msg := BuildPasswordResetMessage(PasswordResetEmailParams{
		To:               "student@school.edu",
		DisplayName:      "王同学",
		Token:            "tok_smtp_12345",
		ResetURL:         "https://eduos.example.com/?resetToken=tok_smtp_12345",
		Locale:           "zh-CN",
		ExpiresInMinutes: 30,
	})
	if err := m.Send(context.Background(), msg); err != nil {
		t.Fatalf("SMTP Send failed: %v", err)
	}
	<-done

	mu.Lock()
	body := received.String()
	mu.Unlock()
	if !strings.Contains(body, "https://eduos.example.com/?resetToken=tok_smtp_12345") {
		t.Fatalf("expected reset URL in SMTP body, got:\n%s", body)
	}
	if !strings.Contains(body, "tok_smtp_12345") {
		t.Fatalf("expected plaintext token in SMTP body")
	}
}

func TestParentWeeklySummaryEmailTemplateAndHelpers(t *testing.T) {
	if !IsDeliverableParentEmail("parent@example.edu.cn") {
		t.Fatalf("expected valid email to pass")
	}
	for _, bad := range []string{"", "not-an-email", "a@localhost", "bad email@example.com", "Name <a@example.com>"} {
		if IsDeliverableParentEmail(bad) {
			t.Fatalf("expected %q to be rejected", bad)
		}
	}

	link := BuildParentWeeklyReportURL("https://portal.school.edu/", "stu_01", "pwr_99")
	if link != "https://portal.school.edu/#/parent/weekly-report?reportId=pwr_99&studentId=stu_01" {
		t.Fatalf("unexpected weekly report URL: %q", link)
	}
	if strings.Contains(link, "token") || strings.Contains(link, "password") {
		t.Fatalf("deep link must never contain auth tokens: %q", link)
	}

	att := 96
	done := 4
	total := 5
	zhMsg := BuildParentWeeklySummaryMessage(ParentWeeklySummaryEmailParams{
		To:                   "parent@school.edu",
		ParentName:           "张女士",
		ChildName:            "张宇涵",
		SchoolName:           "星火实验中学",
		WeekStart:            "2026-12-21",
		WeekEnd:              "2026-12-27",
		Locale:               "zh-CN",
		Summary:              "本周整体节奏稳健，数学作业表现亮眼。",
		Highlights:           []string{"数学单元练习获 95 分", "全周按时出勤"},
		AttentionItems:       []string{"英语写作待提交"},
		ParentTips:           []string{"周末花 15 分钟听孩子讲一道错题"},
		AttendanceRate:       &att,
		CompletedAssignments: &done,
		TotalAssignments:     &total,
		ReportURL:            link,
	})
	if !strings.Contains(zhMsg.Subject, "张宇涵") || !strings.Contains(zhMsg.Subject, "2026-12-21 ~ 2026-12-27") {
		t.Fatalf("unexpected zh subject: %q", zhMsg.Subject)
	}
	if !strings.Contains(zhMsg.TextBody, "出勤率 96%") || !strings.Contains(zhMsg.TextBody, "作业完成 4/5 项") || !strings.Contains(zhMsg.TextBody, "英语写作待提交") {
		t.Fatalf("unexpected zh text body: %s", zhMsg.TextBody)
	}
	if !strings.Contains(zhMsg.TextBody, link) || !strings.Contains(zhMsg.HTMLBody, html.EscapeString(link)) {
		t.Fatalf("expected deep link in zh TextBody and escaped link in HTMLBody")
	}

	enMsg := BuildParentWeeklySummaryMessage(ParentWeeklySummaryEmailParams{
		To:                   "parent@school.edu",
		ParentName:           "<Grace>",
		ChildName:            "Leo <script>",
		SchoolName:           "Starlight Academy",
		WeekStart:            "2026-12-21",
		WeekEnd:              "2026-12-27",
		Locale:               "en",
		Summary:              "Steady progress this week.",
		Highlights:           []string{"Completed 4 of 5 assignments on time"},
		AttentionItems:       []string{"Finish English essay draft"},
		AttendanceRate:       &att,
		CompletedAssignments: &done,
		TotalAssignments:     &total,
		ReportURL:            link,
		IsTest:               true,
	})
	if !strings.HasPrefix(enMsg.Subject, "[Test Preview]") || !strings.Contains(enMsg.Subject, "Weekly Learning Summary") {
		t.Fatalf("unexpected en test subject: %q", enMsg.Subject)
	}
	if strings.Contains(enMsg.HTMLBody, "<script>") || !strings.Contains(enMsg.HTMLBody, "&lt;script&gt;") {
		t.Fatalf("expected HTML escaping in en HTML body")
	}
	if !strings.Contains(enMsg.TextBody, "Attendance: 96%") || !strings.Contains(enMsg.TextBody, "Finish English essay draft") {
		t.Fatalf("unexpected en text body: %s", enMsg.TextBody)
	}
}

