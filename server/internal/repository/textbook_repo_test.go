package repository

import (
	"encoding/json"
	"strings"
	"testing"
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
