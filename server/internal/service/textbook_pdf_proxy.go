package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/url"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

const (
	defaultGDriveDownloadBase     = "https://drive.usercontent.google.com/download"
	maxBuiltinTextbookCacheBytes  = 64 * 1024 * 1024 // 64 MiB hard cap for background cache warmup
	pdfProxyDialTimeout           = 15 * time.Second
	pdfProxyTLSHandshakeTimeout   = 15 * time.Second
	pdfProxyResponseHeaderTimeout = 30 * time.Second
	pdfProxyIdleConnTimeout       = 90 * time.Second
	pdfWarmupTimeout              = 3 * time.Minute
)

var (
	reValidGDriveFileID  = regexp.MustCompile(`^[a-zA-Z0-9_-]{10,80}$`)
	errInvalidPDFMagic   = errors.New("upstream payload does not start with %PDF- magic bytes")
	defaultPDFHTTPClient = newPDFProxyHTTPClient(
		pdfProxyDialTimeout,
		pdfProxyTLSHandshakeTimeout,
		pdfProxyResponseHeaderTimeout,
	)
)

func newPDFProxyHTTPClient(dialTimeout, tlsTimeout, respHeaderTimeout time.Duration) *http.Client {
	dialer := &net.Dialer{
		Timeout:   dialTimeout,
		KeepAlive: 30 * time.Second,
	}
	transport := &http.Transport{
		Proxy:                 http.ProxyFromEnvironment,
		DialContext:           dialer.DialContext,
		ForceAttemptHTTP2:     true,
		MaxIdleConns:          32,
		IdleConnTimeout:       pdfProxyIdleConnTimeout,
		TLSHandshakeTimeout:   tlsTimeout,
		ResponseHeaderTimeout: respHeaderTimeout,
		ExpectContinueTimeout: 1 * time.Second,
	}
	// Intentionally leave Timeout unset (0) so 30 MB+ streaming PDF response bodies
	// are not aborted mid-transfer by a whole-request deadline; dial/TLS/header phases
	// are bounded by the transport and overall lifecycle is bounded by request context.
	return &http.Client{
		Transport: transport,
	}
}

type streamPutter interface {
	PutStream(
		ctx context.Context,
		key string,
		r io.Reader,
		maxBytes int64,
		contentType string,
		filename string,
		prefixCheck func(sample []byte) error,
	) (*storage.ObjectSummary, error)
}

// SetPDFProxyForTest overrides the upstream Google Drive base URL and HTTP client for tests.
func (s *TextbookService) SetPDFProxyForTest(baseURL string, client *http.Client) {
	s.gdriveBaseURL = strings.TrimSpace(baseURL)
	if client != nil {
		s.pdfHTTPClient = client
	}
}

func (s *TextbookService) resolveGDriveBaseURL() string {
	if s.gdriveBaseURL != "" {
		return s.gdriveBaseURL
	}
	if !strings.EqualFold(strings.TrimSpace(os.Getenv("APP_ENV")), "production") {
		if envBase := strings.TrimSpace(os.Getenv("TEXTBOOK_GDRIVE_BASE_URL")); envBase != "" {
			return envBase
		}
	}
	return defaultGDriveDownloadBase
}

func (s *TextbookService) getPDFHTTPClient() *http.Client {
	if s.pdfHTTPClient != nil {
		return s.pdfHTTPClient
	}
	return defaultPDFHTTPClient
}

func buildControlledGDriveURL(baseURL, fileID string) (string, error) {
	if !reValidGDriveFileID.MatchString(fileID) {
		return "", apierror.BadRequest("INVALID_PDF_SOURCE_ID", "Invalid textbook PDF source identifier")
	}
	u, err := url.Parse(baseURL)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return "", apierror.Internal("Invalid textbook PDF upstream base URL")
	}
	q := u.Query()
	q.Set("id", fileID)
	q.Set("export", "download")
	q.Set("confirm", "t")
	u.RawQuery = q.Encode()
	return u.String(), nil
}

