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

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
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
	reValidMirrorObjPath = regexp.MustCompile(`^[a-zA-Z0-9._/-]{1,200}$`)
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

type textbookPDFSourceFinder interface {
	GetTextbookPDFSource(ctx context.Context, id string) (*repository.TextbookPDFSource, error)
}

func (s *TextbookService) resolvePDFSource(ctx context.Context, schoolID, id string) (*repository.TextbookPDFSource, error) {
	if s.pdfSourceFinder != nil {
		src, err := s.pdfSourceFinder.GetTextbookPDFSource(ctx, id)
		if err != nil {
			return nil, err
		}
		if src != nil && src.SchoolID != nil && strings.TrimSpace(*src.SchoolID) != "" {
			if sid := strings.TrimSpace(schoolID); sid == "" || strings.TrimSpace(*src.SchoolID) != sid {
				return nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
			}
		}
		return src, nil
	}
	return s.repo.GetTextbookPDFSourceForSchool(ctx, schoolID, id)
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

// SetPDFMirrorForTest overrides the domestic OSS/HTTPS mirror base URL and HTTP client for tests.
func (s *TextbookService) SetPDFMirrorForTest(mirrorBaseURL string, client *http.Client) {
	s.pdfMirrorBaseURL = strings.TrimSpace(mirrorBaseURL)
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

func (s *TextbookService) resolvePDFMirrorBaseURL() string {
	if s.pdfMirrorBaseURL != "" {
		return s.pdfMirrorBaseURL
	}
	return strings.TrimSpace(os.Getenv("TEXTBOOK_PDF_MIRROR_BASE_URL"))
}

func buildControlledMirrorURL(mirrorBaseURL, textbookID, sourceType, sourceID string) (string, error) {
	base := strings.TrimSpace(mirrorBaseURL)
	if base == "" {
		return "", apierror.BadRequest("MIRROR_BASE_URL_MISSING", "Domestic textbook PDF mirror base URL is not configured")
	}
	u, err := url.Parse(base)
	if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
		return "", apierror.Internal("Invalid textbook PDF mirror base URL")
	}
	// Determine safe relative object path under the configured mirror prefix
	relPath := strings.TrimSpace(textbookID) + ".pdf"
	if sourceType == "oss" || sourceType == "mirror" || sourceType == "https" {
		sid := strings.TrimSpace(sourceID)
		if sid != "" {
			if strings.Contains(sid, "..") || strings.HasPrefix(sid, "/") || !reValidMirrorObjPath.MatchString(sid) {
				return "", apierror.BadRequest("INVALID_PDF_SOURCE_ID", "Invalid textbook mirror object path")
			}
			relPath = sid
		}
	} else {
		if strings.Contains(relPath, "..") || !reValidMirrorObjPath.MatchString(relPath) {
			return "", apierror.BadRequest("INVALID_TEXTBOOK_ID", "Invalid textbook identifier for mirror URL")
		}
	}
	u.Path = strings.TrimRight(u.Path, "/") + "/" + strings.TrimLeft(relPath, "/")
	u.RawQuery = ""
	u.Fragment = ""
	return u.String(), nil
}

func (s *TextbookService) resolveUpstreamPDFURL(src *repository.TextbookPDFSource) (string, error) {
	urls, err := s.resolveUpstreamPDFURLs(src)
	if err != nil {
		return "", err
	}
	if len(urls) == 0 {
		return "", apierror.BadRequest("UNSUPPORTED_PDF_SOURCE", "Unsupported textbook PDF source type")
	}
	return urls[0], nil
}

func (s *TextbookService) resolveUpstreamPDFURLs(src *repository.TextbookPDFSource) ([]string, error) {
	srcType := strings.ToLower(strings.TrimSpace(src.PDFSourceType))
	mirrorBase := s.resolvePDFMirrorBaseURL()

	switch srcType {
	case "oss", "mirror", "https":
		u, err := buildControlledMirrorURL(mirrorBase, src.ID, srcType, src.PDFSourceID)
		if err != nil {
			return nil, err
		}
		return []string{u}, nil
	case "gdrive":
		gdriveURL, gdriveErr := buildControlledGDriveURL(s.resolveGDriveBaseURL(), strings.TrimSpace(src.PDFSourceID))
		// Domestic mirror takes precedence over overseas Google Drive when configured,
		// with controlled fallback to the original gdrive source on failure.
		if mirrorBase != "" {
			mirrorURL, mirrorErr := buildControlledMirrorURL(mirrorBase, src.ID, srcType, src.PDFSourceID)
			if mirrorErr != nil {
				if gdriveErr == nil {
					return []string{gdriveURL}, nil
				}
				return nil, mirrorErr
			}
			if gdriveErr != nil {
				return []string{mirrorURL}, nil
			}
			return []string{mirrorURL, gdriveURL}, nil
		}
		if gdriveErr != nil {
			return nil, gdriveErr
		}
		return []string{gdriveURL}, nil
	default:
		return nil, apierror.BadRequest("UNSUPPORTED_PDF_SOURCE", "Unsupported textbook PDF source type")
	}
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
	return s.ServeTextbookPDFForSchool(ctx, w, r, "", textbookID)
}

// ServeTextbookPDFForSchool enforces school tenant isolation and supports both built-in PDFs
// and school-uploaded custom textbook PDFs stored under schools/<schoolID>/textbook-docs/.
func (s *TextbookService) ServeTextbookPDFForSchool(ctx context.Context, w http.ResponseWriter, r *http.Request, schoolID, textbookID string) error {
	src, err := s.resolvePDFSource(ctx, schoolID, strings.TrimSpace(textbookID))
	if err != nil {
		return err
	}
	if strings.TrimSpace(src.PDFSourceType) == "" || strings.TrimSpace(src.PDFSourceID) == "" {
		return apierror.NotFound("TEXTBOOK_PDF_NOT_AVAILABLE", "This textbook does not have an attached PDF")
	}

	filename := strings.TrimSpace(src.PDFFilename)
	if filename == "" {
		filename = src.ID + ".pdf"
	}

	// 0. School-custom textbook stored in local object storage (schools/<schoolID>/...)
	if strings.EqualFold(strings.TrimSpace(src.PDFSourceType), "storage") {
		sid := strings.TrimSpace(schoolID)
		if sid == "" || src.SchoolID == nil || strings.TrimSpace(*src.SchoolID) != sid {
			return apierror.NotFound("NOT_FOUND", "Textbook not found")
		}
		expectedPrefix := "schools/" + sid + "/"
		if !strings.HasPrefix(strings.TrimSpace(src.PDFSourceID), expectedPrefix) {
			return apierror.Forbidden("FORBIDDEN", "Invalid school storage key for custom textbook")
		}
		if s.store == nil {
			return apierror.NotFound("TEXTBOOK_PDF_NOT_AVAILABLE", "Storage backend is not configured")
		}
		reader, summary, openErr := s.store.Open(ctx, strings.TrimSpace(src.PDFSourceID))
		if openErr != nil || reader == nil {
			return apierror.NotFound("TEXTBOOK_PDF_NOT_AVAILABLE", "Custom textbook PDF file not found in storage")
		}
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

	cacheKey, err := storage.BuildBuiltinTextbookKey(src.ID)
	if err != nil {
		return apierror.BadRequest("INVALID_TEXTBOOK_ID", "Invalid textbook identifier")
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

	upstreamURLs, err := s.resolveUpstreamPDFURLs(src)
	if err != nil {
		return err
	}

	method := http.MethodGet
	if r.Method == http.MethodHead {
		method = http.MethodHead
	}

	var (
		resp        *http.Response
		selectedURL string
		lastErr     error
	)
	for idx, candidateURL := range upstreamURLs {
		upReq, reqErr := http.NewRequestWithContext(ctx, method, candidateURL, nil)
		if reqErr != nil {
			lastErr = apierror.Internal("Failed to construct upstream PDF request")
			if idx < len(upstreamURLs)-1 {
				continue
			}
			return lastErr
		}
		if rng := strings.TrimSpace(r.Header.Get("Range")); rng != "" {
			upReq.Header.Set("Range", rng)
		}
		upReq.Header.Set("User-Agent", "TriEduOS-TextbookProxy/1.0")

		candidateResp, doErr := s.getPDFHTTPClient().Do(upReq)
		if doErr != nil {
			lastErr = apierror.New(http.StatusBadGateway, "UPSTREAM_PDF_UNAVAILABLE", "Failed to fetch textbook PDF from upstream source")
			if idx < len(upstreamURLs)-1 {
				slog.WarnContext(ctx, "textbook_pdf_mirror_fallback",
					slog.String("textbookId", src.ID),
					slog.String("reason", "network_error"),
					slog.Any("error", doErr),
				)
				continue
			}
			return lastErr
		}

		if candidateResp.StatusCode != http.StatusOK && candidateResp.StatusCode != http.StatusPartialContent {
			statusCode := candidateResp.StatusCode
			_ = candidateResp.Body.Close()
			lastErr = apierror.New(http.StatusBadGateway, "UPSTREAM_PDF_ERROR", fmt.Sprintf("Upstream textbook PDF source returned HTTP %d", statusCode))
			if idx < len(upstreamURLs)-1 {
				slog.WarnContext(ctx, "textbook_pdf_mirror_fallback",
					slog.String("textbookId", src.ID),
					slog.String("reason", "bad_status"),
					slog.Int("status", statusCode),
				)
				continue
			}
			return lastErr
		}

		upCT := strings.ToLower(strings.TrimSpace(candidateResp.Header.Get("Content-Type")))
		if strings.HasPrefix(upCT, "text/html") {
			_ = candidateResp.Body.Close()
			lastErr = apierror.New(http.StatusBadGateway, "UPSTREAM_PDF_INVALID_CONTENT", "Upstream source returned HTML instead of PDF")
			if idx < len(upstreamURLs)-1 {
				slog.WarnContext(ctx, "textbook_pdf_mirror_fallback",
					slog.String("textbookId", src.ID),
					slog.String("reason", "html_content"),
					slog.String("contentType", upCT),
				)
				continue
			}
			return lastErr
		}

		resp = candidateResp
		selectedURL = candidateURL
		break
	}
	if resp == nil {
		if lastErr != nil {
			return lastErr
		}
		return apierror.New(http.StatusBadGateway, "UPSTREAM_PDF_UNAVAILABLE", "Failed to fetch textbook PDF from upstream source")
	}
	defer func() { _ = resp.Body.Close() }()

	// Trigger deduplicated background full download cache warmup with the working upstream URL.
	if s.store != nil {
		s.triggerTextbookPDFWarmup(ctx, src.ID, cacheKey, selectedURL, filename)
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
				return
			}
			s.indexExistingBuiltinDocuments(warmCtx, textbookID, cacheKey)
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
			return
		}
		s.indexExistingBuiltinDocuments(warmCtx, textbookID, cacheKey)
	})
}

