package service

import (
	"archive/zip"
	"bytes"
	"cmp"
	"encoding/xml"
	"fmt"
	"io"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

const (
	MaxPDFParsePages        = 50
	MaxImageParseBytes      = 10 * 1024 * 1024
	MaxZipUncompressedBytes = 30 * 1024 * 1024
	MaxZipEntries           = 500
)

type DocumentOutlineItem struct {
	Title      string `json:"title"`
	PageNumber int    `json:"pageNumber"`
	Level      int    `json:"level"`
}

type PreparsedChunkInput struct {
	PageNumber int    `json:"pageNumber,omitempty"`
	Heading    string `json:"heading,omitempty"`
	Content    string `json:"content"`
	NotesText  string `json:"notesText,omitempty"`
}

type ParsedDocumentOutput struct {
	PageCount    int
	IsScanned    bool
	ScannedPages []int
	Outline      []DocumentOutlineItem
	Chunks       []PreparsedChunkInput
	SummaryText  string
	WordCount    int
	Warning      *string
}

var (
	reHeadingLine = regexp.MustCompile(`^#{1,3}\s+(.+)$`)
	reSlideXML    = regexp.MustCompile(`(?i)^ppt/slides/slide(\d+)\.xml$`)
	reNotesXML    = regexp.MustCompile(`(?i)^ppt/notesSlides/notesSlide(\d+)\.xml$`)
	reWhitespace  = regexp.MustCompile(`\s+`)
)

// CountDocumentWords counts CJK characters individually plus Latin/numeric words.
func CountDocumentWords(text string) int {
	cleaned := strings.TrimSpace(text)
	if cleaned == "" {
		return 0
	}
	cjkCount := 0
	var nonCJK strings.Builder
	for _, r := range cleaned {
		if unicode.Is(unicode.Han, r) {
			cjkCount++
			nonCJK.WriteRune(' ')
		} else {
			nonCJK.WriteRune(r)
		}
	}
	latinFields := strings.Fields(nonCJK.String())
	return cjkCount + len(latinFields)
}

// BuildSummaryFromChunks builds a concise summary up to maxLen runes.
func BuildSummaryFromChunks(chunks []PreparsedChunkInput, maxLen int) string {
	if maxLen <= 0 {
		maxLen = 280
	}
	parts := make([]string, 0, len(chunks))
	for _, c := range chunks {
		sub := make([]string, 0, 3)
		if strings.TrimSpace(c.Heading) != "" {
			sub = append(sub, strings.TrimSpace(c.Heading))
		}
		if strings.TrimSpace(c.Content) != "" {
			sub = append(sub, strings.TrimSpace(c.Content))
		}
		if strings.TrimSpace(c.NotesText) != "" {
			sub = append(sub, strings.TrimSpace(c.NotesText))
		}
		if len(sub) > 0 {
			parts = append(parts, strings.Join(sub, " "))
		}
	}
	combined := strings.TrimSpace(reWhitespace.ReplaceAllString(strings.Join(parts, "\n"), " "))
	runes := []rune(combined)
	if len(runes) <= maxLen {
		return combined
	}
	return strings.TrimSpace(string(runes[:maxLen])) + "…"
}

func truncateRunes(s string, maxLen int) string {
	r := []rune(s)
	if len(r) <= maxLen {
		return s
	}
	return string(r[:maxLen])
}

func extractXMLTagTexts(data []byte, targetLocalNames map[string]struct{}) []string {
	dec := xml.NewDecoder(bytes.NewReader(data))
	texts := make([]string, 0)
	inTarget := false
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if _, ok := targetLocalNames[t.Name.Local]; ok {
				inTarget = true
			}
		case xml.EndElement:
			if _, ok := targetLocalNames[t.Name.Local]; ok {
				inTarget = false
			}
		case xml.CharData:
			if inTarget {
				s := strings.TrimSpace(string(t))
				if s != "" {
					texts = append(texts, s)
				}
			}
		}
	}
	return texts
}

func safeReadZipEntries(data []byte, filter func(name string) bool) (map[string][]byte, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return nil, fmt.Errorf("invalid archive: %w", err)
	}
	if len(zr.File) > MaxZipEntries {
		return nil, fmt.Errorf("Archive exceeds maximum entry limit (%d)", MaxZipEntries)
	}
	var totalUncompressed uint64
	var totalActualRead uint64
	out := make(map[string][]byte)
	for _, f := range zr.File {
		totalUncompressed += f.UncompressedSize64
		if totalUncompressed > MaxZipUncompressedBytes {
			return nil, fmt.Errorf("Archive uncompressed size exceeds safety limit (%d MB)", MaxZipUncompressedBytes/(1024*1024))
		}
		if !filter(f.Name) {
			continue
		}
		rc, err := f.Open()
		if err != nil {
			return nil, err
		}
		remaining := MaxZipUncompressedBytes - totalActualRead
		limited := io.LimitReader(rc, int64(remaining)+1)
		b, readErr := io.ReadAll(limited)
		_ = rc.Close()
		if readErr != nil {
			return nil, readErr
		}
		if uint64(len(b)) > remaining {
			return nil, fmt.Errorf("Archive decompressed content exceeds safety limit (%d MB)", MaxZipUncompressedBytes/(1024*1024))
		}
		totalActualRead += uint64(len(b))
		out[f.Name] = b
	}
	return out, nil
}

