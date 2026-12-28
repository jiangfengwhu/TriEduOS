package service

import (
	"bytes"
	"compress/zlib"
	"encoding/hex"
	"fmt"
	"strings"
	"testing"
	"unicode/utf16"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

func encodeUTF16BEHex(s string) string {
	u16 := utf16.Encode([]rune(s))
	buf := make([]byte, 2+len(u16)*2)
	buf[0] = 0xFE
	buf[1] = 0xFF
	for i, code := range u16 {
		buf[2+i*2] = byte(code >> 8)
		buf[2+i*2+1] = byte(code & 0xFF)
	}
	return hex.EncodeToString(buf)
}

func buildTestPDF(pages []struct {
	text       string
	compressed bool
	rawStream  []byte
}) []byte {
	var buf bytes.Buffer
	buf.WriteString("%PDF-1.4\n")
	buf.WriteString(fmt.Sprintf("1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n"))

	var kids strings.Builder
	nextObj := 3
	type pageSpec struct {
		pageObj    int
		contentObj int
		stream     []byte
		compressed bool
	}
	specs := make([]pageSpec, 0, len(pages))
	for _, p := range pages {
		pObj := nextObj
		cObj := nextObj + 1
		nextObj += 2
		kids.WriteString(fmt.Sprintf("%d 0 R ", pObj))
		var stream []byte
		if len(p.rawStream) > 0 {
			stream = p.rawStream
		} else {
			content := fmt.Sprintf("BT /F1 12 Tf <%s> Tj ET", encodeUTF16BEHex(p.text))
			if p.compressed {
				var zb bytes.Buffer
				zw := zlib.NewWriter(&zb)
				_, _ = zw.Write([]byte(content))
				_ = zw.Close()
				stream = zb.Bytes()
			} else {
				stream = []byte(content)
			}
		}
		specs = append(specs, pageSpec{
			pageObj:    pObj,
			contentObj: cObj,
			stream:     stream,
			compressed: p.compressed,
		})
	}

	buf.WriteString(fmt.Sprintf("2 0 obj\n<< /Type /Pages /Count %d /Kids [ %s ] >>\nendobj\n", len(pages), kids.String()))
	for _, sp := range specs {
		buf.WriteString(fmt.Sprintf("%d 0 obj\n<< /Type /Page /Parent 2 0 R /Contents %d 0 R >>\nendobj\n", sp.pageObj, sp.contentObj))
		filter := ""
		if sp.compressed {
			filter = "/Filter /FlateDecode "
		}
		buf.WriteString(fmt.Sprintf("%d 0 obj\n<< %s/Length %d >>\nstream\n", sp.contentObj, filter, len(sp.stream)))
		buf.Write(sp.stream)
		buf.WriteString("\nendstream\nendobj\n")
	}
	buf.WriteString("%%EOF\n")
	return buf.Bytes()
}

func TestExtractPDFTextPages_TextAndFlateDecode(t *testing.T) {
	pdf := buildTestPDF([]struct {
		text       string
		compressed bool
		rawStream  []byte
	}{
		{text: "第21章 一元二次方程 21.2 解一元二次方程 配方法与求根公式", compressed: false},
		{text: "第22章 二次函数 22.1 二次函数的图象和性质 抛物线顶点与对称轴", compressed: true},
	})

	res := ExtractPDFTextPages(pdf, 50)
	if res.PageCount != 2 {
		t.Fatalf("expected PageCount=2, got %d", res.PageCount)
	}
	if res.IsScanned {
		t.Fatalf("expected text PDF not to be marked as scanned")
	}
	if len(res.ScannedPages) != 0 {
		t.Fatalf("expected 0 scanned pages, got %v", res.ScannedPages)
	}
	if res.WordCount < 20 {
		t.Fatalf("expected WordCount >= 20, got %d", res.WordCount)
	}
	if !bytes.Contains([]byte(res.Pages[0].Text), []byte("一元二次方程")) {
		t.Fatalf("expected page 1 text to contain 一元二次方程, got %q", res.Pages[0].Text)
	}
	if !bytes.Contains([]byte(res.Pages[1].Text), []byte("二次函数")) {
		t.Fatalf("expected page 2 text to contain 二次函数, got %q", res.Pages[1].Text)
	}
}

func TestExtractPDFTextPages_ScannedImageOnlyGuardsAgainstGarbledChunks(t *testing.T) {
	pdf := buildTestPDF([]struct {
		text       string
		compressed bool
		rawStream  []byte
	}{
		{rawStream: []byte("q 595 0 0 842 0 0 cm /Im0 Do Q")},
		{rawStream: []byte("BT /F1 12 Tf (\x01\x02\x03\x04\x05\x06) Tj ET")},
	})

	res := ExtractPDFTextPages(pdf, 50)
	if res.PageCount != 2 {
		t.Fatalf("expected PageCount=2, got %d", res.PageCount)
	}
	if !res.IsScanned {
		t.Fatalf("expected image-only/garbled PDF to be marked IsScanned=true")
	}
	if len(res.ScannedPages) != 2 || res.ScannedPages[0] != 1 || res.ScannedPages[1] != 2 {
		t.Fatalf("expected ScannedPages=[1 2], got %v", res.ScannedPages)
	}
	if res.WordCount != 0 {
		t.Fatalf("expected WordCount=0 for scanned PDF, got %d", res.WordCount)
	}
	chunks := BuildChapterBoundChunks(res.Pages, nil, "扫描版测试")
	if len(chunks) != 0 {
		t.Fatalf("expected 0 chunks for scanned PDF, got %d", len(chunks))
	}
}

func TestAlignChaptersAndBuildChapterBoundChunks(t *testing.T) {
	parent21 := "ch_u21"
	chapters := []repository.TextbookChapter{
		{ID: "ch_u21", NodeType: "unit", Code: "第21章", TitleZh: "一元二次方程"},
		{ID: "ch_u21_s1", ParentID: &parent21, NodeType: "section", Code: "21.2", TitleZh: "解一元二次方程"},
		{ID: "ch_u22", NodeType: "unit", Code: "第22章", TitleZh: "二次函数"},
	}
	pages := []PDFExtractedPage{
		{PageNumber: 1, Text: "封面 义务教育教科书 数学 九年级上册"},
		{PageNumber: 5, Text: "第21章 一元二次方程 引言与概念例题"},
		{PageNumber: 10, Text: "21.2 解一元二次方程 配方法与公式法例题"},
		{PageNumber: 31, Text: "第22章 二次函数 抛物线开口方向与顶点坐标"},
	}

	aligned := AlignChaptersWithPDFPages(chapters, pages)
	if aligned[0].StartPage == nil || *aligned[0].StartPage != 5 {
		t.Fatalf("expected ch_u21 StartPage=5, got %v", aligned[0].StartPage)
	}
	if aligned[1].StartPage == nil || *aligned[1].StartPage != 10 {
		t.Fatalf("expected ch_u21_s1 StartPage=10, got %v", aligned[1].StartPage)
	}
	if aligned[2].StartPage == nil || *aligned[2].StartPage != 31 {
		t.Fatalf("expected ch_u22 StartPage=31, got %v", aligned[2].StartPage)
	}

	// Page 10 should resolve to the more specific section ch_u21_s1 rather than unit ch_u21
	resolved := ResolveChapterForPage(aligned, 10)
	if resolved == nil || resolved.ID != "ch_u21_s1" {
		t.Fatalf("expected page 10 to resolve to ch_u21_s1, got %+v", resolved)
	}

	chunks := BuildChapterBoundChunks(pages, aligned, "人教版数学九年级上册")
	if len(chunks) != 4 {
		t.Fatalf("expected 4 chunks, got %d", len(chunks))
	}
	if chunks[2].ChapterID == nil || *chunks[2].ChapterID != "ch_u21_s1" {
		t.Fatalf("expected page 10 chunk to be bound to ch_u21_s1, got %+v", chunks[2].ChapterID)
	}
	if chunks[3].ChapterID == nil || *chunks[3].ChapterID != "ch_u22" {
		t.Fatalf("expected page 31 chunk to be bound to ch_u22, got %+v", chunks[3].ChapterID)
	}
}

func legacyAlignChaptersWithPDFPagesForTest(chapters []repository.TextbookChapter, pages []PDFExtractedPage) []repository.TextbookChapter {
	aligned := make([]repository.TextbookChapter, len(chapters))
	copy(aligned, chapters)
	if len(chapters) == 0 || len(pages) == 0 {
		return aligned
	}

	detectedStart := make(map[string]int)
	for i := range aligned {
		ch := aligned[i]
		normTitle := NormalizeKnowledgePointName(ch.TitleZh)
		normCode := NormalizeKnowledgePointName(ch.Code)
		if len([]rune(normTitle)) < 2 && len([]rune(normCode)) < 2 {
			continue
		}
		for _, pg := range pages {
			if pg.IsScanned || pg.Text == "" {
				continue
			}
			normPage := NormalizeKnowledgePointName(pg.Text)
			matched := false
			if len([]rune(normTitle)) >= 2 && bytes.Contains([]byte(normPage), []byte(normTitle)) {
				matched = true
			} else if len([]rune(normCode)) >= 2 && bytes.Contains([]byte(normPage), []byte(normCode)) &&
				(normTitle == "" || bytes.Contains([]byte(normPage), []byte(textutil.TruncateRunes(normTitle, 4)))) {
				matched = true
			}
			if matched {
				detectedStart[ch.ID] = pg.PageNumber
				break
			}
		}
	}

	maxPage := pages[len(pages)-1].PageNumber
	for i := range aligned {
		if sp, ok := detectedStart[aligned[i].ID]; ok && sp > 0 {
			p := sp
			aligned[i].StartPage = &p
		}
	}

	for i := range aligned {
		if aligned[i].StartPage == nil || *aligned[i].StartPage <= 0 {
			continue
		}
		if _, wasDetected := detectedStart[aligned[i].ID]; !wasDetected && aligned[i].EndPage != nil && *aligned[i].EndPage >= *aligned[i].StartPage {
			continue
		}
		nextStart := maxPage + 1
		for j := i + 1; j < len(aligned); j++ {
			if aligned[j].StartPage != nil && *aligned[j].StartPage > *aligned[i].StartPage {
				if aligned[j].ParentID == nil ||
					(aligned[i].ParentID != nil && *aligned[i].ParentID == *aligned[j].ParentID) {
					nextStart = *aligned[j].StartPage
					break
				}
			}
		}
		ep := max(*aligned[i].StartPage, nextStart-1)
		aligned[i].EndPage = &ep
	}
	return aligned
}

func buildLargeAlignmentFixture(numChapters, numPages int) ([]repository.TextbookChapter, []PDFExtractedPage) {
	chapters := make([]repository.TextbookChapter, 0, numChapters)
	pages := make([]PDFExtractedPage, 0, numPages)

	for p := 1; p <= numPages; p++ {
		if p%25 == 0 {
			pages = append(pages, PDFExtractedPage{PageNumber: p, IsScanned: true})
			continue
		}
		pages = append(pages, PDFExtractedPage{
			PageNumber: p,
			Text:       fmt.Sprintf("第 %d 页 正文内容：数学概念讲解、例题分析与课后练习题。", p),
		})
	}

	unitIdx := 0
	var currentUnitID string
	for i := range numChapters {
		if i%4 == 0 {
			unitIdx++
			currentUnitID = fmt.Sprintf("ch_u_%02d", unitIdx)
			ch := repository.TextbookChapter{
				ID:       currentUnitID,
				NodeType: "unit",
				Code:     fmt.Sprintf("第%d章", unitIdx),
				TitleZh:  fmt.Sprintf("专题单元%02d核心知识", unitIdx),
			}
			chapters = append(chapters, ch)
			targetPage := min(numPages-1, i*3+2)
			if !pages[targetPage-1].IsScanned {
				pages[targetPage-1].Text = fmt.Sprintf("%s %s 本章引言与目标", ch.Code, ch.TitleZh)
			}
		} else {
			parentCopy := currentUnitID
			secNum := i % 4
			ch := repository.TextbookChapter{
				ID:       fmt.Sprintf("%s_s_%d", currentUnitID, secNum),
				ParentID: &parentCopy,
				NodeType: "section",
				Code:     fmt.Sprintf("%d.%d", unitIdx, secNum),
				TitleZh:  fmt.Sprintf("第%d章第%d节函数与方程探究", unitIdx, secNum),
			}
			chapters = append(chapters, ch)
			targetPage := min(numPages-1, i*3+2)
			if !pages[targetPage-1].IsScanned && i%10 != 9 {
				pages[targetPage-1].Text = fmt.Sprintf("%s %s 课堂探究与例题讲解", ch.Code, ch.TitleZh)
			}
		}
	}
	return chapters, pages
}

func TestAlignChaptersWithPDFPages_PrecomputesPageNormalizationOnceAndMatchesLegacy(t *testing.T) {
	chapters, pages := buildLargeAlignmentFixture(80, 300)

	want := legacyAlignChaptersWithPDFPagesForTest(chapters, pages)
	got := AlignChaptersWithPDFPages(chapters, pages)

	if len(got) != len(want) {
		t.Fatalf("len(got)=%d, want %d", len(got), len(want))
	}
	for i := range want {
		wSP, gSP := -1, -1
		if want[i].StartPage != nil {
			wSP = *want[i].StartPage
		}
		if got[i].StartPage != nil {
			gSP = *got[i].StartPage
		}
		wEP, gEP := -1, -1
		if want[i].EndPage != nil {
			wEP = *want[i].EndPage
		}
		if got[i].EndPage != nil {
			gEP = *got[i].EndPage
		}
		if wSP != gSP || wEP != gEP {
			t.Fatalf("chapter %s mismatch: got (%d,%d), want (%d,%d)", want[i].ID, gSP, gEP, wSP, wEP)
		}
	}

	pageTextSet := make(map[string]int)
	expectedReadablePages := 0
	for _, pg := range pages {
		if !pg.IsScanned && pg.Text != "" {
			pageTextSet[pg.Text]++
			expectedReadablePages++
		}
	}

	pageNormCalls := 0
	chapterNormCalls := 0
	countingNormalize := func(s string) string {
		if _, isPage := pageTextSet[s]; isPage {
			pageNormCalls++
		} else {
			chapterNormCalls++
		}
		return NormalizeKnowledgePointName(s)
	}

	_ = alignChaptersWithPDFPages(chapters, pages, countingNormalize)
	if pageNormCalls != expectedReadablePages {
		t.Fatalf("expected each readable page to be normalized exactly once (%d calls), got %d", expectedReadablePages, pageNormCalls)
	}
	if chapterNormCalls != len(chapters)*2 {
		t.Fatalf("expected chapter title+code normalization calls=%d, got %d", len(chapters)*2, chapterNormCalls)
	}
}

func BenchmarkAlignChaptersWithPDFPages_80Chapters300Pages(b *testing.B) {
	chapters, pages := buildLargeAlignmentFixture(80, 300)
	b.ResetTimer()
	for b.Loop() {
		_ = AlignChaptersWithPDFPages(chapters, pages)
	}
}
