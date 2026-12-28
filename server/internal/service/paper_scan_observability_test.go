package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type spyPaperScanRepo struct {
	mu                   sync.Mutex
	panicOnApply         bool
	finalizeErr          error
	applyReqIDs          []string
	finalizeReqIDs       []string
	finalizeCalls        int
	lastFinalizeOCRMode  string
	finalizeDoneCh       chan struct{}
}

func (r *spyPaperScanRepo) CreatePaperScanBatchWithPages(_ context.Context, _ repository.PaperScanBatchRecord, _ []repository.PaperScanPageRecord) error {
	return nil
}
func (r *spyPaperScanRepo) GetPaperScanBatch(_ context.Context, _ string) (*repository.PaperScanBatchRecord, error) {
	return nil, nil
}
func (r *spyPaperScanRepo) ListPaperScanBatchesByAssignment(_ context.Context, _ string, _ int) ([]repository.PaperScanBatchRecord, error) {
	return nil, nil
}
func (r *spyPaperScanRepo) ListPaperScanPages(_ context.Context, _ string) ([]repository.PaperScanPageRecord, error) {
	return nil, nil
}
func (r *spyPaperScanRepo) UpdatePaperScanPages(_ context.Context, _ string, _ []repository.PaperScanPageUpdate) error {
	return nil
}
func (r *spyPaperScanRepo) ApplyPaperScanOCRPageUpdates(ctx context.Context, _ string, _ []repository.PaperScanOCRPageUpdate) error {
	r.mu.Lock()
	r.applyReqIDs = append(r.applyReqIDs, observability.RequestIDFromContext(ctx))
	shouldPanic := r.panicOnApply
	r.mu.Unlock()
	if shouldPanic {
		panic("simulated db progress flush panic with sk-scan-secret-1234567890")
	}
	return nil
}
func (r *spyPaperScanRepo) FinalizePaperScanBatchOCR(ctx context.Context, _ string, _ []repository.PaperScanOCRPageUpdate, _ string, finalOCRMode string) error {
	r.mu.Lock()
	r.finalizeCalls++
	r.finalizeReqIDs = append(r.finalizeReqIDs, observability.RequestIDFromContext(ctx))
	r.lastFinalizeOCRMode = finalOCRMode
	err := r.finalizeErr
	ch := r.finalizeDoneCh
	r.mu.Unlock()
	if ch != nil {
		select {
		case <-ch:
		default:
			close(ch)
		}
	}
	return err
}
func (r *spyPaperScanRepo) RecoverStaleProcessingBatches(_ context.Context, _ time.Time) (int64, error) {
	return 0, nil
}
func (r *spyPaperScanRepo) ConfirmPaperScanBatchSubmissions(_ context.Context, _ string, _ string, _ map[string][]repository.PaperScanPageRecord, _ ...string) ([]repository.ArchivedPaperSubmission, error) {
	return nil, nil
}

type paperScanSpyRecorder struct {
	mu      sync.Mutex
	records []observability.ServerErrorRecord
}

func (s *paperScanSpyRecorder) RecordBackendError(_ context.Context, rec observability.ServerErrorRecord) {
	s.mu.Lock()
	s.records = append(s.records, rec)
	s.mu.Unlock()
}

func (s *paperScanSpyRecorder) snapshot() []observability.ServerErrorRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]observability.ServerErrorRecord, len(s.records))
	copy(out, s.records)
	return out
}

type syncPaperScanLogBuf struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncPaperScanLogBuf) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncPaperScanLogBuf) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func parsePaperScanJSONLogs(raw string) []map[string]any {
	var out []map[string]any
	for line := range strings.SplitSeq(raw, "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var m map[string]any
		if err := json.Unmarshal([]byte(line), &m); err == nil {
			out = append(out, m)
		}
	}
	return out
}

