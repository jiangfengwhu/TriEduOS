package service

import (
	"archive/zip"
	"bytes"
	"math"
	"testing"
	"time"
)

func TestFSRSEngine_NewCardAndTransitions(t *testing.T) {
	now := time.Date(2026, 4, 1, 10, 0, 0, 0, time.UTC)
	card := FSRSCardInput{
		State:      FSRSStateNew,
		Stability:  0,
		Difficulty: 0,
		Reps:       0,
		Lapses:     0,
	}

	// Rating Good (3) on new card -> Learning state (1), reps=1, lapses=0
	res := ReviewMistakeCard(card, FSRSRatingGood, now)
	if res.FSRS.State != FSRSStateLearning {
		t.Fatalf("expected state Learning (1), got %d", res.FSRS.State)
	}
	if res.FSRS.Reps != 1 || res.FSRS.Lapses != 0 {
		t.Fatalf("expected reps=1 lapses=0, got reps=%d lapses=%d", res.FSRS.Reps, res.FSRS.Lapses)
	}

	// Graduate to Review with Good (3) after 10m
	gradNow := now.Add(10 * time.Minute)
	lastRev0 := now
	resGrad := ReviewMistakeCard(FSRSCardInput{
		State:         res.FSRS.State,
		Stability:     res.FSRS.Stability,
		Difficulty:    res.FSRS.Difficulty,
		Reps:          res.FSRS.Reps,
		Lapses:        res.FSRS.Lapses,
		LearningSteps: res.FSRS.LearningSteps,
		LastReviewAt:  &lastRev0,
	}, FSRSRatingGood, gradNow)
	if resGrad.FSRS.State != FSRSStateReview || resGrad.FSRS.ScheduledDays < 1 {
		t.Fatalf("expected graduated Review state with >=1 scheduled days, got state=%d days=%d", resGrad.FSRS.State, resGrad.FSRS.ScheduledDays)
	}

	// Review after scheduled days with Easy (4) -> stability grows
	nextNow := gradNow.Add(time.Duration(resGrad.FSRS.ScheduledDays) * 24 * time.Hour)
	card2 := FSRSCardInput{
		State:        resGrad.FSRS.State,
		Stability:    resGrad.FSRS.Stability,
		Difficulty:   resGrad.FSRS.Difficulty,
		Reps:         resGrad.FSRS.Reps,
		Lapses:       resGrad.FSRS.Lapses,
		LastReviewAt: &gradNow,
	}
	res2 := ReviewMistakeCard(card2, FSRSRatingEasy, nextNow)
	if res2.FSRS.Stability <= resGrad.FSRS.Stability {
		t.Fatalf("expected stability to grow on Easy review: %v -> %v", resGrad.FSRS.Stability, res2.FSRS.Stability)
	}
	if res2.FSRS.Reps != 3 {
		t.Fatalf("expected reps=3, got %d", res2.FSRS.Reps)
	}

	// Lapse with Again (1) -> Relearning (3), lapses=1
	lapseNow := nextNow.Add(5 * 24 * time.Hour)
	card3 := FSRSCardInput{
		State:        res2.FSRS.State,
		Stability:    res2.FSRS.Stability,
		Difficulty:   res2.FSRS.Difficulty,
		Reps:         res2.FSRS.Reps,
		Lapses:       res2.FSRS.Lapses,
		LastReviewAt: &nextNow,
	}
	res3 := ReviewMistakeCard(card3, FSRSRatingAgain, lapseNow)
	if res3.FSRS.State != FSRSStateRelearning {
		t.Fatalf("expected state Relearning (3), got %d", res3.FSRS.State)
	}
	if res3.FSRS.Lapses != 1 {
		t.Fatalf("expected lapses=1, got %d", res3.FSRS.Lapses)
	}

	// Preview returns all 4 ratings
	preview := PreviewMistakeSchedule(card2, nextNow)
	if len(preview) != 4 {
		t.Fatalf("expected 4 preview ratings, got %d", len(preview))
	}
}