func buildOutlineFromChapters(chapters []repository.TextbookChapter) []DocumentOutlineItem {
	// Never forge sequential 1, 2, 3... page numbers. Only include chapters that have
	// verified positive StartPage mappings from textbook_chapters or PDF text alignment.
	outline := make([]DocumentOutlineItem, 0, len(chapters))
	for _, ch := range chapters {
		if ch.StartPage == nil || *ch.StartPage <= 0 {
			continue
		}
		title := strings.TrimSpace(ch.TitleZh)
		if code := strings.TrimSpace(ch.Code); code != "" {
			title = code + " " + title
		}
		if title == "" {
			continue
		}
		level := 0
		if ch.ParentID != nil && strings.TrimSpace(*ch.ParentID) != "" {
			level = 1
		}
		outline = append(outline, DocumentOutlineItem{
			Title:      textutil.TruncateRunes(title, 120),
			PageNumber: *ch.StartPage,
			Level:      level,
		})
	}
	return outline
}

const (
	textbookBulkBatchSize        = 500
	maxBuiltinIndexTargetScanCap = 500
)

type builtinDocTarget struct {
	id       string
	schoolID string
}

type chapterPageUpdate struct {
	id        string
	startPage *int
	endPage   *int
}

type documentChunkInsertRow struct {
	ID         string
	ChunkIndex int
	PageNumber int
	ChapterID  *string
	Heading    string
	Content    string
	NotesText  string
}

