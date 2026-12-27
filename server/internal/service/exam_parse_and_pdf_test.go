package service

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
)

// buildValidXrefPDF builds a spec-compliant PDF with an xref table so github.com/dslipak/pdf parses it directly.
func buildValidXrefPDF(pageTexts []string) []byte {
	var buf bytes.Buffer
	buf.WriteString("%PDF-1.4\n")

	offsets := make(map[int]int)
	writeObj := func(num int, body string) {
		offsets[num] = buf.Len()
		buf.WriteString(fmt.Sprintf("%d 0 obj\n%s\nendobj\n", num, body))
	}

	// 1: Catalog, 2: Pages, 3: Font
	writeObj(1, "<< /Type /Catalog /Pages 2 0 R >>")

	var kids []string
	nextObj := 4
	type pageEntry struct {
		pNum int
		cNum int
		text string
	}
	var entries []pageEntry
	for _, txt := range pageTexts {
		pNum := nextObj
		cNum := nextObj + 1
		nextObj += 2
		kids = append(kids, fmt.Sprintf("%d 0 R", pNum))
		entries = append(entries, pageEntry{pNum: pNum, cNum: cNum, text: txt})
	}

	writeObj(2, fmt.Sprintf("<< /Type /Pages /Kids [ %s ] /Count %d >>", strings.Join(kids, " "), len(entries)))
	writeObj(3, "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")

	for _, e := range entries {
		writeObj(e.pNum, fmt.Sprintf("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents %d 0 R >>", e.cNum))
		var stream string
		if strings.TrimSpace(e.text) != "" {
			escaped := strings.NewReplacer("\\", "\\\\", "(", "\\(", ")", "\\)").Replace(e.text)
			stream = fmt.Sprintf("BT /F1 12 Tf 72 720 Td (%s) Tj ET", escaped)
		} else {
			stream = "q 595 0 0 842 0 0 cm /Im0 Do Q"
		}
		writeObj(e.cNum, fmt.Sprintf("<< /Length %d >>\nstream\n%s\nendstream", len(stream), stream))
	}

	xrefOffset := buf.Len()
	totalObjs := nextObj
	buf.WriteString(fmt.Sprintf("xref\n0 %d\n0000000000 65535 f \n", totalObjs))
	for i := 1; i < totalObjs; i++ {
		buf.WriteString(fmt.Sprintf("%010d 00000 n \n", offsets[i]))
	}
	buf.WriteString(fmt.Sprintf("trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n", totalObjs, xrefOffset))
	return buf.Bytes()
}

func TestParseDocumentBytes_RealXrefPDFAndScannedDetection(t *testing.T) {
	pdfBytes := buildValidXrefPDF([]string{
		"Unit 1 Quadratic Equations Question 1 Solve x^2 - 5x + 6 = 0 and verify roots",
		"", // scanned / image-only page
		"Unit 2 Quadratic Functions Question 2 Find vertex and axis of symmetry for y = x^2 - 2x",
	})

	parsed, err := ParseDocumentBytes(pdfBytes, "math_exam.pdf", "application/pdf")
	if err != nil {
		t.Fatalf("ParseDocumentBytes failed: %v", err)
	}
	if parsed.PageCount != 3 {
		t.Fatalf("expected PageCount=3, got %d", parsed.PageCount)
	}
	if parsed.IsScanned {
		t.Fatalf("expected IsScanned=false for 2/3 text pages, got true")
	}
	if len(parsed.ScannedPages) != 1 || parsed.ScannedPages[0] != 2 {
		t.Fatalf("expected ScannedPages=[2], got %v", parsed.ScannedPages)
	}
	if len(parsed.Chunks) != 2 {
		t.Fatalf("expected 2 text chunks, got %d", len(parsed.Chunks))
	}
	if parsed.WordCount < 15 {
		t.Fatalf("expected WordCount >= 15, got %d", parsed.WordCount)
	}
	if !strings.Contains(parsed.Chunks[0].Content, "Quadratic Equations") {
		t.Fatalf("expected page 1 chunk to contain Quadratic Equations, got %q", parsed.Chunks[0].Content)
	}
}

func TestParseDocumentBytes_PDFSizeGuardrail(t *testing.T) {
	oversized := make([]byte, MaxPDFParseBytes+1)
	copy(oversized[:5], "%PDF-")
	_, err := ParseDocumentBytes(oversized, "huge.pdf", "application/pdf")
	if err == nil {
		t.Fatalf("expected error for oversized PDF")
	}
	if !strings.Contains(err.Error(), "25MB") {
		t.Fatalf("expected 25MB limit error, got %v", err)
	}
}

func TestParseDocumentBytes_ImageFormatsRoutedToVisionPreprocessing(t *testing.T) {
	cases := []struct {
		name     string
		filename string
		mime     string
		header   []byte
	}{
		{
			name:     "PNG",
			filename: "exam_page1.png",
			mime:     "image/png",
			header:   []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, 0x00, 0x00, 0x00, 0x0D},
		},
		{
			name:     "JPEG",
			filename: "exam_page1.jpg",
			mime:     "image/jpeg",
			header:   []byte{0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 'J', 'F', 'I', 'F', 0x00, 0x01},
		},
		{
			name:     "WebP",
			filename: "exam_page1.webp",
			mime:     "image/webp",
			header:   []byte{'R', 'I', 'F', 'F', 0x24, 0x00, 0x00, 0x00, 'W', 'E', 'B', 'P'},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			out, err := ParseDocumentBytes(tc.header, tc.filename, tc.mime)
			if err != nil {
				t.Fatalf("expected image %s to be accepted, got err: %v", tc.name, err)
			}
			if out.PageCount != 1 || !out.IsScanned || len(out.ScannedPages) != 1 || out.ScannedPages[0] != 1 {
				t.Fatalf("unexpected image parse output: %+v", out)
			}
		})
	}
}

