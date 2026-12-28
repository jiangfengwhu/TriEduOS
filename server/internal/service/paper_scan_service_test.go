package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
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

		_, _, _, ok := svc.extractHeaderWithVisionOCR(context.Background(), "schools/s1/homework/huge.jpg", "image/jpeg")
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

		_, _, _, ok := svc.extractHeaderWithVisionOCR(context.Background(), "schools/s1/homework/spoofed.jpg", "image/jpeg")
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
		key := "schools/s1/homework/scan01.png"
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

func (m *memPaperScanStore) ConfirmPaperScanBatchSubmissions(_ context.Context, _ string, _ string, _ map[string][]repository.PaperScanPageRecord) ([]repository.ArchivedPaperSubmission, error) {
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
	for i := 0; i < 100; i++ {
		files[i] = PaperScanFileInput{
			FileKey:     fmt.Sprintf("schools/sch_01/homework/page_%03d.jpg", i),
			Filename:    fmt.Sprintf("page_%03d.jpg", i),
			ContentType: "image/jpeg",
		}
	}

	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	start := time.Now()
	detail, err := svc.CreatePaperScanBatch(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{Files: files})
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("CreatePaperScanBatch(100) failed: %v", err)
	}
	if elapsed >= time.Second {
		t.Fatalf("expected 100-page CreatePaperScanBatch to respond in <1s, took %v", elapsed)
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
	for i := 0; i < 20; i++ {
		files[i] = PaperScanFileInput{
			FileKey:     fmt.Sprintf("schools/sch_01/homework/cb_%02d.jpg", i),
			Filename:    fmt.Sprintf("cb_%02d.jpg", i),
			ContentType: "image/jpeg",
		}
	}

	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_01", Role: "teacher"}
	detail, err := svc.CreatePaperScanBatch(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{Files: files})
	if err != nil {
		t.Fatalf("CreatePaperScanBatch failed: %v", err)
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
	detail, err := svc.CreatePaperScanBatch(context.Background(), teacher, "asg_01", CreatePaperScanBatchInput{
		Files: []PaperScanFileInput{{FileKey: "schools/sch_01/homework/slow.jpg", Filename: "slow.jpg", ContentType: "image/jpeg"}},
	})
	if err != nil {
		t.Fatalf("CreatePaperScanBatch failed: %v", err)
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