type builtinTextbookParseResult struct {
	pageCount      int
	isScannedInt   int
	scannedJSON    string
	outlineJSON    string
	summaryText    string
	wordCount      int
	fileSize       int64
	parseStatus    string
	chunks         []BuiltinTextbookChunk
	chapterUpdates []chapterPageUpdate
}

func bulkUpdateTextbookChapterPages(ctx context.Context, tx pgx.Tx, updates []chapterPageUpdate) error {
	if len(updates) == 0 {
		return nil
	}
	for start := 0; start < len(updates); start += textbookBulkBatchSize {
		end := min(start+textbookBulkBatchSize, len(updates))
		batch := updates[start:end]
		ids := make([]string, len(batch))
		startPages := make([]*int, len(batch))
		endPages := make([]*int, len(batch))
		for i, u := range batch {
			ids[i] = u.id
			startPages[i] = u.startPage
			endPages[i] = u.endPage
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE textbook_chapters AS tc
			 SET start_page = v.start_page,
			     end_page = v.end_page
			 FROM UNNEST($1::text[], $2::integer[], $3::integer[]) AS v(id, start_page, end_page)
			 WHERE tc.id = v.id`,
			ids, startPages, endPages,
		); err != nil {
			return err
		}
	}
	return nil
}

func bulkInsertDocumentChunks(ctx context.Context, tx pgx.Tx, docID string, rows []documentChunkInsertRow, now time.Time) error {
	if len(rows) == 0 {
		return nil
	}
	for start := 0; start < len(rows); start += textbookBulkBatchSize {
		end := min(start+textbookBulkBatchSize, len(rows))
		batch := rows[start:end]
		ids := make([]string, len(batch))
		chunkIndices := make([]int, len(batch))
		pageNumbers := make([]int, len(batch))
		chapterIDs := make([]*string, len(batch))
		headings := make([]string, len(batch))
		contents := make([]string, len(batch))
		notesTexts := make([]string, len(batch))
		for i, row := range batch {
			ids[i] = row.ID
			chunkIndices[i] = row.ChunkIndex
			pageNumbers[i] = row.PageNumber
			chapterIDs[i] = row.ChapterID
			headings[i] = row.Heading
			contents[i] = row.Content
			notesTexts[i] = row.NotesText
		}
		if _, err := tx.Exec(
			ctx,
			`INSERT INTO textbook_document_chunks (
			   id, document_id, chunk_index, page_number, chapter_id,
			   heading, content, notes_text, is_ocr, created_at
			 )
			 SELECT
			   t.id, $1::text, t.chunk_index, t.page_number, t.chapter_id,
			   t.heading, t.content, t.notes_text, 0, $2::timestamptz
			 FROM UNNEST(
			   $3::text[], $4::integer[], $5::integer[], $6::text[],
			   $7::text[], $8::text[], $9::text[]
			 ) AS t(id, chunk_index, page_number, chapter_id, heading, content, notes_text)`,
			docID, now, ids, chunkIndices, pageNumbers, chapterIDs, headings, contents, notesTexts,
		); err != nil {
			return err
		}
	}
	return nil
}

func (s *TextbookService) extractPDFTextPages(data []byte, maxPages int) PDFExtractionResult {
	if s.extractPDFTextPagesFn != nil {
		return s.extractPDFTextPagesFn(data, maxPages)
	}
	return ExtractPDFTextPages(data, maxPages)
}

func (s *TextbookService) queryUnindexedBuiltinDocuments(ctx context.Context, cacheKey string) ([]builtinDocTarget, error) {
	if s.repo == nil || s.repo.Pool() == nil {
		return nil, nil
	}
	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT id, school_id FROM textbook_documents
		 WHERE r2_key = $1 AND word_count = 0 AND deleted_at IS NULL
		 ORDER BY created_at ASC
		 LIMIT $2`,
		cacheKey, maxBuiltinIndexTargetScanCap,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	targets := make([]builtinDocTarget, 0)
	for rows.Next() {
		var t builtinDocTarget
		if rows.Scan(&t.id, &t.schoolID) == nil {
			targets = append(targets, t)
		}
	}
	return targets, nil
}

func mergeBuiltinDocTargets(seen map[string]struct{}, lists ...[]builtinDocTarget) []builtinDocTarget {
	merged := make([]builtinDocTarget, 0)
	for _, list := range lists {
		for _, t := range list {
			if t.id == "" || t.schoolID == "" {
				continue
			}
			if _, ok := seen[t.id]; ok {
				continue
			}
			seen[t.id] = struct{}{}
			merged = append(merged, t)
		}
	}
	return merged
}

func (s *TextbookService) parseBuiltinTextbook(ctx context.Context, textbookID, cacheKey string) (*builtinTextbookParseResult, error) {
	obj, err := s.store.Get(ctx, cacheKey)
	if err != nil || obj == nil || len(obj.Body) == 0 {
		return nil, nil
	}
	if err := validatePDFMagic(obj.Body); err != nil {
		return nil, err
	}

	tb, _, flatChapters, err := s.repo.GetTextbookDetail(ctx, textbookID)
	if err != nil {
		return nil, err
	}

	extracted := s.extractPDFTextPages(obj.Body, maxBuiltinPDFParsePages)
	alignedChapters := AlignChaptersWithPDFPages(flatChapters, extracted.Pages)
	outline := buildOutlineFromChapters(alignedChapters)
	chunks := BuildChapterBoundChunks(extracted.Pages, alignedChapters, tb.TitleZh)

	outlineJSON, _ := json.Marshal(outline)
	scannedPages := extracted.ScannedPages
	if scannedPages == nil {
		scannedPages = []int{}
	}
	scannedJSON, _ := json.Marshal(scannedPages)
	isScannedInt := 0
	parseStatus := "ready"
	if extracted.IsScanned && len(chunks) == 0 {
		isScannedInt = 1
		parseStatus = "needs_ocr"
	}

	summaryText := tb.CurriculumStandardZh
	if len(chunks) > 0 {
		preparsed := make([]PreparsedChunkInput, 0, min(len(chunks), 4))
		for i := 0; i < len(chunks) && i < 4; i++ {
			preparsed = append(preparsed, PreparsedChunkInput{
				PageNumber: chunks[i].PageNumber,
				Heading:    chunks[i].Heading,
				Content:    chunks[i].Content,
			})
		}
		if built := BuildSummaryFromChunks(preparsed, 280); built != "" {
			summaryText = built
		}
	}

	chapterUpdates := make([]chapterPageUpdate, 0)
	for i := range alignedChapters {
		ac := alignedChapters[i]
		if ac.StartPage == nil || *ac.StartPage <= 0 {
			continue
		}
		orig := flatChapters[i]
		changed := orig.StartPage == nil || *orig.StartPage != *ac.StartPage ||
			(ac.EndPage != nil && (orig.EndPage == nil || *orig.EndPage != *ac.EndPage))
		if changed {
			chapterUpdates = append(chapterUpdates, chapterPageUpdate{
				id:        ac.ID,
				startPage: ac.StartPage,
				endPage:   ac.EndPage,
			})
		}
	}

	return &builtinTextbookParseResult{
		pageCount:      max(extracted.PageCount, 1),
		isScannedInt:   isScannedInt,
		scannedJSON:    string(scannedJSON),
		outlineJSON:    string(outlineJSON),
		summaryText:    summaryText,
		wordCount:      extracted.WordCount,
		fileSize:       int64(len(obj.Body)),
		parseStatus:    parseStatus,
		chunks:         chunks,
		chapterUpdates: chapterUpdates,
	}, nil
}

func (s *TextbookService) applyBuiltinChapterUpdates(ctx context.Context, updates []chapterPageUpdate) error {
	if len(updates) == 0 {
		return nil
	}
	return repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start textbook chapter page update transaction",
		"Failed to commit textbook chapter page updates",
		func(tx pgx.Tx) error {
			return bulkUpdateTextbookChapterPages(ctx, tx, updates)
		},
	)
}

func (s *TextbookService) persistBuiltinDocumentIndex(
	ctx context.Context,
	target builtinDocTarget,
	parsed *builtinTextbookParseResult,
	now time.Time,
) error {
	chunkRows := make([]documentChunkInsertRow, len(parsed.chunks))
	for i, ch := range parsed.chunks {
		chunkRows[i] = documentChunkInsertRow{
			ID:         auth.NewID("dch", 10),
			ChunkIndex: i,
			PageNumber: ch.PageNumber,
			ChapterID:  ch.ChapterID,
			Heading:    ch.Heading,
			Content:    ch.Content,
		}
	}

	return repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start textbook indexing transaction",
		"Failed to commit textbook indexing",
		func(tx pgx.Tx) error {
			if _, err := tx.Exec(
				ctx,
				`UPDATE textbook_documents
				 SET page_count = $1,
				     is_scanned = $2,
				     scanned_pages_json = $3,
				     outline_json = $4,
				     summary_text = $5,
				     word_count = $6,
				     file_size = $7,
				     parse_status = $8,
				     updated_at = $9
				 WHERE id = $10 AND school_id = $11`,
				parsed.pageCount, parsed.isScannedInt, parsed.scannedJSON, parsed.outlineJSON,
				parsed.summaryText, parsed.wordCount, parsed.fileSize, parsed.parseStatus, now,
				target.id, target.schoolID,
			); err != nil {
				return apierror.Internal("Failed to update textbook document index metadata")
			}

			if _, err := tx.Exec(ctx, `DELETE FROM textbook_document_chunks WHERE document_id = $1`, target.id); err != nil {
				return apierror.Internal("Failed to clear stale textbook chunks")
			}
			if err := bulkInsertDocumentChunks(ctx, tx, target.id, chunkRows, now); err != nil {
				return apierror.Internal("Failed to insert textbook document chunk")
			}
			return nil
		},
	)
}

