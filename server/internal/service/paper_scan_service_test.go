package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/jpeg"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestMatchStudentFromOCRText(t *testing.T) {
	roster := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "林一鸣", DisplayNameEn: "Lin Yiming", StudentNo: "20260801"},
		{StudentID: "stu_2", DisplayName: "周雨晴", DisplayNameEn: "Zhou Yuqing", StudentNo: "20260802"},
		{StudentID: "stu_3", DisplayName: "周雨轩", DisplayNameEn: "Zhou Yuxuan", StudentNo: "20260803"},
	}

	t.Run("exact student number auto match", func(t *testing.T) {
		res := MatchStudentFromOCRText("初二数学周测 学号：20260801 姓名：林一鸣", "scan01.jpg", "", "", roster)
		if res.MatchStatus != "auto_matched" || res.MatchedStudentID == nil || *res.MatchedStudentID != "stu_1" {
			t.Fatalf("expected auto_matched stu_1, got status=%s id=%v conf=%.2f", res.MatchStatus, res.MatchedStudentID, res.Confidence)
		}
		if res.DetectedStudentNo != "20260801" {
			t.Fatalf("expected detected student no 20260801, got %q", res.DetectedStudentNo)
		}
	})

	t.Run("exact name match from filename fallback", func(t *testing.T) {
		res := MatchStudentFromOCRText("", "周雨晴_第1页.png", "", "", roster)
		if res.MatchStatus != "auto_matched" || res.MatchedStudentID == nil || *res.MatchedStudentID != "stu_2" {
			t.Fatalf("expected auto_matched stu_2 from filename, got status=%s id=%v", res.MatchStatus, res.MatchedStudentID)
		}
	})

	t.Run("fuzzy name match yields low_confidence with candidates", func(t *testing.T) {
		res := MatchStudentFromOCRText("姓名：周雨清", "page3.jpg", "", "", roster)
		if res.MatchStatus != "low_confidence" || res.MatchedStudentID == nil {
			t.Fatalf("expected low_confidence match, got status=%s id=%v", res.MatchStatus, res.MatchedStudentID)
		}
		if len(res.Candidates) < 1 {
			t.Fatalf("expected at least 1 candidate for fuzzy match")
		}
	})

	t.Run("unrecognized header yields unmatched", func(t *testing.T) {
		res := MatchStudentFromOCRText("模糊无法识别", "IMG_0099.jpg", "", "", roster)
		if res.MatchStatus != "unmatched" || res.MatchedStudentID != nil {
			t.Fatalf("expected unmatched with nil id, got status=%s id=%v", res.MatchStatus, res.MatchedStudentID)
		}
	})
}