func formatInlinePDFDisposition(filename, fallbackID string) string {
	clean := strings.TrimSpace(filename)
	if clean == "" {
		clean = fallbackID + ".pdf"
	}
	asciiFallback := storage.SanitizeFilename(clean)
	if !strings.HasSuffix(strings.ToLower(asciiFallback), ".pdf") {
		asciiFallback = fallbackID + ".pdf"
	}
	encoded := url.PathEscape(clean)
	return fmt.Sprintf(`inline; filename="%s"; filename*=UTF-8''%s`, asciiFallback, encoded)
}

func validatePDFMagic(sample []byte) error {
	if len(sample) < 5 || !bytes.Equal(sample[:5], []byte("%PDF-")) {
		return errInvalidPDFMagic
	}
	return nil
}

// ServeTextbookPDF streams a built-in textbook PDF with HTTP 206 Partial Content Range support.
// It serves from local disk cache (builtin-textbooks/<id>.pdf) when available, and otherwise
// proxies through a strictly validated Google Drive URL while warming the local cache in the background.
func (s *TextbookService) ServeTextbookPDF(ctx context.Context, w http.ResponseWriter, r *http.Request, textbookID string) error {
	src, err := s.repo.GetTextbookPDFSource(ctx, strings.TrimSpace(textbookID))
	if err != nil {
		return err
	}
	if strings.TrimSpace(src.PDFSourceType) == "" || strings.TrimSpace(src.PDFSourceID) == "" {
		return apierror.NotFound("TEXTBOOK_PDF_NOT_AVAILABLE", "This textbook does not have an attached PDF")
	}

	cacheKey, err := storage.BuildBuiltinTextbookKey(src.ID)
	if err != nil {
		return apierror.BadRequest("INVALID_TEXTBOOK_ID", "Invalid textbook identifier")
	}

	filename := strings.TrimSpace(src.PDFFilename)
	if filename == "" {
		filename = src.ID + ".pdf"
	}

	// 1. Local disk cache priority (zero external latency, native Range 206 via http.ServeContent)
	if s.store != nil {
		reader, summary, openErr := s.store.Open(ctx, cacheKey)
		if openErr == nil && reader != nil {
			defer func() { _ = reader.Close() }()
			var modTime time.Time
			if summary != nil {
				if parsed, parseErr := time.Parse("2006-01-02T15:04:05.000Z", summary.UploadedAt); parseErr == nil {
					modTime = parsed
				}
			}
			w.Header().Set("Cache-Control", "private, max-age=86400")
			w.Header().Set("Accept-Ranges", "bytes")
			w.Header().Set("Content-Type", "application/pdf")
			w.Header().Set("Content-Disposition", formatInlinePDFDisposition(filename, src.ID))
			w.Header().Set("X-Content-Type-Options", "nosniff")
			http.ServeContent(w, r, filename, modTime, reader)
			return nil
		}
	}

	// 2. Cache miss
	if src.PDFSourceType == "local" {
		return apierror.NotFound("TEXTBOOK_PDF_NOT_CACHED", "Local textbook PDF is not available on disk")
	}
	if src.PDFSourceType != "gdrive" {
		return apierror.BadRequest("UNSUPPORTED_PDF_SOURCE", "Unsupported textbook PDF source type")
	}

	upstreamURL, err := buildControlledGDriveURL(s.resolveGDriveBaseURL(), strings.TrimSpace(src.PDFSourceID))
	if err != nil {
		return err
	}

	method := http.MethodGet
	if r.Method == http.MethodHead {
		method = http.MethodHead
	}
	upReq, err := http.NewRequestWithContext(ctx, method, upstreamURL, nil)
	if err != nil {
		return apierror.Internal("Failed to construct upstream PDF request")
	}
	if rng := strings.TrimSpace(r.Header.Get("Range")); rng != "" {
		upReq.Header.Set("Range", rng)
	}
	upReq.Header.Set("User-Agent", "TriEduOS-TextbookProxy/1.0")

	resp, err := s.getPDFHTTPClient().Do(upReq)
	if err != nil {
		return apierror.New(http.StatusBadGateway, "UPSTREAM_PDF_UNAVAILABLE", "Failed to fetch textbook PDF from upstream source")
	}
	defer func() { _ = resp.Body.Close() }()

	if resp.StatusCode != http.StatusOK && resp.StatusCode != http.StatusPartialContent {
		return apierror.New(http.StatusBadGateway, "UPSTREAM_PDF_ERROR", fmt.Sprintf("Upstream textbook PDF source returned HTTP %d", resp.StatusCode))
	}

	upCT := strings.ToLower(strings.TrimSpace(resp.Header.Get("Content-Type")))
	if strings.HasPrefix(upCT, "text/html") {
		return apierror.New(http.StatusBadGateway, "UPSTREAM_PDF_INVALID_CONTENT", "Upstream source returned HTML instead of PDF")
	}

	// Trigger deduplicated background full download cache warmup.
	if s.store != nil {
		s.triggerTextbookPDFWarmup(ctx, src.ID, cacheKey, upstreamURL, filename)
	}

	w.Header().Set("Cache-Control", "private, max-age=86400")
	w.Header().Set("Accept-Ranges", "bytes")
	w.Header().Set("Content-Type", "application/pdf")
	w.Header().Set("Content-Disposition", formatInlinePDFDisposition(filename, src.ID))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if cr := resp.Header.Get("Content-Range"); cr != "" {
		w.Header().Set("Content-Range", cr)
	}
	if cl := resp.Header.Get("Content-Length"); cl != "" {
		w.Header().Set("Content-Length", cl)
	}

	w.WriteHeader(resp.StatusCode)
	if method != http.MethodHead {
		_, _ = io.Copy(w, resp.Body)
	}
	return nil
}