func TestFSRS_RetrievabilityAndMasteryStatus(t *testing.T) {
	now := time.Date(2026, 4, 10, 0, 0, 0, 0, time.UTC)
	tenDaysAgo := now.Add(-10 * 24 * time.Hour)
	rAtZero := ComputeRetrievability(FSRSCardInput{State: FSRSStateReview, Reps: 2, Stability: 10, LastReviewAt: &now}, now)
	if math.Abs(rAtZero-1.0) > 1e-4 {
		t.Fatalf("expected R=1 at t=0, got %v", rAtZero)
	}
	rAtS := ComputeRetrievability(FSRSCardInput{State: FSRSStateReview, Reps: 2, Stability: 10, LastReviewAt: &tenDaysAgo}, now)
	if math.Abs(rAtS-0.9) > 1e-2 {
		t.Fatalf("expected R≈0.9 at t=S, got %v", rAtS)
	}

	if s := DeriveMasteryStatusFromFSRS(FSRSStateNew, 0, FSRSRatingAgain); s != "unmastered" {
		t.Fatalf("expected unmastered, got %s", s)
	}
	if s := DeriveMasteryStatusFromFSRS(FSRSStateReview, 25, FSRSRatingGood); s != "mastered" {
		t.Fatalf("expected mastered, got %s", s)
	}
	if s := DeriveMasteryStatusFromFSRS(FSRSStateReview, 3, FSRSRatingGood); s != "reviewing" {
		t.Fatalf("expected reviewing, got %s", s)
	}
	if r := ScoreRatioToFSRSRating(0.95); r != FSRSRatingEasy {
		t.Fatalf("expected Easy for 0.95, got %d", r)
	}
	if r := ScoreRatioToFSRSRating(0.75); r != FSRSRatingGood {
		t.Fatalf("expected Good for 0.75, got %d", r)
	}
	if r := ScoreRatioToFSRSRating(0.55); r != FSRSRatingHard {
		t.Fatalf("expected Hard for 0.55, got %d", r)
	}
	if r := ScoreRatioToFSRSRating(0.30); r != FSRSRatingAgain {
		t.Fatalf("expected Again for 0.30, got %d", r)
	}
}

func TestBKT_UpdateAndDAGCycleDetection(t *testing.T) {
	s0 := CreateInitialBKTState()
	s1 := UpdateBKTMastery(s0, true)
	if s1.PKnow <= s0.PKnow {
		t.Fatalf("expected mastery to increase on correct: %v -> %v", s0.PKnow, s1.PKnow)
	}
	high := s0
	high.PKnow = 0.8
	sWrong := UpdateBKTMastery(high, false)
	if sWrong.PKnow >= 0.8 {
		t.Fatalf("expected mastery to decrease on wrong: 0.8 -> %v", sWrong.PKnow)
	}
	if ClassifyMasteryBand(0.85) != "mastered" || ClassifyMasteryBand(0.6) != "developing" || ClassifyMasteryBand(0.2) != "weak" {
		t.Fatalf("unexpected mastery bands")
	}

	edges := []DAGEdge{{SourceNodeID: "A", TargetNodeID: "B"}, {SourceNodeID: "B", TargetNodeID: "C"}}
	if !DetectDAGCycle(edges, "C", "A") {
		t.Fatalf("expected C->A to create a cycle")
	}
	if !DetectDAGCycle(edges, "A", "A") {
		t.Fatalf("expected self-loop A->A to be rejected")
	}
	if DetectDAGCycle(edges, "A", "C") {
		t.Fatalf("expected A->C not to create a cycle")
	}

	weakByTarget := FindAllWeakPrerequisites([]string{"C"}, edges, map[string]float64{"A": 0.3, "B": 0.9}, 0.6)
	weak := weakByTarget["C"]
	if len(weak) != 1 || weak[0] != "A" {
		t.Fatalf("expected weak prereq [A], got %v", weak)
	}
}

func TestOERLicenseValidatorAndParser(t *testing.T) {
	res := ValidateOERSourceLicense(OERLicenseCheckInput{Name: "OpenMath", ContentLicense: "CC-BY-4.0"})
	if !res.Allowed {
		t.Fatalf("expected CC-BY-4.0 to be permitted: %+v", res)
	}
	res = ValidateOERSourceLicense(OERLicenseCheckInput{Name: "NCBank", ContentLicense: "CC-BY-NC-4.0"})
	if res.Allowed {
		t.Fatalf("expected CC-BY-NC-4.0 to be rejected")
	}
	res = ValidateOERSourceLicense(OERLicenseCheckInput{Name: "MITBank", ContentLicense: "MIT"})
	if !res.Allowed {
		t.Fatalf("expected MIT to be permitted")
	}
	res = ValidateOERSourceLicense(OERLicenseCheckInput{Name: "PropBank", ContentLicense: "Proprietary-All-Rights-Reserved"})
	if res.Allowed {
		t.Fatalf("expected proprietary license to be rejected")
	}

	parsed := ParseTalScq5kRecord(map[string]any{
		"problem":            "2 + 2 = ?",
		"answer_option_list": []any{"3", "4", "5", "6"},
		"answer_value":       "B",
		"qtype":              "single_choice",
		"difficulty":         "easy",
	}, 0)
	if parsed == nil || parsed.AnswerKey != "B" || len(parsed.Options) != 4 {
		t.Fatalf("unexpected parsed record: %+v", parsed)
	}
	if empty := ParseTalScq5kRecord(map[string]any{"problem": ""}, 1); empty != nil {
		t.Fatalf("expected empty problem to return nil")
	}
}

