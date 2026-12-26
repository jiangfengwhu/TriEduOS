package handler

import (
	"encoding/json"
	"net/http"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestResolveSubmissionGradeReleaseInputContract(t *testing.T) {
	trueVal := true
	falseVal := false
	releasedStr := "released"
	draftStr := "draft"
	invalidStr := "hidden"

	tests := []struct {
		name    string
		release *bool
		status  *string
		want    bool
		wantErr bool
	}{
		{name: "boolean release=true", release: &trueVal, want: true},
		{name: "boolean release=false", release: &falseVal, want: false},
		{name: "status=released fallback", status: &releasedStr, want: true},
		{name: "status=draft fallback", status: &draftStr, want: false},
		{name: "boolean takes precedence over status", release: &trueVal, status: &draftStr, want: true},
		{name: "invalid status returns 400", status: &invalidStr, wantErr: true},
		{name: "empty body returns 400", wantErr: true},
	}

	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			got, err := resolveSubmissionGradeReleaseInput(tc.release, tc.status)
			if tc.wantErr {
				if err == nil {
					t.Fatalf("expected error, got nil (release=%v)", got)
				}
				return
			}
			if err != nil {
				t.Fatalf("unexpected error: %v", err)
			}
			if got != tc.want {
				t.Fatalf("expected %v, got %v", tc.want, got)
			}
		})
	}
}

func TestSetSubmissionGradeReleaseHandler_RejectsEmptyPayload(t *testing.T) {
	h := NewAssignmentHandler(nil, nil, false)
	c, w := newTestGinContext(http.MethodPut, "/api/submissions/sub_1/release", `{}`)
	c.Set(auth.ContextUserKey, &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_1"})

	h.setSubmissionGradeRelease(c)
	if w.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for empty release payload, got %d body=%s", w.Code, w.Body.String())
	}
}

func TestRubricTemplateAndVersionJSONContract(t *testing.T) {
	gradeLevel := 8
	rawInput := `{
		"scope": "school",
		"subjectCode": "math",
		"gradeLevel": 8,
		"title": "八年级几何证明量规",
		"description": "校本共享模板",
		"items": [
			{
				"criterion": "辅助线与逻辑",
				"maxPoints": 20,
				"description": "推理清晰",
				"levels": [
					{"label": "优秀", "points": 20, "description": "无懈可击"},
					{"label": "良好", "points": 16, "description": "步骤基本完整"}
				]
			}
		]
	}`

	var in service.RubricTemplateInput
	if err := json.Unmarshal([]byte(rawInput), &in); err != nil {
		t.Fatalf("unmarshal RubricTemplateInput: %v", err)
	}
	if in.SubjectCode != "math" || in.GradeLevel == nil || *in.GradeLevel != gradeLevel || len(in.Items) != 1 {
		t.Fatalf("unexpected parsed RubricTemplateInput: %+v", in)
	}

	tpl := repository.RubricTemplateItem{
		ID:            "rub_1",
		SchoolID:      "sch_1",
		CreatorUserID: "tch_1",
		Scope:         "school",
		SubjectCode:   "math",
		GradeLevel:    &gradeLevel,
		Title:         "八年级几何证明量规",
		Description:   "校本共享模板",
		Items:         in.Items,
		TotalPoints:   20,
		CreatedAt:     "2026-12-26T10:00:00Z",
		UpdatedAt:     "2026-12-26T10:00:00Z",
	}
	encoded, err := json.Marshal(tpl)
	if err != nil {
		t.Fatalf("marshal RubricTemplateItem: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(encoded, &decoded); err != nil {
		t.Fatalf("unmarshal map: %v", err)
	}
	for _, key := range []string{"creatorUserId", "subjectCode", "gradeLevel", "items"} {
		if _, ok := decoded[key]; !ok {
			t.Fatalf("expected JSON key %q in RubricTemplateItem, got %v", key, decoded)
		}
	}
	for _, legacyKey := range []string{"teacherUserId", "subject", "gradeBand", "rubricItems"} {
		if _, ok := decoded[legacyKey]; ok {
			t.Fatalf("unexpected legacy key %q in RubricTemplateItem", legacyKey)
		}
	}

	ver := service.SubmissionVersionItem{
		ID:                 "current_sub_1",
		SubmissionID:       "sub_1",
		AssignmentID:       "asg_1",
		StudentUserID:      "stu_1",
		VersionNumber:      2,
		TriggerEvent:       "current",
		Content:            "订正后答案",
		Answers:            []map[string]any{{"questionId": "q1", "answer": "B"}},
		GradeReleaseStatus: "released",
		CreatedAt:          "2026-12-26T12:00:00Z",
		IsCurrent:          true,
	}
	verEncoded, err := json.Marshal(ver)
	if err != nil {
		t.Fatalf("marshal SubmissionVersionItem: %v", err)
	}
	var verMap map[string]any
	if err := json.Unmarshal(verEncoded, &verMap); err != nil {
		t.Fatalf("unmarshal version map: %v", err)
	}
	if verMap["isCurrent"] != true {
		t.Fatalf("expected isCurrent=true, got %v", verMap["isCurrent"])
	}
	if _, ok := verMap["answers"]; !ok {
		t.Fatalf("expected answers field in SubmissionVersionItem, got %v", verMap)
	}
}