func TestPaperScanService_ExtractHeaderWithVisionOCR_BoundedValidated(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())

	var aiCalls atomic.Int64
	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		aiCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"studentNo\":\"20260801\",\"studentName\":\"林一鸣\",\"headerText\":\"学号：20260801 姓名：林一鸣\"}"}}]}`))
	}))
	defer aiSrv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: string(ai.ProviderOpenAI),
		OpenAIAPIKey:    "sk-test-scan",
		OpenAIBaseURL:   aiSrv.URL,
	}, aiSrv.Client())

	t.Run("oversized image rejected at Head with ok=false and zero Open/AI calls", func(t *testing.T) {
		openCalled := false
		svc := &PaperScanService{
			aiRegistry: reg,
			store: &stubAttachmentStore{
				headFn: func(_ context.Context, key string) (*storage.ObjectSummary, error) {
					return &storage.ObjectSummary{
						Key:         key,
						Filename:    "huge.jpg",
						Size:        maxPaperScanHeaderImageBytes + 1,
						ContentType: "image/jpeg",
					}, nil
				},
				openFn: func(context.Context, string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
					openCalled = true
					return nil, nil, errors.New("should not open oversized scan image")
				},
			},
		}

		_, _, _, ok := svc.extractHeaderWithVisionOCR(context.Background(), "schools/s1/homework/usr_t1/huge.jpg", "image/jpeg")
		if ok {
			t.Fatalf("expected ok=false for oversized image")
		}
		if openCalled {
			t.Fatalf("expected 0 Open calls for oversized image")
		}
		if aiCalls.Load() != 0 {
			t.Fatalf("expected 0 AI calls, got %d", aiCalls.Load())
		}
	})

	t.Run("non-image spoofed payload rejected early with ok=false", func(t *testing.T) {
		pdfPayload := append([]byte("%PDF-1.7\n"), bytes.Repeat([]byte("A"), 4096)...)
		svc := &PaperScanService{
			aiRegistry: reg,
			store: &stubAttachmentStore{
				headFn: func(_ context.Context, key string) (*storage.ObjectSummary, error) {
					return &storage.ObjectSummary{
						Key:         key,
						Filename:    "spoofed.jpg",
						Size:        int64(len(pdfPayload)),
						ContentType: "image/jpeg",
					}, nil
				},
				openFn: func(_ context.Context, key string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
					return nopReadSeekCloser{bytes.NewReader(pdfPayload)}, &storage.ObjectSummary{
						Key:         key,
						Filename:    "spoofed.jpg",
						Size:        int64(len(pdfPayload)),
						ContentType: "image/jpeg",
					}, nil
				},
			},
		}

		_, _, _, ok := svc.extractHeaderWithVisionOCR(context.Background(), "schools/s1/homework/usr_t1/spoofed.jpg", "image/jpeg")
		if ok {
			t.Fatalf("expected ok=false for spoofed non-image payload")
		}
		if aiCalls.Load() != 0 {
			t.Fatalf("expected 0 AI calls for spoofed payload, got %d", aiCalls.Load())
		}
	})

	t.Run("valid PNG image reads and invokes vision OCR", func(t *testing.T) {
		pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
		store, err := storage.NewLocalStorage(t.TempDir())
		if err != nil {
			t.Fatalf("NewLocalStorage: %v", err)
		}
		key := "schools/s1/homework/usr_t1/scan01.png"
		if _, err := store.Put(context.Background(), key, pngBytes, "image/png", "scan01.png"); err != nil {
			t.Fatalf("Put: %v", err)
		}
		svc := &PaperScanService{
			aiRegistry: reg,
			store:      store,
		}

		raw, stuNo, stuName, ok := svc.extractHeaderWithVisionOCR(context.Background(), key, "image/png")
		if !ok || stuNo != "20260801" || stuName != "林一鸣" || raw == "" {
			t.Fatalf("unexpected OCR result: ok=%v no=%q name=%q raw=%q", ok, stuNo, stuName, raw)
		}
		if aiCalls.Load() != 1 {
			t.Fatalf("expected 1 AI call, got %d", aiCalls.Load())
		}
	})
}

// ==================== Async OCR Queue, Circuit Breaker & Single-Pass Sanitize Tests ====================

type memPaperScanStore struct {
	mu          sync.Mutex
	batches     map[string]repository.PaperScanBatchRecord
	batchTimes  map[string]time.Time
	pages       map[string][]repository.PaperScanPageRecord
	createCalls int
}

func newMemPaperScanStore() *memPaperScanStore {
	return &memPaperScanStore{
		batches:    make(map[string]repository.PaperScanBatchRecord),
		batchTimes: make(map[string]time.Time),
		pages:      make(map[string][]repository.PaperScanPageRecord),
	}
}

func (m *memPaperScanStore) CreatePaperScanBatchWithPages(_ context.Context, batch repository.PaperScanBatchRecord, pages []repository.PaperScanPageRecord) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.createCalls++
	now := time.Now().UTC()
	batch.CreatedAt = now.Format(time.RFC3339)
	batch.UpdatedAt = now.Format(time.RFC3339)
	m.batches[batch.ID] = batch
	m.batchTimes[batch.ID] = now
	cp := make([]repository.PaperScanPageRecord, len(pages))
	copy(cp, pages)
	m.pages[batch.ID] = cp
	return nil
}

func (m *memPaperScanStore) GetPaperScanBatch(_ context.Context, batchID string) (*repository.PaperScanBatchRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	b, ok := m.batches[batchID]
	if !ok {
		return nil, apierror.NotFound("NOT_FOUND", "batch not found")
	}
	return &b, nil
}

func (m *memPaperScanStore) ListPaperScanBatchesByAssignment(_ context.Context, assignmentID string, _ int) ([]repository.PaperScanBatchRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	out := make([]repository.PaperScanBatchRecord, 0)
	for _, b := range m.batches {
		if b.AssignmentID == assignmentID {
			out = append(out, b)
		}
	}
	return out, nil
}

func (m *memPaperScanStore) ListPaperScanPages(_ context.Context, batchID string) ([]repository.PaperScanPageRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	cp := make([]repository.PaperScanPageRecord, len(m.pages[batchID]))
	copy(cp, m.pages[batchID])
	return cp, nil
}

func (m *memPaperScanStore) UpdatePaperScanPages(_ context.Context, batchID string, updates []repository.PaperScanPageUpdate) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	byID := make(map[string]repository.PaperScanPageUpdate, len(updates))
	for _, u := range updates {
		byID[u.PageID] = u
	}
	pages := m.pages[batchID]
	matched := 0
	for i := range pages {
		if u, ok := byID[pages[i].ID]; ok {
			pages[i].MatchedStudentID = u.MatchedStudentID
			pages[i].MatchStatus = u.MatchStatus
		}
		if pages[i].MatchedStudentID != nil && pages[i].MatchStatus != "skipped" {
			matched++
		}
	}
	m.pages[batchID] = pages
	if b, ok := m.batches[batchID]; ok {
		b.MatchedCount = matched
		m.batches[batchID] = b
	}
	return nil
}

func (m *memPaperScanStore) applyOCRLocked(batchID string, updates []repository.PaperScanOCRPageUpdate) int {
	byID := make(map[string]repository.PaperScanOCRPageUpdate, len(updates))
	for _, u := range updates {
		byID[u.PageID] = u
	}
	pages := m.pages[batchID]
	matched := 0
	for i := range pages {
		if u, ok := byID[pages[i].ID]; ok {
			if pages[i].MatchStatus != "manual_assigned" && pages[i].MatchStatus != "skipped" {
				pages[i].OCRRawText = u.OCRRawText
				pages[i].DetectedStudentNo = u.DetectedStudentNo
				pages[i].DetectedStudentName = u.DetectedStudentName
				pages[i].MatchedStudentID = u.MatchedStudentID
				pages[i].MatchStatus = u.MatchStatus
				pages[i].MatchConfidence = u.MatchConfidence
				pages[i].Candidates = u.Candidates
			}
		}
		if pages[i].MatchedStudentID != nil && pages[i].MatchStatus != "skipped" {
			matched++
		}
	}
	m.pages[batchID] = pages
	return matched
}

func (m *memPaperScanStore) ApplyPaperScanOCRPageUpdates(_ context.Context, batchID string, updates []repository.PaperScanOCRPageUpdate) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	matched := m.applyOCRLocked(batchID, updates)
	if b, ok := m.batches[batchID]; ok {
		b.MatchedCount = matched
		now := time.Now().UTC()
		b.UpdatedAt = now.Format(time.RFC3339)
		m.batches[batchID] = b
		m.batchTimes[batchID] = now
	}
	return nil
}

func (m *memPaperScanStore) FinalizePaperScanBatchOCR(_ context.Context, batchID string, updates []repository.PaperScanOCRPageUpdate, finalStatus string, finalOCRMode string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	matched := m.applyOCRLocked(batchID, updates)
	if b, ok := m.batches[batchID]; ok {
		b.MatchedCount = matched
		if b.Status == "processing" {
			b.Status = finalStatus
		}
		b.OCRMode = finalOCRMode
		now := time.Now().UTC()
		b.UpdatedAt = now.Format(time.RFC3339)
		m.batches[batchID] = b
		m.batchTimes[batchID] = now
	}
	return nil
}

func (m *memPaperScanStore) RecoverStaleProcessingBatches(_ context.Context, staleBefore time.Time) (int64, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var recovered int64
	for id, b := range m.batches {
		if b.Status == "processing" && m.batchTimes[id].Before(staleBefore) {
			b.Status = "draft"
			b.OCRMode = "fallback_manual"
			m.batches[id] = b
			recovered++
		}
	}
	return recovered, nil
}

func (m *memPaperScanStore) ConfirmPaperScanBatchSubmissions(_ context.Context, _ string, _ string, _ map[string][]repository.PaperScanPageRecord, _ ...string) ([]repository.ArchivedPaperSubmission, error) {
	return nil, nil
}

type stubPaperScanAsgReader struct {
	asg repository.AssignmentRecord
}

func (s *stubPaperScanAsgReader) GetAssignmentByID(_ context.Context, _ string) (*repository.AssignmentRecord, error) {
	cp := s.asg
	return &cp, nil
}

type stubPaperScanClassReader struct {
	roster []repository.ClassStudentSummary
}

func (s *stubPaperScanClassReader) CanTeacherReadClass(_ context.Context, _ *auth.AuthUser, _ string, _ bool) (bool, error) {
	return true, nil
}

func (s *stubPaperScanClassReader) ListClassStudents(_ context.Context, _ string) ([]repository.ClassStudentSummary, error) {
	return s.roster, nil
}

func newTestPaperScanService(store *memPaperScanStore, roster []repository.ClassStudentSummary) *PaperScanService {
	bgCtx, bgCancel := context.WithCancel(context.Background())
	return &PaperScanService{
		repo:                   store,
		asgRepo:                &stubPaperScanAsgReader{asg: repository.AssignmentRecord{ID: "asg_01", ClassID: "cls_01"}},
		classRepo:              &stubPaperScanClassReader{roster: roster},
		ocrConcurrency:         defaultPaperScanOCRConcurrency,
		ocrPageTimeout:         5 * time.Second,
		circuitBreakerFailures: defaultPaperScanCircuitBreakerFailures,
		staleProcessingTimeout: defaultPaperScanStaleTimeout,
		progressFlushSize:      5,
		bgCtx:                  bgCtx,
		bgCancel:               bgCancel,
	}
}

func waitForBatchDraft(t *testing.T, store *memPaperScanStore, batchID string, timeout time.Duration) repository.PaperScanBatchRecord {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		b, err := store.GetPaperScanBatch(context.Background(), batchID)
		if err == nil && b.Status != "processing" {
			return *b
		}
		time.Sleep(10 * time.Millisecond)
	}
	b, _ := store.GetPaperScanBatch(context.Background(), batchID)
	t.Fatalf("timed out waiting for batch %s to finish processing; last state=%+v", batchID, b)
	return repository.PaperScanBatchRecord{}
}

func TestPaperScanService_Async100PagesFastCreateAndBoundedConcurrency(t *testing.T) {
	roster := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "林一鸣", StudentNo: "20260801"},
		{StudentID: "stu_2", DisplayName: "周雨晴", StudentNo: "20260802"},
	}
	memStore := newMemPaperScanStore()
	svc := newTestPaperScanService(memStore, roster)
	defer func() { _ = svc.Shutdown(context.Background()) }()

	const maxConc = 4
	svc.SetOCRConfig(PaperScanOCRConfig{
		Concurrency:            maxConc,
		PageTimeout:            3 * time.Second,
		CircuitBreakerFailures: 3,
		ProgressFlushSize:      10,
	})
	svc.canRunVisionFn = func(context.Context) bool { return true }

	var inFlight atomic.Int64
	var peakInFlight atomic.Int64
	var ocrCalls atomic.Int64
	svc.extractOCRFn = func(_ context.Context, fileKey, _ string) (string, string, string, bool) {
		cur := inFlight.Add(1)
		for {
			prev := peakInFlight.Load()
			if cur <= prev || peakInFlight.CompareAndSwap(prev, cur) {
				break
			}
		}
		defer inFlight.Add(-1)
		ocrCalls.Add(1)
		time.Sleep(5 * time.Millisecond)
		if strings.HasSuffix(fileKey, "0.jpg") || strings.HasSuffix(fileKey, "2.jpg") || strings.HasSuffix(fileKey, "4.jpg") || strings.HasSuffix(fileKey, "6.jpg") || strings.HasSuffix(fileKey, "8.jpg") {
			return "学号：20260801 姓名：林一鸣", "20260801", "林一鸣", true
		}
		return "学号：20260802 姓名：周雨晴", "20260802", "周雨晴", true
	}

	files := make([]PaperScanFileInput, 100)
	for i := range 100 {
		files[i] = PaperScanFileInput{
			FileKey:     fmt.Sprintf("schools/sch_01/homework/usr_t1/page_%03d.jpg", i),
			Filename:    fmt.Sprintf("page_%03d.jpg", i),
			ContentType: "image/jpeg",
		}
	}

	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	start := time.Now()
	detail, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{Files: files}, nil)
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("CreatePaperScanBatchWithGovRelease(100) failed: %v", err)
	}
	if elapsed >= time.Second {
		t.Fatalf("expected 100-page CreatePaperScanBatchWithGovRelease to respond in <1s, took %v", elapsed)
	}
	if detail.Batch.Status != "processing" || detail.Batch.OCRMode != "vision" {
		t.Fatalf("expected initial status=processing ocrMode=vision, got status=%s ocrMode=%s", detail.Batch.Status, detail.Batch.OCRMode)
	}
	if len(detail.Pages) != 100 {
		t.Fatalf("expected 100 placeholder pages returned, got %d", len(detail.Pages))
	}

	// Confirming while still processing must be rejected.
	if _, err := svc.ConfirmPaperScanBatch(context.Background(), teacher, detail.Batch.ID); err == nil {
		t.Fatalf("expected ConfirmPaperScanBatch to reject while status=processing")
	}

	finalBatch := waitForBatchDraft(t, memStore, detail.Batch.ID, 5*time.Second)
	if finalBatch.Status != "draft" || finalBatch.OCRMode != "vision" {
		t.Fatalf("expected final status=draft ocrMode=vision, got %+v", finalBatch)
	}
	if finalBatch.MatchedCount != 100 {
		t.Fatalf("expected matchedCount=100 after async OCR, got %d", finalBatch.MatchedCount)
	}
	if ocrCalls.Load() != 100 {
		t.Fatalf("expected 100 OCR calls, got %d", ocrCalls.Load())
	}
	if peak := peakInFlight.Load(); peak > maxConc || peak < 2 {
		t.Fatalf("expected bounded concurrency in [2, %d], got peak=%d", maxConc, peak)
	}
}

func TestPaperScanService_CircuitBreakerTripsAfterThreeConsecutiveFailures(t *testing.T) {
	roster := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "林一鸣", StudentNo: "20260801"},
	}
	memStore := newMemPaperScanStore()
	svc := newTestPaperScanService(memStore, roster)
	defer func() { _ = svc.Shutdown(context.Background()) }()

	// Use concurrency=1 for deterministic sequential ordering: 2 successes, then 3 failures -> stop.
	svc.SetOCRConfig(PaperScanOCRConfig{
		Concurrency:            1,
		PageTimeout:            500 * time.Millisecond,
		CircuitBreakerFailures: 3,
		ProgressFlushSize:      10,
	})
	svc.canRunVisionFn = func(context.Context) bool { return true }

	var ocrCalls atomic.Int64
	svc.extractOCRFn = func(_ context.Context, fileKey, _ string) (string, string, string, bool) {
		n := ocrCalls.Add(1)
		if n <= 2 {
			return "学号：20260801 姓名：林一鸣", "20260801", "林一鸣", true
		}
		return "", "", "", false
	}

	files := make([]PaperScanFileInput, 20)
	for i := range 20 {
		files[i] = PaperScanFileInput{
			FileKey:     fmt.Sprintf("schools/sch_01/homework/usr_t1/cb_%02d.jpg", i),
			Filename:    fmt.Sprintf("cb_%02d.jpg", i),
			ContentType: "image/jpeg",
		}
	}

	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	detail, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{Files: files}, nil)
	if err != nil {
		t.Fatalf("CreatePaperScanBatchWithGovRelease failed: %v", err)
	}

	finalBatch := waitForBatchDraft(t, memStore, detail.Batch.ID, 3*time.Second)
	if finalBatch.Status != "draft" || finalBatch.OCRMode != "fallback_manual" {
		t.Fatalf("expected tripped batch to converge to draft/fallback_manual, got %+v", finalBatch)
	}
	if calls := ocrCalls.Load(); calls != 5 {
		t.Fatalf("expected exactly 5 OCR calls (2 ok + 3 consecutive failures), got %d", calls)
	}
	if finalBatch.MatchedCount != 2 {
		t.Fatalf("expected 2 previously matched pages to be preserved, got matchedCount=%d", finalBatch.MatchedCount)
	}
}

func TestPaperScanService_SinglePassSanitizeImageBytesWithoutDataURLDecode(t *testing.T) {
	srcBytes, err := os.ReadFile("paper_scan_service.go")
	if err != nil {
		t.Fatalf("read paper_scan_service.go: %v", err)
	}
	src := string(srcBytes)
	if strings.Contains(src, "SanitizeImageDataURL") {
		t.Fatalf("paper_scan_service.go must not call ai.SanitizeImageDataURL (double base64 round-trip)")
	}
	if !strings.Contains(src, "ai.SanitizeImageBytes") {
		t.Fatalf("paper_scan_service.go must call ai.SanitizeImageBytes directly on raw bytes")
	}

	pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	dataURL, ok := encodeSanitizedImageDataURL(pngBytes, "image/png")
	if !ok || !strings.HasPrefix(dataURL, "data:image/png;base64,") {
		t.Fatalf("expected valid sanitized PNG data URL, got ok=%v prefix=%q", ok, dataURL)
	}
	if _, ok := encodeSanitizedImageDataURL([]byte("not an image"), "image/png"); ok {
		t.Fatalf("expected corrupted image bytes to be rejected")
	}
}

func TestPaperScanService_RecoverStaleProcessingBatchesAndGracefulShutdown(t *testing.T) {
	memStore := newMemPaperScanStore()
	svc := newTestPaperScanService(memStore, nil)

	// Seed one stale processing batch and one fresh processing batch.
	staleTime := time.Now().UTC().Add(-20 * time.Minute)
	freshTime := time.Now().UTC()
	memStore.mu.Lock()
	memStore.batches["psb_stale"] = repository.PaperScanBatchRecord{ID: "psb_stale", Status: "processing", OCRMode: "vision"}
	memStore.batchTimes["psb_stale"] = staleTime
	memStore.batches["psb_fresh"] = repository.PaperScanBatchRecord{ID: "psb_fresh", Status: "processing", OCRMode: "vision"}
	memStore.batchTimes["psb_fresh"] = freshTime
	memStore.mu.Unlock()

	recovered, err := svc.RecoverStaleProcessingBatches(context.Background(), 10*time.Minute)
	if err != nil {
		t.Fatalf("RecoverStaleProcessingBatches failed: %v", err)
	}
	if recovered != 1 {
		t.Fatalf("expected 1 stale batch recovered, got %d", recovered)
	}
	staleBatch, _ := memStore.GetPaperScanBatch(context.Background(), "psb_stale")
	if staleBatch.Status != "draft" || staleBatch.OCRMode != "fallback_manual" {
		t.Fatalf("expected stale batch -> draft/fallback_manual, got %+v", staleBatch)
	}
	freshBatch, _ := memStore.GetPaperScanBatch(context.Background(), "psb_fresh")
	if freshBatch.Status != "processing" {
		t.Fatalf("expected fresh batch to remain processing, got %+v", freshBatch)
	}

	// Verify graceful Shutdown cancels an in-flight slow OCR batch and converges it to draft/fallback_manual.
	svc.canRunVisionFn = func(context.Context) bool { return true }
	started := make(chan struct{}, 1)
	svc.extractOCRFn = func(ctx context.Context, _, _ string) (string, string, string, bool) {
		select {
		case started <- struct{}{}:
		default:
		}
		<-ctx.Done()
		return "", "", "", false
	}

	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	detail, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{
		Files: []PaperScanFileInput{{FileKey: "schools/sch_01/homework/usr_t1/slow.jpg", Filename: "slow.jpg", ContentType: "image/jpeg"}},
	}, nil)
	if err != nil {
		t.Fatalf("CreatePaperScanBatchWithGovRelease failed: %v", err)
	}
	select {
	case <-started:
	case <-time.After(2 * time.Second):
		t.Fatalf("timed out waiting for background OCR worker to start")
	}

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("Shutdown failed: %v", err)
	}
	shutBatch, _ := memStore.GetPaperScanBatch(context.Background(), detail.Batch.ID)
	if shutBatch.Status != "draft" || shutBatch.OCRMode != "fallback_manual" {
		t.Fatalf("expected shutdown batch -> draft/fallback_manual, got %+v", shutBatch)
	}
}

func TestPaperScanService_AsyncGovernanceSlotLifecycleAndPanicSafety(t *testing.T) {
	roster := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "林一鸣", StudentNo: "20260801"},
	}
	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}

	t.Run("early validation error releases slot immediately", func(t *testing.T) {
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		defer func() { _ = svc.Shutdown(context.Background()) }()

		var released atomic.Int64
		_, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{}, func() {
			released.Add(1)
		})
		if err == nil {
			t.Fatalf("expected validation error for empty files")
		}
		if released.Load() != 1 {
			t.Fatalf("expected governance slot released once on early error, got %d", released.Load())
		}
	})

	t.Run("cross-tenant prefix error releases slot immediately", func(t *testing.T) {
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		defer func() { _ = svc.Shutdown(context.Background()) }()

		var released atomic.Int64
		_, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{
			Files: []PaperScanFileInput{{FileKey: "schools/other_school/p1.jpg", Filename: "p1.jpg", ContentType: "image/jpeg"}},
		}, func() {
			released.Add(1)
		})
		if err == nil {
			t.Fatalf("expected forbidden error for cross-tenant fileKey")
		}
		if released.Load() != 1 {
			t.Fatalf("expected governance slot released once on prefix error, got %d", released.Load())
		}
	})

	t.Run("non-async fallback path releases slot immediately", func(t *testing.T) {
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		defer func() { _ = svc.Shutdown(context.Background()) }()
		svc.canRunVisionFn = func(context.Context) bool { return false }

		var released atomic.Int64
		detail, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{
			Files: []PaperScanFileInput{{FileKey: "schools/sch_01/homework/usr_t1/p1.jpg", Filename: "p1.jpg", ContentType: "image/jpeg"}},
		}, func() {
			released.Add(1)
		})
		if err != nil {
			t.Fatalf("CreatePaperScanBatchWithGovRelease failed: %v", err)
		}
		if detail.Batch.Status != "draft" || detail.Batch.OCRMode != "fallback_manual" {
			t.Fatalf("expected draft/fallback_manual, got %+v", detail.Batch)
		}
		if released.Load() != 1 {
			t.Fatalf("expected governance slot released once on non-async path, got %d", released.Load())
		}
	})

	t.Run("async batch holds slot until completion and rejects UpdatePaperScanBatchPages while processing", func(t *testing.T) {
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		defer func() { _ = svc.Shutdown(context.Background()) }()
		svc.canRunVisionFn = func(context.Context) bool { return true }

		started := make(chan struct{}, 1)
		proceed := make(chan struct{})
		svc.extractOCRFn = func(_ context.Context, _, _ string) (string, string, string, bool) {
			select {
			case started <- struct{}{}:
			default:
			}
			<-proceed
			return "学号：20260801 姓名：林一鸣", "20260801", "林一鸣", true
		}

		var released atomic.Int64
		detail, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{
			Files: []PaperScanFileInput{{FileKey: "schools/sch_01/homework/usr_t1/p1.jpg", Filename: "p1.jpg", ContentType: "image/jpeg"}},
		}, func() {
			released.Add(1)
		})
		if err != nil {
			t.Fatalf("CreatePaperScanBatchWithGovRelease failed: %v", err)
		}

		select {
		case <-started:
		case <-time.After(2 * time.Second):
			t.Fatalf("timed out waiting for async worker to start")
		}

		if released.Load() != 0 {
			t.Fatalf("expected slot to remain held while async OCR is running, got released=%d", released.Load())
		}
		if _, err := svc.UpdatePaperScanBatchPages(context.Background(), teacher, detail.Batch.ID, UpdatePaperScanPagesInput{
			Pages: []UpdatePaperScanPageInput{{PageID: detail.Pages[0].ID, Skipped: true}},
		}); err == nil {
			t.Fatalf("expected UpdatePaperScanBatchPages to reject while batch is processing")
		}

		close(proceed)
		finalBatch := waitForBatchDraft(t, memStore, detail.Batch.ID, 3*time.Second)
		if finalBatch.Status != "draft" || finalBatch.MatchedCount != 1 {
			t.Fatalf("unexpected final batch: %+v", finalBatch)
		}

		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) && released.Load() == 0 {
			time.Sleep(10 * time.Millisecond)
		}
		if released.Load() != 1 {
			t.Fatalf("expected governance slot released exactly once after async completion, got %d", released.Load())
		}
	})

	t.Run("panic inside async OCR worker is recovered and still releases slot", func(t *testing.T) {
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		defer func() { _ = svc.Shutdown(context.Background()) }()
		svc.SetOCRConfig(PaperScanOCRConfig{
			Concurrency:            1,
			PageTimeout:            2 * time.Second,
			CircuitBreakerFailures: 1,
		})
		svc.canRunVisionFn = func(context.Context) bool { return true }
		svc.extractOCRFn = func(_ context.Context, _, _ string) (string, string, string, bool) {
			panic("simulated vision decoder panic")
		}

		var released atomic.Int64
		detail, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{
			Files: []PaperScanFileInput{{FileKey: "schools/sch_01/homework/usr_t1/panic.jpg", Filename: "panic.jpg", ContentType: "image/jpeg"}},
		}, func() {
			released.Add(1)
		})
		if err != nil {
			t.Fatalf("CreatePaperScanBatchWithGovRelease failed: %v", err)
		}

		finalBatch := waitForBatchDraft(t, memStore, detail.Batch.ID, 3*time.Second)
		if finalBatch.Status != "draft" || finalBatch.OCRMode != "fallback_manual" {
			t.Fatalf("expected panicked batch to converge to draft/fallback_manual, got %+v", finalBatch)
		}
		deadline := time.Now().Add(2 * time.Second)
		for time.Now().Before(deadline) && released.Load() == 0 {
			time.Sleep(10 * time.Millisecond)
		}
		if released.Load() != 1 {
			t.Fatalf("expected governance slot released exactly once after worker panic, got %d", released.Load())
		}
	})

	t.Run("service already closing finalizes batch and releases slot immediately", func(t *testing.T) {
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		svc.canRunVisionFn = func(context.Context) bool { return true }
		if err := svc.Shutdown(context.Background()); err != nil {
			t.Fatalf("Shutdown failed: %v", err)
		}

		var released atomic.Int64
		detail, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{
			Files: []PaperScanFileInput{{FileKey: "schools/sch_01/homework/usr_t1/closing.jpg", Filename: "closing.jpg", ContentType: "image/jpeg"}},
		}, func() {
			released.Add(1)
		})
		if err != nil {
			t.Fatalf("CreatePaperScanBatchWithGovRelease while closing failed: %v", err)
		}
		finalBatch, _ := memStore.GetPaperScanBatch(context.Background(), detail.Batch.ID)
		if finalBatch.Status != "draft" || finalBatch.OCRMode != "fallback_manual" {
			t.Fatalf("expected closing batch finalized to draft/fallback_manual, got %+v", finalBatch)
		}
		if released.Load() != 1 {
			t.Fatalf("expected governance slot released once when closing, got %d", released.Load())
		}
	})
}

func TestPaperScanService_CallMetaPropagationMeteringAndMaxTokens(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())

	var (
		reqMu        sync.Mutex
		capturedMaxT int
	)
	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var payload struct {
			MaxTokens int `json:"max_tokens"`
		}
		_ = json.NewDecoder(r.Body).Decode(&payload)
		reqMu.Lock()
		capturedMaxT = payload.MaxTokens
		reqMu.Unlock()

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"studentNo\":\"20260801\",\"studentName\":\"林一鸣\",\"headerText\":\"学号：20260801 姓名：林一鸣\"}"}}],"usage":{"prompt_tokens":120,"completion_tokens":28,"total_tokens":148}}`))
	}))
	defer aiSrv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: string(ai.ProviderOpenAI),
		OpenAIAPIKey:    "sk-test-platform-vision",
		OpenAIBaseURL:   aiSrv.URL,
	}, aiSrv.Client())

	var (
		evMu   sync.Mutex
		events []ai.UsageEvent
	)
	reg.SetUsageHook(func(_ context.Context, ev ai.UsageEvent) {
		evMu.Lock()
		events = append(events, ev)
		evMu.Unlock()
	})

	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	key := "schools/sch_01/homework/usr_teacher_42/scan_meta.png"
	if _, err := localStore.Put(context.Background(), key, pngBytes, "image/png", "scan_meta.png"); err != nil {
		t.Fatalf("Put: %v", err)
	}

	roster := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "林一鸣", StudentNo: "20260801"},
	}
	memStore := newMemPaperScanStore()
	svc := newTestPaperScanService(memStore, roster)
	svc.aiRegistry = reg
	svc.store = localStore
	defer func() { _ = svc.Shutdown(context.Background()) }()

	teacher := &auth.AuthUser{ID: "usr_teacher_42", SchoolID: "sch_01", Role: "teacher"}
	// Cancel the HTTP request context immediately after Create returns to verify detached context propagation.
	reqCtx, cancelReq := context.WithCancel(context.Background())
	detail, err := svc.CreatePaperScanBatchWithGovRelease(reqCtx, teacher, "asg_01", CreatePaperScanBatchInput{
		Files: []PaperScanFileInput{{FileKey: key, Filename: "scan_meta.png", ContentType: "image/png"}},
	}, nil)
	cancelReq()
	if err != nil {
		t.Fatalf("CreatePaperScanBatchWithGovRelease failed: %v", err)
	}

	finalBatch := waitForBatchDraft(t, memStore, detail.Batch.ID, 3*time.Second)
	if finalBatch.Status != "draft" || finalBatch.OCRMode != "vision" || finalBatch.MatchedCount != 1 {
		t.Fatalf("expected vision OCR match, got %+v", finalBatch)
	}

	reqMu.Lock()
	gotMaxTokens := capturedMaxT
	reqMu.Unlock()
	if gotMaxTokens != paperScanVisionMaxTokens {
		t.Fatalf("expected outbound max_tokens=%d, got %d", paperScanVisionMaxTokens, gotMaxTokens)
	}

	evMu.Lock()
	defer evMu.Unlock()
	if len(events) != 1 {
		t.Fatalf("expected 1 usage event, got %d", len(events))
	}
	ev := events[0]
	if ev.SchoolID != "sch_01" || ev.UserID != "usr_teacher_42" || ev.Role != "teacher" || ev.Endpoint != "teacher.paper_scan.batch" {
		t.Fatalf("unexpected usage event CallMeta attribution: %+v", ev)
	}
}

