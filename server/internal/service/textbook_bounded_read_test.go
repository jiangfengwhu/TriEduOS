package service

import (
	"bytes"
	"context"
	"errors"
	"io"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestTextbookService_ReadAndParseStoredDocument_BoundedValidated(t *testing.T) {
	t.Run("oversized textbook (>25 MiB) marks parseStatus=failed without opening body", func(t *testing.T) {
		openCalled := false
		svc := &TextbookService{
			store: &stubAttachmentStore{
				headFn: func(_ context.Context, key string) (*storage.ObjectSummary, error) {
					return &storage.ObjectSummary{
						Key:         key,
						Filename:    "huge-book.pdf",
						Size:        MaxTextbookParseBytes + 1,
						ContentType: "application/pdf",
					}, nil
				},
				openFn: func(context.Context, string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
					openCalled = true
					return nil, nil, errors.New("should not open oversized textbook")
				},
			},
		}

		_, status, parseErr, _, _ := svc.readAndParseStoredDocument(
			context.Background(),
			"schools/s1/textbook-docs/u1/huge-book.pdf",
			"huge-book.pdf",
			"application/pdf",
			MaxTextbookParseBytes+1,
		)
		if status != "failed" || parseErr == nil || !strings.Contains(*parseErr, "上限") {
			t.Fatalf("expected failed status with size limit error, got status=%q err=%v", status, parseErr)
		}
		if openCalled {
			t.Fatalf("expected 0 Open calls for Head-oversized textbook")
		}
	})

	t.Run("unsupported MIME marks parseStatus=failed with clear reason", func(t *testing.T) {
		elfPayload := append([]byte{0x7f, 'E', 'L', 'F', 0x02, 0x01, 0x01, 0x00}, bytes.Repeat([]byte{0x00}, 2048)...)
		svc := &TextbookService{
			store: &stubAttachmentStore{
				headFn: func(_ context.Context, key string) (*storage.ObjectSummary, error) {
					return &storage.ObjectSummary{
						Key:         key,
						Filename:    "fake.pdf",
						Size:        int64(len(elfPayload)),
						ContentType: "application/pdf",
					}, nil
				},
				openFn: func(_ context.Context, key string) (io.ReadSeekCloser, *storage.ObjectSummary, error) {
					return nopReadSeekCloser{bytes.NewReader(elfPayload)}, &storage.ObjectSummary{
						Key:         key,
						Filename:    "fake.pdf",
						Size:        int64(len(elfPayload)),
						ContentType: "application/pdf",
					}, nil
				},
			},
		}

		_, status, parseErr, _, _ := svc.readAndParseStoredDocument(
			context.Background(),
			"schools/s1/textbook-docs/u1/fake.pdf",
			"fake.pdf",
			"application/pdf",
			int64(len(elfPayload)),
		)
		if status != "failed" || parseErr == nil || !strings.Contains(*parseErr, "不支持的文档类型") {
			t.Fatalf("expected failed status with unsupported type error, got status=%q err=%v", status, parseErr)
		}
	})

	t.Run("empty object marks parseStatus=failed without opening body", func(t *testing.T) {
		openCalled := false
		svc := &TextbookService{
			store: &stubAttachmentStore{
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
					return nil, nil, errors.New("should not open empty textbook")
				},
			},
		}

		_, status, parseErr, _, _ := svc.readAndParseStoredDocument(
			context.Background(),
			"schools/s1/textbook-docs/u1/empty.pdf",
			"empty.pdf",
			"application/pdf",
			0,
		)
		if status != "failed" || parseErr == nil || !strings.Contains(*parseErr, "为空") {
			t.Fatalf("expected failed status for empty file, got status=%q err=%v", status, parseErr)
		}
		if openCalled {
			t.Fatalf("expected 0 Open calls for empty textbook")
		}
	})

	t.Run("valid DOCX textbook parses to ready with chunks", func(t *testing.T) {
		store, err := storage.NewLocalStorage(t.TempDir())
		if err != nil {
			t.Fatalf("NewLocalStorage: %v", err)
		}
		docxBytes := buildMinimalDocx([]string{"第一章 勾股定理：直角三角形两直角边的平方和等于斜边的平方。"})
		key := "schools/s1/textbook-docs/u1/chapter1.docx"
		if _, err := store.Put(context.Background(), key, docxBytes, "application/octet-stream", "chapter1.docx"); err != nil {
			t.Fatalf("Put: %v", err)
		}
		svc := &TextbookService{store: store}

		parsed, status, parseErr, fileSize, _ := svc.readAndParseStoredDocument(
			context.Background(),
			key,
			"chapter1.docx",
			"application/octet-stream",
			0,
		)
		if status != "ready" || parseErr != nil {
			t.Fatalf("expected ready status, got status=%q err=%v", status, parseErr)
		}
		if fileSize != int64(len(docxBytes)) || len(parsed.Chunks) == 0 {
			t.Fatalf("expected extracted chunks and fileSize=%d, got chunks=%d fileSize=%d", len(docxBytes), len(parsed.Chunks), fileSize)
		}
	})

	t.Run("missing object keeps pending status for backward compatibility", func(t *testing.T) {
		svc := &TextbookService{
			store: &stubAttachmentStore{
				headFn: func(context.Context, string) (*storage.ObjectSummary, error) {
					return nil, storage.ErrNotFound
				},
			},
		}

		_, status, parseErr, _, _ := svc.readAndParseStoredDocument(
			context.Background(),
			"schools/s1/textbook-docs/u1/not-uploaded.pdf",
			"not-uploaded.pdf",
			"application/pdf",
			1234,
		)
		if status != "pending" || parseErr != nil {
			t.Fatalf("expected pending status with nil error for missing object, got status=%q err=%v", status, parseErr)
		}
	})
}
