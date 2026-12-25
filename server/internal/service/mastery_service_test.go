package service

import "testing"

func TestUnifiedBKTThresholds(t *testing.T) {
	if MasteryThresholdMastered != 0.80 {
		t.Fatalf("expected MasteryThresholdMastered=0.80, got %v", MasteryThresholdMastered)
	}
	if MasteryThresholdDeveloping != 0.55 {
		t.Fatalf("expected MasteryThresholdDeveloping=0.55, got %v", MasteryThresholdDeveloping)
	}
	if WeakPrerequisiteThreshold != 0.60 {
		t.Fatalf("expected WeakPrerequisiteThreshold=0.60, got %v", WeakPrerequisiteThreshold)
	}

	cases := []struct {
		p    float64
		want string
	}{
		{0.95, "mastered"},
		{0.80, "mastered"},
		{0.799, "developing"},
		{0.55, "developing"},
		{0.549, "weak"},
		{0.20, "weak"},
	}
	for _, tc := range cases {
		if got := ClassifyMasteryBand(tc.p); got != tc.want {
			t.Errorf("ClassifyMasteryBand(%v) = %q, want %q", tc.p, got, tc.want)
		}
	}
}

func TestNormalizeAndExtractKnowledgePoints(t *testing.T) {
	if got := NormalizeKnowledgePointName(" 二次函数（顶点式） "); got != "二次函数(顶点式)" {
		t.Fatalf("unexpected normalized kp: %q", got)
	}
	if got := NormalizeKnowledgePointName("Linear Equations - Grade 8"); got != "linearequationsgrade8" {
		t.Fatalf("unexpected normalized english kp: %q", got)
	}

	tags := ExtractKnowledgePointsFromJSON(`["一元二次方程", " 一元二次方程 ", "勾股定理", ""]`)
	if len(tags) != 2 || tags[0] != "一元二次方程" || tags[1] != "勾股定理" {
		t.Fatalf("unexpected extracted tags: %v", tags)
	}
}

func TestGradeOERQuestionAnswer(t *testing.T) {
	opts := []string{"A. 2", "B. 4", "C. 6", "D. 8"}
	if !GradeOERQuestionAnswer("B", "B", opts, nil) {
		t.Fatalf("expected single choice B to match")
	}
	if GradeOERQuestionAnswer("A", "B", opts, nil) {
		t.Fatalf("expected single choice A to fail")
	}
	if !GradeOERQuestionAnswer("C, A", "A,C", opts, nil) {
		t.Fatalf("expected multi choice C,A to match A,C")
	}

	// Open-ended formula answer
	if !GradeOERQuestionAnswer("$x^2 + 1$", "x^2+1", nil, nil) {
		t.Fatalf("expected normalized formula match")
	}
	symTrue := true
	if !GradeOERQuestionAnswer("(x+1)^2", "x^2+2x+1", nil, &symTrue) {
		t.Fatalf("expected symbolicMatched=true to pass for formula question")
	}
	if GradeOERQuestionAnswer("", "x^2+2x+1", nil, &symTrue) {
		t.Fatalf("expected empty answer to fail even with symbolicMatched=true")
	}
}

func TestShouldRecordQuizBKT_Idempotency(t *testing.T) {
	// First submission (no previous summary) -> true
	if !ShouldRecordQuizBKT("", nil) {
		t.Fatalf("expected first submit to record BKT")
	}
	// Already recorded -> false (idempotent)
	recorded := `{"earned":80,"possible":100,"bktRecorded":true}`
	if ShouldRecordQuizBKT("submitted", &recorded) {
		t.Fatalf("expected duplicate submit with bktRecorded=true to skip BKT")
	}
	// Returned by teacher -> allow re-recording
	if !ShouldRecordQuizBKT("returned", &recorded) {
		t.Fatalf("expected returned submission to allow BKT re-recording")
	}
	// Previous summary without bktRecorded -> true
	notRecorded := `{"earned":80,"possible":100}`
	if !ShouldRecordQuizBKT("submitted", &notRecorded) {
		t.Fatalf("expected summary without bktRecorded to record BKT")
	}
}
