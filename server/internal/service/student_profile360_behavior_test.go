package service

import (
	"context"
	"errors"
	"testing"
	"time"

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

type stubBehaviorAndEncouragementProvider struct {
	stubBehaviorProfileProvider
	stats    map[string]repository.BehaviorLogEncouragementStat
	statsErr error
}

func (s *stubBehaviorAndEncouragementProvider) GetBehaviorLogEncouragementStats(
	_ context.Context,
	_ string,
	_ []string,
) (map[string]repository.BehaviorLogEncouragementStat, error) {
	if s.statsErr != nil {
		return nil, s.statsErr
	}
	return s.stats, nil
}

func TestAggregateStudentProfile360Behavior_WithEncouragementResonance(t *testing.T) {
	provider := &stubBehaviorAndEncouragementProvider{
		stubBehaviorProfileProvider: stubBehaviorProfileProvider{
			profile: &repository.StudentClassBehaviorProfile{
				TotalPoints:    5,
				PositiveCount:  1,
				NeedsWorkCount: 0,
				RecentLogs: []repository.BehaviorLog{
					{
						ID:       "cbl_pos_1",
						LabelZh:  "积极发言",
						Category: "positive",
						Delta:    2,
					},
				},
			},
		},
		stats: map[string]repository.BehaviorLogEncouragementStat{
			"cbl_pos_1": {
				TargetID:           "cbl_pos_1",
				EncouragementCount: 3,
				FlowerCount:        2,
				HeartCount:         1,
				ClapCount:          0,
				HasParentNote:      true,
			},
		},
	}

	got := AggregateStudentProfile360Behavior(context.Background(), provider, "cls_1", "stu_1")
	logs := got["recentLogs"].([]map[string]any)
	if len(logs) != 1 {
		t.Fatalf("expected 1 log, got %d", len(logs))
	}
	if logs[0]["encouragementCount"] != 3 || logs[0]["flowerCount"] != 2 || logs[0]["hasParentNote"] != true {
		t.Fatalf("expected encouragement stats attached, got %+v", logs[0])
	}
	// Privacy guardrail: never expose raw parent note text on teacher 360 behavior logs.
	if _, leaked := logs[0]["parentNote"]; leaked {
		t.Fatalf("privacy guardrail violated: parentNote must not be exposed to teachers")
	}

	// Graceful degradation when stats query fails
	provider.statsErr = errors.New("stats lookup timeout")
	degraded := AggregateStudentProfile360Behavior(context.Background(), provider, "cls_1", "stu_1")
	degradedLogs := degraded["recentLogs"].([]map[string]any)
	if len(degradedLogs) != 1 || degradedLogs[0]["encouragementCount"] != 0 || degradedLogs[0]["hasParentNote"] != false {
		t.Fatalf("expected graceful degradation on stats error, got %+v", degradedLogs)
	}
}

type stubHomeSchoolLoopbackProvider struct {
	checklistRow *studentLatestWeeklyChecklistRow
	checklistErr error
	encSummary   *repository.StudentEncouragement30DaySummary
	encErr       error
}

func (s *stubHomeSchoolLoopbackProvider) GetLatestStudentWeeklyChecklist(_ context.Context, _, _ string) (*studentLatestWeeklyChecklistRow, error) {
	if s.checklistErr != nil {
		return nil, s.checklistErr
	}
	return s.checklistRow, nil
}

func (s *stubHomeSchoolLoopbackProvider) GetStudentEncouragementSummary(_ context.Context, _, _ string, _ time.Time) (*repository.StudentEncouragement30DaySummary, error) {
	if s.encErr != nil {
		return nil, s.encErr
	}
	return s.encSummary, nil
}

func TestAggregateStudentHomeSchoolLoopback(t *testing.T) {
	now := time.Date(2026, 12, 27, 8, 0, 0, 0, time.UTC)

	t.Run("aggregates weekly checklist progress and 30-day encouragements", func(t *testing.T) {
		provider := &stubHomeSchoolLoopbackProvider{
			checklistRow: &studentLatestWeeklyChecklistRow{
				WeekStart:      "2026-12-21",
				WeekEnd:        "2026-12-27",
				ChecklistJSON:  `["tip-0","tip-2"]`,
				ParentTipsJSON: `["朗读10分钟","复习一次函数","整理错题本","早睡早起"]`,
			},
			encSummary: &repository.StudentEncouragement30DaySummary{
				TotalCount:        6,
				FlowerCount:       3,
				HeartCount:        2,
				ClapCount:         1,
				NotedCount:        2,
				ActiveParentCount: 1,
			},
		}

		res := AggregateStudentHomeSchoolLoopback(context.Background(), provider, "sch_1", "stu_1", true, now)
		if res["hasLinkedParent"] != true {
			t.Fatalf("expected hasLinkedParent=true, got %v", res["hasLinkedParent"])
		}
		wc := res["weeklyChecklist"].(map[string]any)
		if wc["hasWeeklyReport"] != true || wc["completedCount"] != 2 || wc["totalCount"] != 4 || wc["completionRate"] != 50.0 {
			t.Fatalf("unexpected weeklyChecklist: %+v", wc)
		}
		enc := res["recentEncouragements"].(map[string]any)
		if enc["totalCount"] != 6 || enc["flowerCount"] != 3 || enc["notedCount"] != 2 || enc["windowDays"] != 30 {
			t.Fatalf("unexpected recentEncouragements: %+v", enc)
		}
	})

	t.Run("degrades gracefully on partial or total provider errors", func(t *testing.T) {
		provider := &stubHomeSchoolLoopbackProvider{
			checklistErr: errors.New("weekly report timeout"),
			encErr:       errors.New("encouragement query timeout"),
		}
		res := AggregateStudentHomeSchoolLoopback(context.Background(), provider, "sch_1", "stu_1", false, now)
		if res["hasLinkedParent"] != false {
			t.Fatalf("expected hasLinkedParent=false, got %v", res["hasLinkedParent"])
		}
		wc := res["weeklyChecklist"].(map[string]any)
		if wc["hasWeeklyReport"] != false || wc["completedCount"] != 0 || wc["completionRate"] != 0.0 {
			t.Fatalf("expected zeroed weeklyChecklist on error, got %+v", wc)
		}
		enc := res["recentEncouragements"].(map[string]any)
		if enc["totalCount"] != 0 || enc["flowerCount"] != 0 {
			t.Fatalf("expected zeroed recentEncouragements on error, got %+v", enc)
		}
	})
}
