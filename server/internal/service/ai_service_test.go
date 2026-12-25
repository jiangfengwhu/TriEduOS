package service

import (
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestComputeNextHintLevel_CountsOnlyHintTurnsAndCapsAt4(t *testing.T) {
	// 4 normal Q&A turns (hintLevel == 0) -> requesting first hint must return 1, not 5!
	normalHistory := []repository.TutorMessageItem{
		{Role: "user", Content: "q1", HintLevel: 0},
		{Role: "assistant", Content: "a1", HintLevel: 0},
		{Role: "user", Content: "q2", HintLevel: 0},
		{Role: "assistant", Content: "a2", HintLevel: 0},
		{Role: "user", Content: "q3", HintLevel: 0},
		{Role: "assistant", Content: "a3", HintLevel: 0},
		{Role: "user", Content: "q4", HintLevel: 0},
		{Role: "assistant", Content: "a4", HintLevel: 0},
	}

	// Non-hint turn reports hintLevel=0 and hintsUsed=0
	lvl, used := ComputeNextHintLevel(normalHistory, false)
	if lvl != 0 || used != 0 {
		t.Fatalf("expected (0, 0) for non-hint turn after normal history, got (%d, %d)", lvl, used)
	}

	// First hint request after 4 normal turns -> hintLevel=1
	lvl, used = ComputeNextHintLevel(normalHistory, true)
	if lvl != 1 || used != 1 {
		t.Fatalf("expected first hint to be (1, 1) after 4 normal turns, got (%d, %d)", lvl, used)
	}

	// Consecutive hints: 1 -> 2 -> 3 -> 4 -> 4 (capped)
	history := append([]repository.TutorMessageItem{}, normalHistory...)
	for expected := 1; expected <= 6; expected++ {
		want := expected
		if want > MaxTutorHintLevel {
			want = MaxTutorHintLevel
		}
		gotLvl, gotUsed := ComputeNextHintLevel(history, true)
		if gotLvl != want || gotUsed != want {
			t.Fatalf("step %d: expected (%d, %d), got (%d, %d)", expected, want, want, gotLvl, gotUsed)
		}
		history = append(history,
			repository.TutorMessageItem{Role: "user", Content: "hint"},
			repository.TutorMessageItem{Role: "assistant", Content: "hint reply", HintLevel: gotLvl},
		)
	}
}

func TestComputeTutorScaffoldStage(t *testing.T) {
	if got := ComputeTutorScaffoldStage(nil, "这题看不懂条件", false, 0); got != "understand" {
		t.Fatalf("expected understand on first turn, got %s", got)
	}
	if got := ComputeTutorScaffoldStage([]repository.TutorMessageItem{{Role: "user", Content: "已知a=1"}}, "接下来思路是什么", false, 0); got != "plan" {
		t.Fatalf("expected plan on second turn, got %s", got)
	}
	if got := ComputeTutorScaffoldStage([]repository.TutorMessageItem{
		{Role: "user", Content: "已知a=1"},
		{Role: "user", Content: "用配方法"},
	}, "我列式 x^2-4x+4=0", false, 1); got != "derive" {
		t.Fatalf("expected derive on third turn / equation step, got %s", got)
	}
	if got := ComputeTutorScaffoldStage([]repository.TutorMessageItem{
		{Role: "user", Content: "已知a=1"},
	}, "我学会了，帮我验证一下", false, 1); got != "verify" {
		t.Fatalf("expected verify when student signals mastery/verification, got %s", got)
	}
}
