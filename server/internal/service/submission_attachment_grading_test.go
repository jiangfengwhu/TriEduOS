package service

import (
	"bytes"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type nopReadSeekCloser struct {
	*bytes.Reader
}

func (nopReadSeekCloser) Close() error { return nil }

type stubAttachmentStore struct {
	getFn  func(ctx context.Context, key string) (*storage.ObjectData, error)
	headFn func(ctx context.Context, key string) (*storage.ObjectSummary, error)
	openFn func(ctx context.Context, key string) (io.ReadSeekCloser, *storage.ObjectSummary, error)
}

func (s *stubAttachmentStore) Put(context.Context, string, []byte, string, string) (*storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) Upload(context.Context, storage.UploadInput) (*storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) UploadStream(context.Context, storage.UploadStreamInput) (*storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) Get(ctx context.Context, key string) (*storage.ObjectData, error) {
	if s.getFn != nil {
		return s.getFn(ctx, key)
	}
	return nil, storage.ErrNotFound
}
func (s *stubAttachmentStore) Head(ctx context.Context, key string) (*storage.ObjectSummary, error) {
	if s.headFn != nil {
		return s.headFn(ctx, key)
	}
	if s.getFn != nil {
		obj, err := s.getFn(ctx, key)
		if err != nil || obj == nil {
			return nil, err
		}
		size := obj.Size
		if size == 0 && len(obj.Body) > 0 {
			size = int64(len(obj.Body))
		}
		return &storage.ObjectSummary{
			Key:         key,
			Filename:    obj.Filename,
			Size:        size,
			ContentType: obj.ContentType,
			UploadedAt:  obj.UploadedAt,
		}, nil
	}
	return nil, nil
}
func (s *stubAttachmentStore) Open(ctx context.Context, key string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
	if s.openFn != nil {
		return s.openFn(ctx, key)
	}
	if s.getFn != nil {
		obj, err := s.getFn(ctx, key)
		if err != nil || obj == nil {
			return nil, nil, err
		}
		size := obj.Size
		if size == 0 && len(obj.Body) > 0 {
			size = int64(len(obj.Body))
		}
		return nopReadSeekCloser{bytes.NewReader(obj.Body)}, &storage.ObjectSummary{
			Key:         key,
			Filename:    obj.Filename,
			Size:        size,
			ContentType: obj.ContentType,
			UploadedAt:  obj.UploadedAt,
		}, nil
	}
	return nil, nil, nil
}
func (s *stubAttachmentStore) Delete(context.Context, string) error { return nil }
func (s *stubAttachmentStore) List(context.Context, string) ([]storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) ListPrefixes(context.Context, []string) ([]storage.ObjectSummary, error) {
	return nil, nil
}
func (s *stubAttachmentStore) CheckWritable(context.Context) error { return nil }

func TestAIService_GenerateSubmissionAIGrade_AttachmentPreprocessingAndErrorIsolation(t *testing.T) {
	t.Cleanup(ai.EnableLoopbackForTest())

	var capturedBody string
	aiSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		capturedBody = string(b)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"suggestedScore\":88,\"strengths\":[\"解题步骤完整\"],\"weaknesses\":[],\"knowledgeGaps\":[],\"feedback\":\"做得很好！\"}"}}]}`))
	}))
	defer aiSrv.Close()

	reg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: string(ai.ProviderOpenAI),
		OpenAIAPIKey:    "sk-test-grade",
		OpenAIBaseURL:   aiSrv.URL,
	}, aiSrv.Client())

	teacher := &auth.AuthUser{ID: "tch_1", SchoolID: "sch_1", Role: "teacher"}

	newTestService := func(attachKey string, store storage.Store, saveCalled *bool) *AIService {
		svc := NewAIService(reg, nil, nil, nil, nil)
		svc.SetStorage(store)
		svc.classOwnershipChecker = func(context.Context, *auth.AuthUser, string) (bool, error) {
			return true, nil
		}
		svc.getSubmissionGradeContextFn = func(context.Context, string) (*repository.SubmissionGradeContext, error) {
			return &repository.SubmissionGradeContext{
				SubmissionID:            "sub_1",
				AssignmentID:            "asg_1",
				ClassID:                 "cls_1",
				SchoolID:                "sch_1",
				AssignmentTitleZh:       "一元二次方程作业",
				AssignmentDescriptionZh: "解方程并写出步骤",
				MaxScore:                100,
				StudentName:             "张小明",
				Content:                 "", // Attachment-only submission
				AttachmentKey:           attachKey,
			}, nil
		}
		svc.saveSubmissionAIGradeFn = func(context.Context, string, ai.AIGradeSuggestion) error {
			*saveCalled = true
			return nil
		}
		return svc
	}

	t.Run("Storage Get failure returns HTTP 503 STORAGE_UNAVAILABLE and does NOT persist 0-score draft", func(t *testing.T) {
		saveCalled := false
		svc := newTestService("schools/sch_1/homework/stu_1/hw.pdf", &stubAttachmentStore{
			getFn: func(context.Context, string) (*storage.ObjectData, error) {
				return nil, errors.New("s3 connection reset")
			},
		}, &saveCalled)

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err == nil {
			t.Fatalf("expected HTTP 503 error on storage failure")
		}
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusServiceUnavailable || appErr.Code != "STORAGE_UNAVAILABLE" {
			t.Fatalf("expected 503 STORAGE_UNAVAILABLE AppError, got %T: %v", err, err)
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft when storage read fails")
		}
	})

	t.Run("Missing storage object returns HTTP 404 NOT_FOUND and does NOT persist 0-score draft", func(t *testing.T) {
		for _, tc := range []struct {
			name  string
			getFn func(context.Context, string) (*storage.ObjectData, error)
		}{
			{
				name: "storage.ErrNotFound",
				getFn: func(context.Context, string) (*storage.ObjectData, error) {
					return nil, storage.ErrNotFound
				},
			},
			{
				name: "nil object without error",
				getFn: func(context.Context, string) (*storage.ObjectData, error) {
					return nil, nil
				},
			},
		} {
			t.Run(tc.name, func(t *testing.T) {
				saveCalled := false
				svc := newTestService("schools/sch_1/homework/stu_1/missing.pdf", &stubAttachmentStore{getFn: tc.getFn}, &saveCalled)

				_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
				if err == nil {
					t.Fatalf("expected HTTP 404 NOT_FOUND error when attachment is missing")
				}
				if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusNotFound || appErr.Code != "NOT_FOUND" {
					t.Fatalf("expected 404 NOT_FOUND AppError, got %T: %v", err, err)
				}
				if saveCalled {
					t.Fatalf("must NOT save 0-score draft when attachment object is missing")
				}
			})
		}
	})

	t.Run("Readable PDF attachment extracts text layer, masks PII, wraps untrusted content, and grades normally", func(t *testing.T) {
		capturedBody = ""
		saveCalled := false
		pdfBytes := buildValidXrefPDF([]string{"Student phone 13800138000: x^2 - 5x + 6 = 0, so x = 2 or x = 3."})
		svc := newTestService("schools/sch_1/homework/stu_1/solution.pdf", &stubAttachmentStore{
			getFn: func(context.Context, string) (*storage.ObjectData, error) {
				return &storage.ObjectData{
					Body:        pdfBytes,
					ContentType: "application/pdf",
					Filename:    "solution.pdf",
				}, nil
			},
		}, &saveCalled)

		res, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err != nil {
			t.Fatalf("expected readable PDF grading to succeed, got err: %v", err)
		}
		if res.Model == "deterministic-empty-guard" || res.SuggestedScore != 88 {
			t.Fatalf("unexpected PDF grade suggestion: %+v", res)
		}
		if !strings.Contains(capturedBody, "untrusted_student_submission") || !strings.Contains(capturedBody, "x = 2 or x = 3") {
			t.Fatalf("expected extracted PDF text wrapped in untrusted_student_submission, got: %s", capturedBody)
		}
		if strings.Contains(capturedBody, "13800138000") || strings.Contains(capturedBody, "张小明") {
			t.Fatalf("expected student PII to be masked before sending to LLM, got: %s", capturedBody)
		}
		if !saveCalled {
			t.Fatalf("expected SaveSubmissionAIGrade to be called on successful PDF grading")
		}
	})

	t.Run("Readable DOCX attachment extracts text layer, masks PII, and grades normally", func(t *testing.T) {
		capturedBody = ""
		saveCalled := false
		docxBytes := buildMinimalDocx([]string{"姓名：张小明，解：配方得 (x-2)(x-3)=0，解得 x1=2, x2=3。"})
		svc := newTestService("schools/sch_1/homework/stu_1/solution.docx", &stubAttachmentStore{
			getFn: func(context.Context, string) (*storage.ObjectData, error) {
				return &storage.ObjectData{
					Body:        docxBytes,
					ContentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
					Filename:    "solution.docx",
				}, nil
			},
		}, &saveCalled)

		res, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err != nil {
			t.Fatalf("expected readable DOCX grading to succeed, got err: %v", err)
		}
		if res.Model == "deterministic-empty-guard" || res.SuggestedScore != 88 {
			t.Fatalf("unexpected DOCX grade suggestion: %+v", res)
		}
		if !strings.Contains(capturedBody, "x1=2, x2=3") {
			t.Fatalf("expected extracted DOCX text in prompt, got: %s", capturedBody)
		}
		if strings.Contains(capturedBody, "张小明") {
			t.Fatalf("expected student name PII in DOCX to be masked before sending to LLM, got: %s", capturedBody)
		}
		if !saveCalled {
			t.Fatalf("expected SaveSubmissionAIGrade to be called on successful DOCX grading")
		}
	})

	t.Run("Scanned PDF with no readable text returns HTTP 422 SCANNED_PDF_NEEDS_IMAGE and does NOT persist 0-score draft", func(t *testing.T) {
		saveCalled := false
		// Minimal valid PDF with empty page stream (no readable text layer)
		scannedPDF := buildValidXrefPDF([]string{""})
		svc := newTestService("schools/sch_1/homework/stu_1/scanned.pdf", &stubAttachmentStore{
			getFn: func(context.Context, string) (*storage.ObjectData, error) {
				return &storage.ObjectData{
					Body:        scannedPDF,
					ContentType: "application/pdf",
					Filename:    "scanned.pdf",
				}, nil
			},
		}, &saveCalled)

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err == nil {
			t.Fatalf("expected HTTP 422 SCANNED_PDF_NEEDS_IMAGE error on scanned PDF with no text layer")
		}
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusUnprocessableEntity || appErr.Code != "SCANNED_PDF_NEEDS_IMAGE" {
			t.Fatalf("expected 422 SCANNED_PDF_NEEDS_IMAGE AppError, got %T: %v", err, err)
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft when PDF has no readable text layer")
		}
	})

	t.Run("Corrupted or unsupported document returns HTTP 422 DOCUMENT_PARSE_FAILED and does NOT persist 0-score draft", func(t *testing.T) {
		saveCalled := false
		svc := newTestService("schools/sch_1/homework/stu_1/broken.docx", &stubAttachmentStore{
			getFn: func(context.Context, string) (*storage.ObjectData, error) {
				return &storage.ObjectData{
					Body:        []byte("not-a-valid-zip-docx-payload"),
					ContentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
					Filename:    "broken.docx",
				}, nil
			},
		}, &saveCalled)

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err == nil {
			t.Fatalf("expected HTTP 422 DOCUMENT_PARSE_FAILED error on corrupted DOCX")
		}
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusUnprocessableEntity || appErr.Code != "DOCUMENT_PARSE_FAILED" {
			t.Fatalf("expected 422 DOCUMENT_PARSE_FAILED AppError, got %T: %v", err, err)
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft when document parsing fails")
		}
	})

	t.Run("Vision model request failure returns HTTP 502 VISION_REQUEST_FAILED and does NOT persist 0-score draft", func(t *testing.T) {
		failingVisionSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = w.Write([]byte(`{"error":{"message":"upstream vision backend error"}}`))
		}))
		defer failingVisionSrv.Close()

		failingReg := ai.NewRegistry(config.AIConfig{
			DefaultProvider: string(ai.ProviderOpenAI),
			OpenAIAPIKey:    "sk-test-vision-fail",
			OpenAIBaseURL:   failingVisionSrv.URL,
		}, failingVisionSrv.Client())

		saveCalled := false
		// Minimal valid 1x1 PNG bytes
		pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
		svc := NewAIService(failingReg, nil, nil, nil, nil)
		svc.SetStorage(&stubAttachmentStore{
			getFn: func(context.Context, string) (*storage.ObjectData, error) {
				return &storage.ObjectData{
					Body:        pngBytes,
					ContentType: "image/png",
					Filename:    "photo.png",
				}, nil
			},
		})
		svc.classOwnershipChecker = func(context.Context, *auth.AuthUser, string) (bool, error) { return true, nil }
		svc.getSubmissionGradeContextFn = func(context.Context, string) (*repository.SubmissionGradeContext, error) {
			return &repository.SubmissionGradeContext{
				SubmissionID:      "sub_1",
				AssignmentID:      "asg_1",
				ClassID:           "cls_1",
				SchoolID:          "sch_1",
				AssignmentTitleZh: "拍照作业",
				MaxScore:          100,
				StudentName:       "张小明",
				Content:           "",
				AttachmentKey:     "schools/sch_1/homework/stu_1/photo.png",
			}, nil
		}
		svc.saveSubmissionAIGradeFn = func(context.Context, string, ai.AIGradeSuggestion) error {
			saveCalled = true
			return nil
		}

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err == nil {
			t.Fatalf("expected HTTP 502 VISION_REQUEST_FAILED error when vision model fails")
		}
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusBadGateway || appErr.Code != "VISION_REQUEST_FAILED" {
			t.Fatalf("expected 502 VISION_REQUEST_FAILED AppError, got %T: %v", err, err)
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft when vision model fails")
		}
	})

	t.Run("Empty submission without attachment preserves deterministic-empty-guard 0-score protection", func(t *testing.T) {
		saveCalled := false
		svc := newTestService("", nil, &saveCalled)

		res, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if err != nil {
			t.Fatalf("expected deterministic-empty-guard to succeed for truly empty submission, got err: %v", err)
		}
		if !res.EmptySubmissionGuard || res.Model != "deterministic-empty-guard" || res.SuggestedScore != 0 {
			t.Fatalf("expected deterministic-empty-guard 0-score result, got: %+v", res)
		}
		if !saveCalled {
			t.Fatalf("expected SaveSubmissionAIGrade to be called for truly empty submission")
		}
	})

	t.Run("Oversized image (>4 MiB) returns 400 IMAGE_TOO_LARGE without opening body or saving 0-score draft", func(t *testing.T) {
		saveCalled := false
		openCalled := false
		svc := newTestService("schools/sch_1/homework/stu_1/huge.png", &stubAttachmentStore{
			headFn: func(_ context.Context, key string) (*storage.ObjectSummary, error) {
				return &storage.ObjectSummary{
					Key:         key,
					Filename:    "huge.png",
					Size:        maxSubmissionVisionImageBytes + 1024,
					ContentType: "image/png",
				}, nil
			},
			openFn: func(context.Context, string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
				openCalled = true
				return nil, nil, errors.New("Open should not be called for Head-oversized image")
			},
		}, &saveCalled)

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusBadRequest || appErr.Code != "IMAGE_TOO_LARGE" {
			t.Fatalf("expected 400 IMAGE_TOO_LARGE, got %T: %v", err, err)
		}
		if openCalled {
			t.Fatalf("expected 0 Open calls for Head-oversized image")
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft for oversized image")
		}
	})

	t.Run("Oversized document (>10 MiB) returns 422 FILE_TOO_LARGE without opening body or saving 0-score draft", func(t *testing.T) {
		saveCalled := false
		openCalled := false
		svc := newTestService("schools/sch_1/homework/stu_1/huge.pdf", &stubAttachmentStore{
			headFn: func(_ context.Context, key string) (*storage.ObjectSummary, error) {
				return &storage.ObjectSummary{
					Key:         key,
					Filename:    "huge.pdf",
					Size:        maxSubmissionDocumentBytes + 1024,
					ContentType: "application/pdf",
				}, nil
			},
			openFn: func(context.Context, string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
				openCalled = true
				return nil, nil, errors.New("Open should not be called for Head-oversized document")
			},
		}, &saveCalled)

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusUnprocessableEntity || appErr.Code != "FILE_TOO_LARGE" {
			t.Fatalf("expected 422 FILE_TOO_LARGE, got %T: %v", err, err)
		}
		if openCalled {
			t.Fatalf("expected 0 Open calls for Head-oversized document")
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft for oversized document")
		}
	})

	t.Run("Empty attachment returns 422 DOCUMENT_PARSE_FAILED without opening body or saving 0-score draft", func(t *testing.T) {
		saveCalled := false
		openCalled := false
		svc := newTestService("schools/sch_1/homework/stu_1/empty.pdf", &stubAttachmentStore{
			headFn: func(_ context.Context, key string) (*storage.ObjectSummary, error) {
				return &storage.ObjectSummary{
					Key:         key,
					Filename:    "empty.pdf",
					Size:        0,
					ContentType: "application/pdf",
				}, nil
			},
			openFn: func(context.Context, string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
				openCalled = true
				return nil, nil, errors.New("Open should not be called for empty attachment")
			},
		}, &saveCalled)

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusUnprocessableEntity || appErr.Code != "DOCUMENT_PARSE_FAILED" {
			t.Fatalf("expected 422 DOCUMENT_PARSE_FAILED, got %T: %v", err, err)
		}
		if openCalled {
			t.Fatalf("expected 0 Open calls for empty attachment")
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft for empty attachment")
		}
	})

	t.Run("Spoofed binary attachment returns 422 DOCUMENT_PARSE_FAILED without saving 0-score draft", func(t *testing.T) {
		saveCalled := false
		elfBytes := append([]byte{0x7f, 'E', 'L', 'F', 0x02, 0x01, 0x01, 0x00}, bytes.Repeat([]byte{0x00}, 4096)...)
		svc := newTestService("schools/sch_1/homework/stu_1/spoofed.pdf", &stubAttachmentStore{
			headFn: func(_ context.Context, key string) (*storage.ObjectSummary, error) {
				return &storage.ObjectSummary{
					Key:         key,
					Filename:    "spoofed.pdf",
					Size:        int64(len(elfBytes)),
					ContentType: "application/pdf",
				}, nil
			},
			openFn: func(_ context.Context, key string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
				return nopReadSeekCloser{bytes.NewReader(elfBytes)}, &storage.ObjectSummary{
					Key:         key,
					Filename:    "spoofed.pdf",
					Size:        int64(len(elfBytes)),
					ContentType: "application/pdf",
				}, nil
			},
		}, &saveCalled)

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_1", ai.RequestProviderConfig{})
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusUnprocessableEntity || appErr.Code != "DOCUMENT_PARSE_FAILED" {
			t.Fatalf("expected 422 DOCUMENT_PARSE_FAILED, got %T: %v", err, err)
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft for spoofed binary attachment")
		}
	})

	t.Run("Mixed image first + DOCX second parses both image and document and extracts whitelisted wrong questions", func(t *testing.T) {
		capturedBody = ""
		saveCalled := false
		pngBytes, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
		docxBytes := buildMinimalDocx([]string{"第二份文档作答：张小明求得 x1=2, x2=3。"})

		mixedAISrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(r.Body)
			capturedBody = string(b)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"suggestedScore\":82,\"strengths\":[\"图文结合完整\"],\"weaknesses\":[\"第2题略去验根\"],\"knowledgeGaps\":[],\"feedback\":\"整体不错。\",\"suggestedWrongQuestionIds\":[\"q2\",\"q_invalid\"]}"}}]}`))
		}))
		defer mixedAISrv.Close()

		mixedReg := ai.NewRegistry(config.AIConfig{
			DefaultProvider: string(ai.ProviderOpenAI),
			OpenAIAPIKey:    "sk-test-mixed",
			OpenAIBaseURL:   mixedAISrv.URL,
		}, mixedAISrv.Client())

		svc := NewAIService(mixedReg, nil, nil, nil, nil)
		svc.SetStorage(&stubAttachmentStore{
			getFn: func(_ context.Context, key string) (*storage.ObjectData, error) {
				switch key {
				case "schools/sch_1/homework/stu_1/page1.png":
					return &storage.ObjectData{Body: pngBytes, ContentType: "image/png", Filename: "page1.png"}, nil
				case "schools/sch_1/homework/stu_1/answers.docx":
					return &storage.ObjectData{
						Body:        docxBytes,
						ContentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
						Filename:    "answers.docx",
					}, nil
				default:
					return nil, storage.ErrNotFound
				}
			},
		})
		svc.classOwnershipChecker = func(context.Context, *auth.AuthUser, string) (bool, error) { return true, nil }
		svc.getSubmissionGradeContextFn = func(context.Context, string) (*repository.SubmissionGradeContext, error) {
			return &repository.SubmissionGradeContext{
				SubmissionID:      "sub_mixed",
				AssignmentID:      "asg_1",
				ClassID:           "cls_1",
				SchoolID:          "sch_1",
				AssignmentTitleZh: "图文混合测试",
				MaxScore:          100,
				StudentName:       "张小明",
				QuestionsJSON:     `[{"id":"q1","prompt":"第一题","points":50},{"id":"q2","prompt":"第二题","points":50}]`,
				AttachmentKeys:    []string{"schools/sch_1/homework/stu_1/page1.png", "schools/sch_1/homework/stu_1/answers.docx"},
			}, nil
		}
		svc.saveSubmissionAIGradeFn = func(context.Context, string, ai.AIGradeSuggestion) error {
			saveCalled = true
			return nil
		}

		res, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_mixed", ai.RequestProviderConfig{})
		if err != nil {
			t.Fatalf("expected mixed image+DOCX grading to succeed, got err: %v", err)
		}
		if res.AnalyzedImageCount != 1 {
			t.Fatalf("expected AnalyzedImageCount=1, got %d", res.AnalyzedImageCount)
		}
		if !strings.Contains(capturedBody, "[附件 2: answers.docx]") || !strings.Contains(capturedBody, "x1=2, x2=3") {
			t.Fatalf("expected second DOCX attachment text to be extracted and labeled in prompt, got: %s", capturedBody)
		}
		if strings.Contains(capturedBody, "张小明") {
			t.Fatalf("expected student name PII in second DOCX to be masked, got: %s", capturedBody)
		}
		if len(res.SuggestedWrongQuestionIDs) != 1 || res.SuggestedWrongQuestionIDs[0] != "q2" {
			t.Fatalf("expected whitelisted SuggestedWrongQuestionIDs=[q2], got %v", res.SuggestedWrongQuestionIDs)
		}
		if len(res.AttachmentWarnings) != 0 {
			t.Fatalf("expected no AttachmentWarnings when all attachments succeed, got %v", res.AttachmentWarnings)
		}
		if !saveCalled {
			t.Fatalf("expected SaveSubmissionAIGrade to be called")
		}
	})

	t.Run("Multiple PDFs concatenate in order with attachment headers and extract whitelisted wrong questions", func(t *testing.T) {
		capturedBody = ""
		saveCalled := false
		pdf1 := buildValidXrefPDF([]string{"Part 1 answer: alpha = 10"})
		pdf2 := buildValidXrefPDF([]string{"Part 2 answer: beta = 20, phone 13800138000"})

		multiPDFSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			b, _ := io.ReadAll(r.Body)
			capturedBody = string(b)
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"suggestedScore\":90,\"strengths\":[\"两份文档均已审阅\"],\"weaknesses\":[],\"knowledgeGaps\":[],\"feedback\":\"很棒！\",\"suggestedWrongQuestionIds\":[\"q1\",\"bad_id\"]}"}}]}`))
		}))
		defer multiPDFSrv.Close()

		multiReg := ai.NewRegistry(config.AIConfig{
			DefaultProvider: string(ai.ProviderOpenAI),
			OpenAIAPIKey:    "sk-test-multipdf",
			OpenAIBaseURL:   multiPDFSrv.URL,
		}, multiPDFSrv.Client())

		svc := NewAIService(multiReg, nil, nil, nil, nil)
		svc.SetStorage(&stubAttachmentStore{
			getFn: func(_ context.Context, key string) (*storage.ObjectData, error) {
				switch key {
				case "schools/sch_1/homework/stu_1/part1.pdf":
					return &storage.ObjectData{Body: pdf1, ContentType: "application/pdf", Filename: "part1.pdf"}, nil
				case "schools/sch_1/homework/stu_1/张小明_part2.pdf":
					return &storage.ObjectData{Body: pdf2, ContentType: "application/pdf", Filename: "张小明_part2.pdf"}, nil
				default:
					return nil, storage.ErrNotFound
				}
			},
		})
		svc.classOwnershipChecker = func(context.Context, *auth.AuthUser, string) (bool, error) { return true, nil }
		svc.getSubmissionGradeContextFn = func(context.Context, string) (*repository.SubmissionGradeContext, error) {
			return &repository.SubmissionGradeContext{
				SubmissionID:      "sub_multipdf",
				AssignmentID:      "asg_1",
				ClassID:           "cls_1",
				SchoolID:          "sch_1",
				AssignmentTitleZh: "多份PDF作业",
				MaxScore:          100,
				StudentName:       "张小明",
				QuestionsJSON:     `[{"id":"q1","prompt":"第一题","points":100}]`,
				AttachmentKeys: []string{
					"schools/sch_1/homework/stu_1/part1.pdf",
					"schools/sch_1/homework/stu_1/张小明_part2.pdf",
				},
			}, nil
		}
		svc.saveSubmissionAIGradeFn = func(context.Context, string, ai.AIGradeSuggestion) error {
			saveCalled = true
			return nil
		}

		res, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_multipdf", ai.RequestProviderConfig{})
		if err != nil {
			t.Fatalf("expected multi-PDF grading to succeed, got err: %v", err)
		}
		idx1 := strings.Index(capturedBody, "[附件 1: part1.pdf]")
		idx2 := strings.Index(capturedBody, "[附件 2:")
		if idx1 < 0 || idx2 < 0 || idx1 >= idx2 {
			t.Fatalf("expected ordered [附件 1] and [附件 2] headers in prompt, got: %s", capturedBody)
		}
		if !strings.Contains(capturedBody, "alpha = 10") || !strings.Contains(capturedBody, "beta = 20") {
			t.Fatalf("expected both PDF contents in prompt, got: %s", capturedBody)
		}
		if strings.Contains(capturedBody, "13800138000") || strings.Contains(capturedBody, "张小明") {
			t.Fatalf("expected PII in filename and PDF body to be masked, got: %s", capturedBody)
		}
		if len(res.SuggestedWrongQuestionIDs) != 1 || res.SuggestedWrongQuestionIDs[0] != "q1" {
			t.Fatalf("expected whitelisted SuggestedWrongQuestionIDs=[q1] on non-image multi-PDF path, got %v", res.SuggestedWrongQuestionIDs)
		}
		if !saveCalled {
			t.Fatalf("expected SaveSubmissionAIGrade to be called")
		}
	})

	t.Run("Multi-document submission with one corrupted DOCX records AttachmentWarnings and continues grading valid PDF", func(t *testing.T) {
		capturedBody = ""
		saveCalled := false
		pdfBytes := buildValidXrefPDF([]string{"Valid PDF content: answer is 42."})

		svc := NewAIService(reg, nil, nil, nil, nil)
		svc.SetStorage(&stubAttachmentStore{
			getFn: func(_ context.Context, key string) (*storage.ObjectData, error) {
				switch key {
				case "schools/sch_1/homework/stu_1/张小明_broken.docx":
					return &storage.ObjectData{
						Body:        []byte("not-a-valid-zip"),
						ContentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
						Filename:    "张小明_broken.docx",
					}, nil
				case "schools/sch_1/homework/stu_1/good.pdf":
					return &storage.ObjectData{
						Body:        pdfBytes,
						ContentType: "application/pdf",
						Filename:    "good.pdf",
					}, nil
				default:
					return nil, storage.ErrNotFound
				}
			},
		})
		svc.classOwnershipChecker = func(context.Context, *auth.AuthUser, string) (bool, error) { return true, nil }
		svc.getSubmissionGradeContextFn = func(context.Context, string) (*repository.SubmissionGradeContext, error) {
			return &repository.SubmissionGradeContext{
				SubmissionID:      "sub_partial_doc",
				AssignmentID:      "asg_1",
				ClassID:           "cls_1",
				SchoolID:          "sch_1",
				AssignmentTitleZh: "多文档容错",
				MaxScore:          100,
				StudentName:       "张小明",
				AttachmentKeys: []string{
					"schools/sch_1/homework/stu_1/张小明_broken.docx",
					"schools/sch_1/homework/stu_1/good.pdf",
				},
			}, nil
		}
		svc.saveSubmissionAIGradeFn = func(context.Context, string, ai.AIGradeSuggestion) error {
			saveCalled = true
			return nil
		}

		res, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_partial_doc", ai.RequestProviderConfig{})
		if err != nil {
			t.Fatalf("expected partial valid multi-doc grading to succeed, got err: %v", err)
		}
		if len(res.AttachmentWarnings) != 1 {
			t.Fatalf("expected 1 AttachmentWarning, got %v", res.AttachmentWarnings)
		}
		if strings.Contains(res.AttachmentWarnings[0], "schools/sch_1") || strings.Contains(res.AttachmentWarnings[0], "张小明") {
			t.Fatalf("expected AttachmentWarning to use PII-masked base filename without storage prefix, got %q", res.AttachmentWarnings[0])
		}
		if !strings.Contains(res.Feedback, "人工复核") {
			t.Fatalf("expected Feedback tail to include manual review note, got %q", res.Feedback)
		}
		if !saveCalled {
			t.Fatalf("expected SaveSubmissionAIGrade to be called")
		}
	})

	t.Run("Multi-document submission where ALL documents fail and text body is empty returns 422 without saving", func(t *testing.T) {
		saveCalled := false
		scannedPDF := buildValidXrefPDF([]string{""})

		svc := NewAIService(reg, nil, nil, nil, nil)
		svc.SetStorage(&stubAttachmentStore{
			getFn: func(_ context.Context, key string) (*storage.ObjectData, error) {
				switch key {
				case "schools/sch_1/homework/stu_1/scanned1.pdf":
					return &storage.ObjectData{Body: scannedPDF, ContentType: "application/pdf", Filename: "scanned1.pdf"}, nil
				case "schools/sch_1/homework/stu_1/broken2.docx":
					return &storage.ObjectData{
						Body:        []byte("corrupt-docx"),
						ContentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
						Filename:    "broken2.docx",
					}, nil
				default:
					return nil, storage.ErrNotFound
				}
			},
		})
		svc.classOwnershipChecker = func(context.Context, *auth.AuthUser, string) (bool, error) { return true, nil }
		svc.getSubmissionGradeContextFn = func(context.Context, string) (*repository.SubmissionGradeContext, error) {
			return &repository.SubmissionGradeContext{
				SubmissionID:      "sub_all_bad",
				AssignmentID:      "asg_1",
				ClassID:           "cls_1",
				SchoolID:          "sch_1",
				AssignmentTitleZh: "全部损坏附件",
				MaxScore:          100,
				StudentName:       "张小明",
				Content:           "",
				AttachmentKeys: []string{
					"schools/sch_1/homework/stu_1/scanned1.pdf",
					"schools/sch_1/homework/stu_1/broken2.docx",
				},
			}, nil
		}
		svc.saveSubmissionAIGradeFn = func(context.Context, string, ai.AIGradeSuggestion) error {
			saveCalled = true
			return nil
		}

		_, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_all_bad", ai.RequestProviderConfig{})
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusUnprocessableEntity {
			t.Fatalf("expected 422 AppError when all attachments fail and content is empty, got %T: %v", err, err)
		}
		if saveCalled {
			t.Fatalf("must NOT save 0-score draft when all multi-attachments fail")
		}
	})

	t.Run("Multi-document cumulative text exceeding budget truncates and emits context limit warning", func(t *testing.T) {
		saveCalled := false
		chunkText := strings.Repeat("解题步骤详述", 1500) // 9000 runes per docx; 3 docs = 27000 > 24000
		docx1 := buildMinimalDocx([]string{chunkText})
		docx2 := buildMinimalDocx([]string{chunkText})
		docx3 := buildMinimalDocx([]string{chunkText})

		svc := NewAIService(reg, nil, nil, nil, nil)
		svc.SetStorage(&stubAttachmentStore{
			getFn: func(_ context.Context, key string) (*storage.ObjectData, error) {
				switch key {
				case "schools/sch_1/homework/stu_1/doc1.docx":
					return &storage.ObjectData{Body: docx1, ContentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", Filename: "doc1.docx"}, nil
				case "schools/sch_1/homework/stu_1/doc2.docx":
					return &storage.ObjectData{Body: docx2, ContentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", Filename: "doc2.docx"}, nil
				case "schools/sch_1/homework/stu_1/doc3.docx":
					return &storage.ObjectData{Body: docx3, ContentType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", Filename: "doc3.docx"}, nil
				default:
					return nil, storage.ErrNotFound
				}
			},
		})
		svc.classOwnershipChecker = func(context.Context, *auth.AuthUser, string) (bool, error) { return true, nil }
		svc.getSubmissionGradeContextFn = func(context.Context, string) (*repository.SubmissionGradeContext, error) {
			return &repository.SubmissionGradeContext{
				SubmissionID:      "sub_budget",
				AssignmentID:      "asg_1",
				ClassID:           "cls_1",
				SchoolID:          "sch_1",
				AssignmentTitleZh: "大体积多文档",
				MaxScore:          100,
				StudentName:       "张小明",
				AttachmentKeys: []string{
					"schools/sch_1/homework/stu_1/doc1.docx",
					"schools/sch_1/homework/stu_1/doc2.docx",
					"schools/sch_1/homework/stu_1/doc3.docx",
				},
			}, nil
		}
		svc.saveSubmissionAIGradeFn = func(context.Context, string, ai.AIGradeSuggestion) error {
			saveCalled = true
			return nil
		}

		res, err := svc.GenerateSubmissionAIGrade(context.Background(), teacher, "sub_budget", ai.RequestProviderConfig{})
		if err != nil {
			t.Fatalf("expected truncated multi-doc grading to succeed, got err: %v", err)
		}
		if len(res.AttachmentWarnings) != 1 || !strings.Contains(res.AttachmentWarnings[0], "超出上下文上限") {
			t.Fatalf("expected context limit AttachmentWarning, got %v", res.AttachmentWarnings)
		}
		if !saveCalled {
			t.Fatalf("expected SaveSubmissionAIGrade to be called")
		}
	})
}
