package repository

import (
	"strings"
	"testing"
	"time"
)

func TestAggregateClassQAHotspots_PinnedAndFrequentRanking(t *testing.T) {
	now := time.Now().UTC()
	clsID := "cls_1"
	parentQ1 := "q1"
	records := []ClassCommentRecord{
		{
			ID:         "q1",
			ClassID:    &clsID,
			TargetType: CommentTargetClassQA,
			TargetID:   "cls_1",
			AuthorRole: "student",
			Body:       "二次函数配方法为什么每次常数项都会算错？",
			IsPinned:   false,
			IsResolved: false,
			CreatedAt:  now.Add(-2 * time.Hour),
		},
		{
			ID:              "r1",
			ClassID:         &clsID,
			TargetType:      CommentTargetClassQA,
			TargetID:        "cls_1",
			ParentCommentID: &parentQ1,
			AuthorRole:      "student",
			Body:            "我也经常在这里出错",
			CreatedAt:       now.Add(-90 * time.Minute),
		},
		{
			ID:              "r2",
			ClassID:         &clsID,
			TargetType:      CommentTargetClassQA,
			TargetID:        "cls_1",
			ParentCommentID: &parentQ1,
			AuthorRole:      "teacher",
			Body:            "先提取二次项系数，再加减一次项系数一半的平方。",
			IsPinned:        true,
			CreatedAt:       now.Add(-60 * time.Minute),
		},
		{
			ID:         "q2",
			ClassID:    &clsID,
			TargetType: CommentTargetAssignment,
			TargetID:   "asg_1",
			AuthorRole: "student",
			Body:       "一元二次方程求根公式判别式小于零怎么写答语？",
			IsPinned:   false,
			IsResolved: true,
			CreatedAt:  now.Add(-30 * time.Minute),
		},
	}

	summary := AggregateClassQAHotspots(records, 5)
	if summary.TotalComments != 4 {
		t.Fatalf("expected TotalComments=4, got %d", summary.TotalComments)
	}
	if summary.PinnedCount != 1 || len(summary.PinnedAnswers) != 1 || summary.PinnedAnswers[0].ID != "r2" {
		t.Fatalf("expected 1 pinned teacher answer r2, got %+v", summary)
	}
	if summary.UnresolvedCount != 1 {
		t.Fatalf("expected UnresolvedCount=1, got %d", summary.UnresolvedCount)
	}
	if len(summary.FrequentQuestions) != 2 {
		t.Fatalf("expected 2 frequent questions, got %d", len(summary.FrequentQuestions))
	}
	// q1 has 2 replies and is unresolved, so it must rank ahead of q2.
	if summary.FrequentQuestions[0].ID != "q1" || summary.FrequentQuestions[0].ReplyCount != 2 {
		t.Fatalf("expected q1 with 2 replies first, got %+v", summary.FrequentQuestions[0])
	}
}

func TestWeeklyReportVoiceFeedbackHelpers(t *testing.T) {
	// Combined text + voice feedback (zh)
	gotZh := combineTextAndVoiceFeedback("计算过程规范", "应用题审题再细心一点", "zh")
	if !strings.Contains(gotZh, "计算过程规范") || !strings.Contains(gotZh, "[语音评语] 应用题审题再细心一点") {
		t.Fatalf("unexpected combined zh feedback: %q", gotZh)
	}

	// Voice-only feedback (en)
	gotEn := combineTextAndVoiceFeedback("", "Great improvement in reading comprehension!", "en")
	if gotEn != "[Voice Feedback] Great improvement in reading comprehension!" {
		t.Fatalf("unexpected en voice-only feedback: %q", gotEn)
	}

	// No voice transcript -> returns text feedback untouched
	if got := combineTextAndVoiceFeedback("不错", "", "zh"); got != "不错" {
		t.Fatalf("expected unchanged text feedback, got %q", got)
	}

	// Home-school voice note formatting
	noteZh := formatHomeSchoolVoiceNote("数学测验沟通", "孩子最近听课更专注了", "zh")
	if noteZh != "[教师家校语音·数学测验沟通] 孩子最近听课更专注了" {
		t.Fatalf("unexpected zh home-school voice note: %q", noteZh)
	}
	noteEn := formatHomeSchoolVoiceNote("", "Please review chapter 3 notes.", "en")
	if noteEn != "[Teacher Voice Note] Please review chapter 3 notes." {
		t.Fatalf("unexpected en home-school voice note: %q", noteEn)
	}
	if empty := formatHomeSchoolVoiceNote("ignored", "   ", "zh"); empty != "" {
		t.Fatalf("expected empty note for blank transcript, got %q", empty)
	}
}