func (s *TextbookService) indexBuiltinTextbookTargets(
	ctx context.Context,
	textbookID, cacheKey string,
	initialTargets []builtinDocTarget,
	drainPendingKey string,
) error {
	if s.store == nil || s.repo == nil || s.repo.Pool() == nil {
		return nil
	}

	seen := make(map[string]struct{}, len(initialTargets))
	targets := mergeBuiltinDocTargets(seen, initialTargets)
	if dbTargets, err := s.queryUnindexedBuiltinDocuments(ctx, cacheKey); err == nil {
		targets = append(targets, mergeBuiltinDocTargets(seen, dbTargets)...)
	}
	if len(targets) == 0 && drainPendingKey == "" {
		return nil
	}

	parsed, err := s.parseBuiltinTextbook(ctx, textbookID, cacheKey)
	if err != nil || parsed == nil {
		return err
	}

	if len(parsed.chapterUpdates) > 0 {
		if chErr := s.applyBuiltinChapterUpdates(ctx, parsed.chapterUpdates); chErr != nil {
			slog.WarnContext(ctx, "textbook_chapter_page_update_failed",
				slog.String("textbookId", textbookID),
				slog.Any("error", chErr),
			)
		}
	}

	now := time.Now().UTC()
	var firstErr error
	writeBatch := func(batch []builtinDocTarget) {
		for _, t := range batch {
			if err := s.persistBuiltinDocumentIndex(ctx, t, parsed, now); err != nil {
				if firstErr == nil {
					firstErr = err
				}
				slog.WarnContext(ctx, "textbook_pdf_doc_index_failed",
					slog.String("docId", t.id),
					slog.String("schoolId", t.schoolID),
					slog.String("textbookId", textbookID),
					slog.Any("error", err),
				)
			}
		}
	}

	writeBatch(targets)

	// Re-check any late-arriving targets for the same textbook while holding the in-flight slot,
	// reusing the already-parsed result without re-reading or re-parsing the PDF.
	if drainPendingKey != "" {
		for {
			var dbTargets []builtinDocTarget
			if extra, qErr := s.queryUnindexedBuiltinDocuments(ctx, cacheKey); qErr == nil {
				dbTargets = extra
			}
			s.indexMu.Lock()
			pending := s.indexPending[drainPendingKey]
			delete(s.indexPending, drainPendingKey)
			nextBatch := mergeBuiltinDocTargets(seen, pending, dbTargets)
			if len(nextBatch) == 0 {
				delete(s.indexInFlight, drainPendingKey)
				s.indexMu.Unlock()
				break
			}
			s.indexMu.Unlock()
			writeBatch(nextBatch)
		}
	}

	return firstErr
}