func TestPaperScanAsyncOCR_RecoversWriteStagePanicViaSafeGroup(t *testing.T) {
	logBuf := &syncPaperScanLogBuf{}
	observability.InitLogger("production", "info", logBuf)

	repo := &spyPaperScanRepo{
		panicOnApply:   true,
		finalizeDoneCh: make(chan struct{}),
	}
	spy := &paperScanSpyRecorder{}

	svc := &PaperScanService{
		repo:                   repo,
		ocrConcurrency:         2,
		ocrPageTimeout:         5 * time.Second,
		ocrBatchTimeout:        15 * time.Second,
		circuitBreakerFailures: 3,
		progressFlushSize:      1,
		bgCtx:                  context.Background(),
		extractOCRFn: func(_ context.Context, _, _ string) (string, string, string, bool) {
			return "学号:20260801 姓名:林一鸣", "20260801", "林一鸣", true
		},
	}
	svc.SetErrorRecorder(spy)

	reqCtx := observability.WithRequestID(context.Background(), "req-scan-write-panic-1")
	user := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_1"}
	batch := repository.PaperScanBatchRecord{ID: "batch_panic_1", SchoolID: "sch_1"}
	targets := []repository.PaperScanPageRecord{
		{ID: "pg_1", FileKey: "schools/sch_1/homework/tch_1/p1.jpg", ContentType: "image/jpeg", Filename: "p1.jpg"},
	}

	svc.launchAsyncBatchOCR(reqCtx, user, batch, targets, nil, nil)

	select {
	case <-repo.finalizeDoneCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for async batch OCR to finish after write-stage panic")
	}
	svc.wg.Wait()

	recs := spy.snapshot()
	var sawSafeGroupPanic bool
	for _, rec := range recs {
		if rec.ErrorType == "SafeGroupPanic" && rec.Route == "safegroup/paper_scan_async_ocr_pages" {
			sawSafeGroupPanic = true
			if rec.RequestID != "req-scan-write-panic-1" {
				t.Fatalf("expected SafeGroupPanic RequestID=req-scan-write-panic-1, got %q", rec.RequestID)
			}
			if strings.Contains(rec.Message, "sk-scan-secret-1234567890") {
				t.Fatalf("SafeGroupPanic leaked secret: %q", rec.Message)
			}
		}
	}
	if !sawSafeGroupPanic {
		t.Fatalf("expected SafeGroupPanic record from write-stage panic, got %+v", recs)
	}

	repo.mu.Lock()
	applyReqIDs := append([]string(nil), repo.applyReqIDs...)
	finalizeReqIDs := append([]string(nil), repo.finalizeReqIDs...)
	repo.mu.Unlock()
	if len(applyReqIDs) != 1 || applyReqIDs[0] != "req-scan-write-panic-1" {
		t.Fatalf("expected apply flush ctx to preserve request_id, got %v", applyReqIDs)
	}
	if len(finalizeReqIDs) != 1 || finalizeReqIDs[0] != "req-scan-write-panic-1" {
		t.Fatalf("expected finalize ctx to preserve request_id, got %v", finalizeReqIDs)
	}
}

func TestPaperScanAsyncOCR_RequestIDCircuitBreakerAndFinalizeErrors(t *testing.T) {
	logBuf := &syncPaperScanLogBuf{}
	observability.InitLogger("production", "info", logBuf)

	repo := &spyPaperScanRepo{
		finalizeErr:    errors.New("pg connection reset during finalize"),
		finalizeDoneCh: make(chan struct{}),
	}
	spy := &paperScanSpyRecorder{}

	var ocrSeenReqIDs sync.Map
	svc := &PaperScanService{
		repo:                   repo,
		ocrConcurrency:         1,
		ocrPageTimeout:         5 * time.Second,
		ocrBatchTimeout:        15 * time.Second,
		circuitBreakerFailures: 2,
		progressFlushSize:      5,
		bgCtx:                  context.Background(),
		extractOCRFn: func(ctx context.Context, fileKey, _ string) (string, string, string, bool) {
			ocrSeenReqIDs.Store(fileKey, observability.RequestIDFromContext(ctx))
			return "", "", "", false
		},
	}
	svc.SetErrorRecorder(spy)

	reqCtx := observability.WithRequestID(context.Background(), "req-scan-breaker-1")
	user := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_1"}
	batch := repository.PaperScanBatchRecord{ID: "batch_breaker_1", SchoolID: "sch_1"}
	targets := []repository.PaperScanPageRecord{
		{ID: "pg_1", FileKey: "schools/sch_1/homework/tch_1/p1.jpg", ContentType: "image/jpeg"},
		{ID: "pg_2", FileKey: "schools/sch_1/homework/tch_1/p2.jpg", ContentType: "image/jpeg"},
		{ID: "pg_3", FileKey: "schools/sch_1/homework/tch_1/p3.jpg", ContentType: "image/jpeg"},
	}

	svc.launchAsyncBatchOCR(reqCtx, user, batch, targets, nil, nil)

	select {
	case <-repo.finalizeDoneCh:
	case <-time.After(3 * time.Second):
		t.Fatal("timed out waiting for async batch OCR to finish")
	}
	svc.wg.Wait()

	if v, ok := ocrSeenReqIDs.Load("schools/sch_1/homework/tch_1/p1.jpg"); !ok || v != "req-scan-breaker-1" {
		t.Fatalf("expected OCR worker ctx to carry request_id req-scan-breaker-1, got %v", v)
	}

	recs := spy.snapshot()
	var sawBreakerRec, sawFinalizeRec bool
	for _, rec := range recs {
		if rec.ErrorType == "PaperScanOCRCircuitBreakerTripped" && rec.RequestID == "req-scan-breaker-1" {
			sawBreakerRec = true
		}
		if rec.ErrorType == "PaperScanOCRFinalizeFailed" && rec.RequestID == "req-scan-breaker-1" {
			sawFinalizeRec = true
		}
	}
	if !sawBreakerRec || !sawFinalizeRec {
		t.Fatalf("expected both circuit breaker and finalize backend error records with request_id, got %+v", recs)
	}

	entries := parsePaperScanJSONLogs(logBuf.String())
	var sawBreakerLog, sawFinalizeLog bool
	for _, e := range entries {
		if e["msg"] == "paper_scan_async_ocr_circuit_breaker_tripped" && e["request_id"] == "req-scan-breaker-1" {
			sawBreakerLog = true
		}
		if e["msg"] == "paper_scan_async_ocr_finalize_failed" && e["request_id"] == "req-scan-breaker-1" {
			sawFinalizeLog = true
		}
	}
	if !sawBreakerLog || !sawFinalizeLog {
		t.Fatalf("expected breaker and finalize logs with request_id, got:\n%s", logBuf.String())
	}

	// Also verify closing branch preserves request_id and logs/records finalize error.
	svc.lifecycleMu.Lock()
	svc.closing = true
	svc.lifecycleMu.Unlock()
	repo.mu.Lock()
	repo.finalizeDoneCh = make(chan struct{})
	repo.mu.Unlock()

	closingCtx := observability.WithRequestID(context.Background(), "req-scan-closing-1")
	svc.launchAsyncBatchOCR(closingCtx, user, repository.PaperScanBatchRecord{ID: "batch_closing_1", SchoolID: "sch_1"}, targets, nil, nil)

	recsAfterClosing := spy.snapshot()
	var sawClosingRec bool
	for _, rec := range recsAfterClosing {
		if rec.ErrorType == "PaperScanOCRFinalizeFailed" && rec.RequestID == "req-scan-closing-1" && rec.Metadata["closing"] == true {
			sawClosingRec = true
		}
	}
	if !sawClosingRec {
		t.Fatalf("expected closing finalize failure record with request_id=req-scan-closing-1, got %+v", recsAfterClosing)
	}
}