func (s *TextbookService) triggerTextbookPDFWarmup(ctx context.Context, textbookID, cacheKey, upstreamURL, filename string) {
	s.warmupMu.Lock()
	if s.warmupInFlight == nil {
		s.warmupInFlight = make(map[string]struct{})
	}
	if _, running := s.warmupInFlight[textbookID]; running {
		s.warmupMu.Unlock()
		return
	}
	s.warmupInFlight[textbookID] = struct{}{}
	s.warmupMu.Unlock()

	baseCtx := observability.WithRequestID(context.Background(), observability.RequestIDFromContext(ctx))

	observability.SafeGo(baseCtx, "textbook-pdf-warmup", observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
		if r := s.getErrorRecorder(); r != nil {
			r.RecordBackendError(errCtx, rec)
		}
	}), func() {
		defer func() {
			s.warmupMu.Lock()
			delete(s.warmupInFlight, textbookID)
			s.warmupMu.Unlock()
		}()

		warmCtx, cancel := context.WithTimeout(baseCtx, pdfWarmupTimeout)
		defer cancel()

		// Double-check cache in case another worker already finished.
		if _, err := s.store.Head(warmCtx, cacheKey); err == nil {
			return
		}

		req, err := http.NewRequestWithContext(warmCtx, http.MethodGet, upstreamURL, nil)
		if err != nil {
			return
		}
		req.Header.Set("User-Agent", "TriEduOS-TextbookWarmup/1.0")

		client := s.getPDFHTTPClient()
		resp, err := client.Do(req)
		if err != nil {
			slog.WarnContext(warmCtx, "textbook_pdf_warmup_fetch_failed", slog.String("textbookId", textbookID), slog.Any("error", err))
			return
		}
		defer func() { _ = resp.Body.Close() }()

		if resp.StatusCode != http.StatusOK {
			slog.WarnContext(warmCtx, "textbook_pdf_warmup_bad_status", slog.String("textbookId", textbookID), slog.Int("status", resp.StatusCode))
			return
		}

		if sp, ok := s.store.(streamPutter); ok {
			if _, err := sp.PutStream(warmCtx, cacheKey, resp.Body, maxBuiltinTextbookCacheBytes, "application/pdf", filename, validatePDFMagic); err != nil {
				slog.WarnContext(warmCtx, "textbook_pdf_warmup_store_failed", slog.String("textbookId", textbookID), slog.Any("error", err))
			}
			return
		}

		limited := io.LimitReader(resp.Body, maxBuiltinTextbookCacheBytes+1)
		data, err := io.ReadAll(limited)
		if err != nil || int64(len(data)) > maxBuiltinTextbookCacheBytes {
			return
		}
		if err := validatePDFMagic(data); err != nil {
			return
		}
		if _, err := s.store.Put(warmCtx, cacheKey, data, "application/pdf", filename); err != nil {
			slog.WarnContext(warmCtx, "textbook_pdf_warmup_put_failed", slog.String("textbookId", textbookID), slog.Any("error", err))
		}
	})
}

