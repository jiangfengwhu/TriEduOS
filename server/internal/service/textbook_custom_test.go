package service

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type stubCustomPDFSourceFinder struct {
	src *repository.TextbookPDFSource
}

func (f *stubCustomPDFSourceFinder) GetTextbookPDFSource(_ context.Context, _ string) (*repository.TextbookPDFSource, error) {
	if f.src == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
	}
	return f.src, nil
}

func TestExtractOutlineHeuristicFromChunks_DetectsChineseTOCAndFallback(t *testing.T) {
	chunks := []PreparsedChunkInput{
		{
			PageNumber: 1,
			Heading:    "目录",
			Content: "目录\n" +
				"第1章 集合与常用逻辑用语 ...... 3\n" +
				"1.1 集合的概念 ...... 4\n" +
				"1.2 集合间的基本关系 ...... 9\n" +
				"第2章 一元二次函数、方程和不等式 ...... 18\n",
		},
	}

	outline := ExtractOutlineHeuristicFromChunks(chunks, "高二校本数学", 60)
	if len(outline) != 4 {
		t.Fatalf("expected 4 outline entries, got %d: %+v", len(outline), outline)
	}
	if outline[0].Level != 0 || outline[0].PageNumber != 3 {
		t.Fatalf("unexpected first unit outline: %+v", outline[0])
	}
	if outline[1].Level != 1 || outline[1].PageNumber != 4 {
		t.Fatalf("unexpected first section outline: %+v", outline[1])
	}
	if outline[3].Level != 0 || outline[3].PageNumber != 18 {
		t.Fatalf("unexpected second unit outline: %+v", outline[3])
	}

	// Empty / scanned PDF degrades gracefully to a single default chapter.
	fallback := ExtractOutlineHeuristicFromChunks(nil, "小学二年级校本语文", 24)
	if len(fallback) != 1 || fallback[0].Title != "小学二年级校本语文" || fallback[0].PageNumber != 1 {
		t.Fatalf("unexpected fallback outline: %+v", fallback)
	}
}

func TestNormalizeOutlineToChapters_TwoLevelTreeAndPageRanges(t *testing.T) {
	outline := []DocumentOutlineItem{
		{Title: "第1章 空间向量与立体几何", PageNumber: 1, Level: 0},
		{Title: "1.1 空间向量及其运算", PageNumber: 2, Level: 1},
		{Title: "1.2 空间向量基本定理", PageNumber: 12, Level: 1},
		{Title: "第2章 直线和圆的方程", PageNumber: 25, Level: 0},
	}

	rows := NormalizeOutlineToChapters("tb_custom_h11_math", outline, 50)
	if len(rows) != 4 {
		t.Fatalf("expected 4 chapter rows, got %d", len(rows))
	}

	u1, s1, s2, u2 := rows[0], rows[1], rows[2], rows[3]
	if u1.NodeType != "unit" || u1.ParentID != nil || u1.Code != "第1章" || u1.TitleZh != "空间向量与立体几何" {
		t.Fatalf("unexpected unit 1: %+v", u1)
	}
	if u1.StartPage == nil || *u1.StartPage != 1 || u1.EndPage == nil || *u1.EndPage != 24 {
		t.Fatalf("expected unit 1 pages 1..24, got %v..%v", u1.StartPage, u1.EndPage)
	}
	if s1.NodeType != "section" || s1.ParentID == nil || *s1.ParentID != u1.ID {
		t.Fatalf("expected section 1 parent=%q, got %+v", u1.ID, s1)
	}
	if s1.StartPage == nil || *s1.StartPage != 2 || s1.EndPage == nil || *s1.EndPage != 11 {
		t.Fatalf("expected section 1 pages 2..11, got %v..%v", s1.StartPage, s1.EndPage)
	}
	if s2.NodeType != "section" || s2.ParentID == nil || *s2.ParentID != u1.ID {
		t.Fatalf("expected section 2 parent=%q, got %+v", u1.ID, s2)
	}
	if s2.StartPage == nil || *s2.StartPage != 12 || s2.EndPage == nil || *s2.EndPage != 24 {
		t.Fatalf("expected section 2 pages 12..24, got %v..%v", s2.StartPage, s2.EndPage)
	}
	if u2.NodeType != "unit" || u2.StartPage == nil || *u2.StartPage != 25 || u2.EndPage == nil || *u2.EndPage != 50 {
		t.Fatalf("expected unit 2 pages 25..50, got %v..%v", u2.StartPage, u2.EndPage)
	}
}

