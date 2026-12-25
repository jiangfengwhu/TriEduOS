package storage

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestLocalStorageCRUDAndUpload(t *testing.T) {
	ctx := context.Background()
	baseDir := filepath.Join(t.TempDir(), "nested", "storage")

	store, err := NewLocalStorage(baseDir)
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	if err := store.CheckWritable(ctx); err != nil {
		t.Fatalf("CheckWritable failed: %v", err)
	}

	// Put & Get
	payload := []byte("hello trieduos local storage")
	key := "schools/sch_triedu_01/homework/cls_mid_8a/test-note.txt"
	summary, err := store.Put(ctx, key, payload, "text/plain; charset=utf-8", "test-note.txt")
	if err != nil {
		t.Fatalf("Put failed: %v", err)
	}
	if summary.Key != key || summary.Category != CategoryHomework || summary.Size != int64(len(payload)) {
		t.Fatalf("unexpected Put summary: %+v", summary)
	}

	obj, err := store.Get(ctx, key)
	if err != nil {
		t.Fatalf("Get failed: %v", err)
	}
	if !bytes.Equal(obj.Body, payload) {
		t.Fatalf("expected body %q, got %q", payload, obj.Body)
	}
	if obj.ContentType != "text/plain; charset=utf-8" || obj.Filename != "test-note.txt" {
		t.Fatalf("unexpected object metadata: %+v", obj)
	}

	// Structured Upload
	uploaded, err := store.Upload(ctx, UploadInput{
		SchoolID:    "sch_triedu_01",
		Category:    CategoryLessonMaterials,
		ScopeID:     "cls_mid_8a",
		Filename:    "Unit 1 Slides.pdf",
		ContentType: "application/pdf",
		Body:        []byte("%PDF-1.7 mock content"),
	})
	if err != nil {
		t.Fatalf("Upload failed: %v", err)
	}
	if !strings.HasPrefix(uploaded.Key, "schools/sch_triedu_01/lesson-materials/cls_mid_8a/") {
		t.Fatalf("unexpected uploaded key: %q", uploaded.Key)
	}

	// List with prefix
	listed, err := store.List(ctx, "schools/sch_triedu_01/")
	if err != nil {
		t.Fatalf("List failed: %v", err)
	}
	if len(listed) != 2 {
		t.Fatalf("expected 2 listed objects, got %d: %+v", len(listed), listed)
	}

	// Delete & verify NotFound
	if err := store.Delete(ctx, key); err != nil {
		t.Fatalf("Delete failed: %v", err)
	}
	if _, err := store.Get(ctx, key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound after Delete, got %v", err)
	}

	// Deleting again should be idempotent (no error)
	if err := store.Delete(ctx, key); err != nil {
		t.Fatalf("second Delete should not error, got %v", err)
	}
}

func TestLocalStorageValidationLimits(t *testing.T) {
	ctx := context.Background()
	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	if _, err := store.Upload(ctx, UploadInput{
		Category: CategoryHomework,
		ScopeID:  "cls_1",
		Filename: "empty.txt",
		Body:     nil,
	}); !errors.Is(err, ErrEmptyFile) {
		t.Fatalf("expected ErrEmptyFile, got %v", err)
	}

	oversized := make([]byte, DefaultMaxUploadBytes+1)
	if _, err := store.Upload(ctx, UploadInput{
		Category: CategoryHomework,
		ScopeID:  "cls_1",
		Filename: "huge.bin",
		Body:     oversized,
	}); !errors.Is(err, ErrFileTooLarge) {
		t.Fatalf("expected ErrFileTooLarge, got %v", err)
	}
}

func TestLocalStoragePathTraversalBlocked(t *testing.T) {
	ctx := context.Background()
	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	maliciousKeys := []string{
		"../secret.txt",
		"schools/../../etc/passwd",
		"/etc/passwd",
		"schools/a/..\\..\\secret.txt",
		"schools/a/\x00evil.txt",
		"schools/a/./b.txt",
		"schools/a//b.txt",
		"C:/Windows/System32/drivers/etc/hosts",
	}

	for _, key := range maliciousKeys {
		if _, err := store.Put(ctx, key, []byte("x"), "text/plain", "x.txt"); !errors.Is(err, ErrPathTraversal) {
			t.Errorf("Put(%q): expected ErrPathTraversal, got %v", key, err)
		}
		if _, err := store.Get(ctx, key); !errors.Is(err, ErrPathTraversal) {
			t.Errorf("Get(%q): expected ErrPathTraversal, got %v", key, err)
		}
		if err := store.Delete(ctx, key); !errors.Is(err, ErrPathTraversal) {
			t.Errorf("Delete(%q): expected ErrPathTraversal, got %v", key, err)
		}
	}

	// Symlink escape test
	outsideDir := t.TempDir()
	outsideFile := filepath.Join(outsideDir, "outside.txt")
	if err := os.WriteFile(outsideFile, []byte("secret"), 0o600); err != nil {
		t.Fatalf("write outside file: %v", err)
	}
	symlinkPath := filepath.Join(store.BaseDir(), "escape-link.txt")
	if err := os.Symlink(outsideFile, symlinkPath); err != nil {
		t.Fatalf("create symlink: %v", err)
	}
	if _, err := store.Get(ctx, "escape-link.txt"); !errors.Is(err, ErrPathTraversal) {
		t.Fatalf("Get via symlink escape: expected ErrPathTraversal, got %v", err)
	}
}