func buildOutlineFromChapters(_ []repository.TextbookChapter) []DocumentOutlineItem {
	// TextbookChapter records do not carry real PDF page mappings; never forge
	// sequential 1, 2, 3... page numbers that jump to cover/preface pages.
	// PdfAnnotatorViewer extracts real embedded bookmarks directly via PDF.js.
	return make([]DocumentOutlineItem, 0)
}

// OpenBuiltinTextbookReader idempotently finds or creates a school-scoped textbook_documents
// record bound to a built-in textbook PDF and returns the reader payload compatible with PdfAnnotatorViewer.
func (s *TextbookService) OpenBuiltinTextbookReader(ctx context.Context, user *auth.AuthUser, textbookID string) (map[string]any, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	tb, _, flatChapters, err := s.repo.GetTextbookDetail(ctx, strings.TrimSpace(textbookID))
	if err != nil {
		return nil, err
	}
	if !tb.HasPDF {
		return nil, apierror.NotFound("TEXTBOOK_PDF_NOT_AVAILABLE", "This textbook does not have an attached PDF")
	}

	r2Key, err := storage.BuildBuiltinTextbookKey(tb.ID)
	if err != nil {
		return nil, apierror.BadRequest("INVALID_TEXTBOOK_ID", "Invalid textbook identifier")
	}

	filename := strings.TrimSpace(tb.PDFFilename)
	if filename == "" {
		filename = tb.TitleZh + ".pdf"
	}
	outline := buildOutlineFromChapters(flatChapters)
	outlineJSON, _ := json.Marshal(outline)
	now := time.Now().UTC()

	var docID string
	err = s.repo.Pool().QueryRow(
		ctx,
		`INSERT INTO textbook_documents (
		   id, school_id, uploader_user_id, class_id, textbook_id, chapter_id,
		   r2_key, filename, mime_type, file_size, source_type, parse_status,
		   page_count, is_scanned, scanned_pages_json, outline_json, summary_text, word_count,
		   parse_error, created_at, updated_at
		 ) VALUES ($1, $2, $3, NULL, $4, NULL, $5, $6, 'application/pdf', $7, 'textbook', 'ready', 0, 0, '[]', $8, $9, 0, NULL, $10, $10)
		 ON CONFLICT (school_id, r2_key) DO UPDATE SET
		   textbook_id = EXCLUDED.textbook_id,
		   filename = EXCLUDED.filename,
		   file_size = CASE WHEN textbook_documents.file_size <= 0 THEN EXCLUDED.file_size ELSE textbook_documents.file_size END,
		   updated_at = EXCLUDED.updated_at
		 RETURNING id`,
		auth.NewID("doc", 10), user.SchoolID, user.ID, tb.ID, r2Key, filename,
		tb.PDFFileSize, string(outlineJSON), tb.CurriculumStandardZh, now,
	).Scan(&docID)
	if err != nil {
		return nil, apierror.Internal("Failed to open built-in textbook reader")
	}

	detail, err := s.GetDocumentDetail(ctx, user, docID)
	if err != nil {
		return nil, err
	}
	detail["pdfUrl"] = "/api/textbooks/" + tb.ID + "/pdf"
	return detail, nil
}
