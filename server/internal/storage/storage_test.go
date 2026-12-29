package storage

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"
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
		for i := range n {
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
	n := min(int64(len(dst)), p.remaining)
	for i := range n {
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
	for i := range 1000 {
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

func TestLocalStorageColdLoadConcurrencyAndDeltaConsistency(t *testing.T) {
	ctx := context.Background()
	baseDir := t.TempDir()

	// Seed disk state via a separate instance so the test instance starts completely cold.
	seeder, err := NewLocalStorage(baseDir)
	if err != nil {
		t.Fatalf("NewLocalStorage seeder: %v", err)
	}
	existingKeep := "schools/sch_a/lesson-materials/cls_1/100-keep.pdf"
	existingDelete := "schools/sch_a/lesson-materials/cls_1/101-delete.pdf"
	existingOverwrite := "schools/sch_a/lesson-materials/cls_1/102-overwrite.pdf"
	deleteThenPut := "schools/sch_a/homework/stu_1/103-del-put.pdf"
	for _, k := range []string{existingKeep, existingDelete, existingOverwrite, deleteThenPut} {
		if _, err := seeder.Put(ctx, k, []byte("initial"), "application/pdf", "initial.pdf"); err != nil {
			t.Fatalf("seed Put(%q): %v", k, err)
		}
	}

	store, err := NewLocalStorage(baseDir)
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	scanStarted := make(chan struct{})
	releaseScan := make(chan struct{})
	var hookOnce sync.Once
	store.testBeforeDiskScan = func() {
		hookOnce.Do(func() {
			close(scanStarted)
		})
		<-releaseScan
	}

	// Trigger multiple concurrent cold-start List calls (1 loader + 2 singleflight waiters).
	const listWaiters = 3
	listErrs := make(chan error, listWaiters)
	var listWG sync.WaitGroup
	for range listWaiters {
		listWG.Go(func() {
			_, err := store.List(ctx, BuildSchoolPrefix("sch_a"))
			listErrs <- err
		})
	}

	// Wait until the cold-start disk scan is actively in flight.
	select {
	case <-scanStarted:
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for cold-start disk scan to begin")
	}

	// Execute concurrent mutations and Head while cold-start disk scan is paused.
	// None of these may block on indexMu.
	concurrentPut := "schools/sch_a/homework/stu_2/200-new-put.pdf"
	putThenDelete := "schools/sch_a/homework/stu_2/201-put-del.pdf"
	var streamedKey string

	opsDone := make(chan error, 1)
	go func() {
		if _, err := store.Put(ctx, concurrentPut, []byte("new-put-data"), "application/pdf", "new-put.pdf"); err != nil {
			opsDone <- fmt.Errorf("concurrent Put: %w", err)
			return
		}
		if _, err := store.Put(ctx, existingOverwrite, []byte("updated-overwrite-payload"), "application/pdf", "updated.pdf"); err != nil {
			opsDone <- fmt.Errorf("concurrent overwrite Put: %w", err)
			return
		}
		streamSummary, err := store.UploadStream(ctx, UploadStreamInput{
			SchoolID:    "sch_a",
			Category:    CategoryLessonMaterials,
			ScopeID:     "cls_2",
			Filename:    "streamed-during-load.pdf",
			ContentType: "application/pdf",
			Body:        strings.NewReader("streamed-body"),
		})
		if err != nil {
			opsDone <- fmt.Errorf("concurrent UploadStream: %w", err)
			return
		}
		streamedKey = streamSummary.Key

		if err := store.Delete(ctx, existingDelete); err != nil {
			opsDone <- fmt.Errorf("concurrent Delete: %w", err)
			return
		}
		if _, err := store.Put(ctx, putThenDelete, []byte("temp"), "text/plain", "temp.txt"); err != nil {
			opsDone <- fmt.Errorf("putThenDelete Put: %w", err)
			return
		}
		if err := store.Delete(ctx, putThenDelete); err != nil {
			opsDone <- fmt.Errorf("putThenDelete Delete: %w", err)
			return
		}
		if err := store.Delete(ctx, deleteThenPut); err != nil {
			opsDone <- fmt.Errorf("deleteThenPut Delete: %w", err)
			return
		}
		if _, err := store.Put(ctx, deleteThenPut, []byte("recreated-payload"), "application/pdf", "recreated.pdf"); err != nil {
			opsDone <- fmt.Errorf("deleteThenPut Put: %w", err)
			return
		}

		// Head must succeed for both pre-existing and newly written keys without blocking.
		if meta, err := store.Head(ctx, existingKeep); err != nil || meta.Key != existingKeep {
			opsDone <- fmt.Errorf("Head(existingKeep) failed: meta=%+v err=%v", meta, err)
			return
		}
		if meta, err := store.Head(ctx, concurrentPut); err != nil || meta.Filename != "new-put.pdf" {
			opsDone <- fmt.Errorf("Head(concurrentPut) failed: meta=%+v err=%v", meta, err)
			return
		}
		opsDone <- nil
	}()

	select {
	case err := <-opsDone:
		if err != nil {
			close(releaseScan)
			t.Fatalf("concurrent operations during cold load failed: %v", err)
		}
	case <-time.After(2 * time.Second):
		close(releaseScan)
		t.Fatal("concurrent Put/UploadStream/Delete/Head blocked while cold-start index load was in flight")
	}

	// Unblock cold-start disk scan and wait for all List callers.
	close(releaseScan)
	listWG.Wait()
	close(listErrs)
	for err := range listErrs {
		if err != nil {
			t.Fatalf("concurrent cold List returned error: %v", err)
		}
	}

	// Verify final merged index reflects every delta accurately.
	all, err := store.List(ctx, "")
	if err != nil {
		t.Fatalf("final List failed: %v", err)
	}
	byKey := make(map[string]ObjectSummary, len(all))
	for i, item := range all {
		if i > 0 && all[i-1].Key >= item.Key {
			t.Fatalf("final List not strictly sorted at index %d: %q >= %q", i, all[i-1].Key, item.Key)
		}
		byKey[item.Key] = item
	}

	for _, mustExist := range []string{existingKeep, existingOverwrite, concurrentPut, streamedKey, deleteThenPut} {
		if _, ok := byKey[mustExist]; !ok {
			t.Errorf("expected key %q missing after cold load merge", mustExist)
		}
	}
	for _, mustNotExist := range []string{existingDelete, putThenDelete} {
		if _, ok := byKey[mustNotExist]; ok {
			t.Errorf("deleted key %q unexpectedly present after cold load merge", mustNotExist)
		}
	}
	if got := byKey[existingOverwrite]; got.Filename != "updated.pdf" || got.Size != int64(len("updated-overwrite-payload")) {
		t.Errorf("overwritten key has stale snapshot metadata: %+v", got)
	}
	if got := byKey[deleteThenPut]; got.Filename != "recreated.pdf" || got.Size != int64(len("recreated-payload")) {
		t.Errorf("delete-then-put key has unexpected metadata: %+v", got)
	}

	// High-concurrency race stress across all methods after index is loaded.
	var stressWG sync.WaitGroup
	for g := range 6 {
		stressWG.Add(1)
		go func(worker int) {
			defer stressWG.Done()
			for i := range 20 {
				k := fmt.Sprintf("schools/sch_race/homework/stu_%d/%03d-file.txt", worker, i)
				_, _ = store.Put(ctx, k, []byte("race-body"), "text/plain", "file.txt")
				_, _ = store.Head(ctx, k)
				_, _ = store.List(ctx, fmt.Sprintf("schools/sch_race/homework/stu_%d/", worker))
				_, _ = store.ListPrefixes(ctx, []string{"schools/sch_a/", "schools/sch_race/"})
				if i%2 == 0 {
					_ = store.Delete(ctx, k)
				}
			}
		}(g)
	}
	stressWG.Wait()
}

func TestLocalStoragePrefixLookupAndListPrefixesEdgeCases(t *testing.T) {
	ctx := context.Background()
	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}

	keys := []string{
		"schools/sch_a/announcements/cls_1/001-ann.pdf",
		"schools/sch_a/homework/stu_1/002-hw.pdf",
		"schools/sch_a/homework/stu_2/003-hw.pdf",
		"schools/sch_a/lesson-materials/cls_1/004-doc.pdf",
		"schools/sch_a2/homework/stu_1/005-other-school.pdf",
		"schools/sch_b/lesson-materials/cls_1/006-b.pdf",
	}
	for _, k := range keys {
		if _, err := store.Put(ctx, k, []byte("payload-"+k), "application/pdf", filepath.Base(k)); err != nil {
			t.Fatalf("Put(%q): %v", k, err)
		}
	}

	// 1. Empty prefix returns all keys in ascending order.
	all, err := store.List(ctx, "")
	if err != nil {
		t.Fatalf("List(''): %v", err)
	}
	if len(all) != len(keys) {
		t.Fatalf("List('') len=%d, want %d", len(all), len(keys))
	}
	for i, want := range keys {
		if all[i].Key != want {
			t.Fatalf("List('')[%d]=%q, want %q", i, all[i].Key, want)
		}
	}

	// 2. Trailing slash vs prefix without slash (sch_a vs sch_a2 boundary).
	withSlash, err := store.List(ctx, "schools/sch_a/")
	if err != nil {
		t.Fatalf("List(sch_a/): %v", err)
	}
	if len(withSlash) != 4 {
		t.Fatalf("List(sch_a/) len=%d, want 4: %+v", len(withSlash), withSlash)
	}
	withoutSlash, err := store.List(ctx, "schools/sch_a")
	if err != nil {
		t.Fatalf("List(sch_a): %v", err)
	}
	if len(withoutSlash) != 5 {
		t.Fatalf("List(sch_a) len=%d, want 5 (including sch_a2): %+v", len(withoutSlash), withoutSlash)
	}

	// 3. Partial segment prefix and leading slash normalization.
	partial, err := store.List(ctx, "/schools/sch_a/less")
	if err != nil {
		t.Fatalf("List(partial): %v", err)
	}
	if len(partial) != 1 || partial[0].Key != keys[3] {
		t.Fatalf("List(partial)=%+v, want [%s]", partial, keys[3])
	}

	// 4. Non-existent prefix returns non-nil empty slice.
	none, err := store.List(ctx, "schools/sch_zzz/")
	if err != nil || none == nil || len(none) != 0 {
		t.Fatalf("List(missing): got %#v err=%v", none, err)
	}

	// 5. ListPrefixes: empty input, duplicates, unsorted, overlapping/nested prefixes, and "" wildcard.
	emptyRes, err := store.ListPrefixes(ctx, nil)
	if err != nil || emptyRes == nil || len(emptyRes) != 0 {
		t.Fatalf("ListPrefixes(nil): got %#v err=%v", emptyRes, err)
	}

	batch, err := store.ListPrefixes(ctx, []string{
		"schools/sch_a/lesson-materials/cls_1/",
		"schools/sch_a/homework/stu_1/",
		"schools/sch_a/homework/stu_1/",      // duplicate
		"/schools/sch_a/announcements/",      // leading slash
		"schools/sch_a/announcements/cls_1/", // covered by shorter prefix above
		"schools/sch_missing/",
	})
	if err != nil {
		t.Fatalf("ListPrefixes: %v", err)
	}
	wantBatch := []string{keys[0], keys[1], keys[3]}
	gotBatch := make([]string, len(batch))
	for i, it := range batch {
		gotBatch[i] = it.Key
	}
	if !slices.Equal(gotBatch, wantBatch) {
		t.Fatalf("ListPrefixes keys=%v, want %v", gotBatch, wantBatch)
	}

	wildcard, err := store.ListPrefixes(ctx, []string{"schools/sch_b/", ""})
	if err != nil || len(wildcard) != len(keys) {
		t.Fatalf("ListPrefixes with empty prefix: len=%d err=%v", len(wildcard), err)
	}

	if _, err := store.ListPrefixes(ctx, []string{"schools/sch_a/", "../escape"}); !errors.Is(err, ErrPathTraversal) {
		t.Fatalf("ListPrefixes path traversal: expected ErrPathTraversal, got %v", err)
	}

	// 6. prefixUpperBound boundary cases.
	if upper, ok := prefixUpperBound("\xff"); ok || upper != "" {
		t.Fatalf("prefixUpperBound(0xff) = (%q, %v), want ('', false)", upper, ok)
	}
	if upper, ok := prefixUpperBound("a\xff"); !ok || upper != "b" {
		t.Fatalf("prefixUpperBound(a\\xff) = (%q, %v), want ('b', true)", upper, ok)
	}

	// 7. Head metadata & external deletion eviction.
	meta, err := store.Head(ctx, keys[0])
	if err != nil || meta.Key != keys[0] || meta.Filename != "001-ann.pdf" {
		t.Fatalf("Head existing failed: meta=%+v err=%v", meta, err)
	}
	if _, err := store.Head(ctx, "schools/sch_a/missing.pdf"); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Head missing: expected ErrNotFound, got %v", err)
	}
	if _, err := store.Head(ctx, "../secret"); !errors.Is(err, ErrPathTraversal) {
		t.Fatalf("Head traversal: expected ErrPathTraversal, got %v", err)
	}
	if _, err := store.Head(ctx, keys[0]+metaFileSuffix); !errors.Is(err, ErrInvalidKey) {
		t.Fatalf("Head meta sidecar: expected ErrInvalidKey, got %v", err)
	}

	extPath := filepath.Join(store.BaseDir(), filepath.FromSlash(keys[2]))
	if err := os.Remove(extPath); err != nil {
		t.Fatalf("os.Remove external: %v", err)
	}
	if _, err := store.Head(ctx, keys[2]); !errors.Is(err, ErrNotFound) {
		t.Fatalf("Head externally deleted: expected ErrNotFound, got %v", err)
	}
	afterEvict, err := store.List(ctx, "schools/sch_a/homework/")
	if err != nil || len(afterEvict) != 1 || afterEvict[0].Key != keys[1] {
		t.Fatalf("expected evicted key removed from sorted index, got %+v err=%v", afterEvict, err)
	}
}

func BenchmarkLocalStorageListNarrowPrefix(b *testing.B) {
	ctx := context.Background()
	store, err := NewLocalStorage(b.TempDir())
	if err != nil {
		b.Fatalf("NewLocalStorage: %v", err)
	}
	for i := range 1000 {
		school := fmt.Sprintf("sch_%02d", i%5)
		cls := fmt.Sprintf("cls_%02d", i%20)
		key := BuildStorageKey(school, CategoryLessonMaterials, cls, "slide.pdf", int64(1700000000000+i))
		if _, err := store.Put(ctx, key, []byte("mock-pdf"), "application/pdf", "slide.pdf"); err != nil {
			b.Fatalf("Put: %v", err)
		}
	}
	prefix := "schools/sch_00/lesson-materials/cls_00/"
	if _, err := store.List(ctx, prefix); err != nil {
		b.Fatalf("List warmup: %v", err)
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		items, err := store.List(ctx, prefix)
		if err != nil || len(items) != 50 {
			b.Fatalf("List narrow prefix failed: len=%d err=%v", len(items), err)
		}
	}
}

func BenchmarkLocalStorageListPrefixes(b *testing.B) {
	ctx := context.Background()
	store, err := NewLocalStorage(b.TempDir())
	if err != nil {
		b.Fatalf("NewLocalStorage: %v", err)
	}
	for i := range 1000 {
		school := fmt.Sprintf("sch_%02d", i%5)
		scope := fmt.Sprintf("cls_%02d", i%20)
		cat := CategoryLessonMaterials
		if i%2 == 0 {
			cat = CategoryHomework
			scope = fmt.Sprintf("stu_%02d", i%20)
		}
		key := BuildStorageKey(school, cat, scope, "doc.pdf", int64(1700000000000+i))
		if _, err := store.Put(ctx, key, []byte("mock"), "application/pdf", "doc.pdf"); err != nil {
			b.Fatalf("Put: %v", err)
		}
	}
	prefixes := make([]string, 0, 10)
	for i := range 5 {
		prefixes = append(prefixes, fmt.Sprintf("schools/sch_00/lesson-materials/cls_%02d/", i))
		prefixes = append(prefixes, fmt.Sprintf("schools/sch_00/homework/stu_%02d/", i))
	}
	if _, err := store.ListPrefixes(ctx, prefixes); err != nil {
		b.Fatalf("ListPrefixes warmup: %v", err)
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		if _, err := store.ListPrefixes(ctx, prefixes); err != nil {
			b.Fatalf("ListPrefixes: %v", err)
		}
	}
}

func BenchmarkLocalStorageHead(b *testing.B) {
	ctx := context.Background()
	store, err := NewLocalStorage(b.TempDir())
	if err != nil {
		b.Fatalf("NewLocalStorage: %v", err)
	}
	key := "schools/sch_01/lesson-materials/cls_01/1700000000000-slide.pdf"
	if _, err := store.Put(ctx, key, []byte("mock-pdf-body"), "application/pdf", "slide.pdf"); err != nil {
		b.Fatalf("Put: %v", err)
	}
	if _, err := store.List(ctx, ""); err != nil {
		b.Fatalf("List warmup: %v", err)
	}

	b.ReportAllocs()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		meta, err := store.Head(ctx, key)
		if err != nil || meta == nil {
			b.Fatalf("Head: %v", err)
		}
	}
}