func TestAssignChapterIDsToChunkRows_PopulatesChapterIDForRAG(t *testing.T) {
	u1Start, u1End := 1, 10
	s1Start, s1End := 3, 7
	u2Start, u2End := 11, 20
	u1ID := "ch_custom_u1"

	chapters := []repository.TextbookChapter{
		{ID: u1ID, NodeType: "unit", Code: "第1单元", TitleZh: "长度单位", StartPage: &u1Start, EndPage: &u1End},
		{ID: "ch_custom_u1_s1", ParentID: &u1ID, NodeType: "section", Code: "1.1", TitleZh: "认识厘米和米", StartPage: &s1Start, EndPage: &s1End},
		{ID: "ch_custom_u2", NodeType: "unit", Code: "第2单元", TitleZh: "表内乘法", StartPage: &u2Start, EndPage: &u2End},
	}

	chunkRows := []documentChunkInsertRow{
		{ID: "dch_1", ChunkIndex: 0, PageNumber: 2, Heading: "第1单元 长度单位", Content: "单元导语"},
		{ID: "dch_2", ChunkIndex: 1, PageNumber: 5, Heading: "1.1 认识厘米和米", Content: "测量铅笔长度"},
		{ID: "dch_3", ChunkIndex: 2, PageNumber: 14, Heading: "第2单元 表内乘法", Content: "乘法的初步认识"},
	}

	AssignChapterIDsToChunkRows(chunkRows, chapters, nil)

	if chunkRows[0].ChapterID == nil || *chunkRows[0].ChapterID != u1ID {
		t.Fatalf("expected page 2 chunk to map to %q, got %v", u1ID, chunkRows[0].ChapterID)
	}
	if chunkRows[1].ChapterID == nil || *chunkRows[1].ChapterID != "ch_custom_u1_s1" {
		t.Fatalf("expected page 5 chunk to prefer section ch_custom_u1_s1, got %v", chunkRows[1].ChapterID)
	}
	if chunkRows[2].ChapterID == nil || *chunkRows[2].ChapterID != "ch_custom_u2" {
		t.Fatalf("expected page 14 chunk to map to ch_custom_u2, got %v", chunkRows[2].ChapterID)
	}
}

func TestServeTextbookPDFForSchool_StorageTenantIsolation(t *testing.T) {
	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	schoolA := "sch_alpha"
	schoolB := "sch_beta"
	pdfKey := "schools/" + schoolA + "/textbook-docs/custom-math.pdf"
	pdfBytes := []byte("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n")
	if _, err := store.Put(context.Background(), pdfKey, pdfBytes, "application/pdf", "custom-math.pdf"); err != nil {
		t.Fatalf("store.Put: %v", err)
	}

	svc := NewTextbookService(nil, nil, store)
	svc.pdfSourceFinder = &stubCustomPDFSourceFinder{
		src: &repository.TextbookPDFSource{
			ID:            "tb_custom_alpha",
			TitleZh:       "高二校本数学",
			PDFSourceType: "storage",
			PDFSourceID:   pdfKey,
			PDFFilename:   "custom-math.pdf",
			PDFFileSize:   int64(len(pdfBytes)),
			SchoolID:      &schoolA,
		},
	}

	// Same school succeeds with 200 and PDF payload
	recOK := httptest.NewRecorder()
	reqOK := httptest.NewRequest(http.MethodGet, "/api/textbooks/tb_custom_alpha/pdf", nil)
	if err := svc.ServeTextbookPDFForSchool(context.Background(), recOK, reqOK, schoolA, "tb_custom_alpha"); err != nil {
		t.Fatalf("expected same-school PDF serve to succeed, got %v", err)
	}
	if recOK.Code != http.StatusOK || recOK.Header().Get("Content-Type") != "application/pdf" {
		t.Fatalf("unexpected response status=%d ct=%q", recOK.Code, recOK.Header().Get("Content-Type"))
	}

	// Cross-school access is blocked with 404
	recCross := httptest.NewRecorder()
	reqCross := httptest.NewRequest(http.MethodGet, "/api/textbooks/tb_custom_alpha/pdf", nil)
	errCross := svc.ServeTextbookPDFForSchool(context.Background(), recCross, reqCross, schoolB, "tb_custom_alpha")
	if errCross == nil {
		t.Fatalf("expected cross-school PDF access to fail")
	}
	if appErr, ok := errCross.(*apierror.AppError); !ok || appErr.Status != http.StatusNotFound {
		t.Fatalf("expected 404 NotFound for cross-school PDF access, got %v", errCross)
	}
}

func TestCreateCustomTextbook_RoleAndInputValidation(t *testing.T) {
	svc := NewTextbookService(nil, nil, nil)

	student := &auth.AuthUser{ID: "u_stu", SchoolID: "sch_1", Role: "student"}
	if _, err := svc.CreateCustomTextbook(context.Background(), student, CreateCustomTextbookInput{
		TitleZh:    "校本数学",
		GradeLevel: 11,
	}); err == nil {
		t.Fatalf("expected student to be forbidden from creating custom textbooks")
	}

	teacher := &auth.AuthUser{ID: "u_tch", SchoolID: "sch_1", Role: "teacher"}
	if _, err := svc.CreateCustomTextbook(context.Background(), teacher, CreateCustomTextbookInput{
		TitleZh:    "",
		GradeLevel: 11,
	}); err == nil {
		t.Fatalf("expected empty titleZh to fail validation")
	}
	if _, err := svc.CreateCustomTextbook(context.Background(), teacher, CreateCustomTextbookInput{
		TitleZh:    "高二校本数学",
		GradeLevel: 15,
	}); err == nil {
		t.Fatalf("expected out-of-range gradeLevel to fail validation")
	}
}

