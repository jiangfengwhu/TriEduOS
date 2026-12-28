package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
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