type failingReader struct {
	prefix []byte
	sent   bool
	err    error
}

func (f *failingReader) Read(dst []byte) (int, error) {
	if !f.sent && len(f.prefix) > 0 {
		f.sent = true
		n := copy(dst, f.prefix)
		return n, nil
	}
	return 0, f.err
}

func TestLocalStoragePutEmptyBytesAndRawFilename(t *testing.T) {
	ctx := context.Background()
	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	key := "schools/sch_01/homework/cls_1/empty-marker.bin"
	rawFilename := "实验 报告 (空).bin"
	summary, err := store.Put(ctx, key, []byte{}, "", rawFilename)
	if err != nil {
		t.Fatalf("Put empty bytes failed: %v", err)
	}
	if summary.Size != 0 {
		t.Fatalf("summary.Size = %d, want 0", summary.Size)
	}
	if summary.ContentType != "application/octet-stream" {
		t.Fatalf("summary.ContentType = %q, want application/octet-stream", summary.ContentType)
	}
	if summary.Filename != rawFilename {
		t.Fatalf("summary.Filename = %q, want raw filename %q", summary.Filename, rawFilename)
	}

	obj, err := store.Get(ctx, key)
	if err != nil {
		t.Fatalf("Get empty object failed: %v", err)
	}
	if len(obj.Body) != 0 || obj.Size != 0 {
		t.Fatalf("expected empty body, got len=%d size=%d", len(obj.Body), obj.Size)
	}
	if obj.Filename != rawFilename || obj.ContentType != "application/octet-stream" {
		t.Fatalf("unexpected persisted metadata: %+v", obj)
	}
	assertNoTempUploadFiles(t, store.BaseDir())
}