func TestStatsEngine(t *testing.T) {
	scores := []float64{55, 60, 65, 72, 78, 84, 88, 92, 95, 100}
	dist := ComputeScoreDistribution(scores)
	if dist == nil || dist.Count != 10 {
		t.Fatalf("expected count=10, got %+v", dist)
	}
	if dist.Min != 55 || dist.Max != 100 {
		t.Fatalf("unexpected min/max: %v/%v", dist.Min, dist.Max)
	}
	if dist.Mean <= 70 || dist.Mean >= 85 {
		t.Fatalf("unexpected mean: %v", dist.Mean)
	}

	trend := ComputeScoreTrendRegression([]float64{60, 70, 80, 90})
	if trend == nil || math.Abs(trend.Slope-10.0) > 1e-3 || trend.Direction != "improving" {
		t.Fatalf("expected slope=10 improving, got %+v", trend)
	}

	clusters := ClusterStudentScores([]float64{30, 35, 38, 70, 72, 75, 92, 95, 98}, 3)
	if len(clusters) != 3 {
		t.Fatalf("expected 3 clusters, got %d", len(clusters))
	}
}

func TestGradingAndAnswerKeyStripping(t *testing.T) {
	qs := []AssignmentQuestion{
		{ID: "q1", Type: "single_choice", Prompt: "1+1?", AnswerKey: "A", Points: 10},
		{ID: "q2", Type: "short_answer", Prompt: "Explain", AnswerKey: "rubric", Points: 20},
	}

	// Stripped before graded
	stripped := StripAnswerKeysForStudent(qs, false)
	for _, q := range stripped {
		if q.AnswerKey != "" {
			t.Fatalf("answerKey was not stripped: %+v", q)
		}
	}
	// Original slice NOT mutated
	if qs[0].AnswerKey != "A" {
		t.Fatalf("original question slice was mutated")
	}

	// Revealed after graded
	revealed := StripAnswerKeysForStudent(qs, true)
	if revealed[0].AnswerKey != "A" {
		t.Fatalf("expected answerKey preserved when revealAnswers=true")
	}

	// Single choice
	if !GradeMultipleChoiceAnswer("b", "B", []string{"A. 1", "B. 2"}) {
		t.Fatalf("expected single choice match")
	}
	// Multi choice
	if !GradeObjectiveAssignmentQuestion("C, A", AssignmentQuestion{
		ID: "qm", Type: "multiple_choice", AllowMultiple: true, AnswerKey: "A,C", Options: []string{"A. 1", "B. 2", "C. 3"}, Points: 10,
	}) {
		t.Fatalf("expected multi choice order-insensitive match")
	}
	// Objective assignment question: true/false
	if !GradeObjectiveAssignmentQuestion("正确", AssignmentQuestion{
		ID: "q1", Type: "true_false", AnswerKey: "true", Points: 10,
	}) {
		t.Fatalf("expected true_false match")
	}
	// Subjective key-point grading (partial credit 2/3 -> 8/12, full credit 3/3 -> 12/12)
	_, earned, _ := GradeSubjectiveByKeyPoints(
		"光合作用需要阳光、水分和二氧化碳，在叶绿体中进行。",
		PracticeQuestionItem{
			ID:              "p1",
			Type:            "short_answer",
			ReferenceAnswer: "阳光、叶绿体、氧气",
			Points:          12,
		},
	)
	if earned != 8 {
		t.Fatalf("expected 8/12 partial credit for 2/3 key points, got earned=%d", earned)
	}
	isCorrect, fullEarned, _ := GradeSubjectiveByKeyPoints(
		"光合作用在叶绿体中利用阳光产生氧气。",
		PracticeQuestionItem{
			ID:              "p1",
			Type:            "short_answer",
			ReferenceAnswer: "阳光、叶绿体、氧气",
			Points:          12,
		},
	)
	if !isCorrect || fullEarned != 12 {
		t.Fatalf("expected full credit for 3/3 key points, got isCorrect=%v earned=%d", isCorrect, fullEarned)
	}
}

func TestDocParser_PlainTextAndDOCX(t *testing.T) {
	txt, err := ParseDocumentBytes([]byte("第一章 集合\n\n集合的基本概念与运算。"), "notes.txt", "text/plain")
	if err != nil {
		t.Fatalf("plain text parse error: %v", err)
	}
	if txt.PageCount != 1 || len(txt.Chunks) != 1 || txt.Chunks[0].Content == "" {
		t.Fatalf("unexpected plain text parse: %+v", txt)
	}

	// Minimal valid DOCX zip
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("word/document.xml")
	if err != nil {
		t.Fatalf("zip create: %v", err)
	}
	_, _ = w.Write([]byte(`<w:document><w:body><w:p><w:r><w:t>Hello TriEduOS</w:t></w:r></w:p></w:body></w:document>`))
	_ = zw.Close()

	docx, err := ParseDocumentBytes(buf.Bytes(), "lesson.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document")
	if err != nil {
		t.Fatalf("docx parse error: %v", err)
	}
	if docx.PageCount != 1 || len(docx.Chunks) == 0 || docx.Chunks[0].Content != "Hello TriEduOS" {
		t.Fatalf("unexpected docx parse: %+v", docx)
	}
}
