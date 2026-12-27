package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type inMemoryDocReadStore struct {
	mu                  sync.Mutex
	docs                map[string]*repository.TextbookDocumentItem
	chunksByDoc         map[string][]repository.DocumentChunkItem
	annotationsByDoc    map[string][]repository.DocumentAnnotationItem
	fullListCalls       int
	filteredListCalls   int
	countCalls          int
	metadataCalls       int
	annotationsCalls    int
}

func (m *inMemoryDocReadStore) GetDocumentByID(_ context.Context, docID string) (*repository.TextbookDocumentItem, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.metadataCalls++
	doc, ok := m.docs[docID]
	if !ok || doc == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Document not found")
	}
	cp := *doc
	return &cp, nil
}

func (m *inMemoryDocReadStore) ListDocumentChunks(_ context.Context, docID string) ([]repository.DocumentChunkItem, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.fullListCalls++
	src := m.chunksByDoc[docID]
	out := make([]repository.DocumentChunkItem, len(src))
	copy(out, src)
	return out, nil
}

func filterChunksInMemory(src []repository.DocumentChunkItem, q repository.DocumentChunksQuery) []repository.DocumentChunkItem {
	matched := make([]repository.DocumentChunkItem, 0, len(src))
	for _, ch := range src {
		if q.Page > 0 {
			if ch.PageNumber != q.Page {
				continue
			}
		} else {
			if q.PageStart > 0 && ch.PageNumber < q.PageStart {
				continue
			}
			if q.PageEnd > 0 && ch.PageNumber > q.PageEnd {
				continue
			}
		}
		matched = append(matched, ch)
	}
	if q.Offset > 0 {
		if q.Offset >= len(matched) {
			return []repository.DocumentChunkItem{}
		}
		matched = matched[q.Offset:]
	}
	if q.Limit > 0 && len(matched) > q.Limit {
		matched = matched[:q.Limit]
	}
	return matched
}

func (m *inMemoryDocReadStore) ListDocumentChunksFiltered(_ context.Context, docID string, q repository.DocumentChunksQuery) ([]repository.DocumentChunkItem, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.filteredListCalls++
	return filterChunksInMemory(m.chunksByDoc[docID], q), nil
}

func (m *inMemoryDocReadStore) CountDocumentChunks(_ context.Context, docID string, q repository.DocumentChunksQuery) (int, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.countCalls++
	return len(filterChunksInMemory(m.chunksByDoc[docID], repository.DocumentChunksQuery{
		Page:      q.Page,
		PageStart: q.PageStart,
		PageEnd:   q.PageEnd,
	})), nil
}

func (m *inMemoryDocReadStore) ListDocumentAnnotations(_ context.Context, docID string, _ *auth.AuthUser) ([]repository.DocumentAnnotationItem, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.annotationsCalls++
	src := m.annotationsByDoc[docID]
	out := make([]repository.DocumentAnnotationItem, len(src))
	copy(out, src)
	return out, nil
}

func makeSeededDocStore(pageCount int) *inMemoryDocReadStore {
	chunks := make([]repository.DocumentChunkItem, 0, pageCount)
	for p := 1; p <= pageCount; p++ {
		chunks = append(chunks, repository.DocumentChunkItem{
			ID:         fmt.Sprintf("chk_%03d", p),
			DocumentID: "doc_book_50",
			ChunkIndex: p - 1,
			PageNumber: p,
			Heading:    fmt.Sprintf("第 %d 页", p),
			Content:    fmt.Sprintf("第 %d 页正文：%s", p, strings.Repeat("核心概念推导与例题分析。", 20)),
		})
	}
	return &inMemoryDocReadStore{
		docs: map[string]*repository.TextbookDocumentItem{
			"doc_book_50": {
				ID:          "doc_book_50",
				SchoolID:    "school-a",
				UploaderID:  "teacher-a1",
				R2Key:       "schools/school-a/textbook-docs/teacher-a1/math.pdf",
				Filename:    "math.pdf",
				MimeType:    "application/pdf",
				SourceType:  "textbook",
				ParseStatus: "ready",
				PageCount:   pageCount,
			},
		},
		chunksByDoc: map[string][]repository.DocumentChunkItem{
			"doc_book_50": chunks,
		},
		annotationsByDoc: map[string][]repository.DocumentAnnotationItem{
			"doc_book_50": {},
		},
	}
}