func TestLocalStoragePutStreamUnlimitedAndPrefixCheck(t *testing.T) {
	ctx := context.Background()
	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	// 1. Unlimited mode (maxBytes <= 0) writes multi-chunk payload and preserves raw filename.
	unlimitedKey := "builtin-textbooks/unlimited_book.pdf"
	payload := append([]byte("%PDF-1.7\n"), bytes.Repeat([]byte("A"), 96*1024)...)
	rawFilename := "九年级 数学 上册.pdf"
	summary, err := store.PutStream(
		ctx,
		unlimitedKey,
		bytes.NewReader(payload),
		0,
		"",
		rawFilename,
		func(sample []byte) error {
			if !bytes.HasPrefix(sample, []byte("%PDF-")) {
				return errors.New("not a pdf")
			}
			return nil
		},
	)
	if err != nil {
		t.Fatalf("PutStream unlimited failed: %v", err)
	}
	if summary.Size != int64(len(payload)) {
		t.Fatalf("summary.Size = %d, want %d", summary.Size, len(payload))
	}
	if summary.Filename != rawFilename {
		t.Fatalf("summary.Filename = %q, want %q", summary.Filename, rawFilename)
	}
	if summary.ContentType != "application/pdf" {
		t.Fatalf("summary.ContentType = %q, want application/pdf", summary.ContentType)
	}
	assertNoTempUploadFiles(t, store.BaseDir())

	// Seed an existing object to verify failed prefixCheck does not overwrite target or metadata.
	existingKey := "builtin-textbooks/existing_book.pdf"
	existingPayload := []byte("%PDF-1.4 original-content")
	if _, err := store.Put(ctx, existingKey, existingPayload, "application/pdf", "orig.pdf"); err != nil {
		t.Fatalf("seed Put failed: %v", err)
	}
	// Warm up index to also verify index is not mutated on failure.
	if _, err := store.List(ctx, ""); err != nil {
		t.Fatalf("List warmup failed: %v", err)
	}

	errBadMagic := errors.New("invalid magic header")
	rejectMagic := func(sample []byte) error {
		if !bytes.HasPrefix(sample, []byte("%PDF-")) {
			return errBadMagic
		}
		return nil
	}

	// 2. prefixCheck rejection for stream >= 5 bytes.
	if _, err := store.PutStream(
		ctx,
		existingKey,
		strings.NewReader("<html>not a pdf</html>"),
		1024,
		"application/pdf",
		"bad.pdf",
		rejectMagic,
	); !errors.Is(err, errBadMagic) {
		t.Fatalf("PutStream bad magic (>=5B): expected %v, got %v", errBadMagic, err)
	}

	// 3. prefixCheck rejection for short stream (< 5 bytes) via EOF fallback.
	if _, err := store.PutStream(
		ctx,
		existingKey,
		strings.NewReader("abc"),
		1024,
		"application/pdf",
		"short.pdf",
		rejectMagic,
	); !errors.Is(err, errBadMagic) {
		t.Fatalf("PutStream bad magic (<5B EOF fallback): expected %v, got %v", errBadMagic, err)
	}

	// 4. Verify existing object, metadata, index, and temp files remain untouched.
	got, err := store.Get(ctx, existingKey)
	if err != nil {
		t.Fatalf("Get existing after rejected PutStream: %v", err)
	}
	if !bytes.Equal(got.Body, existingPayload) || got.Filename != "orig.pdf" {
		t.Fatalf("existing object was unexpectedly mutated: body=%q filename=%q", got.Body, got.Filename)
	}
	head, err := store.Head(ctx, existingKey)
	if err != nil || head.Filename != "orig.pdf" || head.Size != int64(len(existingPayload)) {
		t.Fatalf("existing index/head entry was unexpectedly mutated: %+v err=%v", head, err)
	}

	// 5. Rejecting on a brand-new key leaves neither target file, sidecar, nor index entry.
	rejectedNewKey := "builtin-textbooks/rejected_new.pdf"
	if _, err := store.PutStream(
		ctx,
		rejectedNewKey,
		strings.NewReader("bad"),
		1024,
		"application/pdf",
		"rejected.pdf",
		rejectMagic,
	); !errors.Is(err, errBadMagic) {
		t.Fatalf("PutStream rejected new key: expected %v, got %v", errBadMagic, err)
	}
	if _, err := store.Head(ctx, rejectedNewKey); !errors.Is(err, ErrNotFound) {
		t.Fatalf("expected ErrNotFound for rejected new key, got %v", err)
	}
	metaPath := filepath.Join(store.BaseDir(), filepath.FromSlash(rejectedNewKey)) + metaFileSuffix
	if _, err := os.Stat(metaPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("expected no sidecar file for rejected key, stat err=%v", err)
	}

	// 6. Nil reader and empty stream return ErrEmptyFile without calling prefixCheck.
	prefixCalled := false
	if _, err := store.PutStream(ctx, rejectedNewKey, nil, 0, "", "", func([]byte) error {
		prefixCalled = true
		return nil
	}); !errors.Is(err, ErrEmptyFile) {
		t.Fatalf("PutStream nil reader: expected ErrEmptyFile, got %v", err)
	}
	if _, err := store.PutStream(ctx, rejectedNewKey, bytes.NewReader(nil), 0, "", "", func([]byte) error {
		prefixCalled = true
		return nil
	}); !errors.Is(err, ErrEmptyFile) {
		t.Fatalf("PutStream empty reader: expected ErrEmptyFile, got %v", err)
	}
	if prefixCalled {
		t.Fatalf("prefixCheck should not be called for nil or empty streams")
	}
	assertNoTempUploadFiles(t, store.BaseDir())
}