func (s *TextbookService) enqueueBuiltinIndexTargetLocked(key string, target builtinDocTarget) {
	if target.id == "" || target.schoolID == "" {
		return
	}
	if s.indexPending == nil {
		s.indexPending = make(map[string][]builtinDocTarget)
	}
	for _, existing := range s.indexPending[key] {
		if existing.id == target.id {
			return
		}
	}
	s.indexPending[key] = append(s.indexPending[key], target)
}

// indexExistingBuiltinDocuments triggers indexing for any unindexed textbook_documents bound to cacheKey
// using a single PDF read/parse shared across all target documents.
func (s *TextbookService) indexExistingBuiltinDocuments(ctx context.Context, textbookID, cacheKey string) {
	if s.store == nil || s.repo == nil || s.repo.Pool() == nil {
		return
	}
	targets, err := s.queryUnindexedBuiltinDocuments(ctx, cacheKey)
	if err != nil || len(targets) == 0 {
		return
	}

	key := strings.TrimSpace(textbookID)
	if key == "" {
		key = cacheKey
	}

	s.indexMu.Lock()
	if s.indexInFlight == nil {
		s.indexInFlight = make(map[string]struct{})
	}
	if _, running := s.indexInFlight[key]; running {
		for _, t := range targets {
			s.enqueueBuiltinIndexTargetLocked(key, t)
		}
		s.indexMu.Unlock()
		return
	}
	s.indexInFlight[key] = struct{}{}
	s.indexMu.Unlock()

	defer func() {
		s.indexMu.Lock()
		delete(s.indexInFlight, key)
		delete(s.indexPending, key)
		s.indexMu.Unlock()
	}()

	_ = s.indexBuiltinTextbookTargets(ctx, textbookID, cacheKey, targets, key)
}