func TestResolveTextbookParseOutline_BookmarkHeuristicAndFallback(t *testing.T) {
	t.Run("bookmark outline preserved without fallback", func(t *testing.T) {
		bookmarks := []DocumentOutlineItem{
			{Title: "第一章 函数概念", PageNumber: 1, Level: 0},
			{Title: "第二章 导数应用", PageNumber: 20, Level: 0},
		}
		outline, source, fallback := ResolveTextbookParseOutline(bookmarks, nil, "高二校本数学", 40)
		if source != "bookmark" || fallback {
			t.Fatalf("expected bookmark/false, got source=%q fallback=%v", source, fallback)
		}
		if len(outline) != 2 || outline[0].Title != "第一章 函数概念" {
			t.Fatalf("unexpected bookmark outline: %+v", outline)
		}
	})

	t.Run("heuristic outline extracted from TOC chunks without fallback", func(t *testing.T) {
		chunks := []PreparsedChunkInput{
			{
				PageNumber: 1,
				Heading:    "目录",
				Content:    "第1单元 认识图形 ...... 2\n1.1 长方形与正方形 ...... 3\n第2单元 表内除法 ...... 15\n",
			},
		}
		outline, source, fallback := ResolveTextbookParseOutline(nil, chunks, "小学数学讲义", 30)
		if source != "heuristic" || fallback {
			t.Fatalf("expected heuristic/false, got source=%q fallback=%v", source, fallback)
		}
		if len(outline) != 3 || outline[0].PageNumber != 2 || outline[1].Level != 1 {
			t.Fatalf("unexpected heuristic outline: %+v", outline)
		}
	})

	t.Run("scanned PDF with empty chunks triggers single-chapter fallback flag", func(t *testing.T) {
		outline, source, fallback := ResolveTextbookParseOutline(nil, nil, "扫描版校本读本", 18)
		if source != "fallback" || !fallback {
			t.Fatalf("expected fallback/true, got source=%q fallback=%v", source, fallback)
		}
		if len(outline) != 1 || outline[0].Title != "扫描版校本读本" || outline[0].PageNumber != 1 {
			t.Fatalf("unexpected fallback outline: %+v", outline)
		}
	})
}

func TestNormalizeChapterDraftInputs_WhitelistAndParentValidation(t *testing.T) {
	allowed := map[string]struct{}{
		"ch_a_u1": {},
		"ch_a_s1": {},
	}
	u1 := "ch_a_u1"
	s1 := "ch_a_s1"
	foreignID := "ch_builtin_u1"
	otherSchoolID := "ch_school_b_u1"

	t.Run("reuses whitelisted IDs and generates server-side IDs for new chapters", func(t *testing.T) {
		rows, err := normalizeChapterDraftInputs("tb_custom_a", []ChapterDraftInput{
			{ID: u1, NodeType: "unit", Code: "第1章", TitleZh: "函数与导数"},
			{ID: s1, ParentID: &u1, NodeType: "section", Code: "1.1", TitleZh: "函数概念"},
			{NodeType: "section", Code: "1.2", TitleZh: "导数初步"},
		}, allowed)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if len(rows) != 3 {
			t.Fatalf("expected 3 rows, got %d", len(rows))
		}
		if rows[0].ID != u1 || rows[1].ID != s1 {
			t.Fatalf("expected existing IDs preserved, got %q and %q", rows[0].ID, rows[1].ID)
		}
		if !strings.HasPrefix(rows[2].ID, "ch_") || rows[2].ID == u1 || rows[2].ID == s1 {
			t.Fatalf("expected server-generated ch_ ID for new chapter, got %q", rows[2].ID)
		}
		if rows[2].ParentID == nil || *rows[2].ParentID != u1 {
			t.Fatalf("expected new section to attach to current unit %q, got %v", u1, rows[2].ParentID)
		}
	})

	t.Run("rejects built-in or cross-school chapter ID injection", func(t *testing.T) {
		for _, injected := range []string{foreignID, otherSchoolID} {
			_, err := normalizeChapterDraftInputs("tb_custom_a", []ChapterDraftInput{
				{ID: injected, NodeType: "unit", TitleZh: "被篡改的标题"},
			}, allowed)
			if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
				t.Fatalf("expected 403 Forbidden for injected ID %q, got %v", injected, err)
			}
		}
	})

	t.Run("rejects unknown chapter ID even when titleZh is blank", func(t *testing.T) {
		_, err := normalizeChapterDraftInputs("tb_custom_a", []ChapterDraftInput{
			{ID: foreignID, NodeType: "unit", TitleZh: "   "},
			{ID: u1, NodeType: "unit", TitleZh: "合法章节"},
		}, allowed)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for blank-title injected ID, got %v", err)
		}
	})

	t.Run("rejects duplicate whitelisted chapter IDs", func(t *testing.T) {
		_, err := normalizeChapterDraftInputs("tb_custom_a", []ChapterDraftInput{
			{ID: u1, NodeType: "unit", TitleZh: "第1章"},
			{ID: u1, NodeType: "unit", TitleZh: "重复第1章"},
		}, allowed)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 BadRequest for duplicate ID, got %v", err)
		}
	})

	t.Run("rejects cross-textbook ParentID and section-as-ParentID", func(t *testing.T) {
		_, err := normalizeChapterDraftInputs("tb_custom_a", []ChapterDraftInput{
			{ID: u1, NodeType: "unit", TitleZh: "第1章"},
			{NodeType: "section", ParentID: &otherSchoolID, TitleZh: "跨校父章节注入"},
		}, allowed)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for cross-textbook ParentID, got %v", err)
		}

		_, err = normalizeChapterDraftInputs("tb_custom_a", []ChapterDraftInput{
			{ID: u1, NodeType: "unit", TitleZh: "第1章"},
			{ID: s1, ParentID: &u1, NodeType: "section", TitleZh: "1.1"},
			{NodeType: "section", ParentID: &s1, TitleZh: "挂到小节下的非法节点"},
		}, allowed)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for section ParentID, got %v", err)
		}

		_, err = normalizeChapterDraftInputs("tb_custom_a", []ChapterDraftInput{
			{ID: u1, ParentID: &otherSchoolID, NodeType: "unit", TitleZh: "单元带父ID"},
		}, allowed)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for unit with ParentID, got %v", err)
		}
	})
}

