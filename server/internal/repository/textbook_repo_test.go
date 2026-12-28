package repository

import (
	"encoding/json"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestTextbookBinding_JSONContractIncludesNestedTextbookAndStage(t *testing.T) {
	tb := TextbookItem{
		ID:                   "tb_math_8a_pep",
		RegionCode:           "national",
		RegionNameZh:         "全国统编/通用",
		RegionNameEn:         "National Standard",
		Stage:                "middle",
		SchoolSystem:         "6-3",
		GradeLevel:           8,
		Semester:             "上册",
		SemesterEn:           "Semester 1",
		SubjectCode:          "math",
		SubjectZh:            "数学",
		SubjectEn:            "Mathematics",
		TitleZh:              "义务教育教科书·数学八年级上册",
		TitleEn:              "Mathematics Grade 8 Semester 1",
		EditionName:          "人教版",
		Publisher:            "人民教育出版社",
		RevisionYear:         2024,
		CurriculumStandardZh: "义务教育数学课程标准（2022年版）",
		CurriculumStandardEn: "Compulsory Education Math Standards (2022)",
		ChapterCount:         12,
	}
	binding := TextbookBinding{
		ID:          "ctb_001",
		SchoolID:    "sch_001",
		ClassID:     "cls_8a",
		ClassName:   "八年级(1)班",
		ClassNameEn: "Grade 8 Class 1",
		Stage:       "middle",
		SubjectCode: "math",
		SubjectZh:   "数学",
		TextbookID:  tb.ID,
		TitleZh:     tb.TitleZh,
		TitleEn:     tb.TitleEn,
		RegionCode:  tb.RegionCode,
		EditionName: tb.EditionName,
		Publisher:   tb.Publisher,
		GradeLevel:  tb.GradeLevel,
		Semester:    tb.Semester,
		BoundByID:   "usr_teacher_1",
		Note:        "主教材",
		CreatedAt:   "2026-01-01T00:00:00Z",
		UpdatedAt:   "2026-01-01T00:00:00Z",
		Textbook:    tb,
	}

	raw, err := json.Marshal(binding)
	if err != nil {
		t.Fatalf("marshal TextbookBinding: %v", err)
	}

	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal TextbookBinding: %v", err)
	}

	if decoded["stage"] != "middle" {
		t.Fatalf("expected stage=middle, got %v", decoded["stage"])
	}
	nested, ok := decoded["textbook"].(map[string]any)
	if !ok || nested == nil {
		t.Fatalf("expected nested textbook object, got %T (%v)", decoded["textbook"], decoded["textbook"])
	}

	requiredStringFields := map[string]string{
		"id":           "tb_math_8a_pep",
		"regionCode":   "national",
		"regionNameZh": "全国统编/通用",
		"regionNameEn": "National Standard",
		"schoolSystem": "6-3",
		"titleZh":      "义务教育教科书·数学八年级上册",
		"titleEn":      "Mathematics Grade 8 Semester 1",
		"editionName":  "人教版",
		"publisher":    "人民教育出版社",
	}
	for k, want := range requiredStringFields {
		if got, _ := nested[k].(string); got != want {
			t.Errorf("nested textbook.%s = %q, want %q", k, got, want)
		}
	}
	if chCnt, _ := nested["chapterCount"].(float64); int(chCnt) != 12 {
		t.Errorf("nested textbook.chapterCount = %v, want 12", nested["chapterCount"])
	}
}

func TestTextbookBinding_EmptySliceSerializesAsJSONArray(t *testing.T) {
	empty := make([]TextbookBinding, 0)
	payload, err := json.Marshal(map[string]any{"bindings": empty})
	if err != nil {
		t.Fatalf("marshal empty bindings: %v", err)
	}
	if string(payload) != `{"bindings":[]}` {
		t.Fatalf("expected {\"bindings\":[]}, got %s", string(payload))
	}
}

func TestTextbookChapter_EmptyChildrenSerializesAsJSONArray(t *testing.T) {
	ch := TextbookChapter{
		ID:        "ch_pep_math_9a_u1",
		TextbookID: "tb_pep_g9_math_1",
		SortOrder: 1,
		NodeType:  "unit",
		Code:      "第21章",
		TitleZh:   "一元二次方程",
		KeyPoints: make([]string, 0),
		Children:  make([]TextbookChapter, 0),
	}

	raw, err := json.Marshal(ch)
	if err != nil {
		t.Fatalf("marshal TextbookChapter: %v", err)
	}
	if !strings.Contains(string(raw), `"children":[]`) {
		t.Fatalf("expected serialized TextbookChapter to include \"children\":[], got %s", string(raw))
	}
	if !strings.Contains(string(raw), `"keyPoints":[]`) {
		t.Fatalf("expected serialized TextbookChapter to include \"keyPoints\":[], got %s", string(raw))
	}
}