func TestPaperScanExtractHeaderWithVisionOCR_LogsFailuresWithRequestID(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())
	logBuf := &syncPaperScanLogBuf{}
	observability.InitLogger("production", "warn", logBuf)

	failAI := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":{"message":"vision backend unavailable"}}`))
	}))
	defer failAI.Close()

	reg := ai.NewRegistryWithOptions(config.AIConfig{
		DefaultProvider: string(ai.ProviderOpenAI),
		OpenAIAPIKey:    "sk-vision-test-1234567890",
		OpenAIBaseURL:   failAI.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, failAI.Client(), ai.RegistryOptions{
		RetryPolicy: &ai.RetryPolicy{MaxRetries: 0},
	})

	ctx := observability.WithRequestID(context.Background(), "req-ocr-warn-1")

	// 1. Storage read failure
	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	svc := &PaperScanService{aiRegistry: reg, store: localStore}
	if _, _, _, ok := svc.extractHeaderWithVisionOCR(ctx, "schools/sch_1/homework/tch_1/missing.jpg", "image/jpeg"); ok {
		t.Fatal("expected missing object to fail OCR")
	}

	// 2. Invalid image payload (valid JPEG magic header prefix but corrupt body)
	corruptKey := "schools/sch_1/homework/tch_1/corrupt.jpg"
	if _, err := localStore.Put(ctx, corruptKey, []byte{0xFF, 0xD8, 0xFF, 0x00, 0x01, 0x02}, "image/jpeg", "corrupt.jpg"); err != nil {
		t.Fatalf("Put corrupt jpg: %v", err)
	}
	if _, _, _, ok := svc.extractHeaderWithVisionOCR(ctx, corruptKey, "image/jpeg"); ok {
		t.Fatal("expected corrupt image to fail OCR")
	}

	// 3. Valid PNG image, vision model fails with 500
	img := image.NewRGBA(image.Rect(0, 0, 16, 16))
	img.Set(0, 0, color.RGBA{R: 120, G: 180, B: 240, A: 255})
	var pngBuf bytes.Buffer
	if err := png.Encode(&pngBuf, img); err != nil {
		t.Fatalf("png.Encode: %v", err)
	}
	validKey := "schools/sch_1/homework/tch_1/valid.png"
	if _, err := localStore.Put(ctx, validKey, pngBuf.Bytes(), "image/png", "valid.png"); err != nil {
		t.Fatalf("Put valid png: %v", err)
	}
	if _, _, _, ok := svc.extractHeaderWithVisionOCR(ctx, validKey, "image/png"); ok {
		t.Fatal("expected vision model 500 to fail OCR")
	}

	entries := parsePaperScanJSONLogs(logBuf.String())
	var sawStorageWarn, sawImageWarn, sawModelWarn bool
	for _, e := range entries {
		if e["request_id"] != "req-ocr-warn-1" {
			continue
		}
		switch e["msg"] {
		case "paper_scan_vision_ocr_storage_read_failed":
			sawStorageWarn = true
		case "paper_scan_vision_ocr_image_invalid":
			sawImageWarn = true
		case "paper_scan_vision_ocr_model_failed":
			sawModelWarn = true
		}
	}
	if !sawStorageWarn || !sawImageWarn || !sawModelWarn {
		t.Fatalf("expected all 3 OCR failure warn logs with request_id (storage=%v image=%v model=%v), got:\n%s",
			sawStorageWarn, sawImageWarn, sawModelWarn, logBuf.String())
	}
}