type inMemoryCustomChapterStore struct {
	mu           sync.RWMutex
	textbooks    map[string]*repository.TextbookItem
	chapters     map[string][]repository.TextbookChapter
	replaceCalls int
}

func newInMemoryCustomChapterStore() *inMemoryCustomChapterStore {
	schA := "sch_a"
	schB := "sch_b"
	creatorA := "usr_ta1"
	creatorB := "usr_tb1"
	u1A := "ch_a_u1"

	return &inMemoryCustomChapterStore{
		textbooks: map[string]*repository.TextbookItem{
			"tb_builtin": {
				ID:      "tb_builtin",
				TitleZh: "人教版八年级数学上册（内置）",
			},
			"tb_school_a": {
				ID:              "tb_school_a",
				TitleZh:         "A校自建数学讲义",
				SchoolID:        &schA,
				CreatedByUserID: &creatorA,
				IsCustom:        true,
			},
			"tb_school_b": {
				ID:              "tb_school_b",
				TitleZh:         "B校自建物理讲义",
				SchoolID:        &schB,
				CreatedByUserID: &creatorB,
				IsCustom:        true,
			},
		},
		chapters: map[string][]repository.TextbookChapter{
			"tb_builtin": {
				{ID: "ch_builtin_u1", TextbookID: "tb_builtin", NodeType: "unit", Code: "第11章", TitleZh: "三角形（内置原版）"},
			},
			"tb_school_a": {
				{ID: u1A, TextbookID: "tb_school_a", NodeType: "unit", Code: "第1单元", TitleZh: "A校原单元"},
				{ID: "ch_a_s1", TextbookID: "tb_school_a", ParentID: &u1A, NodeType: "section", Code: "1.1", TitleZh: "A校原小节"},
			},
			"tb_school_b": {
				{ID: "ch_b_u1", TextbookID: "tb_school_b", NodeType: "unit", Code: "第1讲", TitleZh: "B校机密电学（原版）"},
			},
		},
	}
}

func (m *inMemoryCustomChapterStore) GetTextbookOwnership(_ context.Context, textbookID string) (*string, *string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	tb, ok := m.textbooks[textbookID]
	if !ok {
		return nil, nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
	}
	return tb.SchoolID, tb.CreatedByUserID, nil
}

func (m *inMemoryCustomChapterStore) ListTextbookChapterIDs(_ context.Context, textbookID string) (map[string]struct{}, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	out := make(map[string]struct{})
	for _, ch := range m.chapters[textbookID] {
		out[ch.ID] = struct{}{}
	}
	return out, nil
}

func (m *inMemoryCustomChapterStore) ReplaceTextbookChaptersAndSyncKG(
	_ context.Context,
	textbookID string,
	rows []repository.TextbookChapterUpsertRow,
) ([]repository.TextbookChapter, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.replaceCalls++

	tb, ok := m.textbooks[textbookID]
	if !ok {
		return nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
	}
	if tb.SchoolID == nil || strings.TrimSpace(*tb.SchoolID) == "" {
		return nil, apierror.Forbidden("FORBIDDEN", "Built-in textbook chapters cannot be modified")
	}

	// Enforce cross-textbook primary key isolation just like the PostgreSQL WHERE clause.
	for _, r := range rows {
		for otherTB, list := range m.chapters {
			if otherTB == textbookID {
				continue
			}
			for _, existing := range list {
				if existing.ID == r.ID {
					return nil, apierror.Forbidden("FORBIDDEN", "Chapter does not belong to this textbook")
				}
			}
		}
	}

	out := make([]repository.TextbookChapter, 0, len(rows))
	for _, r := range rows {
		out = append(out, repository.TextbookChapter{
			ID:                 r.ID,
			TextbookID:         textbookID,
			ParentID:           r.ParentID,
			SortOrder:          r.SortOrder,
			NodeType:           r.NodeType,
			Code:               r.Code,
			TitleZh:            r.TitleZh,
			TitleEn:            r.TitleEn,
			LearningObjectives: r.LearningObjectives,
			KeyPoints:          r.KeyPoints,
			CurriculumStandard: r.CurriculumStandard,
			StartPage:          r.StartPage,
			EndPage:            r.EndPage,
		})
	}
	m.chapters[textbookID] = out
	cp := make([]repository.TextbookChapter, len(out))
	copy(cp, out)
	return cp, nil
}

