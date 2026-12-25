package storage

import (
	"bytes"
	"context"
	"errors"
	"io"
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

func TestLocalStoragePrefixPruningAndIndexConsistency(t *testing.T) {
	ctx := context.Background()
	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	keys := []string{
		"schools/sch_a/lesson-materials/cls_1/doc1.pdf",
		"schools/sch_a/homework/cls_1/hw1.txt",
		"schools/sch_b/lesson-materials/cls_2/doc2.pdf",
	}
	for _, k := range keys {
		if _, err := store.Put(ctx, k, []byte("content-"+k), "text/plain", filepath.Base(k)); err != nil {
			t.Fatalf("Put(%q) failed: %v", k, err)
		}
	}

	// Verify deepest start dir calculation
	gotStart := store.computeWalkStartDir("schools/sch_a/lesson-materials/")
	wantStart := filepath.Join(store.BaseDir(), "schools", "sch_a", "lesson-materials")
	if gotStart != wantStart {
		t.Fatalf("computeWalkStartDir = %q, want %q", gotStart, wantStart)
	}
	gotPartial := store.computeWalkStartDir("schools/sch_a/less")
	wantPartial := filepath.Join(store.BaseDir(), "schools", "sch_a")
	if gotPartial != wantPartial {
		t.Fatalf("computeWalkStartDir(partial) = %q, want %q", gotPartial, wantPartial)
	}

	// Verify listFromDisk with prefix pruning
	pruned, err := store.listFromDisk("schools/sch_a/lesson-materials/")
	if err != nil {
		t.Fatalf("listFromDisk failed: %v", err)
	}
	if len(pruned) != 1 || pruned[0].Key != keys[0] {
		t.Fatalf("unexpected pruned list: %+v", pruned)
	}

	// Verify non-existent prefix returns empty slice without error
	empty, err := store.listFromDisk("schools/sch_missing/")
	if err != nil || len(empty) != 0 {
		t.Fatalf("expected empty list for missing prefix, got len=%d err=%v", len(empty), err)
	}

	// Verify List cold-loads index and returns school-scoped items
	schA, err := store.List(ctx, BuildSchoolPrefix("sch_a"))
	if err != nil {
		t.Fatalf("List(sch_a) failed: %v", err)
	}
	if len(schA) != 2 {
		t.Fatalf("expected 2 items for sch_a, got %d: %+v", len(schA), schA)
	}

	// Verify Put and UploadStream update the loaded index immediately
	streamSummary, err := store.UploadStream(ctx, UploadStreamInput{
		SchoolID:    "sch_a",
		Category:    CategoryHomework,
		ScopeID:     "cls_1",
		Filename:    "streamed.txt",
		ContentType: "text/plain",
		Body:        strings.NewReader("streamed payload"),
	})
	if err != nil {
		t.Fatalf("UploadStream failed: %v", err)
	}
	schA, err = store.List(ctx, BuildSchoolPrefix("sch_a"))
	if err != nil || len(schA) != 3 {
		t.Fatalf("expected 3 items for sch_a after UploadStream, got %d err=%v", len(schA), err)
	}

	// Verify Delete removes from index immediately
	if err := store.Delete(ctx, keys[1]); err != nil {
		t.Fatalf("Delete failed: %v", err)
	}
	schA, err = store.List(ctx, BuildSchoolPrefix("sch_a"))
	if err != nil || len(schA) != 2 {
		t.Fatalf("expected 2 items for sch_a after Delete, got %d err=%v", len(schA), err)
	}

	// Verify external disk deletion is evicted when Open returns ErrNotFound
	extPath := filepath.Join(store.BaseDir(), filepath.FromSlash(streamSummary.Key))
	if err := os.Remove(extPath); err != nil {
		t.Fatalf("external os.Remove failed: %v", err)
	}
	if _, _, err := store.Open(ctx, streamSummary.Key); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound on externally deleted file, got %v", err)
	}
	schA, err = store.List(ctx, BuildSchoolPrefix("sch_a"))
	if err != nil || len(schA) != 1 {
		t.Fatalf("expected stale index entry to be evicted after Open ErrNotFound, got %d items: %+v", len(schA), schA)
	}

	// Verify List blocks path traversal
	if _, err := store.List(ctx, "../secret"); !errors.Is(err, ErrPathTraversal) {
		t.Fatalf("expected ErrPathTraversal on List('../secret'), got %v", err)
	}
}