func TestBuildListDocumentsQuery_ExcludesBuiltinUnlessR2KeysSpecified(t *testing.T) {
	t.Run("default list excludes builtin-textbooks prefix", func(t *testing.T) {
		query, args := buildListDocumentsQuery("sch_01", "", "", "", nil)
		if !strings.Contains(query, "COALESCE(r2_key, '') NOT LIKE $2") {
			t.Fatalf("expected builtin-textbooks exclusion predicate, got query:\n%s", query)
		}
		if len(args) != 2 || args[0] != "sch_01" || args[1] != "builtin-textbooks/%" {
			t.Fatalf("unexpected args: %#v", args)
		}
	})

	t.Run("explicit r2Keys bypasses builtin exclusion for direct lookup", func(t *testing.T) {
		keys := []string{"builtin-textbooks/tb_pep_g9_math_1.pdf"}
		query, args := buildListDocumentsQuery("sch_01", "tb_pep_g9_math_1", "", "", keys)
		if strings.Contains(query, "NOT LIKE") {
			t.Fatalf("expected explicit r2Keys query not to exclude builtin keys, got query:\n%s", query)
		}
		if !strings.Contains(query, "r2_key = ANY($3)") {
			t.Fatalf("expected r2_key = ANY($3) predicate, got query:\n%s", query)
		}
		if len(args) != 3 {
			t.Fatalf("expected 3 args, got %d (%#v)", len(args), args)
		}
	})
}

func sampleTextbookValues(includeChapterCount bool, regionZh, regionEn, pdfSourceID string, schoolID, createdBy *string) []any {
	vals := []any{
		"tb_math_8a", "national", regionZh, regionEn, "middle", "6-3",
		8, "上册", "Semester 1", "math", "数学", "Mathematics",
		"义务教育教科书·数学八年级上册", "Mathematics Grade 8 Semester 1", "人教版", "人民教育出版社", 2024,
		"课标中文", "Standard EN",
	}
	if includeChapterCount {
		vals = append(vals, 14)
	}
	vals = append(vals,
		"r2", pdfSourceID, "math8a.pdf", int64(204800),
		"#2f5d50", "2024修订版", schoolID, createdBy,
	)
	return vals
}