func (m *inMemoryCustomChapterStore) RecomputeDocumentChunkChapters(
	_ context.Context,
	_, _ string,
	_ func(pageNumber int) *string,
) (int, error) {
	return 0, nil
}

func (m *inMemoryCustomChapterStore) GetTextbookDetailForSchool(
	_ context.Context,
	schoolID, textbookID string,
) (*repository.TextbookItem, []repository.TextbookChapter, []repository.TextbookChapter, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	tb, ok := m.textbooks[textbookID]
	if !ok {
		return nil, nil, nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
	}
	if tb.SchoolID != nil && *tb.SchoolID != schoolID {
		return nil, nil, nil, apierror.NotFound("NOT_FOUND", "Textbook not found")
	}
	tbCopy := *tb
	flat := make([]repository.TextbookChapter, len(m.chapters[textbookID]))
	copy(flat, m.chapters[textbookID])
	return &tbCopy, flat, flat, nil
}

func TestUpdateTextbookChapters_OwnershipWhitelistAndRace(t *testing.T) {
	store := newInMemoryCustomChapterStore()
	svc := NewTextbookService(nil, nil, nil)
	svc.customChapterStore = store

	teacherA := &auth.AuthUser{ID: "usr_ta1", SchoolID: "sch_a", Role: "teacher"}
	ctx := context.Background()

	t.Run("rejects injecting global built-in chapter ID into School A custom textbook", func(t *testing.T) {
		_, err := svc.UpdateTextbookChapters(ctx, teacherA, "tb_school_a", UpdateTextbookChaptersInput{
			Chapters: []ChapterDraftInput{
				{ID: "ch_builtin_u1", NodeType: "unit", TitleZh: "篡改全局内置教材"},
			},
		})
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden, got %v", err)
		}
		if store.replaceCalls != 0 {
			t.Fatalf("expected 0 repository write calls on rejected ID, got %d", store.replaceCalls)
		}
		if got := store.chapters["tb_builtin"][0].TitleZh; got != "三角形（内置原版）" {
			t.Fatalf("built-in chapter was mutated: %q", got)
		}
	})

	t.Run("rejects injecting School B chapter ID into School A custom textbook", func(t *testing.T) {
		_, err := svc.UpdateTextbookChapters(ctx, teacherA, "tb_school_a", UpdateTextbookChaptersInput{
			Chapters: []ChapterDraftInput{
				{ID: "ch_b_u1", NodeType: "unit", TitleZh: "跨校篡改B校章节"},
			},
		})
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden, got %v", err)
		}
		if store.replaceCalls != 0 {
			t.Fatalf("expected 0 repository write calls on cross-school ID, got %d", store.replaceCalls)
		}
		if got := store.chapters["tb_school_b"][0].TitleZh; got != "B校机密电学（原版）" {
			t.Fatalf("School B chapter was mutated: %q", got)
		}
	})

	t.Run("rejects direct update to built-in textbook and cross-school textbook", func(t *testing.T) {
		_, err := svc.UpdateTextbookChapters(ctx, teacherA, "tb_builtin", UpdateTextbookChaptersInput{
			Chapters: []ChapterDraftInput{{NodeType: "unit", TitleZh: "修改内置教材"}},
		})
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for built-in textbook, got %v", err)
		}

		_, err = svc.UpdateTextbookChapters(ctx, teacherA, "tb_school_b", UpdateTextbookChaptersInput{
			Chapters: []ChapterDraftInput{{NodeType: "unit", TitleZh: "修改他校教材"}},
		})
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusNotFound {
			t.Fatalf("expected 404 NotFound for cross-school textbook, got %v", err)
		}
	})

	t.Run("allows legitimate same-school custom textbook edit and preserves existing IDs", func(t *testing.T) {
		u1 := "ch_a_u1"
		p1, p2 := 1, 15
		res, err := svc.UpdateTextbookChapters(ctx, teacherA, "tb_school_a", UpdateTextbookChaptersInput{
			Chapters: []ChapterDraftInput{
				{ID: u1, NodeType: "unit", Code: "第1单元", TitleZh: "A校更新后单元", StartPage: &p1, EndPage: &p2},
				{ID: "ch_a_s1", ParentID: &u1, NodeType: "section", Code: "1.1", TitleZh: "A校更新后小节"},
				{NodeType: "section", Code: "1.2", TitleZh: "新增小节"},
			},
		})
		if err != nil {
			t.Fatalf("expected same-school update to succeed, got %v", err)
		}
		flat, _ := res["flatChapters"].([]repository.TextbookChapter)
		if len(flat) != 3 {
			t.Fatalf("expected 3 chapters, got %d", len(flat))
		}
		if flat[0].ID != u1 || flat[0].TitleZh != "A校更新后单元" || flat[1].ID != "ch_a_s1" {
			t.Fatalf("existing chapter IDs or titles unexpected: %+v", flat)
		}
		if !strings.HasPrefix(flat[2].ID, "ch_") || flat[2].ParentID == nil || *flat[2].ParentID != u1 {
			t.Fatalf("new section unexpected: %+v", flat[2])
		}
	})

	t.Run("concurrent race test mixing valid updates and cross-school/builtin attack payloads", func(t *testing.T) {
		var wg sync.WaitGroup
		errCh := make(chan error, 30)
		u1 := "ch_a_u1"

		for i := 0; i < 10; i++ {
			wg.Add(3)
			go func() {
				defer wg.Done()
				_, err := svc.UpdateTextbookChapters(ctx, teacherA, "tb_school_a", UpdateTextbookChaptersInput{
					Chapters: []ChapterDraftInput{
						{ID: u1, NodeType: "unit", TitleZh: "A校并发更新单元"},
						{NodeType: "section", TitleZh: "并发新增小节"},
					},
				})
				if err != nil {
					errCh <- err
				}
			}()
			go func() {
				defer wg.Done()
				_, err := svc.UpdateTextbookChapters(ctx, teacherA, "tb_school_a", UpdateTextbookChaptersInput{
					Chapters: []ChapterDraftInput{
						{ID: "ch_builtin_u1", NodeType: "unit", TitleZh: "并发攻击内置教材"},
					},
				})
				if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
					errCh <- errors.New("expected 403 for concurrent built-in attack")
				}
			}()
			go func() {
				defer wg.Done()
				_, err := svc.UpdateTextbookChapters(ctx, teacherA, "tb_school_a", UpdateTextbookChaptersInput{
					Chapters: []ChapterDraftInput{
						{ID: "ch_b_u1", NodeType: "unit", TitleZh: "并发攻击B校教材"},
					},
				})
				if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
					errCh <- errors.New("expected 403 for concurrent cross-school attack")
				}
			}()
		}

		wg.Wait()
		close(errCh)
		for err := range errCh {
			t.Fatalf("concurrent race check failed: %v", err)
		}
		store.mu.RLock()
		defer store.mu.RUnlock()
		if store.chapters["tb_builtin"][0].TitleZh != "三角形（内置原版）" {
			t.Fatalf("built-in chapter mutated during concurrent test")
		}
		if store.chapters["tb_school_b"][0].TitleZh != "B校机密电学（原版）" {
			t.Fatalf("School B chapter mutated during concurrent test")
		}
	})
}