func ParsePlainTextBytes(data []byte, filename string) ParsedDocumentOutput {
	text := strings.TrimSpace(string(data))
	lines := strings.Split(strings.ReplaceAll(text, "\r\n", "\n"), "\n")
	outline := make([]DocumentOutlineItem, 0)
	chunks := make([]PreparsedChunkInput, 0)

	currentHeading := filename
	currentLines := make([]string, 0)
	sectionIdx := 1

	flush := func() {
		content := strings.TrimSpace(strings.Join(currentLines, "\n"))
		if content == "" {
			return
		}
		outline = append(outline, DocumentOutlineItem{
			Title:      truncateRunes(currentHeading, 100),
			PageNumber: sectionIdx,
			Level:      0,
		})
		chunks = append(chunks, PreparsedChunkInput{
			PageNumber: sectionIdx,
			Heading:    currentHeading,
			Content:    content,
		})
		sectionIdx++
		currentLines = currentLines[:0]
	}

	for _, line := range lines {
		if m := reHeadingLine.FindStringSubmatch(line); len(m) > 1 {
			if len(currentLines) > 0 {
				flush()
			}
			currentHeading = strings.TrimSpace(m[1])
		} else {
			currentLines = append(currentLines, line)
		}
	}
	flush()

	if len(chunks) == 0 && text != "" {
		chunks = append(chunks, PreparsedChunkInput{PageNumber: 1, Heading: filename, Content: text})
		outline = append(outline, DocumentOutlineItem{Title: filename, PageNumber: 1, Level: 0})
	}
	pageCount := max(len(chunks), 1)

	return ParsedDocumentOutput{
		PageCount:    pageCount,
		IsScanned:    false,
		ScannedPages: []int{},
		Outline:      outline,
		Chunks:       chunks,
		SummaryText:  BuildSummaryFromChunks(chunks, 280),
		WordCount:    CountDocumentWords(text),
	}
}

func ParseDocxBytes(data []byte) (ParsedDocumentOutput, error) {
	entries, err := safeReadZipEntries(data, func(name string) bool {
		return name == "word/document.xml"
	})
	if err != nil {
		return ParsedDocumentOutput{}, err
	}
	docXML, ok := entries["word/document.xml"]
	if !ok {
		return ParsedDocumentOutput{}, fmt.Errorf("Invalid DOCX archive: word/document.xml not found")
	}

	// Extract paragraphs by <w:p> boundaries
	dec := xml.NewDecoder(bytes.NewReader(docXML))
	paragraphs := make([]string, 0)
	var curPara strings.Builder
	inP := false
	inT := false
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if t.Name.Local == "p" {
				inP = true
				curPara.Reset()
			} else if t.Name.Local == "t" && inP {
				inT = true
			}
		case xml.EndElement:
			if t.Name.Local == "t" {
				inT = false
			} else if t.Name.Local == "p" && inP {
				inP = false
				line := strings.TrimSpace(curPara.String())
				if line != "" {
					paragraphs = append(paragraphs, line)
				}
			}
		case xml.CharData:
			if inP && inT {
				curPara.Write(t)
			}
		}
	}

	chunks := make([]PreparsedChunkInput, 0)
	outline := make([]DocumentOutlineItem, 0)
	var buf []string
	charCount := 0
	chunkIdx := 1

	flush := func() {
		if len(buf) == 0 {
			return
		}
		heading := truncateRunes(buf[0], 80)
		content := strings.Join(buf, "\n")
		outline = append(outline, DocumentOutlineItem{Title: heading, PageNumber: chunkIdx, Level: 0})
		chunks = append(chunks, PreparsedChunkInput{PageNumber: chunkIdx, Heading: heading, Content: content})
		chunkIdx++
		buf = nil
		charCount = 0
	}

	for _, p := range paragraphs {
		if charCount+len([]rune(p)) > 1500 && len(buf) > 0 {
			flush()
		}
		buf = append(buf, p)
		charCount += len([]rune(p))
	}
	flush()

	totalWords := 0
	for _, c := range chunks {
		totalWords += CountDocumentWords(c.Content)
	}
	pageCount := max(len(chunks), 1)

	return ParsedDocumentOutput{
		PageCount:    pageCount,
		IsScanned:    false,
		ScannedPages: []int{},
		Outline:      outline,
		Chunks:       chunks,
		SummaryText:  BuildSummaryFromChunks(chunks, 280),
		WordCount:    totalWords,
	}, nil
}

