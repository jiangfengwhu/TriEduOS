package service

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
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

