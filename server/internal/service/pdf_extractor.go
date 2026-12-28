package service

import (
	"bytes"
	"compress/zlib"
	"encoding/hex"
	"fmt"
	"io"
	"maps"
	"regexp"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	dslipakpdf "github.com/dslipak/pdf"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

const (
	MaxPDFParseBytes        = 25 * 1024 * 1024 // 25 MiB single-PDF safety cap to prevent OOM
	maxBuiltinPDFParsePages = 300
	maxPDFStreamDecompress  = 4 * 1024 * 1024 // 4 MiB per stream safety cap
	minReadablePageRunes    = 8
	minReadableRuneRatio    = 0.55
	pdfChunkMaxRunes        = 1200
)

// PDFExtractedPage holds clean text extracted from a single PDF page.
type PDFExtractedPage struct {
	PageNumber int
	Text       string
	IsScanned  bool
}

// PDFExtractionResult holds full page-level extraction results for a PDF payload.
type PDFExtractionResult struct {
	PageCount    int
	Pages        []PDFExtractedPage
	ScannedPages []int
	IsScanned    bool
	WordCount    int
}

// BuiltinTextbookChunk represents a chapter-aligned text chunk ready for textbook_document_chunks.
type BuiltinTextbookChunk struct {
	PageNumber int
	ChapterID  *string
	Heading    string
	Content    string
}

var (
	rePDFObj         = regexp.MustCompile(`(?s)(\d+)\s+\d+\s+obj\b(.*?)\bendobj\b`)
	rePDFPagesCount  = regexp.MustCompile(`/Type\s*/Pages\b[^>]*/Count\s+(\d+)`)
	rePDFPageType    = regexp.MustCompile(`/Type\s*/Page\b`)
	rePDFPagesType   = regexp.MustCompile(`/Type\s*/Pages\b`)
	rePDFContentsRef = regexp.MustCompile(`/Contents\s+(?:(\d+)\s+\d+\s+R|\[([^\]]+)\])`)
	rePDFIndirectRef = regexp.MustCompile(`(\d+)\s+\d+\s+R`)
	rePDFBFChar      = regexp.MustCompile(`(?s)beginbfchar(.*?)endbfchar`)
	rePDFBFRange     = regexp.MustCompile(`(?s)beginbfrange(.*?)endbfrange`)
	rePDFHexPair     = regexp.MustCompile(`<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>`)
	rePDFRangeTriple = regexp.MustCompile(`<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>`)
	rePDFTextBlock   = regexp.MustCompile(`(?s)\bBT\b(.*?)\bET\b`)
)

// extractPDFTextPagesWithLibrary extracts text page-by-page using the pure-Go dslipak/pdf parser.
// Panic recovery is enabled so malformed or hostile PDFs can never crash the server.
func extractPDFTextPagesWithLibrary(data []byte, maxPages int) (res PDFExtractionResult, ok bool) {
	defer func() {
		if r := recover(); r != nil {
			res = PDFExtractionResult{}
			ok = false
		}
	}()

	reader, err := dslipakpdf.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil || reader == nil {
		return PDFExtractionResult{}, false
	}

	numPages := reader.NumPage()
	if numPages <= 0 {
		return PDFExtractionResult{}, false
	}

	parseLimit := min(numPages, maxPages)
	pages := make([]PDFExtractedPage, 0, parseLimit)
	scannedPages := make([]int, 0)
	totalWords := 0

	for pageNum := 1; pageNum <= parseLimit; pageNum++ {
		page := reader.Page(pageNum)
		if page.V.IsNull() {
			scannedPages = append(scannedPages, pageNum)
			pages = append(pages, PDFExtractedPage{
				PageNumber: pageNum,
				Text:       "",
				IsScanned:  true,
			})
			continue
		}
		rawText, textErr := page.GetPlainText(nil)
		cleanText, readable := sanitizeExtractedPDFText(rawText)
		if textErr != nil || !readable {
			scannedPages = append(scannedPages, pageNum)
			pages = append(pages, PDFExtractedPage{
				PageNumber: pageNum,
				Text:       "",
				IsScanned:  true,
			})
			continue
		}
		totalWords += CountDocumentWords(cleanText)
		pages = append(pages, PDFExtractedPage{
			PageNumber: pageNum,
			Text:       cleanText,
			IsScanned:  false,
		})
	}

	isScanned := totalWords == 0 || (len(pages) > 0 && len(scannedPages)*2 >= len(pages))
	return PDFExtractionResult{
		PageCount:    numPages,
		Pages:        pages,
		ScannedPages: scannedPages,
		IsScanned:    isScanned,
		WordCount:    totalWords,
	}, true
}

// ExtractPDFTextPages performs pure-Go text extraction on a PDF payload.
// It uses github.com/dslipak/pdf as primary parser (supporting xref tables, object streams,
// multi-stream pages, and CJK/CID fonts) and falls back to the lightweight stream parser
// for minimal/synthetic PDFs without full xref tables, while enforcing size and page limits.
func ExtractPDFTextPages(data []byte, maxPages int) PDFExtractionResult {
	if maxPages <= 0 {
		maxPages = maxBuiltinPDFParsePages
	}
	if len(data) < 5 || len(data) > MaxPDFParseBytes || !bytes.Equal(data[:5], []byte("%PDF-")) {
		return PDFExtractionResult{}
	}

	libRes, libOK := extractPDFTextPagesWithLibrary(data, maxPages)
	if libOK && libRes.WordCount > 0 {
		return libRes
	}

	fallbackRes := extractPDFTextPagesLightweight(data, maxPages)
	if fallbackRes.WordCount > 0 || !libOK {
		return fallbackRes
	}
	return libRes
}

func extractPDFTextPagesLightweight(data []byte, maxPages int) PDFExtractionResult {

	objects := make(map[int][]byte)
	var pageObjNums []int
	var globalCMap map[uint32]string

	matches := rePDFObj.FindAllSubmatch(data, -1)
	for _, m := range matches {
		if len(m) < 3 {
			continue
		}
		objNum, err := strconv.Atoi(string(m[1]))
		if err != nil {
			continue
		}
		body := m[2]
		objects[objNum] = body

		// Detect ToUnicode CMap streams
		if bytes.Contains(body, []byte("begincmap")) || bytes.Contains(body, []byte("beginbfchar")) || bytes.Contains(body, []byte("beginbfrange")) {
			if stream := extractPDFStreamBytes(body); len(stream) > 0 {
				if cm := parsePDFToUnicodeCMap(stream); len(cm) > 0 {
					if globalCMap == nil {
						globalCMap = make(map[uint32]string, len(cm))
					}
					maps.Copy(globalCMap, cm)
				}
			}
		} else if bytes.Contains(body, []byte("/Filter")) && bytes.Contains(body, []byte("/FlateDecode")) {
			// Check if a compressed stream is a ToUnicode CMap
			if bytes.Contains(body, []byte("/Length")) && !bytes.Contains(body, []byte("/Subtype /Image")) && !bytes.Contains(body, []byte("/Subtype/Image")) {
				if stream := extractPDFStreamBytes(body); len(stream) > 0 && (bytes.Contains(stream, []byte("beginbfchar")) || bytes.Contains(stream, []byte("beginbfrange"))) {
					if cm := parsePDFToUnicodeCMap(stream); len(cm) > 0 {
						if globalCMap == nil {
							globalCMap = make(map[uint32]string, len(cm))
						}
						maps.Copy(globalCMap, cm)
					}
				}
			}
		}

		if rePDFPageType.Match(body) && !rePDFPagesType.Match(body) {
			pageObjNums = append(pageObjNums, objNum)
		}
	}

	pageCount := len(pageObjNums)
	if cm := rePDFPagesCount.FindSubmatch(data); len(cm) > 1 {
		if n, err := strconv.Atoi(string(cm[1])); err == nil && n > pageCount {
			pageCount = n
		}
	}
	if pageCount <= 0 {
		approx := bytes.Count(data, []byte("/Type /Page")) - bytes.Count(data, []byte("/Type /Pages"))
		if approx > 0 {
			pageCount = approx
		} else {
			pageCount = 1
		}
	}

	parseLimit := min(len(pageObjNums), maxPages)
	pages := make([]PDFExtractedPage, 0, parseLimit)
	scannedPages := make([]int, 0)
	totalWords := 0

	for i := range parseLimit {
		pageNum := i + 1
		pageBody := objects[pageObjNums[i]]
		var streamBuf bytes.Buffer

		if refMatch := rePDFContentsRef.FindSubmatch(pageBody); len(refMatch) >= 3 {
			if len(refMatch[1]) > 0 {
				if cid, err := strconv.Atoi(string(refMatch[1])); err == nil {
					if cBody, ok := objects[cid]; ok {
						streamBuf.Write(extractPDFStreamBytes(cBody))
						streamBuf.WriteByte('\n')
					}
				}
			} else if len(refMatch[2]) > 0 {
				for _, rm := range rePDFIndirectRef.FindAllSubmatch(refMatch[2], -1) {
					if len(rm) > 1 {
						if cid, err := strconv.Atoi(string(rm[1])); err == nil {
							if cBody, ok := objects[cid]; ok {
								streamBuf.Write(extractPDFStreamBytes(cBody))
								streamBuf.WriteByte('\n')
							}
						}
					}
				}
			}
		}

		rawText := extractTextFromPDFContentStream(streamBuf.Bytes(), globalCMap)
		cleanText, readable := sanitizeExtractedPDFText(rawText)
		if !readable {
			scannedPages = append(scannedPages, pageNum)
			pages = append(pages, PDFExtractedPage{
				PageNumber: pageNum,
				Text:       "",
				IsScanned:  true,
			})
			continue
		}
		totalWords += CountDocumentWords(cleanText)
		pages = append(pages, PDFExtractedPage{
			PageNumber: pageNum,
			Text:       cleanText,
			IsScanned:  false,
		})
	}

	// If no /Page objects were parsed (e.g., linearized/object-stream PDF), mark pages as scanned cleanly.
	if len(pages) == 0 && pageCount > 0 {
		lim := min(pageCount, maxPages)
		for p := 1; p <= lim; p++ {
			scannedPages = append(scannedPages, p)
		}
	}

	isScanned := totalWords == 0 || (len(pages) > 0 && len(scannedPages)*2 >= len(pages))
	return PDFExtractionResult{
		PageCount:    pageCount,
		Pages:        pages,
		ScannedPages: scannedPages,
		IsScanned:    isScanned,
		WordCount:    totalWords,
	}
}

func extractPDFStreamBytes(objBody []byte) []byte {
	idx := bytes.Index(objBody, []byte("stream"))
	if idx < 0 {
		return nil
	}
	start := idx + len("stream")
	if start < len(objBody) && objBody[start] == '\r' {
		start++
	}
	if start < len(objBody) && objBody[start] == '\n' {
		start++
	}
	end := bytes.Index(objBody[start:], []byte("endstream"))
	if end < 0 {
		return nil
	}
	raw := objBody[start : start+end]
	header := objBody[:idx]
	if bytes.Contains(header, []byte("/FlateDecode")) {
		zr, err := zlib.NewReader(bytes.NewReader(bytes.TrimSpace(raw)))
		if err != nil {
			zr, err = zlib.NewReader(bytes.NewReader(raw))
			if err != nil {
				return nil
			}
		}
		defer func() { _ = zr.Close() }()
		out, err := io.ReadAll(io.LimitReader(zr, maxPDFStreamDecompress))
		if err != nil {
			return nil
		}
		return out
	}
	return raw
}

func parsePDFToUnicodeCMap(stream []byte) map[uint32]string {
	cm := make(map[uint32]string)
	for _, blk := range rePDFBFChar.FindAllSubmatch(stream, -1) {
		if len(blk) < 2 {
			continue
		}
		for _, pair := range rePDFHexPair.FindAllSubmatch(blk[1], -1) {
			if len(pair) < 3 {
				continue
			}
			src, err := strconv.ParseUint(string(pair[1]), 16, 32)
			if err != nil {
				continue
			}
			dst := decodePDFHexToUTF8(string(pair[2]))
			if dst != "" {
				cm[uint32(src)] = dst
			}
		}
	}
	for _, blk := range rePDFBFRange.FindAllSubmatch(stream, -1) {
		if len(blk) < 2 {
			continue
		}
		for _, tri := range rePDFRangeTriple.FindAllSubmatch(blk[1], -1) {
			if len(tri) < 4 {
				continue
			}
			lo, err1 := strconv.ParseUint(string(tri[1]), 16, 32)
			hi, err2 := strconv.ParseUint(string(tri[2]), 16, 32)
			base, err3 := strconv.ParseUint(string(tri[3]), 16, 32)
			if err1 != nil || err2 != nil || err3 != nil || hi < lo || hi-lo > 1024 {
				continue
			}
			for code := lo; code <= hi; code++ {
				r := rune(base + (code - lo))
				if utf8.ValidRune(r) {
					cm[uint32(code)] = string(r)
				}
			}
		}
	}
	return cm
}

func decodePDFHexToUTF8(hexStr string) string {
	clean := strings.TrimSpace(hexStr)
	if len(clean)%2 == 1 {
		clean += "0"
	}
	raw, err := hex.DecodeString(clean)
	if err != nil || len(raw) == 0 {
		return ""
	}
	// UTF-16BE with BOM
	if len(raw) >= 2 && raw[0] == 0xFE && raw[1] == 0xFF {
		return decodeUTF16BE(raw[2:])
	}
	// UTF-16BE without BOM (2-byte aligned, e.g. CJK BMP)
	if len(raw)%2 == 0 && (len(raw) == 2 || (raw[0] == 0x00 || raw[0] >= 0x30)) {
		s := decodeUTF16BE(raw)
		if isLikelyReadableText(s) {
			return s
		}
	}
	if utf8.Valid(raw) {
		return string(raw)
	}
	return ""
}

func decodeUTF16BE(b []byte) string {
	if len(b) < 2 {
		return ""
	}
	u16 := make([]uint16, 0, len(b)/2)
	for i := 0; i+1 < len(b); i += 2 {
		u16 = append(u16, uint16(b[i])<<8|uint16(b[i+1]))
	}
	return string(utf16.Decode(u16))
}

func extractTextFromPDFContentStream(stream []byte, cmap map[uint32]string) string {
	if len(stream) == 0 {
		return ""
	}
	blocks := rePDFTextBlock.FindAllSubmatch(stream, -1)
	if len(blocks) == 0 {
		return ""
	}
	var out strings.Builder
	for _, blk := range blocks {
		if len(blk) < 2 {
			continue
		}
		txt := parsePDFTextOperators(blk[1], cmap)
		if txt != "" {
			if out.Len() > 0 {
				out.WriteByte('\n')
			}
			out.WriteString(txt)
		}
	}
	return out.String()
}

func parsePDFTextOperators(block []byte, cmap map[uint32]string) string {
	var out strings.Builder
	i := 0
	n := len(block)
	for i < n {
		switch block[i] {
		case '(':
			lit, nextIdx := readPDFLiteralString(block, i)
			i = nextIdx
			if lit != "" {
				out.WriteString(lit)
			}
		case '<':
			if i+1 < n && block[i+1] == '<' {
				i += 2
				continue
			}
			end := bytes.IndexByte(block[i+1:], '>')
			if end < 0 {
				i = n
				continue
			}
			hexToken := string(block[i+1 : i+1+end])
			i = i + 1 + end + 1
			if decoded := decodePDFHexToken(hexToken, cmap); decoded != "" {
				out.WriteString(decoded)
			}
		case 'T':
			if i+1 < n && (block[i+1] == '*' || block[i+1] == 'd' || block[i+1] == 'D') {
				if out.Len() > 0 {
					out.WriteByte(' ')
				}
				i += 2
				continue
			}
			i++
		default:
			i++
		}
	}
	return strings.TrimSpace(out.String())
}

func readPDFLiteralString(b []byte, start int) (string, int) {
	if start >= len(b) || b[start] != '(' {
		return "", start + 1
	}
	var buf bytes.Buffer
	depth := 1
	i := start + 1
	for i < len(b) && depth > 0 {
		ch := b[i]
		if ch == '\\' && i+1 < len(b) {
			i++
			switch b[i] {
			case 'n':
				buf.WriteByte('\n')
			case 'r':
				buf.WriteByte('\r')
			case 't':
				buf.WriteByte('\t')
			case '(', ')', '\\':
				buf.WriteByte(b[i])
			default:
				if b[i] >= '0' && b[i] <= '7' {
					val := int(b[i] - '0')
					for k := 0; k < 2 && i+1 < len(b) && b[i+1] >= '0' && b[i+1] <= '7'; k++ {
						i++
						val = val*8 + int(b[i]-'0')
					}
					buf.WriteByte(byte(val & 0xFF))
				} else {
					buf.WriteByte(b[i])
				}
			}
			i++
			continue
		}
		if ch == '(' {
			depth++
			buf.WriteByte(ch)
		} else if ch == ')' {
			depth--
			if depth > 0 {
				buf.WriteByte(ch)
			}
		} else {
			buf.WriteByte(ch)
		}
		i++
	}
	raw := buf.Bytes()
	if len(raw) >= 2 && raw[0] == 0xFE && raw[1] == 0xFF {
		return decodeUTF16BE(raw[2:]), i
	}
	if utf8.Valid(raw) {
		return string(raw), i
	}
	// Fallback Latin-1 decode for ASCII/Western bytes
	var sb strings.Builder
	for _, c := range raw {
		if c >= 32 && c < 127 {
			sb.WriteByte(c)
		} else if c == '\n' || c == '\r' || c == '\t' {
			sb.WriteByte(' ')
		}
	}
	return sb.String(), i
}

func decodePDFHexToken(hexStr string, cmap map[uint32]string) string {
	clean := strings.Map(func(r rune) rune {
		if (r >= '0' && r <= '9') || (r >= 'a' && r <= 'f') || (r >= 'A' && r <= 'F') {
			return r
		}
		return -1
	}, hexStr)
	if len(clean) == 0 {
		return ""
	}
	if len(cmap) > 0 && len(clean)%4 == 0 {
		var sb strings.Builder
		mapped := 0
		total := len(clean) / 4
		for i := 0; i < len(clean); i += 4 {
			v, err := strconv.ParseUint(clean[i:i+4], 16, 32)
			if err == nil {
				if s, ok := cmap[uint32(v)]; ok {
					sb.WriteString(s)
					mapped++
				}
			}
		}
		if mapped > 0 && mapped*2 >= total {
			return sb.String()
		}
	}
	return decodePDFHexToUTF8(clean)
}

func isLikelyReadableText(s string) bool {
	total := 0
	readable := 0
	for _, r := range s {
		if unicode.IsSpace(r) {
			continue
		}
		total++
		if isMeaningfulTextbookRune(r) {
			readable++
		}
	}
	if total == 0 {
		return false
	}
	return float64(readable)/float64(total) >= minReadableRuneRatio
}

func isMeaningfulTextbookRune(r rune) bool {
	if r == unicode.ReplacementChar {
		return false
	}
	if unicode.Is(unicode.Han, r) || unicode.IsLetter(r) || unicode.IsDigit(r) {
		return true
	}
	if unicode.IsPunct(r) || unicode.IsSymbol(r) {
		// Allow standard ASCII & CJK punctuation/math symbols, reject private use / control
		return r < 0xE000 || (r >= 0xFE30 && r <= 0xFFEF)
	}
	return false
}

// sanitizeExtractedPDFText cleans whitespace and rejects garbled/OCR-needed pages.
func sanitizeExtractedPDFText(raw string) (string, bool) {
	cleaned := strings.TrimSpace(reWhitespace.ReplaceAllString(raw, " "))
	if cleaned == "" {
		return "", false
	}
	var sb strings.Builder
	totalNonSpace := 0
	goodNonSpace := 0
	contentChars := 0
	for _, r := range cleaned {
		if unicode.IsControl(r) && !unicode.IsSpace(r) {
			totalNonSpace++
			continue
		}
		if unicode.IsSpace(r) {
			sb.WriteRune(' ')
			continue
		}
		totalNonSpace++
		if isMeaningfulTextbookRune(r) {
			goodNonSpace++
			if unicode.Is(unicode.Han, r) || unicode.IsLetter(r) || unicode.IsDigit(r) {
				contentChars++
			}
			sb.WriteRune(r)
		}
	}
	if contentChars < minReadablePageRunes || totalNonSpace == 0 {
		return "", false
	}
	if float64(goodNonSpace)/float64(totalNonSpace) < minReadableRuneRatio {
		return "", false
	}
	return strings.TrimSpace(reWhitespace.ReplaceAllString(sb.String(), " ")), true
}

// AlignChaptersWithPDFPages aligns textbook_chapters start_page/end_page against extracted PDF page texts
// and returns updated chapters (preserving existing StartPage/EndPage when no heading match is found).
func AlignChaptersWithPDFPages(chapters []repository.TextbookChapter, pages []PDFExtractedPage) []repository.TextbookChapter {
	return alignChaptersWithPDFPages(chapters, pages, NormalizeKnowledgePointName)
}

func alignChaptersWithPDFPages(
	chapters []repository.TextbookChapter,
	pages []PDFExtractedPage,
	normalize func(string) string,
) []repository.TextbookChapter {
	aligned := make([]repository.TextbookChapter, len(chapters))
	copy(aligned, chapters)
	if len(chapters) == 0 || len(pages) == 0 {
		return aligned
	}
	if normalize == nil {
		normalize = NormalizeKnowledgePointName
	}

	type normalizedPDFPage struct {
		pageNumber int
		normText   string
	}
	normPages := make([]normalizedPDFPage, 0, len(pages))
	for _, pg := range pages {
		if pg.IsScanned || pg.Text == "" {
			continue
		}
		normText := normalize(pg.Text)
		if normText == "" {
			continue
		}
		normPages = append(normPages, normalizedPDFPage{
			pageNumber: pg.PageNumber,
			normText:   normText,
		})
	}

	detectedStart := make(map[string]int)
	for i := range aligned {
		ch := aligned[i]
		normTitle := normalize(ch.TitleZh)
		normCode := normalize(ch.Code)
		titleRunes := utf8.RuneCountInString(normTitle)
		codeRunes := utf8.RuneCountInString(normCode)
		if titleRunes < 2 && codeRunes < 2 {
			continue
		}
		titlePrefix := ""
		if normTitle != "" {
			titlePrefix = textutil.TruncateRunes(normTitle, 4)
		}
		for _, pg := range normPages {
			matched := false
			if titleRunes >= 2 && strings.Contains(pg.normText, normTitle) {
				matched = true
			} else if codeRunes >= 2 && strings.Contains(pg.normText, normCode) &&
				(normTitle == "" || strings.Contains(pg.normText, titlePrefix)) {
				matched = true
			}
			if matched {
				detectedStart[ch.ID] = pg.pageNumber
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

	// Infer end_page for aligned unit chapters from the next unit's start_page - 1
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

// ResolveChapterForPage selects the most specific chapter (preferring section over unit) covering pageNumber.
func ResolveChapterForPage(chapters []repository.TextbookChapter, pageNumber int) *repository.TextbookChapter {
	if pageNumber <= 0 || len(chapters) == 0 {
		return nil
	}
	var bestSection *repository.TextbookChapter
	var bestUnit *repository.TextbookChapter
	var fallback *repository.TextbookChapter

	for i := range chapters {
		ch := &chapters[i]
		if ch.StartPage == nil || *ch.StartPage <= 0 {
			continue
		}
		sp := *ch.StartPage
		ep := sp
		if ch.EndPage != nil && *ch.EndPage >= sp {
			ep = *ch.EndPage
		}
		if pageNumber >= sp && pageNumber <= ep {
			if ch.NodeType == "section" {
				if bestSection == nil || sp >= *bestSection.StartPage {
					bestSection = ch
				}
			} else {
				if bestUnit == nil || sp >= *bestUnit.StartPage {
					bestUnit = ch
				}
			}
		} else if sp <= pageNumber {
			if fallback == nil || sp >= *fallback.StartPage {
				fallback = ch
			}
		}
	}
	if bestSection != nil {
		return bestSection
	}
	if bestUnit != nil {
		return bestUnit
	}
	return fallback
}

// BuildChapterBoundChunks converts extracted PDF pages into chapter-assigned RAG chunks.
func BuildChapterBoundChunks(pages []PDFExtractedPage, chapters []repository.TextbookChapter, fallbackTitle string) []BuiltinTextbookChunk {
	chunks := make([]BuiltinTextbookChunk, 0, len(pages))
	for _, pg := range pages {
		if pg.IsScanned || strings.TrimSpace(pg.Text) == "" {
			continue
		}
		ch := ResolveChapterForPage(chapters, pg.PageNumber)
		var chID *string
		heading := fmt.Sprintf("%s · 第 %d 页", fallbackTitle, pg.PageNumber)
		if ch != nil {
			idCopy := ch.ID
			chID = &idCopy
			if strings.TrimSpace(ch.Code) != "" {
				heading = strings.TrimSpace(ch.Code) + " " + strings.TrimSpace(ch.TitleZh)
			} else {
				heading = strings.TrimSpace(ch.TitleZh)
			}
		}

		runes := []rune(pg.Text)
		for offset := 0; offset < len(runes); offset += pdfChunkMaxRunes {
			end := min(offset+pdfChunkMaxRunes, len(runes))
			part := strings.TrimSpace(string(runes[offset:end]))
			if part == "" {
				continue
			}
			chunks = append(chunks, BuiltinTextbookChunk{
				PageNumber: pg.PageNumber,
				ChapterID:  chID,
				Heading:    textutil.TruncateRunes(heading, 120),
				Content:    part,
			})
		}
	}
	return chunks
}
