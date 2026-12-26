package service

import (
	"bytes"
	"compress/zlib"
	"encoding/hex"
	"fmt"
	"testing"
	"unicode/utf16"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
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

	kids := ""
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
		kids += fmt.Sprintf("%d 0 R ", pObj)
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

	buf.WriteString(fmt.Sprintf("2 0 obj\n<< /Type /Pages /Count %d /Kids [ %s ] >>\nendobj\n", len(pages), kids))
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