func buildMinimalDocx(paragraphs []string) []byte {
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, _ := zw.Create("word/document.xml")
	var xmlBuf strings.Builder
	xmlBuf.WriteString(`<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>`)
	for _, p := range paragraphs {
		xmlBuf.WriteString(`<w:p><w:r><w:t>` + p + `</w:t></w:r></w:p>`)
	}
	xmlBuf.WriteString(`</w:body></w:document>`)
	_, _ = w.Write([]byte(xmlBuf.String()))
	_ = zw.Close()
	return buf.Bytes()
}

func TestAIService_ParseExamToAssignment_PDFDocxAndVisionImage(t *testing.T) {
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: string(ai.ProviderMock)}, nil)
	svc := NewAIService(reg, nil, nil, nil, nil)
	teacher := &auth.AuthUser{ID: "u_t1", SchoolID: "sch_1", Role: "teacher"}

	// 1. Digital DOCX exam (mock fallback heuristic split)
	docxBytes := buildMinimalDocx([]string{
		"1. 解方程 x^2 - 5x + 6 = 0（10分）",
		"2. 求二次函数 y = x^2 - 2x + 3 的顶点坐标（15分）",
	})
	res, err := svc.ParseExamToAssignment(context.Background(), teacher, ParseExamRequest{
		FileName:  "期中数学测试.docx",
		MimeType:  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		FileBytes: docxBytes,
		Subject:   "数学",
	})
	if err != nil {
		t.Fatalf("ParseExamToAssignment docx failed: %v", err)
	}
	if res.SourceType != "docx" {
		t.Fatalf("expected sourceType=docx, got %q", res.SourceType)
	}
	if len(res.Questions) < 2 {
		t.Fatalf("expected >= 2 split questions from docx, got %d", len(res.Questions))
	}

	// 2. Digital PDF exam
	pdfBytes := buildValidXrefPDF([]string{
		"1. Solve x^2 - 4 = 0 (10 pts)",
		"2. Find the derivative of f(x) = x^3 + 2x (15 pts)",
	})
	pdfRes, err := svc.ParseExamToAssignment(context.Background(), teacher, ParseExamRequest{
		FileName:  "algebra_quiz.pdf",
		MimeType:  "application/pdf",
		FileBytes: pdfBytes,
		Subject:   "Math",
		RequestProviderConfig: ai.RequestProviderConfig{
			Locale: "en",
		},
	})
	if err != nil {
		t.Fatalf("ParseExamToAssignment pdf failed: %v", err)
	}
	if pdfRes.SourceType != "pdf" || pdfRes.PageCount != 2 || len(pdfRes.Questions) < 1 {
		t.Fatalf("unexpected pdf parse result: %+v", pdfRes)
	}

	// 3. Image exam without vision provider -> clear actionable error, no fake questions
	pngHeader, _ := base64.StdEncoding.DecodeString("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")
	_, err = svc.ParseExamToAssignment(context.Background(), teacher, ParseExamRequest{
		FileName:  "photo_exam.png",
		MimeType:  "image/png",
		FileBytes: pngHeader,
	})
	if err == nil || !strings.Contains(err.Error(), "视觉") {
		t.Fatalf("expected actionable Chinese vision error, got: %v", err)
	}

	// 4. Image exam with mocked Vision OpenAI-compatible server -> structured questions
	t.Cleanup(ai.EnableLoopbackForTest())
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"choices":[{"message":{"content":"{\"titleZh\":\"九年级数学随堂测\",\"titleEn\":\"Grade 9 Math Quiz\",\"descriptionZh\":\"拍照试卷自动拆题\",\"descriptionEn\":\"Auto-parsed from photo\",\"maxScore\":20,\"questions\":[{\"id\":\"q1\",\"prompt\":\"计算 $2^3 + \\\\sqrt{16}$\",\"type\":\"problem-solving\",\"points\":10,\"answerKey\":\"12\"},{\"id\":\"q2\",\"prompt\":\"解方程 $x-3=5$\",\"type\":\"short-answer\",\"points\":10,\"answerKey\":\"x=8\"}],\"rubric\":[{\"criterion\":\"计算准确\",\"maxPoints\":20,\"description\":\"步骤完整且结果正确\"}]}"}}]}`))
	}))
	defer srv.Close()

	visionReg := ai.NewRegistry(config.AIConfig{
		DefaultProvider: string(ai.ProviderOpenAI),
		OpenAIAPIKey:    "test-key",
		OpenAIBaseURL:   srv.URL,
		OpenAIModel:     "gpt-4o-mini",
	}, srv.Client())
	visionSvc := NewAIService(visionReg, nil, nil, nil, nil)
	imgRes, err := visionSvc.ParseExamToAssignment(context.Background(), teacher, ParseExamRequest{
		FileName:  "photo_exam.png",
		MimeType:  "image/png",
		FileBytes: pngHeader,
		Subject:   "数学",
	})
	if err != nil {
		t.Fatalf("expected vision image exam parse to succeed, got err: %v", err)
	}
	if imgRes.SourceType != "image" || len(imgRes.Questions) != 2 || imgRes.MaxScore != 20 {
		t.Fatalf("unexpected vision exam parse result: %+v", imgRes)
	}
}