func ParsePptxBytes(data []byte) (ParsedDocumentOutput, error) {
	entries, err := safeReadZipEntries(data, func(name string) bool {
		return reSlideXML.MatchString(name) || reNotesXML.MatchString(name)
	})
	if err != nil {
		return ParsedDocumentOutput{}, err
	}

	type slideEntry struct {
		name string
		num  int
	}
	slides := make([]slideEntry, 0)
	notesBySlide := make(map[int]string)

	for name, content := range entries {
		if m := reSlideXML.FindStringSubmatch(name); len(m) > 1 {
			n, _ := strconv.Atoi(m[1])
			slides = append(slides, slideEntry{name: name, num: n})
		} else if m := reNotesXML.FindStringSubmatch(name); len(m) > 1 {
			n, _ := strconv.Atoi(m[1])
			texts := extractXMLTagTexts(content, map[string]struct{}{"t": {}})
			cleaned := strings.TrimSpace(reWhitespace.ReplaceAllString(strings.Join(texts, " "), " "))
			if cleaned != "" {
				notesBySlide[n] = cleaned
			}
		}
	}

	slices.SortFunc(slides, func(a, b slideEntry) int { return cmp.Compare(a.num, b.num) })
	totalSlides := len(slides)
	if len(slides) > MaxPDFParsePages {
		slides = slides[:MaxPDFParsePages]
	}

	chunks := make([]PreparsedChunkInput, 0, len(slides))
	outline := make([]DocumentOutlineItem, 0, len(slides))
	totalWords := 0

	for _, s := range slides {
		texts := extractXMLTagTexts(entries[s.name], map[string]struct{}{"t": {}})
		slideText := strings.TrimSpace(strings.Join(texts, "\n"))
		notesText := notesBySlide[s.num]
		heading := fmt.Sprintf("幻灯片 %d", s.num)
		if len(texts) > 0 && strings.TrimSpace(texts[0]) != "" {
			heading = truncateRunes(strings.TrimSpace(texts[0]), 80)
		}
		outline = append(outline, DocumentOutlineItem{Title: heading, PageNumber: s.num, Level: 0})
		if slideText != "" || notesText != "" {
			totalWords += CountDocumentWords(slideText + " " + notesText)
			chunks = append(chunks, PreparsedChunkInput{
				PageNumber: s.num,
				Heading:    heading,
				Content:    slideText,
				NotesText:  notesText,
			})
		}
	}

	return ParsedDocumentOutput{
		PageCount:    totalSlides,
		IsScanned:    false,
		ScannedPages: []int{},
		Outline:      outline,
		Chunks:       chunks,
		SummaryText:  BuildSummaryFromChunks(chunks, 280),
		WordCount:    totalWords,
	}, nil
}

// detectSupportedImageMIME checks whether data/filename/mimeType represents a supported exam image (PNG/JPEG/WebP).
func detectSupportedImageMIME(data []byte, filename, mimeType string) (string, bool) {
	lowerName := strings.ToLower(strings.TrimSpace(filename))
	lowerMime := strings.ToLower(strings.TrimSpace(mimeType))

	// Sniff magic bytes first when data is available.
	if len(data) >= 12 {
		if bytes.HasPrefix(data, []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}) {
			return "image/png", true
		}
		if len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF {
			return "image/jpeg", true
		}
		if bytes.Equal(data[:4], []byte("RIFF")) && bytes.Equal(data[8:12], []byte("WEBP")) {
			return "image/webp", true
		}
	} else if len(data) >= 8 {
		if bytes.HasPrefix(data, []byte{0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A}) {
			return "image/png", true
		}
		if len(data) >= 3 && data[0] == 0xFF && data[1] == 0xD8 && data[2] == 0xFF {
			return "image/jpeg", true
		}
	}

	switch lowerMime {
	case "image/png":
		return "image/png", true
	case "image/jpeg", "image/jpg":
		return "image/jpeg", true
	case "image/webp":
		return "image/webp", true
	}

	switch {
	case strings.HasSuffix(lowerName, ".png"):
		return "image/png", true
	case strings.HasSuffix(lowerName, ".jpg"), strings.HasSuffix(lowerName, ".jpeg"):
		return "image/jpeg", true
	case strings.HasSuffix(lowerName, ".webp"):
		return "image/webp", true
	}
	return "", false
}

