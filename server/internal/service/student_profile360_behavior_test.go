package service

import (
	"context"
	"errors"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubBehaviorProfileProvider struct {
	profile *repository.StudentClassBehaviorProfile
	err     error
}

func (s *stubBehaviorProfileProvider) GetStudentClassBehaviorProfile(
	_ context.Context,
	_, _ string,
	_ int,
) (*repository.StudentClassBehaviorProfile, error) {
	if s.err != nil {
		return nil, s.err
	}
	return s.profile, nil
}

func TestAggregateStudentProfile360Behavior_Success(t *testing.T) {
	provider := &stubBehaviorProfileProvider{
		profile: &repository.StudentClassBehaviorProfile{
			TotalPoints:    9,
			PositiveCount:  4,
			NeedsWorkCount: 1,
			RecentLogs: []repository.BehaviorLog{
				{
					ID:            "cbl_1",
					LabelZh:       "积极举手发言",
					LabelEn:       "Active Participation",
					Category:      "positive",
					Delta:         2,
					Comment:       "思路清晰",
					TeacherName:   "林老师",
					TeacherNameEn: "Ms. Lin",
					CreatedAt:     "2026-06-12T09:10:00Z",
				},
				{
					ID:            "cbl_2",
					LabelZh:       "课堂分心提醒",
					LabelEn:       "Focus Reminder",
					Category:      "needs_work",
					Delta:         -1,
					Comment:       "",
					TeacherName:   "林老师",
					TeacherNameEn: "Ms. Lin",
					CreatedAt:     "2026-06-11T14:20:00Z",
				},
			},
		},
	}

	got := AggregateStudentProfile360Behavior(context.Background(), provider, "cls_1", "stu_1")
	if got["totalPoints"] != 9 || got["positiveCount"] != 4 || got["needsWorkCount"] != 1 {
		t.Fatalf("unexpected behavior summary counts: %+v", got)
	}
	logs, ok := got["recentLogs"].([]map[string]any)
	if !ok || len(logs) != 2 {
		t.Fatalf("expected 2 recentLogs, got %#v", got["recentLogs"])
	}
	if logs[0]["id"] != "cbl_1" || logs[0]["labelZh"] != "积极举手发言" || logs[0]["delta"] != 2 {
		t.Fatalf("unexpected first log item: %+v", logs[0])
	}
}

func TestAggregateStudentProfile360Behavior_DegradesOnErrorOrNil(t *testing.T) {
	errProvider := &stubBehaviorProfileProvider{
		err: errors.New("database timeout"),
	}
	degraded := AggregateStudentProfile360Behavior(context.Background(), errProvider, "cls_1", "stu_1")
	if degraded["totalPoints"] != 0 || degraded["positiveCount"] != 0 || degraded["needsWorkCount"] != 0 {
		t.Fatalf("expected zeroed summary on error, got %+v", degraded)
	}
	logs, ok := degraded["recentLogs"].([]map[string]any)
	if !ok || len(logs) != 0 {
		t.Fatalf("expected empty recentLogs slice on error, got %#v", degraded["recentLogs"])
	}

	nilDegraded := AggregateStudentProfile360Behavior(context.Background(), nil, "cls_1", "stu_1")
	if nilDegraded["totalPoints"] != 0 {
		t.Fatalf("expected zeroed summary when provider is nil, got %+v", nilDegraded)
	}
}