// triggerBuiltinTextbookIndex runs textbook-level deduplicated indexing asynchronously without blocking
// OpenBuiltinTextbookReader's first-screen response.
func (s *TextbookService) triggerBuiltinTextbookIndex(ctx context.Context, docID, textbookID, schoolID string) {
	if s.store == nil || s.repo == nil || s.repo.Pool() == nil {
		return
	}
	key := strings.TrimSpace(textbookID)
	if key == "" {
		return
	}
	target := builtinDocTarget{id: docID, schoolID: schoolID}

	s.indexMu.Lock()
	if s.indexInFlight == nil {
		s.indexInFlight = make(map[string]struct{})
	}
	if _, running := s.indexInFlight[key]; running {
		s.enqueueBuiltinIndexTargetLocked(key, target)
		s.indexMu.Unlock()
		return
	}
	s.indexInFlight[key] = struct{}{}
	s.indexMu.Unlock()

	baseCtx := observability.WithRequestID(context.Background(), observability.RequestIDFromContext(ctx))
	observability.SafeGo(baseCtx, "textbook-pdf-index", observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
		if r := s.getErrorRecorder(); r != nil {
			r.RecordBackendError(errCtx, rec)
		}
	}), func() {
		defer func() {
			s.indexMu.Lock()
			delete(s.indexInFlight, key)
			delete(s.indexPending, key)
			s.indexMu.Unlock()
		}()
		cacheKey, err := storage.BuildBuiltinTextbookKey(textbookID)
		if err != nil {
			slog.WarnContext(baseCtx, "textbook_pdf_index_failed",
				slog.String("docId", docID),
				slog.String("textbookId", textbookID),
				slog.Any("error", err),
			)
			return
		}
		idxCtx, cancel := context.WithTimeout(baseCtx, 2*time.Minute)
		defer cancel()
		if err := s.indexBuiltinTextbookTargets(idxCtx, textbookID, cacheKey, []builtinDocTarget{target}, key); err != nil {
			slog.WarnContext(idxCtx, "textbook_pdf_index_failed",
				slog.String("docId", docID),
				slog.String("textbookId", textbookID),
				slog.Any("error", err),
			)
		}
	})
}

