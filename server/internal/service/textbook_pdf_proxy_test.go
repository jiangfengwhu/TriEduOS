package service

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestBuildOutlineFromChapters_DoesNotForgeSequentialPages(t *testing.T) {
	parentID := "ch_1"
	chapters := []repository.TextbookChapter{
		{ID: "ch_1", Code: "第21章", TitleZh: "一元二次方程", NodeType: "unit"},
		{ID: "ch_2", ParentID: &parentID, Code: "21.1", TitleZh: "一元二次方程", NodeType: "section"},
		{ID: "ch_3", ParentID: &parentID, Code: "21.2", TitleZh: "解一元二次方程", NodeType: "section"},
	}

	outline := buildOutlineFromChapters(chapters)
	if outline == nil {
		t.Fatalf("expected non-nil empty slice, got nil")
	}
	for _, item := range outline {
		if item.PageNumber > 0 {
			t.Fatalf("expected no forged positive page numbers, got item %+v", item)
		}
	}
	if len(outline) != 0 {
		t.Fatalf("expected empty outline when chapters have no real page mapping, got %d items", len(outline))
	}
}

func TestGetPDFHTTPClient_UsesTransportStageTimeoutsWithoutWholeBodyTimeout(t *testing.T) {
	svc := NewTextbookService(nil, nil, nil)
	client := svc.getPDFHTTPClient()
	if client == nil {
		t.Fatal("expected non-nil PDF HTTP client")
	}
	if client.Timeout != 0 {
		t.Fatalf("expected Client.Timeout == 0 to avoid truncating large PDF streams, got %v", client.Timeout)
	}
	tr, ok := client.Transport.(*http.Transport)
	if !ok || tr == nil {
		t.Fatalf("expected *http.Transport, got %T", client.Transport)
	}
	if tr.ResponseHeaderTimeout <= 0 {
		t.Fatalf("expected positive ResponseHeaderTimeout, got %v", tr.ResponseHeaderTimeout)
	}
	if tr.TLSHandshakeTimeout <= 0 {
		t.Fatalf("expected positive TLSHandshakeTimeout, got %v", tr.TLSHandshakeTimeout)
	}
	if tr.DialContext == nil {
		t.Fatal("expected custom DialContext with dial timeout")
	}
}

func TestNewPDFProxyHTTPClient_AllowsSlowStreamingBodyBeyondHeaderTimeout(t *testing.T) {
	// Configure a short ResponseHeaderTimeout (80ms) while streaming the body over ~220ms.
	// A whole-body http.Client.Timeout of 80ms would abort mid-stream, whereas transport-stage
	// timeouts must allow the already-started PDF stream to finish completely.
	headerTimeout := 80 * time.Millisecond
	client := newPDFProxyHTTPClient(2*time.Second, 2*time.Second, headerTimeout)

	chunks := [][]byte{
		[]byte("%PDF-1.7\n"),
		bytes.Repeat([]byte("A"), 4096),
		bytes.Repeat([]byte("B"), 4096),
		bytes.Repeat([]byte("C"), 4096),
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		flusher, _ := w.(http.Flusher)
		w.Header().Set("Content-Type", "application/pdf")
		w.WriteHeader(http.StatusOK)
		if flusher != nil {
			flusher.Flush()
		}
		for _, chunk := range chunks {
			time.Sleep(55 * time.Millisecond)
			_, _ = w.Write(chunk)
			if flusher != nil {
				flusher.Flush()
			}
		}
	}))
	defer srv.Close()

	resp, err := client.Get(srv.URL)
	if err != nil {
		t.Fatalf("expected slow-body stream to succeed, got error: %v", err)
	}
	defer func() { _ = resp.Body.Close() }()

	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatalf("expected full body read without mid-stream timeout, got error: %v", err)
	}
	if err := validatePDFMagic(body); err != nil {
		t.Fatalf("expected valid PDF magic header, got error: %v", err)
	}
	expectedLen := len(chunks[0]) + len(chunks[1]) + len(chunks[2]) + len(chunks[3])
	if len(body) != expectedLen {
		t.Fatalf("expected %d bytes, got %d", expectedLen, len(body))
	}
}

func TestNewPDFProxyHTTPClient_EnforcesResponseHeaderTimeout(t *testing.T) {
	client := newPDFProxyHTTPClient(2*time.Second, 2*time.Second, 60*time.Millisecond)
	done := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-time.After(300 * time.Millisecond):
		case <-done:
		}
		w.WriteHeader(http.StatusOK)
	}))
	defer func() {
		close(done)
		srv.Close()
	}()

	_, err := client.Get(srv.URL)
	if err == nil {
		t.Fatal("expected ResponseHeaderTimeout error when upstream stalls before headers")
	}
}

func TestPDFProxySecurityGuardrails(t *testing.T) {
	if _, err := buildControlledGDriveURL(defaultGDriveDownloadBase, "../etc/passwd"); err == nil {
		t.Fatal("expected invalid file ID to be rejected")
	}
	u, err := buildControlledGDriveURL(defaultGDriveDownloadBase, "1AbCdEfGhIjKlMnOpQrStUvWxYz")
	if err != nil {
		t.Fatalf("expected valid file ID to succeed, got %v", err)
	}
	if !bytes.Contains([]byte(u), []byte("export=download")) {
		t.Fatalf("expected controlled gdrive URL to include export=download, got %s", u)
	}
	if err := validatePDFMagic([]byte("<html>not a pdf</html>")); err == nil {
		t.Fatal("expected HTML payload to fail validatePDFMagic")
	}
	if err := validatePDFMagic([]byte("%PDF-1.7\n")); err != nil {
		t.Fatalf("expected valid PDF header to pass validatePDFMagic, got %v", err)
	}
}

type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func TestTextbookPDFWarmupPropagatesRequestIDToWarnLogs(t *testing.T) {
	prevLogger := slog.Default()
	t.Cleanup(func() { slog.SetDefault(prevLogger) })

	logBuf := &lockedBuffer{}
	observability.InitLogger("production", "warn", logBuf)

	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()

	svc := NewTextbookService(nil, nil, store)
	svc.SetPDFProxyForTest(srv.URL, srv.Client())

	ctx := observability.WithRequestID(context.Background(), "req-pdf-warmup-log-001")
	svc.triggerTextbookPDFWarmup(ctx, "tb_warmup_1", "builtin-textbooks/tb_warmup_1.pdf", srv.URL, "tb_warmup_1.pdf")

	deadline := time.Now().Add(3 * time.Second)
	var line string
	for time.Now().Before(deadline) {
		if out := strings.TrimSpace(logBuf.String()); strings.Contains(out, "textbook_pdf_warmup_bad_status") {
			line = out
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if line == "" {
		t.Fatalf("timed out waiting for textbook_pdf_warmup_bad_status log, got: %s", logBuf.String())
	}

	var parsed map[string]any
	if err := json.Unmarshal([]byte(line), &parsed); err != nil {
		t.Fatalf("invalid JSON log line: %v (raw=%s)", err, line)
	}
	if parsed["request_id"] != "req-pdf-warmup-log-001" || parsed["trace_id"] != "req-pdf-warmup-log-001" {
		t.Fatalf("expected request_id/trace_id propagated in warmup warn log, got %+v", parsed)
	}
}