func TestLocalStorageStreamReadErrorPrefixes(t *testing.T) {
	ctx := context.Background()
	store, err := NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	underlyingErr := errors.New("simulated network reset")

	_, uploadErr := store.UploadStream(ctx, UploadStreamInput{
		SchoolID: "sch_01",
		Category: CategoryHomework,
		ScopeID:  "cls_1",
		Filename: "broken.txt",
		Body:     &failingReader{prefix: []byte("partial"), err: underlyingErr},
	})
	if uploadErr == nil {
		t.Fatal("UploadStream expected error, got nil")
	}
	if !errors.Is(uploadErr, underlyingErr) {
		t.Fatalf("UploadStream error should wrap underlyingErr, got: %v", uploadErr)
	}
	if !strings.HasPrefix(uploadErr.Error(), "read upload stream:") {
		t.Fatalf("UploadStream error prefix = %q, want prefix %q", uploadErr.Error(), "read upload stream:")
	}

	_, putStreamErr := store.PutStream(
		ctx,
		"builtin-textbooks/broken.pdf",
		&failingReader{prefix: []byte("%PDF-1.7"), err: underlyingErr},
		1024,
		"application/pdf",
		"broken.pdf",
		nil,
	)
	if putStreamErr == nil {
		t.Fatal("PutStream expected error, got nil")
	}
	if !errors.Is(putStreamErr, underlyingErr) {
		t.Fatalf("PutStream error should wrap underlyingErr, got: %v", putStreamErr)
	}
	if !strings.HasPrefix(putStreamErr.Error(), "read stream:") {
		t.Fatalf("PutStream error prefix = %q, want prefix %q", putStreamErr.Error(), "read stream:")
	}

	assertNoTempUploadFiles(t, store.BaseDir())
}