// IndexBuiltinTextbookDocument reads the locally cached built-in textbook PDF once, extracts real page
// count & clean text, aligns chapter page ranges, and idempotently writes chapter-bound RAG chunks
// into textbook_document_chunks for the requested document and any unindexed sibling documents sharing
// the same r2_key.
func (s *TextbookService) IndexBuiltinTextbookDocument(ctx context.Context, docID, textbookID, schoolID string) error {
	if s.store == nil || s.repo == nil || s.repo.Pool() == nil {
		return nil
	}
	cacheKey, err := storage.BuildBuiltinTextbookKey(textbookID)
	if err != nil {
		return err
	}
	initial := []builtinDocTarget{{id: docID, schoolID: schoolID}}
	return s.indexBuiltinTextbookTargets(ctx, textbookID, cacheKey, initial, "")
}

// OpenBuiltinTextbookReader idempotently finds or creates a school-scoped textbook_documents
// record bound to a built-in textbook PDF and returns the reader payload compatible with PdfAnnotatorViewer.
// When the PDF is already cached locally and not yet indexed, it schedules non-blocking background
// text extraction and chapter-bound RAG chunking so first-screen latency stays under 500ms.
func (s *TextbookService) OpenBuiltinTextbookReader(ctx context.Context, user *auth.AuthUser, textbookID string) (map[string]any, error) {
	return s.OpenBuiltinTextbookReaderWithOptions(ctx, user, textbookID, DocumentDetailOptions{})
}