// ParseImageBytes validates an uploaded exam/document image (PNG/JPEG/WebP) and routes it
// to vision preprocessing (PageCount: 1, IsScanned: true, ScannedPages: [1]).
func ParseImageBytes(data []byte, filename, mimeType string) (ParsedDocumentOutput, error) {
	if len(data) == 0 {
		return ParsedDocumentOutput{}, fmt.Errorf("图片文件内容为空，请重新选择图片后上传。")
	}
	if len(data) > MaxImageParseBytes {
		return ParsedDocumentOutput{}, fmt.Errorf("图片文件体积超过 %dMB 上限，请压缩后重新上传。", MaxImageParseBytes/(1024*1024))
	}
	if _, ok := detectSupportedImageMIME(data, filename, mimeType); !ok {
		return ParsedDocumentOutput{}, fmt.Errorf("仅支持 PNG、JPEG、WebP 格式的图片试卷。")
	}
	title := strings.TrimSpace(filename)
	if title == "" {
		title = "图片文档"
	}
	return ParsedDocumentOutput{
		PageCount:    1,
		IsScanned:    true,
		ScannedPages: []int{1},
		Outline: []DocumentOutlineItem{
			{Title: truncateRunes(title, 100), PageNumber: 1, Level: 0},
		},
		Chunks:      []PreparsedChunkInput{},
		SummaryText: "",
		WordCount:   0,
	}, nil
}

// ParseDocumentBytes parses plain text, Markdown, DOCX, PPTX, PDF, or routes PNG/JPEG/WebP images to vision preprocessing.
func ParseDocumentBytes(data []byte, filename, mimeType string) (ParsedDocumentOutput, error) {
	lowerName := strings.ToLower(filename)
	lowerMime := strings.ToLower(mimeType)

	if strings.HasSuffix(lowerName, ".doc") && !strings.HasSuffix(lowerName, ".docx") {
		return ParsedDocumentOutput{}, fmt.Errorf("暂不支持旧版二进制 .doc 格式，请在 Word/WPS 中另存为 .docx 后重新上传。")
	}
	if strings.HasSuffix(lowerName, ".ppt") && !strings.HasSuffix(lowerName, ".pptx") {
		return ParsedDocumentOutput{}, fmt.Errorf("暂不支持旧版二进制 .ppt 格式，请在 PowerPoint/WPS 中另存为 .pptx 后重新上传。")
	}
	if strings.Contains(lowerMime, "presentationml") || strings.HasSuffix(lowerName, ".pptx") {
		return ParsePptxBytes(data)
	}
	if strings.Contains(lowerMime, "wordprocessingml") || strings.HasSuffix(lowerName, ".docx") {
		return ParseDocxBytes(data)
	}
	if strings.HasPrefix(lowerMime, "text/") || strings.HasSuffix(lowerName, ".md") || strings.HasSuffix(lowerName, ".txt") {
		return ParsePlainTextBytes(data, filename), nil
	}
	if lowerMime == "application/pdf" || strings.HasSuffix(lowerName, ".pdf") {
		if len(data) > MaxPDFParseBytes {
			return ParsedDocumentOutput{}, fmt.Errorf("PDF 文件体积超过 %dMB 上限，请压缩或拆分后重新上传。", MaxPDFParseBytes/(1024*1024))
		}
		extracted := ExtractPDFTextPages(data, MaxPDFParsePages)
		chunks := make([]PreparsedChunkInput, 0, len(extracted.Pages))
		outline := make([]DocumentOutlineItem, 0, len(extracted.Pages))
		for _, pg := range extracted.Pages {
			if pg.IsScanned || strings.TrimSpace(pg.Text) == "" {
				continue
			}
			heading := fmt.Sprintf("%s · 第 %d 页", filename, pg.PageNumber)
			outline = append(outline, DocumentOutlineItem{
				Title:      truncateRunes(heading, 100),
				PageNumber: pg.PageNumber,
				Level:      0,
			})
			chunks = append(chunks, PreparsedChunkInput{
				PageNumber: pg.PageNumber,
				Heading:    heading,
				Content:    pg.Text,
			})
		}
		scanned := extracted.ScannedPages
		if scanned == nil {
			scanned = []int{}
		}
		return ParsedDocumentOutput{
			PageCount:    max(extracted.PageCount, 1),
			IsScanned:    extracted.IsScanned,
			ScannedPages: scanned,
			Outline:      outline,
			Chunks:       chunks,
			SummaryText:  BuildSummaryFromChunks(chunks, 280),
			WordCount:    extracted.WordCount,
		}, nil
	}
	if _, ok := detectSupportedImageMIME(data, filename, mimeType); ok {
		return ParseImageBytes(data, filename, mimeType)
	}

	display := mimeType
	if display == "" {
		display = filename
	}
	return ParsedDocumentOutput{}, fmt.Errorf("Unsupported document format for parsing: %s", display)
}