func TestTextbookService_PagedChunks_And_CrossSchoolIsolation(t *testing.T) {
	store := makeSeededDocStore(50)
	svc := &TextbookService{docReadStore: store}

	studentA := &auth.AuthUser{ID: "stu-a1", Role: "student", SchoolID: "school-a"}
	studentB := &auth.AuthUser{ID: "stu-b1", Role: "student", SchoolID: "school-b"}

	// 1. Cross-school IDOR must be rejected with 403 FORBIDDEN on both chunks & detail
	if _, err := svc.ListDocumentChunks(context.Background(), studentB, "doc_book_50", repository.DocumentChunksQuery{Page: 1}); err == nil {
		t.Fatalf("expected 403 FORBIDDEN for cross-school student on ListDocumentChunks")
	} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
		t.Fatalf("expected 403 FORBIDDEN, got %v", err)
	}
	if _, err := svc.GetDocumentDetailWithOptions(context.Background(), studentB, "doc_book_50", DocumentDetailOptions{}); err == nil {
		t.Fatalf("expected 403 FORBIDDEN for cross-school student on GetDocumentDetailWithOptions")
	} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
		t.Fatalf("expected 403 FORBIDDEN, got %v", err)
	}

	// 2. Single-page fetch returns only the requested page and reports total chunkCount
	pageRes, err := svc.ListDocumentChunks(context.Background(), studentA, "doc_book_50", repository.DocumentChunksQuery{Page: 7})
	if err != nil {
		t.Fatalf("ListDocumentChunks(page=7) failed: %v", err)
	}
	if len(pageRes.Chunks) != 1 || pageRes.Chunks[0].PageNumber != 7 {
		t.Fatalf("expected 1 chunk for page 7, got %+v", pageRes.Chunks)
	}
	if pageRes.Total != 1 || pageRes.ChunkCount != 50 || pageRes.HasMore {
		t.Fatalf("unexpected pagination metadata: %+v", pageRes)
	}

	// 3. Page range + pagination (pageStart=10, pageEnd=15, limit=2, offset=1)
	rangeRes, err := svc.ListDocumentChunks(context.Background(), studentA, "doc_book_50", repository.DocumentChunksQuery{
		PageStart: 10,
		PageEnd:   15,
		Limit:     2,
		Offset:    1,
	})
	if err != nil {
		t.Fatalf("ListDocumentChunks(range) failed: %v", err)
	}
	if len(rangeRes.Chunks) != 2 || rangeRes.Chunks[0].PageNumber != 11 || rangeRes.Chunks[1].PageNumber != 12 {
		t.Fatalf("expected pages 11..12, got %+v", rangeRes.Chunks)
	}
	if rangeRes.Total != 6 || rangeRes.ChunkCount != 50 || !rangeRes.HasMore {
		t.Fatalf("unexpected range metadata: %+v", rangeRes)
	}

	// 4. Invalid pageStart > pageEnd returns 400
	if _, err := svc.ListDocumentChunks(context.Background(), studentA, "doc_book_50", repository.DocumentChunksQuery{
		PageStart: 20,
		PageEnd:   10,
	}); err == nil {
		t.Fatalf("expected 400 for pageStart > pageEnd")
	} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest {
		t.Fatalf("expected 400 BAD_REQUEST, got %v", err)
	}

	// 5. include_chunks=false returns empty chunks slice, chunkCount=50, and never triggers full ListDocumentChunks
	incFalse := false
	metaDetail, err := svc.GetDocumentDetailWithOptions(context.Background(), studentA, "doc_book_50", DocumentDetailOptions{
		IncludeChunks: &incFalse,
	})
	if err != nil {
		t.Fatalf("GetDocumentDetailWithOptions(include_chunks=false) failed: %v", err)
	}
	metaChunks, _ := metaDetail["chunks"].([]repository.DocumentChunkItem)
	if len(metaChunks) != 0 {
		t.Fatalf("expected 0 chunks when include_chunks=false, got %d", len(metaChunks))
	}
	if gotCount, _ := metaDetail["chunkCount"].(int); gotCount != 50 {
		t.Fatalf("expected chunkCount=50, got %v", metaDetail["chunkCount"])
	}
	if store.fullListCalls != 0 {
		t.Fatalf("expected 0 full ListDocumentChunks calls so far, got %d", store.fullListCalls)
	}

	// 6. Default no-option GetDocumentDetail remains backward compatible and returns all 50 chunks + chunkCount
	fullDetail, err := svc.GetDocumentDetail(context.Background(), studentA, "doc_book_50")
	if err != nil {
		t.Fatalf("GetDocumentDetail(default) failed: %v", err)
	}
	fullChunks, _ := fullDetail["chunks"].([]repository.DocumentChunkItem)
	if len(fullChunks) != 50 {
		t.Fatalf("expected 50 chunks for default backward-compatible call, got %d", len(fullChunks))
	}
	if gotCount, _ := fullDetail["chunkCount"].(int); gotCount != 50 {
		t.Fatalf("expected chunkCount=50 on default call, got %v", fullDetail["chunkCount"])
	}
}