func (s *TextbookService) OpenBuiltinTextbookReaderWithOptions(ctx context.Context, user *auth.AuthUser, textbookID string, opts DocumentDetailOptions) (map[string]any, error) {
	if user == nil {
		return nil, apierror.Unauthorized("UNAUTHORIZED", "Authentication required")
	}
	tb, _, flatChapters, err := s.repo.GetTextbookDetailForSchool(ctx, user.SchoolID, strings.TrimSpace(textbookID))
	if err != nil {
		return nil, err
	}
	if !tb.HasPDF {
		return nil, apierror.NotFound("TEXTBOOK_PDF_NOT_AVAILABLE", "This textbook does not have an attached PDF")
	}

	// Custom school textbook backed by storage object: open existing parsed textbook_documents row directly.
	if strings.EqualFold(strings.TrimSpace(tb.PDFSourceType), "storage") && strings.TrimSpace(tb.PDFSourceID) != "" {
		var existingDocID string
		qErr := s.repo.Pool().QueryRow(
			ctx,
			`SELECT id FROM textbook_documents
			 WHERE school_id = $1 AND deleted_at IS NULL
			   AND (r2_key = $2 OR textbook_id = $3)
			 ORDER BY CASE WHEN r2_key = $2 THEN 0 ELSE 1 END, updated_at DESC
			 LIMIT 1`,
			user.SchoolID, strings.TrimSpace(tb.PDFSourceID), tb.ID,
		).Scan(&existingDocID)
		if qErr == nil && existingDocID != "" {
			detail, err := s.GetDocumentDetailWithOptions(ctx, user, existingDocID, opts)
			if err != nil {
				return nil, err
			}
			detail["pdfUrl"] = "/api/textbooks/" + tb.ID + "/pdf"
			return detail, nil
		}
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
	var existingWordCount int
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
		   outline_json = CASE WHEN textbook_documents.outline_json = '[]' AND EXCLUDED.outline_json <> '[]' THEN EXCLUDED.outline_json ELSE textbook_documents.outline_json END,
		   file_size = CASE WHEN textbook_documents.file_size <= 0 THEN EXCLUDED.file_size ELSE textbook_documents.file_size END,
		   updated_at = EXCLUDED.updated_at
		 RETURNING id, word_count`,
		auth.NewID("doc", 10), user.SchoolID, user.ID, tb.ID, r2Key, filename,
		tb.PDFFileSize, string(outlineJSON), tb.CurriculumStandardZh, now,
	).Scan(&docID, &existingWordCount)
	if err != nil {
		return nil, apierror.Internal("Failed to open built-in textbook reader")
	}

	// Non-blocking background indexing if the PDF is cached locally and hasn't been indexed yet.
	if existingWordCount == 0 && s.store != nil {
		if _, headErr := s.store.Head(ctx, r2Key); headErr == nil {
			s.triggerBuiltinTextbookIndex(ctx, docID, tb.ID, user.SchoolID)
		}
	}

	detail, err := s.GetDocumentDetailWithOptions(ctx, user, docID, opts)
	if err != nil {
		return nil, err
	}
	detail["pdfUrl"] = "/api/textbooks/" + tb.ID + "/pdf"
	return detail, nil
}