func TestPaperScanService_SchoolBYOKVisionRoutingWhenPlatformMock(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())

	var byokCalls atomic.Int64
	byokSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-school-byok-vision" {
			http.Error(w, "unauthorized", http.StatusUnauthorized)
			return
		}
		byokCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"studentNo\":\"20260802\",\"studentName\":\"周雨晴\",\"headerText\":\"学号：20260802 姓名：周雨晴\"}"}}],"usage":{"prompt_tokens":90,"completion_tokens":20,"total_tokens":110}}`))
	}))
	defer byokSrv.Close()

	// Platform default is Mock (no platform API keys).
	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: string(ai.ProviderMock),
	}, byokSrv.Client())

	reg.SetSchoolConfigResolver(func(_ context.Context, schoolID string) (*ai.SchoolAIConfig, error) {
		if schoolID == "sch_byok" {
			return &ai.SchoolAIConfig{
				SchoolID: "sch_byok",
				Provider: ai.ProviderOpenAI,
				BaseURL:  byokSrv.URL,
				Model:    "gpt-4o-mini",
				APIKey:   "sk-school-byok-vision",
			}, nil
		}
		return nil, nil
	})

	var (
		evMu   sync.Mutex
		events []ai.UsageEvent
	)
	reg.SetUsageHook(func(_ context.Context, ev ai.UsageEvent) {
		evMu.Lock()
		events = append(events, ev)
		evMu.Unlock()
	})

	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	key := "schools/sch_byok/homework/usr_byok_t/byok_scan.png"
	if _, err := localStore.Put(context.Background(), key, pngBytes, "image/png", "byok_scan.png"); err != nil {
		t.Fatalf("Put: %v", err)
	}

	roster := []repository.ClassStudentSummary{
		{StudentID: "stu_2", DisplayName: "周雨晴", StudentNo: "20260802"},
	}
	memStore := newMemPaperScanStore()
	svc := newTestPaperScanService(memStore, roster)
	svc.aiRegistry = reg
	svc.store = localStore
	defer func() { _ = svc.Shutdown(context.Background()) }()

	teacher := &auth.AuthUser{ID: "usr_byok_t", SchoolID: "sch_byok", Role: "teacher"}
	detail, err := svc.CreatePaperScanBatchWithGovRelease(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{
		Files: []PaperScanFileInput{{FileKey: key, Filename: "byok_scan.png", ContentType: "image/png"}},
	}, nil)
	if err != nil {
		t.Fatalf("CreatePaperScanBatchWithGovRelease failed: %v", err)
	}
	if detail.Batch.Status != "processing" || detail.Batch.OCRMode != "vision" {
		t.Fatalf("expected school BYOK batch to enter processing/vision, got %+v", detail.Batch)
	}

	finalBatch := waitForBatchDraft(t, memStore, detail.Batch.ID, 3*time.Second)
	if finalBatch.Status != "draft" || finalBatch.OCRMode != "vision" || finalBatch.MatchedCount != 1 {
		t.Fatalf("expected BYOK vision OCR match, got %+v", finalBatch)
	}
	if byokCalls.Load() != 1 {
		t.Fatalf("expected 1 school BYOK vision call, got %d", byokCalls.Load())
	}

	evMu.Lock()
	defer evMu.Unlock()
	if len(events) != 1 || events[0].SchoolID != "sch_byok" || events[0].Role != "teacher" || events[0].Endpoint != "teacher.paper_scan.batch" || events[0].KeySource != ai.KeySourceBYOK {
		t.Fatalf("expected BYOK usage event for sch_byok, got %+v", events)
	}
}

func TestPaperScanService_DemoForceMockIsolation(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())

	var externalCalls atomic.Int64
	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		externalCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"studentNo\":\"20260801\",\"studentName\":\"林一鸣\",\"headerText\":\"\"}"}}]}`))
	}))
	defer aiSrv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: string(ai.ProviderOpenAI),
		OpenAIAPIKey:    "sk-real-platform-key",
		OpenAIBaseURL:   aiSrv.URL,
	}, aiSrv.Client())

	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	key := "schools/sch_demo/homework/usr_demo_t/demo_scan.png"
	if _, err := localStore.Put(context.Background(), key, pngBytes, "image/png", "demo_scan.png"); err != nil {
		t.Fatalf("Put: %v", err)
	}

	memStore := newMemPaperScanStore()
	svc := newTestPaperScanService(memStore, nil)
	svc.aiRegistry = reg
	svc.store = localStore
	defer func() { _ = svc.Shutdown(context.Background()) }()

	demoTeacher := &auth.AuthUser{ID: "usr_demo_t", SchoolID: "sch_demo", Role: "teacher", IsDemo: true}
	reqCtx := ai.WithForceMock(ai.WithCallMeta(context.Background(), ai.CallMeta{
		SchoolID: "sch_demo",
		UserID:   "usr_demo_t",
		Role:     "teacher",
		Endpoint: "teacher.paper_scan.batch",
		IsDemo:   true,
	}))

	var released atomic.Int64
	detail, err := svc.CreatePaperScanBatchWithGovRelease(reqCtx, demoTeacher, "asg_01", CreatePaperScanBatchInput{
		Files: []PaperScanFileInput{{FileKey: key, Filename: "demo_scan.png", ContentType: "image/png"}},
	}, func() {
		released.Add(1)
	})
	if err != nil {
		t.Fatalf("CreatePaperScanBatchWithGovRelease failed: %v", err)
	}
	if detail.Batch.Status != "draft" || detail.Batch.OCRMode != "fallback_manual" {
		t.Fatalf("expected demo ForceMock batch to degrade immediately to draft/fallback_manual, got %+v", detail.Batch)
	}
	if released.Load() != 1 {
		t.Fatalf("expected governance slot released immediately for demo ForceMock batch, got %d", released.Load())
	}

	// Defense-in-depth: direct extractHeaderWithVisionOCR with ForceMock context must also hit Mock with 0 external calls.
	if _, _, _, ok := svc.extractHeaderWithVisionOCR(reqCtx, key, "image/png"); ok {
		t.Fatalf("expected extractHeaderWithVisionOCR to return ok=false under ForceMock")
	}
	if externalCalls.Load() != 0 {
		t.Fatalf("expected 0 external vision calls under ForceMock, got %d", externalCalls.Load())
	}
}