func TestLocalStorageUploadStreamAndOpenLargeFile(t *testing.T) {
	ctx := context.Background()
	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	// 1. Empty stream rejected without leaving temp files
	if _, err := store.UploadStream(ctx, UploadStreamInput{
		SchoolID: "sch_01",
		Category: CategoryHomework,
		ScopeID:  "cls_1",
		Filename: "empty.txt",
		Body:     bytes.NewReader(nil),
	}); !errors.Is(err, ErrEmptyFile) {
		t.Fatalf("expected ErrEmptyFile, got %v", err)
	}

	// 2. Oversized stream (25MB + 1B for textbook-docs) rejected and no orphan .upload-* left behind
	oversizedReader := &patternReader{remaining: MaxTextbookDocUploadBytes + 1, b: 'A'}
	if _, err := store.UploadStream(ctx, UploadStreamInput{
		SchoolID: "sch_01",
		Category: CategoryTextbookDocs,
		ScopeID:  "tb_1",
		Filename: "too-big.pdf",
		Body:     oversizedReader,
	}); !errors.Is(err, ErrFileTooLarge) {
		t.Fatalf("expected ErrFileTooLarge for 25MB+1B, got %v", err)
	}
	assertNoTempUploadFiles(t, store.BaseDir())

	// 3. Exact 25MB streaming upload & streaming Open verification
	payloadSize := MaxTextbookDocUploadBytes
	summary, err := store.UploadStream(ctx, UploadStreamInput{
		SchoolID:    "sch_01",
		Category:    CategoryTextbookDocs,
		ScopeID:     "tb_1",
		Filename:    "textbook-25mb.pdf",
		ContentType: "", // test 512-byte sniffing fallback
		Body:        &patternReader{remaining: payloadSize, b: 'Z'},
	})
	if err != nil {
		t.Fatalf("UploadStream 25MB failed: %v", err)
	}
	if summary.Size != payloadSize {
		t.Fatalf("expected size %d, got %d", payloadSize, summary.Size)
	}
	if summary.ContentType == "" {
		t.Fatalf("expected sniffed content type, got empty")
	}

	rc, openSummary, err := store.Open(ctx, summary.Key)
	if err != nil {
		t.Fatalf("Open 25MB failed: %v", err)
	}
	defer func() { _ = rc.Close() }()
	if openSummary.Size != payloadSize {
		t.Fatalf("Open summary size = %d, want %d", openSummary.Size, payloadSize)
	}

	var totalRead int64
	buf := make([]byte, 32*1024)
	for {
		n, rerr := rc.Read(buf)
		for i := 0; i < n; i++ {
			if buf[i] != 'Z' {
				t.Fatalf("unexpected byte at offset %d: got %q, want 'Z'", totalRead+int64(i), buf[i])
			}
		}
		totalRead += int64(n)
		if rerr != nil {
			break
		}
	}
	if totalRead != payloadSize {
		t.Fatalf("streamed read bytes = %d, want %d", totalRead, payloadSize)
	}
	assertNoTempUploadFiles(t, store.BaseDir())
}

type patternReader struct {
	remaining int64
	b         byte
}

func (p *patternReader) Read(dst []byte) (int, error) {
	if p.remaining <= 0 {
		return 0, io.EOF
	}
	n := int64(len(dst))
	if n > p.remaining {
		n = p.remaining
	}
	for i := int64(0); i < n; i++ {
		dst[i] = p.b
	}
	p.remaining -= n
	if p.remaining == 0 {
		return int(n), io.EOF
	}
	return int(n), nil
}

func assertNoTempUploadFiles(t *testing.T, baseDir string) {
	t.Helper()
	err := filepath.WalkDir(baseDir, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if !d.IsDir() && strings.HasPrefix(d.Name(), ".upload-") {
			t.Errorf("found orphan temp upload file: %s", path)
		}
		return nil
	})
	if err != nil {
		t.Fatalf("walk baseDir for temp files: %v", err)
	}
}

func BenchmarkLocalStorageList(b *testing.B) {
	ctx := context.Background()
	store, err := NewLocalStorage(b.TempDir())
	if err != nil {
		b.Fatalf("NewLocalStorage: %v", err)
	}
	for i := 0; i < 1000; i++ {
		school := "sch_01"
		if i%5 != 0 {
			school = "sch_0" + string(rune('2'+i%4))
		}
		key := BuildStorageKey(school, CategoryLessonMaterials, "cls_1", "slide.pdf", int64(1700000000000+i))
		if _, err := store.Put(ctx, key, []byte("mock-pdf"), "application/pdf", "slide.pdf"); err != nil {
			b.Fatalf("Put: %v", err)
		}
	}
	// Warm up cold load once
	if _, err := store.List(ctx, BuildSchoolPrefix("sch_01")); err != nil {
		b.Fatalf("List warmup: %v", err)
	}

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		items, err := store.List(ctx, BuildSchoolPrefix("sch_01"))
		if err != nil || len(items) != 200 {
			b.Fatalf("List failed: len=%d err=%v", len(items), err)
		}
	}
}

func BenchmarkStreamingUploadDownload(b *testing.B) {
	ctx := context.Background()
	store, err := NewLocalStorage(b.TempDir())
	if err != nil {
		b.Fatalf("NewLocalStorage: %v", err)
	}
	buf := make([]byte, 32*1024)

	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		summary, err := store.UploadStream(ctx, UploadStreamInput{
			SchoolID:    "sch_01",
			Category:    CategoryTextbookDocs,
			ScopeID:     "tb_bench",
			Filename:    "bench-25mb.pdf",
			ContentType: "application/pdf",
			Body:        &patternReader{remaining: MaxTextbookDocUploadBytes, b: 'X'},
		})
		if err != nil {
			b.Fatalf("UploadStream: %v", err)
		}
		rc, _, err := store.Open(ctx, summary.Key)
		if err != nil {
			b.Fatalf("Open: %v", err)
		}
		for {
			_, rerr := rc.Read(buf)
			if rerr != nil {
				break
			}
		}
		_ = rc.Close()
		_ = store.Delete(ctx, summary.Key)
	}
}