func TestScanTextbookItem(t *testing.T) {
	schoolID := "sch_01"
	creatorID := "usr_t1"

	t.Run("with chapter count, PDF, and custom school", func(t *testing.T) {
		got, err := scanTextbookItem(fakeRowScanner{
			values: sampleTextbookValues(true, "全国统编", "National", "pdf_key_01", &schoolID, &creatorID),
		}, true)
		if err != nil {
			t.Fatalf("scanTextbookItem unexpected error: %v", err)
		}
		if got.ID != "tb_math_8a" || got.ChapterCount != 14 {
			t.Fatalf("unexpected textbook identity/chapterCount: %+v", got)
		}
		if !got.HasPDF || got.PDFURL != "/api/textbooks/tb_math_8a/pdf" {
			t.Fatalf("expected hydrated PDF fields, got HasPDF=%v PDFURL=%q", got.HasPDF, got.PDFURL)
		}
		if !got.IsCustom || got.SchoolID == nil || *got.SchoolID != schoolID {
			t.Fatalf("expected IsCustom=true with schoolId=%q, got IsCustom=%v schoolId=%v", schoolID, got.IsCustom, got.SchoolID)
		}
	})

	t.Run("without chapter count, missing region COALESCE empty strings, no PDF, builtin", func(t *testing.T) {
		got, err := scanTextbookItem(fakeRowScanner{
			values: sampleTextbookValues(false, "", "", "", (*string)(nil), (*string)(nil)),
		}, false)
		if err != nil {
			t.Fatalf("scanTextbookItem unexpected error: %v", err)
		}
		if got.ChapterCount != 0 || got.RegionNameZh != "" || got.RegionNameEn != "" {
			t.Fatalf("expected zero chapterCount and empty coalesced region names, got %+v", got)
		}
		if got.HasPDF || got.PDFURL != "" || got.IsCustom {
			t.Fatalf("expected builtin non-PDF textbook, got HasPDF=%v PDFURL=%q IsCustom=%v", got.HasPDF, got.PDFURL, got.IsCustom)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan textbook boom")
		if _, err := scanTextbookItem(fakeRowScanner{err: wantErr}, true); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestScanTextbookItemWithExtras(t *testing.T) {
	created := time.Date(2026, 5, 1, 8, 0, 0, 0, time.UTC)
	updated := time.Date(2026, 5, 2, 9, 0, 0, 0, time.UTC)

	t.Run("composite row with prefix and suffix columns", func(t *testing.T) {
		var (
			bindingID string
			note      string
			ca, ua    time.Time
		)
		vals := append([]any{"ctb_01"}, sampleTextbookValues(true, "", "", "pdf_1", (*string)(nil), (*string)(nil))...)
		vals = append(vals, "主教材", created, updated)

		tb, err := scanTextbookItemWithExtras(
			fakeRowScanner{values: vals},
			[]any{&bindingID},
			true,
			&note, &ca, &ua,
		)
		if err != nil {
			t.Fatalf("scanTextbookItemWithExtras unexpected error: %v", err)
		}
		if bindingID != "ctb_01" || note != "主教材" || !ca.Equal(created) || !ua.Equal(updated) {
			t.Fatalf("unexpected extra fields: id=%q note=%q ca=%v ua=%v", bindingID, note, ca, ua)
		}
		if tb.ID != "tb_math_8a" || !tb.HasPDF || tb.ChapterCount != 14 {
			t.Fatalf("unexpected embedded textbook: %+v", tb)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan composite boom")
		var docCount int
		if _, err := scanTextbookItemWithExtras(fakeRowScanner{err: wantErr}, []any{&docCount}, true); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestScanOERQuestionItem(t *testing.T) {
	created := time.Date(2026, 5, 15, 10, 0, 0, 0, time.UTC)
	nodeID := "kn_math_01"

	t.Run("valid JSON options and routes", func(t *testing.T) {
		got, err := scanOERQuestionItem(fakeRowScanner{
			values: []any{
				"oer_q1", "oer_s1", "OpenMath", "CC-BY-4.0", "ext_1", "math",
				"medium", "1+1=?", `["1","2","3","4"]`, "2", "1+1=2",
				`["math/arith/add"]`, &nodeID, "zh-CN", created,
			},
		})
		if err != nil {
			t.Fatalf("scanOERQuestionItem unexpected error: %v", err)
		}
		if len(got.Options) != 4 || got.Options[1] != "2" {
			t.Fatalf("unexpected options: %#v", got.Options)
		}
		if len(got.KnowledgePointRoutes) != 1 || got.KnowledgePointRoutes[0] != "math/arith/add" {
			t.Fatalf("unexpected routes: %#v", got.KnowledgePointRoutes)
		}
		if got.KnowledgeNodeID == nil || *got.KnowledgeNodeID != nodeID || got.CreatedAt != FormatISO(created) {
			t.Fatalf("unexpected metadata: %+v", got)
		}
	})

	t.Run("null or invalid JSON yields non-nil empty slices", func(t *testing.T) {
		got, err := scanOERQuestionItem(fakeRowScanner{
			values: []any{
				"oer_q2", "oer_s1", "OpenMath", "CC-BY-4.0", "ext_2", "math",
				"easy", "2+2=?", "null", "4", "",
				"", (*string)(nil), "en", created,
			},
		})
		if err != nil {
			t.Fatalf("scanOERQuestionItem unexpected error: %v", err)
		}
		if got.Options == nil || len(got.Options) != 0 {
			t.Fatalf("expected non-nil empty Options, got %#v", got.Options)
		}
		if got.KnowledgePointRoutes == nil || len(got.KnowledgePointRoutes) != 0 {
			t.Fatalf("expected non-nil empty KnowledgePointRoutes, got %#v", got.KnowledgePointRoutes)
		}
		if got.KnowledgeNodeID != nil {
			t.Fatalf("expected nil KnowledgeNodeID, got %v", got.KnowledgeNodeID)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan oer boom")
		if _, err := scanOERQuestionItem(fakeRowScanner{err: wantErr}); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestTextbookSQLConstants_UseLeftJoinAndCoalesce(t *testing.T) {
	if !strings.Contains(textbookRegionLeftJoin, "LEFT JOIN curriculum_regions cr ON cr.code = t.region_code") {
		t.Fatalf("expected LEFT JOIN curriculum_regions, got %q", textbookRegionLeftJoin)
	}
	for name, cols := range map[string]string{
		"textbookItemColumns":                 textbookItemColumns,
		"textbookItemColumnsWithChapterCount": textbookItemColumnsWithChapterCount,
	} {
		if !strings.Contains(cols, "COALESCE(cr.name_zh, '')") || !strings.Contains(cols, "COALESCE(cr.name_en, '')") {
			t.Fatalf("%s must COALESCE curriculum_regions names, got:\n%s", name, cols)
		}
	}
}