func fillHighEntropyRGBA(width, height int, seed uint32) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, width, height))
	pix := img.Pix
	state := seed
	for i := 0; i < len(pix); i += 4 {
		state ^= state << 13
		state ^= state >> 17
		state ^= state << 5
		pix[i] = uint8(state)
		pix[i+1] = uint8(state >> 8)
		pix[i+2] = uint8(state >> 16)
		pix[i+3] = 255
	}
	return img
}

func generateLargeHighEntropyPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := fillHighEntropyRGBA(width, height, 0x12345678)
	var buf bytes.Buffer
	enc := png.Encoder{CompressionLevel: png.NoCompression}
	if err := enc.Encode(&buf, img); err != nil {
		t.Fatalf("encode large PNG: %v", err)
	}
	return buf.Bytes()
}

func generateLargeHighEntropyJPEG(t *testing.T, width, height int) []byte {
	t.Helper()
	img := fillHighEntropyRGBA(width, height, 0x9e3779b9)
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 100}); err != nil {
		t.Fatalf("encode large JPEG: %v", err)
	}
	return buf.Bytes()
}

func TestPaperScanService_LargeImageCompressionAndDecompressionBombGuard(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())

	largePNG := generateLargeHighEntropyPNG(t, 1800, 1100)
	if len(largePNG) <= 5<<20 || int64(len(largePNG)) >= maxPaperScanHeaderImageBytes {
		t.Fatalf("expected test PNG between 5 MiB and 10 MiB, got %d bytes", len(largePNG))
	}

	dataURL, ok := encodeSanitizedImageDataURL(largePNG, "image/png")
	if !ok {
		t.Fatalf("expected >5 MiB PNG (%d bytes) to be auto-compressed and accepted", len(largePNG))
	}
	if !strings.HasPrefix(dataURL, "data:image/jpeg;base64,") {
		t.Fatalf("expected compressed output to be JPEG data URL, got prefix %q", dataURL[:min(32, len(dataURL))])
	}
	if len(dataURL) > ai.MaxChatImageDataURLBytes {
		t.Fatalf("expected compressed data URL <= %d bytes, got %d", ai.MaxChatImageDataURLBytes, len(dataURL))
	}
	if _, err := ai.SanitizeImageDataURL(dataURL); err != nil {
		t.Fatalf("compressed PNG data URL failed ai.SanitizeImageDataURL: %v", err)
	}

	largeJPEG := generateLargeHighEntropyJPEG(t, 2600, 1800)
	if len(largeJPEG) <= 5<<20 || int64(len(largeJPEG)) >= maxPaperScanHeaderImageBytes {
		t.Fatalf("expected test JPEG between 5 MiB and 10 MiB, got %d bytes", len(largeJPEG))
	}
	jpegDataURL, ok := encodeSanitizedImageDataURL(largeJPEG, "image/jpeg")
	if !ok {
		t.Fatalf("expected >5 MiB JPEG (%d bytes) to be auto-compressed and accepted", len(largeJPEG))
	}
	if len(jpegDataURL) > ai.MaxChatImageDataURLBytes {
		t.Fatalf("expected compressed JPEG data URL <= %d bytes, got %d", ai.MaxChatImageDataURLBytes, len(jpegDataURL))
	}
	if _, err := ai.SanitizeImageDataURL(jpegDataURL); err != nil {
		t.Fatalf("compressed JPEG data URL failed ai.SanitizeImageDataURL: %v", err)
	}

	// End-to-end extractHeaderWithVisionOCR with the >5 MiB PNG succeeds.
	var aiCalls atomic.Int64
	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		aiCalls.Add(1)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"studentNo\":\"20260801\",\"studentName\":\"林一鸣\",\"headerText\":\"学号：20260801 姓名：林一鸣\"}"}}]}`))
	}))
	defer aiSrv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: string(ai.ProviderOpenAI),
		OpenAIAPIKey:    "sk-test-large-img",
		OpenAIBaseURL:   aiSrv.URL,
	}, aiSrv.Client())
	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	key := "schools/sch_01/homework/usr_t1/large_scan.png"
	if _, err := localStore.Put(context.Background(), key, largePNG, "image/png", "large_scan.png"); err != nil {
		t.Fatalf("Put: %v", err)
	}
	svc := &PaperScanService{aiRegistry: reg, store: localStore}
	raw, stuNo, stuName, ok := svc.extractHeaderWithVisionOCR(context.Background(), key, "image/png")
	if !ok || stuNo != "20260801" || stuName != "林一鸣" || raw == "" {
		t.Fatalf("expected >5 MiB PNG OCR to succeed after compression, got ok=%v no=%q name=%q raw=%q", ok, stuNo, stuName, raw)
	}
	if aiCalls.Load() != 1 {
		t.Fatalf("expected 1 vision call for compressed large PNG, got %d", aiCalls.Load())
	}

	// Decompression bomb dimension guard checks.
	if validatePaperScanImageDimensions(20000, 1000) {
		t.Fatalf("expected width > maxPaperScanImageDimension to be rejected")
	}
	if validatePaperScanImageDimensions(10000, 5000) {
		t.Fatalf("expected total pixels 50M > 40M to be rejected")
	}
	if !validatePaperScanImageDimensions(4000, 3000) {
		t.Fatalf("expected normal 4000x3000 scan dimensions to be accepted")
	}
}

type stubPaperScanQuotaGovernor struct {
	reserveFn func(ctx context.Context, schoolID, role string, isDemo bool, estimatedTokens int64) (func(), error)
	checkFn   func(ctx context.Context, schoolID, userID, role string, isDemo bool) error
}

func (s *stubPaperScanQuotaGovernor) ReserveBatchDailyTokens(
	ctx context.Context,
	schoolID, role string,
	isDemo bool,
	estimatedTokens int64,
) (func(), error) {
	if s.reserveFn != nil {
		return s.reserveFn(ctx, schoolID, role, isDemo, estimatedTokens)
	}
	return func() {}, nil
}

func (s *stubPaperScanQuotaGovernor) CheckPageQuotaAndTPM(
	ctx context.Context,
	schoolID, userID, role string,
	isDemo bool,
) error {
	if s.checkFn != nil {
		return s.checkFn(ctx, schoolID, userID, role, isDemo)
	}
	return nil
}

func TestPaperScanService_CreateBatch_RejectsWhenBatchQuotaInsufficient(t *testing.T) {
	roster := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "林一鸣", StudentNo: "20260801"},
	}
	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}

	t.Run("rejects 100-page batch with 429 and zero vision calls when remaining quota is insufficient", func(t *testing.T) {
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		defer func() { _ = svc.Shutdown(context.Background()) }()

		svc.canRunVisionFn = func(context.Context) bool { return true }
		var ocrCalls atomic.Int64
		svc.extractOCRFn = func(context.Context, string, string) (string, string, string, bool) {
			ocrCalls.Add(1)
			return "学号：20260801", "20260801", "林一鸣", true
		}

		var gotEstimated int64
		svc.SetQuotaGovernor(&stubPaperScanQuotaGovernor{
			reserveFn: func(_ context.Context, schoolID, role string, isDemo bool, estimatedTokens int64) (func(), error) {
				gotEstimated = estimatedTokens
				if schoolID != "sch_01" || role != "teacher" || isDemo {
					t.Errorf("unexpected reserve args: school=%q role=%q isDemo=%v", schoolID, role, isDemo)
				}
				return nil, apierror.TooManyRequests("AI_DAILY_QUOTA_EXCEEDED", "当前学校今日平台 AI 配额不足以完成本批扫卷")
			},
		})

		files := make([]PaperScanFileInput, 0, 100)
		for i := range 100 {
			files = append(files, PaperScanFileInput{
				FileKey:     fmt.Sprintf("schools/sch_01/homework/usr_t1/page_%03d.jpg", i+1),
				Filename:    fmt.Sprintf("page_%03d.jpg", i+1),
				ContentType: "image/jpeg",
			})
		}

		var govSlotReleased atomic.Int64
		_, err := svc.CreatePaperScanBatchWithGovRelease(
			context.Background(),
			teacher,
			"asg_01",
			CreatePaperScanBatchInput{Files: files},
			func() { govSlotReleased.Add(1) },
		)
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Status != http.StatusTooManyRequests || appErr.Code != "AI_DAILY_QUOTA_EXCEEDED" {
			t.Fatalf("expected 429 AI_DAILY_QUOTA_EXCEEDED, got %v", err)
		}
		if gotEstimated != 100*defaultPaperScanEstimatedTokensPerPage {
			t.Fatalf("expected estimatedTokens=%d, got %d", 100*defaultPaperScanEstimatedTokensPerPage, gotEstimated)
		}
		if memStore.createCalls != 0 {
			t.Fatalf("expected 0 batch DB writes on quota rejection, got %d", memStore.createCalls)
		}
		if ocrCalls.Load() != 0 {
			t.Fatalf("expected 0 vision OCR calls on quota rejection, got %d", ocrCalls.Load())
		}
		if govSlotReleased.Load() != 1 {
			t.Fatalf("expected governance slot to be released once on rejection, got %d", govSlotReleased.Load())
		}
	})

	t.Run("skips quota reservation when len(ocrTargets) == 0", func(t *testing.T) {
		memStore := newMemPaperScanStore()
		svc := newTestPaperScanService(memStore, roster)
		defer func() { _ = svc.Shutdown(context.Background()) }()

		svc.canRunVisionFn = func(context.Context) bool { return true }
		var reserveCalls atomic.Int64
		svc.SetQuotaGovernor(&stubPaperScanQuotaGovernor{
			reserveFn: func(context.Context, string, string, bool, int64) (func(), error) {
				reserveCalls.Add(1)
				return nil, apierror.TooManyRequests("AI_DAILY_QUOTA_EXCEEDED", "should not be called")
			},
		})

		detail, err := svc.CreatePaperScanBatchWithGovRelease(
			context.Background(),
			teacher,
			"asg_01",
			CreatePaperScanBatchInput{
				Files: []PaperScanFileInput{
					{
						FileKey:     "schools/sch_01/homework/usr_t1/prematched.jpg",
						Filename:    "prematched.jpg",
						ContentType: "image/jpeg",
						OCRTextHint: "学号：20260801 姓名：林一鸣",
					},
				},
			},
			nil,
		)
		if err != nil {
			t.Fatalf("expected batch with zero OCR targets to succeed without reservation, got err=%v", err)
		}
		if reserveCalls.Load() != 0 {
			t.Fatalf("expected 0 ReserveBatchDailyTokens calls when ocrTargets is empty, got %d", reserveCalls.Load())
		}
		if detail.Batch.Status != "draft" {
			t.Fatalf("expected draft status for pre-matched batch, got %q", detail.Batch.Status)
		}
	})
}

func TestPaperScanService_RunAsyncBatchOCR_StopsGracefullyOnMidBatchQuotaExhaustion(t *testing.T) {
	roster := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "林一鸣", StudentNo: "20260801"},
		{StudentID: "stu_2", DisplayName: "周雨晴", StudentNo: "20260802"},
	}
	memStore := newMemPaperScanStore()
	svc := newTestPaperScanService(memStore, roster)
	defer func() { _ = svc.Shutdown(context.Background()) }()

	// Use concurrency=1 for deterministic page ordering during mid-batch exhaustion test.
	svc.SetOCRConfig(PaperScanOCRConfig{
		Concurrency:            1,
		PageTimeout:            3 * time.Second,
		CircuitBreakerFailures: 2,
		ProgressFlushSize:      5,
	})
	svc.canRunVisionFn = func(context.Context) bool { return true }

	var (
		quotaReleased atomic.Int64
		govReleased   atomic.Int64
		checkCalls    atomic.Int64
		ocrCalls      atomic.Int64
	)

	svc.SetQuotaGovernor(&stubPaperScanQuotaGovernor{
		reserveFn: func(_ context.Context, _ string, _ string, _ bool, estimatedTokens int64) (func(), error) {
			if estimatedTokens != 6*defaultPaperScanEstimatedTokensPerPage {
				t.Errorf("expected estimatedTokens=%d, got %d", 6*defaultPaperScanEstimatedTokensPerPage, estimatedTokens)
			}
			return func() { quotaReleased.Add(1) }, nil
		},
		checkFn: func(_ context.Context, schoolID, userID, role string, _ bool) error {
			if schoolID != "sch_01" || userID != "usr_t1" || role != "teacher" {
				t.Errorf("unexpected check args: school=%q user=%q role=%q", schoolID, userID, role)
			}
			n := checkCalls.Add(1)
			if n >= 3 {
				return apierror.TooManyRequests("AI_SCHOOL_TPM_LIMITED", "学校分钟级 TPM 已耗尽")
			}
			return nil
		},
	})

	svc.extractOCRFn = func(_ context.Context, fileKey, _ string) (string, string, string, bool) {
		n := ocrCalls.Add(1)
		if n == 1 {
			return "学号：20260801 姓名：林一鸣", "20260801", "林一鸣", true
		}
		return "学号：20260802 姓名：周雨晴", "20260802", "周雨晴", true
	}

	files := make([]PaperScanFileInput, 0, 6)
	for i := range 6 {
		files = append(files, PaperScanFileInput{
			FileKey:     fmt.Sprintf("schools/sch_01/homework/usr_t1/mid_%02d.jpg", i+1),
			Filename:    fmt.Sprintf("mid_%02d.jpg", i+1),
			ContentType: "image/jpeg",
		})
	}

	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	detail, err := svc.CreatePaperScanBatchWithGovRelease(
		context.Background(),
		teacher,
		"asg_01",
		CreatePaperScanBatchInput{Files: files},
		func() { govReleased.Add(1) },
	)
	if err != nil {
		t.Fatalf("CreatePaperScanBatchWithGovRelease failed: %v", err)
	}

	finalBatch := waitForBatchDraft(t, memStore, detail.Batch.ID, 5*time.Second)
	if finalBatch.Status != "draft" {
		t.Fatalf("expected final batch status draft, got %q", finalBatch.Status)
	}
	if finalBatch.OCRMode != "fallback_manual" {
		t.Fatalf("expected final OCRMode fallback_manual on quota stop, got %q", finalBatch.OCRMode)
	}
	if ocrCalls.Load() != 2 {
		t.Fatalf("expected exactly 2 pages to invoke OCR before quota stop, got %d", ocrCalls.Load())
	}
	if finalBatch.MatchedCount != 2 {
		t.Fatalf("expected 2 completed matched pages to be preserved, got %d", finalBatch.MatchedCount)
	}

	// Wait briefly for goroutine defers to release both quota reservation and concurrency slot.
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) && (quotaReleased.Load() == 0 || govReleased.Load() == 0) {
		time.Sleep(10 * time.Millisecond)
	}
	if quotaReleased.Load() != 1 {
		t.Fatalf("expected batch quota reservation to be released once, got %d", quotaReleased.Load())
	}
	if govReleased.Load() != 1 {
		t.Fatalf("expected governance concurrency slot to be released once, got %d", govReleased.Load())
	}
}

func TestCropHeaderForVisionOCR_CropsTop30PercentAndBoundsEdge(t *testing.T) {
	t.Run("standard A4 vertical scan crops top 30% and bounds long edge to 1280px", func(t *testing.T) {
		origImg := fillHighEntropyRGBA(2000, 3000, 0x12345678)
		var origBuf bytes.Buffer
		if err := jpeg.Encode(&origBuf, origImg, &jpeg.Options{Quality: 92}); err != nil {
			t.Fatalf("encode orig JPEG: %v", err)
		}
		origBytes := origBuf.Bytes()

		croppedBytes, ok := cropHeaderForVisionOCR(origBytes)
		if !ok {
			t.Fatalf("expected cropHeaderForVisionOCR to succeed for 2000x3000 JPEG")
		}
		cfg, format, err := image.DecodeConfig(bytes.NewReader(croppedBytes))
		if err != nil {
			t.Fatalf("DecodeConfig cropped image failed: %v", err)
		}
		if format != "jpeg" {
			t.Fatalf("expected jpeg output, got %q", format)
		}
		// Top 30% of 3000 = 900; 2000x900 scaled to maxEdge 1280 => 1280x576.
		if cfg.Width != 1280 || cfg.Height != 576 {
			t.Fatalf("expected cropped+resized dimensions 1280x576, got %dx%d", cfg.Width, cfg.Height)
		}
		if len(croppedBytes) >= len(origBytes) {
			t.Fatalf("expected cropped JPEG (%d bytes) to be smaller than original (%d bytes)", len(croppedBytes), len(origBytes))
		}
	})

	t.Run("short image preserves at least 320px header height", func(t *testing.T) {
		img := fillHighEntropyRGBA(800, 600, 0xabcdef01)
		var buf bytes.Buffer
		if err := png.Encode(&buf, img); err != nil {
			t.Fatalf("encode PNG: %v", err)
		}
		croppedBytes, ok := cropHeaderForVisionOCR(buf.Bytes())
		if !ok {
			t.Fatalf("expected cropHeaderForVisionOCR to succeed for 800x600 PNG")
		}
		cfg, _, err := image.DecodeConfig(bytes.NewReader(croppedBytes))
		if err != nil {
			t.Fatalf("DecodeConfig failed: %v", err)
		}
		if cfg.Width != 800 || cfg.Height != 320 {
			t.Fatalf("expected 800x320 for short image, got %dx%d", cfg.Width, cfg.Height)
		}
	})

	t.Run("very short image keeps full height without over-cropping", func(t *testing.T) {
		img := fillHighEntropyRGBA(600, 200, 0x55aa55aa)
		var buf bytes.Buffer
		if err := jpeg.Encode(&buf, img, &jpeg.Options{Quality: 85}); err != nil {
			t.Fatalf("encode JPEG: %v", err)
		}
		croppedBytes, ok := cropHeaderForVisionOCR(buf.Bytes())
		if !ok {
			t.Fatalf("expected cropHeaderForVisionOCR to succeed for 600x200 JPEG")
		}
		cfg, _, err := image.DecodeConfig(bytes.NewReader(croppedBytes))
		if err != nil {
			t.Fatalf("DecodeConfig failed: %v", err)
		}
		if cfg.Width != 600 || cfg.Height != 200 {
			t.Fatalf("expected full height 600x200 for very short image, got %dx%d", cfg.Width, cfg.Height)
		}
	})

	t.Run("invalid image payload returns false for fallback", func(t *testing.T) {
		if _, ok := cropHeaderForVisionOCR([]byte("not-an-image")); ok {
			t.Fatalf("expected false for invalid image bytes")
		}
	})
}