func TestSyncDocumentWithLinkedTextbook_WritebackPermissions(t *testing.T) {
	svc := NewTextbookService(nil, nil, nil)
	ctx := context.Background()

	schA := "sch_a"
	creatorA := "usr_creator_a"
	teacherCreator := &auth.AuthUser{ID: creatorA, SchoolID: schA, Role: "teacher"}
	teacherOther := &auth.AuthUser{ID: "usr_other_a", SchoolID: schA, Role: "teacher"}
	adminA := &auth.AuthUser{ID: "usr_admin_a", SchoolID: schA, Role: "admin"}

	makeChapters := func(tbID string) []repository.TextbookChapter {
		return []repository.TextbookChapter{
			{ID: "ch_" + tbID + "_1", TextbookID: tbID, NodeType: "unit", Code: "第1章", TitleZh: "集合与函数"},
		}
	}

	makeChunks := func() []documentChunkInsertRow {
		return []documentChunkInsertRow{
			{ID: "dch_1", ChunkIndex: 0, PageNumber: 3, Heading: "第1章 集合与函数", Content: "集合与函数正文内容"},
		}
	}

	makeParsed := func() *ParsedDocumentOutput {
		return &ParsedDocumentOutput{
			PageCount: 10,
			Chunks: []PreparsedChunkInput{
				{PageNumber: 3, Heading: "第1章 集合与函数", Content: "集合与函数正文内容"},
			},
			Outline: []DocumentOutlineItem{
				{Title: "第1章 集合与函数", PageNumber: 3, Level: 0},
			},
		}
	}

	runCase := func(
		t *testing.T,
		user *auth.AuthUser,
		tbItem *repository.TextbookItem,
		sourceType string,
		wantMutate bool,
	) {
		t.Helper()
		var pdfCalls, replaceCalls, pageUpdateCalls int
		chunks := makeChunks()
		existing := makeChapters(tbItem.ID)

		_, err := svc.syncDocumentWithLinkedTextbook(
			ctx, user, tbItem.ID, sourceType,
			"schools/sch_a/textbook-docs/doc.pdf", "doc.pdf", 1024, nil,
			makeParsed(), chunks, "bookmark", false,
			documentTextbookSyncHooks{
				getTextbookDetail: func(_ context.Context, _, _ string) (*repository.TextbookItem, []repository.TextbookChapter, error) {
					return tbItem, existing, nil
				},
				updatePDFSource: func(_ context.Context, _, _, _, _, _ string, _ int64) error {
					pdfCalls++
					return nil
				},
				replaceChaptersAndSyncKG: func(_ context.Context, _ string, _ []repository.TextbookChapterUpsertRow) ([]repository.TextbookChapter, error) {
					replaceCalls++
					return existing, nil
				},
				applyChapterPageUpdates: func(_ context.Context, updates []chapterPageUpdate) error {
					if len(updates) > 0 {
						pageUpdateCalls++
					}
					return nil
				},
			},
		)
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if chunks[0].ChapterID == nil || *chunks[0].ChapterID != existing[0].ID {
			t.Fatalf("expected document chunk to still be aligned to chapter %q, got %v", existing[0].ID, chunks[0].ChapterID)
		}
		if wantMutate {
			if pdfCalls != 1 || replaceCalls != 1 || pageUpdateCalls != 1 {
				t.Fatalf("expected authorized writeback (pdf=1, replace=1, pageUpdate=1), got pdf=%d replace=%d pageUpdate=%d",
					pdfCalls, replaceCalls, pageUpdateCalls)
			}
		} else {
			if pdfCalls != 0 || replaceCalls != 0 || pageUpdateCalls != 0 {
				t.Fatalf("expected zero textbook mutations, got pdf=%d replace=%d pageUpdate=%d",
					pdfCalls, replaceCalls, pageUpdateCalls)
			}
		}
	}

	t.Run("global built-in textbook never receives PDF source, chapter replace, or page writeback", func(t *testing.T) {
		builtinTB := &repository.TextbookItem{ID: "tb_builtin", TitleZh: "人教版数学", SchoolID: nil}
		runCase(t, adminA, builtinTB, "textbook", false)
		runCase(t, teacherCreator, builtinTB, "textbook", false)
	})

	t.Run("non-creator teacher cannot overwrite same-school custom textbook PDF source or chapters", func(t *testing.T) {
		customTB := &repository.TextbookItem{ID: "tb_custom_a", TitleZh: "A校校本数学", SchoolID: &schA, CreatedByUserID: &creatorA}
		runCase(t, teacherOther, customTB, "textbook", false)
		runCase(t, teacherOther, customTB, "courseware", false)
	})

	t.Run("creator uploading courseware does not overwrite custom textbook PDF source", func(t *testing.T) {
		customTB := &repository.TextbookItem{ID: "tb_custom_a", TitleZh: "A校校本数学", SchoolID: &schA, CreatedByUserID: &creatorA}
		runCase(t, teacherCreator, customTB, "courseware", false)
	})

	t.Run("creator or school admin uploading textbook document updates custom textbook", func(t *testing.T) {
		customTB := &repository.TextbookItem{ID: "tb_custom_a", TitleZh: "A校校本数学", SchoolID: &schA, CreatedByUserID: &creatorA}
		runCase(t, teacherCreator, customTB, "textbook", true)
		runCase(t, adminA, customTB, "textbook", true)
	})
}

