package repository

import (
	"encoding/json"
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