func TestSubmitDocumentOCRPage_LightweightSinglePageResponse_And_ConcurrentRace(t *testing.T) {
	store := makeSeededDocStore(50)
	tbSvc := &TextbookService{docReadStore: store}
	reg := ai.NewRegistry(config.AIConfig{}, nil)
	aiSvc := NewAIService(reg, nil, nil, nil, tbSvc)
	aiSvc.saveOCRPageFn = func(_ context.Context, docID string, _ *string, pageNumber int, ocrText string) error {
		store.mu.Lock()
		defer store.mu.Unlock()
		chunks := store.chunksByDoc[docID]
		for i := range chunks {
			if chunks[i].PageNumber == pageNumber {
				chunks[i].Content = ocrText
				chunks[i].IsOCR = true
				break
			}
		}
		store.chunksByDoc[docID] = chunks
		return nil
	}

	teacherA := &auth.AuthUser{ID: "teacher-a1", Role: "teacher", SchoolID: "school-a"}
	teacherB := &auth.AuthUser{ID: "teacher-b1", Role: "teacher", SchoolID: "school-b"}

	// Cross-school teacher must be blocked with 403 before OCR write
	if _, err := aiSvc.SubmitDocumentOCRPage(context.Background(), teacherB, "doc_book_50", SubmitOCRPageInput{
		PageNumber:    12,
		ExtractedText: "跨校非法写入",
	}); err == nil {
		t.Fatalf("expected 403 for cross-school OCR write")
	} else if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
		t.Fatalf("expected 403 FORBIDDEN, got %v", err)
	}

	// Run concurrent OCR page submissions to verify race safety and O(1) response payload size
	var wg sync.WaitGroup
	errCh := make(chan error, 5)
	for p := 1; p <= 5; p++ {
		pageNum := p * 5
		wg.Add(1)
		go func(pn int) {
			defer wg.Done()
			res, err := aiSvc.SubmitDocumentOCRPage(context.Background(), teacherA, "doc_book_50", SubmitOCRPageInput{
				PageNumber:    pn,
				ExtractedText: fmt.Sprintf("第 %d 页 OCR 识别结果：勾股定理 $a^2+b^2=c^2$", pn),
			})
			if err != nil {
				errCh <- fmt.Errorf("page %d failed: %w", pn, err)
				return
			}
			chunks, ok := res["chunks"].([]repository.DocumentChunkItem)
			if !ok || len(chunks) != 1 || chunks[0].PageNumber != pn {
				errCh <- fmt.Errorf("page %d expected exactly 1 single-page chunk, got %#v", pn, res["chunks"])
				return
			}
			if _, ok := res["chunk"].(repository.DocumentChunkItem); !ok {
				errCh <- fmt.Errorf("page %d missing single chunk summary", pn)
				return
			}
			if count, _ := res["chunkCount"].(int); count != 50 {
				errCh <- fmt.Errorf("page %d expected chunkCount=50, got %v", pn, res["chunkCount"])
				return
			}
			encoded, err := json.Marshal(res)
			if err != nil {
				errCh <- fmt.Errorf("page %d marshal failed: %w", pn, err)
				return
			}
			// Payload must stay lightweight (well under 4KB instead of full 50-page book payload)
			if len(encoded) > 4096 {
				errCh <- fmt.Errorf("page %d OCR response payload too large: %d bytes", pn, len(encoded))
				return
			}
		}(pageNum)
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatal(err)
	}

	store.mu.Lock()
	fullCalls := store.fullListCalls
	annCalls := store.annotationsCalls
	store.mu.Unlock()
	if fullCalls != 0 {
		t.Fatalf("SubmitDocumentOCRPage must never call full ListDocumentChunks, got %d calls", fullCalls)
	}
	if annCalls != 0 {
		t.Fatalf("SubmitDocumentOCRPage must not load all annotations, got %d calls", annCalls)
	}
}