func TestUpdateTextbookChapters_PostgreSQLOwnershipAndConflictRollback(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL textbook chapter ownership integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, testDSN)
	if err != nil {
		t.Fatalf("connect test db: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("run migrations: %v", err)
	}

	sfx := auth.NewID("tbidor", 6)
	schoolA := "sch_a_" + sfx
	schoolB := "sch_b_" + sfx
	teacherA := &auth.AuthUser{ID: "usr_ta_" + sfx, SchoolID: schoolA, Role: "teacher"}
	teacherB := &auth.AuthUser{ID: "usr_tb_" + sfx, SchoolID: schoolB, Role: "teacher"}
	tbBuiltin := "tb_builtin_" + sfx
	tbA := "tb_custom_a_" + sfx
	tbB := "tb_custom_b_" + sfx
	chBuiltin := "ch_builtin_" + sfx
	chA := "ch_a_" + sfx
	chB := "ch_b_" + sfx

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, execErr := pool.Exec(ctx, sql, args...); execErr != nil {
			t.Fatalf("exec %q: %v", sql, execErr)
		}
	}

	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, 'A校', 'School A', $2), ($3, 'B校', 'School B', $4)`,
		schoolA, "SCH-A-"+sfx, schoolB, "SCH-B-"+sfx)
	mustExec(`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
		VALUES ($1, $2, $3, 'Teacher A', 'Teacher A', 'teacher', 'active'),
		       ($4, $5, $6, 'Teacher B', 'Teacher B', 'teacher', 'active')`,
		teacherA.ID, schoolA, teacherA.ID+"@test.edu",
		teacherB.ID, schoolB, teacherB.ID+"@test.edu")
	mustExec(`INSERT INTO curriculum_regions (code, name_zh, name_en, default_school_system, stage_note_zh, stage_note_en, description_zh, description_en, sort_order)
		VALUES ('school_custom', '校本', 'School Custom', '6-3', '', '', '', '', 99)
		ON CONFLICT (code) DO NOTHING`)

	insertTB := func(id string, schoolID, creatorID *string, title string) {
		mustExec(`INSERT INTO textbooks (
			id, region_code, stage, school_system, grade_level, semester, semester_en,
			subject_code, subject_zh, subject_en, title_zh, title_en,
			edition_name, publisher, revision_year, curriculum_standard_zh, curriculum_standard_en,
			school_id, created_by_user_id
		) VALUES (
			$1, 'school_custom', 'middle', '6-3', 8, '上册', 'Term 1',
			'math', '数学', 'Mathematics', $2, $2,
			'测试版', '测试社', 2026, '课标', 'Standard',
			$3, $4
		)`, id, title, schoolID, creatorID)
	}
	insertTB(tbBuiltin, nil, nil, "全局内置测试教材")
	insertTB(tbA, &schoolA, &teacherA.ID, "A校自建测试教材")
	insertTB(tbB, &schoolB, &teacherB.ID, "B校自建测试教材")

	mustExec(`INSERT INTO textbook_chapters (id, textbook_id, sort_order, node_type, code, title_zh, title_en)
		VALUES ($1, $2, 10, 'unit', '第1章', '内置原版章节', 'Builtin'),
		       ($3, $4, 10, 'unit', '第1章', 'A校原版章节', 'School A'),
		       ($5, $6, 10, 'unit', '第1章', 'B校原版章节', 'School B')`,
		chBuiltin, tbBuiltin, chA, tbA, chB, tbB)

	repo := repository.NewTextbookRepository(pool)
	svc := NewTextbookService(repo, nil, nil)

	// 1. Service-layer rejection: built-in chapter ID injected into School A custom textbook
	_, err = svc.UpdateTextbookChapters(ctx, teacherA, tbA, UpdateTextbookChaptersInput{
		Chapters: []ChapterDraftInput{{ID: chBuiltin, NodeType: "unit", TitleZh: "恶意覆盖内置教材"}},
	})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "inject built-in chapter ID")

	// 2. Service-layer rejection: School B chapter ID injected into School A custom textbook
	_, err = svc.UpdateTextbookChapters(ctx, teacherA, tbA, UpdateTextbookChaptersInput{
		Chapters: []ChapterDraftInput{{ID: chB, NodeType: "unit", TitleZh: "恶意覆盖B校章节"}},
	})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "inject School B chapter ID")

	// 3. Repository-layer direct call bypassing service: conditional ON CONFLICT WHERE rolls back transaction
	_, err = repo.ReplaceTextbookChaptersAndSyncKG(ctx, tbA, []repository.TextbookChapterUpsertRow{
		{ID: chA, SortOrder: 10, NodeType: "unit", Code: "第1章", TitleZh: "不应被提交的A校修改", TitleEn: "Rolled Back"},
		{ID: chB, SortOrder: 20, NodeType: "unit", Code: "第2章", TitleZh: "绕过服务层覆盖B校", TitleEn: "Hijacked"},
	})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "direct repo cross-textbook conflict")

	// 4. Repository-layer direct call on built-in textbook is blocked
	_, err = repo.ReplaceTextbookChaptersAndSyncKG(ctx, tbBuiltin, []repository.TextbookChapterUpsertRow{
		{ID: chBuiltin, SortOrder: 10, NodeType: "unit", Code: "第1章", TitleZh: "直接覆盖内置教材", TitleEn: "Hijacked Builtin"},
	})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "direct repo built-in textbook guard")

	// Verify zero mutations occurred on built-in, School B, and rolled-back School A chapters
	assertChapterTitle := func(chapterID, want string) {
		t.Helper()
		var got string
		if qErr := pool.QueryRow(ctx, `SELECT title_zh FROM textbook_chapters WHERE id = $1`, chapterID).Scan(&got); qErr != nil {
			t.Fatalf("query chapter %s: %v", chapterID, qErr)
		}
		if got != want {
			t.Fatalf("chapter %s title_zh = %q, want %q", chapterID, got, want)
		}
	}
	assertChapterTitle(chBuiltin, "内置原版章节")
	assertChapterTitle(chB, "B校原版章节")
	assertChapterTitle(chA, "A校原版章节")

	// 5. Legitimate same-school update succeeds
	res, err := svc.UpdateTextbookChapters(ctx, teacherA, tbA, UpdateTextbookChaptersInput{
		Chapters: []ChapterDraftInput{
			{ID: chA, NodeType: "unit", Code: "第1章", TitleZh: "A校合法更新章节"},
			{NodeType: "section", Code: "1.1", TitleZh: "A校新增小节"},
		},
	})
	if err != nil {
		t.Fatalf("legitimate same-school UpdateTextbookChapters failed: %v", err)
	}
	flat, _ := res["flatChapters"].([]repository.TextbookChapter)
	if len(flat) != 2 || flat[0].ID != chA || flat[0].TitleZh != "A校合法更新章节" {
		t.Fatalf("unexpected updated chapters: %+v", flat)
	}
	assertChapterTitle(chBuiltin, "内置原版章节")
	assertChapterTitle(chB, "B校原版章节")
}

