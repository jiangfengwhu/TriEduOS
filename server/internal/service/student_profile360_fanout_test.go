package service

import (
	"context"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type stubProfile360DataSource struct {
	ownsClass    bool
	ownsClassErr error
	enrolled     bool
	enrolledErr  error
	studentInfo  *studentProfile360BasicInfo
	studentErr   error

	classInfo     *studentProfile360ClassInfo
	classErr      error
	recentScores  []studentProfile360RecentScoreRow
	scoresErr     error
	attendance    []studentProfile360AttendanceRow
	attendanceErr error
	mistakes      []studentProfile360MistakeRow
	mistakesErr   error
	kg            map[string]any
	kgErr         error
	behavior      map[string]any
	parents       []studentProfile360ParentRow
	parentsErr    error
	loopbackFn    func(hasLinkedParent bool) map[string]any

	panicBranches map[string]bool

	branchDelay   time.Duration
	loopbackDelay time.Duration

	branchCalls atomic.Int32
	inFlight    atomic.Int32
	maxInFlight atomic.Int32

	mu                   sync.Mutex
	loopbackSawHasParent []bool
}

func (s *stubProfile360DataSource) enterBranch(name string) func() {
	s.branchCalls.Add(1)
	cur := s.inFlight.Add(1)
	for {
		prev := s.maxInFlight.Load()
		if cur <= prev || s.maxInFlight.CompareAndSwap(prev, cur) {
			break
		}
	}
	return func() {
		s.inFlight.Add(-1)
	}
}

func (s *stubProfile360DataSource) maybePanic(name string) {
	if s.panicBranches != nil && s.panicBranches[name] {
		panic("injected panic in branch " + name)
	}
}

func (s *stubProfile360DataSource) maybeSleep(ctx context.Context, d time.Duration) {
	if d <= 0 {
		return
	}
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-timer.C:
	case <-ctx.Done():
	}
}

func (s *stubProfile360DataSource) IsTeacherOfClass(_ context.Context, _ *auth.AuthUser, _ string) (bool, error) {
	return s.ownsClass, s.ownsClassErr
}

func (s *stubProfile360DataSource) IsStudentEnrolledInClass(_ context.Context, _, _ string) (bool, error) {
	return s.enrolled, s.enrolledErr
}

func (s *stubProfile360DataSource) GetStudentBasicInfo(_ context.Context, _ string) (*studentProfile360BasicInfo, error) {
	if s.studentErr != nil {
		return nil, s.studentErr
	}
	return s.studentInfo, nil
}

func (s *stubProfile360DataSource) GetClassInfo(ctx context.Context, _ string) (*studentProfile360ClassInfo, error) {
	defer s.enterBranch("class_info")()
	s.maybePanic("class_info")
	s.maybeSleep(ctx, s.branchDelay)
	if s.classErr != nil {
		return nil, s.classErr
	}
	return s.classInfo, nil
}

func (s *stubProfile360DataSource) ListRecentScores(ctx context.Context, _, _ string) ([]studentProfile360RecentScoreRow, error) {
	defer s.enterBranch("recent_scores")()
	s.maybePanic("recent_scores")
	s.maybeSleep(ctx, s.branchDelay)
	if s.scoresErr != nil {
		return nil, s.scoresErr
	}
	return s.recentScores, nil
}

func (s *stubProfile360DataSource) ListRecentAttendance(ctx context.Context, _, _ string) ([]studentProfile360AttendanceRow, error) {
	defer s.enterBranch("attendance")()
	s.maybePanic("attendance")
	s.maybeSleep(ctx, s.branchDelay)
	if s.attendanceErr != nil {
		return nil, s.attendanceErr
	}
	return s.attendance, nil
}

func (s *stubProfile360DataSource) ListActiveMistakes(ctx context.Context, _ string) ([]studentProfile360MistakeRow, error) {
	defer s.enterBranch("mistakes")()
	s.maybePanic("mistakes")
	s.maybeSleep(ctx, s.branchDelay)
	if s.mistakesErr != nil {
		return nil, s.mistakesErr
	}
	return s.mistakes, nil
}

func (s *stubProfile360DataSource) GetKnowledgeGraph(ctx context.Context, _ string) (map[string]any, error) {
	defer s.enterBranch("knowledge_graph")()
	s.maybePanic("knowledge_graph")
	s.maybeSleep(ctx, s.branchDelay)
	if s.kgErr != nil {
		return nil, s.kgErr
	}
	return s.kg, nil
}

func (s *stubProfile360DataSource) GetBehaviorSummary(ctx context.Context, _, _ string) map[string]any {
	defer s.enterBranch("behavior")()
	s.maybePanic("behavior")
	s.maybeSleep(ctx, s.branchDelay)
	if s.behavior != nil {
		return s.behavior
	}
	return emptyStudentProfile360Behavior()
}

func (s *stubProfile360DataSource) ListLinkedParents(ctx context.Context, _ string) ([]studentProfile360ParentRow, error) {
	defer s.enterBranch("parents")()
	s.maybePanic("parents")
	s.maybeSleep(ctx, s.branchDelay)
	if s.parentsErr != nil {
		return nil, s.parentsErr
	}
	return s.parents, nil
}

func (s *stubProfile360DataSource) GetHomeSchoolLoopback(
	ctx context.Context,
	_, _ string,
	hasLinkedParent bool,
	_ time.Time,
) map[string]any {
	s.maybePanic("loopback")
	s.maybeSleep(ctx, s.loopbackDelay)
	s.mu.Lock()
	s.loopbackSawHasParent = append(s.loopbackSawHasParent, hasLinkedParent)
	s.mu.Unlock()
	if s.loopbackFn != nil {
		return s.loopbackFn(hasLinkedParent)
	}
	return emptyStudentHomeSchoolLoopback(hasLinkedParent)
}

//go:fix inline
func float64Ptr(v float64) *float64 { return new(v) }

//go:fix inline
func stringPtr(v string) *string { return new(v) }

func TestStudentProfile360RecentScoresQuery_CTESetAggregationContract(t *testing.T) {
	q := studentProfile360RecentScoresQuery
	requiredTokens := []string{
		"WITH recent_assignments AS",
		"class_avg_scores AS",
		"WHERE s2.assignment_id IN (SELECT id FROM recent_assignments)",
		"GROUP BY s2.assignment_id",
		"LEFT JOIN submissions s ON s.assignment_id = ra.id AND s.student_user_id = $2",
		"LEFT JOIN class_avg_scores cas ON cas.assignment_id = ra.id",
		"ORDER BY ra.due_at DESC",
	}
	for _, tok := range requiredTokens {
		if !strings.Contains(q, tok) {
			t.Fatalf("studentProfile360RecentScoresQuery missing expected token %q", tok)
		}
	}
	if strings.Contains(q, "(SELECT AVG(") {
		t.Fatalf("studentProfile360RecentScoresQuery must not contain a correlated AVG subquery")
	}
}

func TestStudentProfile360_PreGuardsAndErrorSemantics(t *testing.T) {
	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_1", Role: "teacher"}
	student := &auth.AuthUser{ID: "usr_s1", SchoolID: "sch_1", Role: "student"}

	cases := []struct {
		name       string
		user       *auth.AuthUser
		src        *stubProfile360DataSource
		wantStatus int
		wantCode   string
	}{
		{
			name:       "nil user rejected with 403",
			user:       nil,
			src:        &stubProfile360DataSource{ownsClass: true, enrolled: true, studentInfo: &studentProfile360BasicInfo{}},
			wantStatus: 403,
			wantCode:   "FORBIDDEN",
		},
		{
			name:       "student role rejected with 403",
			user:       student,
			src:        &stubProfile360DataSource{ownsClass: true, enrolled: true, studentInfo: &studentProfile360BasicInfo{}},
			wantStatus: 403,
			wantCode:   "FORBIDDEN",
		},
		{
			name:       "teacher not managing class rejected with 403",
			user:       teacher,
			src:        &stubProfile360DataSource{ownsClass: false, enrolled: true, studentInfo: &studentProfile360BasicInfo{}},
			wantStatus: 403,
			wantCode:   "FORBIDDEN",
		},
		{
			name:       "IsTeacherOfClass error rejected with 403",
			user:       teacher,
			src:        &stubProfile360DataSource{ownsClassErr: errors.New("db err"), enrolled: true, studentInfo: &studentProfile360BasicInfo{}},
			wantStatus: 403,
			wantCode:   "FORBIDDEN",
		},
		{
			name:       "IsStudentEnrolledInClass error returns 500",
			user:       teacher,
			src:        &stubProfile360DataSource{ownsClass: true, enrolledErr: errors.New("db err"), studentInfo: &studentProfile360BasicInfo{}},
			wantStatus: 500,
			wantCode:   "INTERNAL_ERROR",
		},
		{
			name:       "student not enrolled rejected with 403",
			user:       teacher,
			src:        &stubProfile360DataSource{ownsClass: true, enrolled: false, studentInfo: &studentProfile360BasicInfo{}},
			wantStatus: 403,
			wantCode:   "FORBIDDEN",
		},
		{
			name:       "student not found returns 404",
			user:       teacher,
			src:        &stubProfile360DataSource{ownsClass: true, enrolled: true, studentErr: errors.New("no rows")},
			wantStatus: 404,
			wantCode:   "NOT_FOUND",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc := NewTeacherWorkflowService(nil, nil, nil, nil)
			svc.profile360Source = tc.src

			_, err := svc.GetStudentProfile360(context.Background(), tc.user, "cls_1", "stu_1")
			if err == nil {
				t.Fatalf("expected error status %d, got nil", tc.wantStatus)
			}
			appErr, ok := errors.AsType[*apierror.AppError](err)
			if !ok {
				t.Fatalf("expected *apierror.AppError, got %T (%v)", err, err)
			}
			if appErr.Status != tc.wantStatus || appErr.Code != tc.wantCode {
				t.Fatalf("got status=%d code=%s, want status=%d code=%s", appErr.Status, appErr.Code, tc.wantStatus, tc.wantCode)
			}
			if calls := tc.src.branchCalls.Load(); calls != 0 {
				t.Fatalf("expected 0 fan-out branch calls when pre-guard fails, got %d", calls)
			}
		})
	}
}

func TestStudentProfile360_FullResponseSchemaAndTransformations(t *testing.T) {
	due1 := time.Date(2026, 12, 20, 10, 0, 0, 0, time.UTC)
	due2 := time.Date(2026, 12, 18, 10, 0, 0, 0, time.UTC)
	mistakeCreated := time.Date(2026, 12, 19, 8, 30, 0, 0, time.UTC)

	attRows := make([]studentProfile360AttendanceRow, 0, 12)
	statuses := []string{"present", "present", "late", "absent", "excused", "present", "present", "late", "present", "present", "absent", "present"}
	for i, st := range statuses {
		attRows = append(attRows, studentProfile360AttendanceRow{
			RecordDate: fmt.Sprintf("2026-12-%02d", 20-i),
			Status:     st,
			NoteZh:     "备注",
			NoteEn:     "Note",
		})
	}

	kgNodes := make([]repository.KnowledgeNodeRow, 0, 12)
	for i := range 10 {
		kgNodes = append(kgNodes, repository.KnowledgeNodeRow{
			ID:          fmt.Sprintf("kn_%02d", i),
			NameZh:      fmt.Sprintf("知识点 %02d", i),
			NameEn:      fmt.Sprintf("Node %02d", i),
			SubjectCode: "math",
			PKnow:       float64(10-i) * 0.07, // descending order to test sorting ascending
			MasteryBand: "weak",
		})
	}
	kgNodes = append(kgNodes,
		repository.KnowledgeNodeRow{ID: "kn_dev", NameZh: "发展中", NameEn: "Developing", SubjectCode: "math", PKnow: 0.05, MasteryBand: "developing"},
		repository.KnowledgeNodeRow{ID: "kn_mastered", NameZh: "已掌握", NameEn: "Mastered", SubjectCode: "math", PKnow: 0.95, MasteryBand: "mastered"},
	)

	src := &stubProfile360DataSource{
		ownsClass: true,
		enrolled:  true,
		studentInfo: &studentProfile360BasicInfo{
			DisplayName:   "王小明",
			DisplayNameEn: "Xiaoming Wang",
			Email:         "xm@school.edu",
		},
		classInfo: &studentProfile360ClassInfo{
			ClassName:    "八年级一班",
			ClassNameEn:  "Grade 8 Class 1",
			ClassSubject: "数学",
		},
		recentScores: []studentProfile360RecentScoreRow{
			{
				AssignmentID:   "asg_1",
				TitleZh:        "一次函数练习",
				TitleEn:        "Linear Functions",
				AssignmentType: "homework",
				MaxScore:       120,
				DueAt:          due1,
				StudentScore:   new(float64(95)),
				Status:         new("graded"),
				ClassAvg:       new(88.5),
			},
			{
				AssignmentID:   "asg_2",
				TitleZh:        "几何证明",
				TitleEn:        "Geometry Proof",
				AssignmentType: "quiz",
				MaxScore:       100,
				DueAt:          due2,
				StudentScore:   nil,
				Status:         nil,
				ClassAvg:       nil,
			},
		},
		attendance: attRows,
		mistakes: []studentProfile360MistakeRow{
			{
				ID:             "m_1",
				Subject:        "数学",
				KnowledgePoint: "一次函数",
				QuestionText:   "求斜率",
				ErrorReason:    "计算粗心",
				MasteryStatus:  "reviewing",
				ReviewCount:    2,
				CreatedAt:      mistakeCreated,
			},
		},
		kg: map[string]any{
			"summary": map[string]any{"totalNodes": 12},
			"nodes":   kgNodes,
			"weakPrerequisites": map[string][]string{
				"kn_dev": {"kn_prereq_1"},
			},
		},
		behavior: map[string]any{
			"totalPoints":    12,
			"positiveCount":  4,
			"needsWorkCount": 1,
			"recentLogs":     []map[string]any{{"id": "log_1"}},
		},
		parents: []studentProfile360ParentRow{
			{
				ParentID:      "par_1",
				DisplayName:   "王妈妈",
				DisplayNameEn: "Ms. Wang",
				Email:         "mom@family.edu",
				Relationship:  "mother",
			},
		},
		loopbackFn: func(hasLinkedParent bool) map[string]any {
			return map[string]any{
				"hasLinkedParent": hasLinkedParent,
				"weeklyChecklist": map[string]any{"hasWeeklyReport": true, "completedCount": 3, "totalCount": 4, "completionRate": 75.0},
			}
		},
	}

	svc := NewTeacherWorkflowService(nil, nil, nil, nil)
	svc.profile360Source = src

	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_1", Role: "teacher"}
	got, err := svc.GetStudentProfile360(context.Background(), teacher, "cls_1", "stu_1")
	if err != nil {
		t.Fatalf("GetStudentProfile360 returned unexpected error: %v", err)
	}

	if got["classId"] != "cls_1" || got["className"] != "八年级一班" || got["classSubject"] != "数学" {
		t.Fatalf("unexpected class metadata: %+v", got)
	}
	stuMap := got["student"].(map[string]any)
	if stuMap["studentId"] != "stu_1" || stuMap["displayName"] != "王小明" || stuMap["email"] != "xm@school.edu" {
		t.Fatalf("unexpected student map: %+v", stuMap)
	}

	// Verify recentScores transformation & round2 precision
	scores := got["recentScores"].([]map[string]any)
	if len(scores) != 2 {
		t.Fatalf("expected 2 recentScores, got %d", len(scores))
	}
	if scores[0]["status"] != "graded" || *scores[0]["studentPercent"].(*float64) != 79.17 || *scores[0]["classAvgPercent"].(*float64) != 73.75 {
		t.Fatalf("unexpected first score item: %+v", scores[0])
	}
	if scores[1]["status"] != "pending" || scores[1]["studentScore"].(*float64) != nil || scores[1]["classAvgScore"].(*float64) != nil {
		t.Fatalf("unexpected second score item: %+v", scores[1])
	}

	// Verify attendance summary counts all 12 while recent is capped at 8
	att := got["attendance"].(map[string]any)
	attSum := att["summary"].(map[string]int)
	if attSum["total"] != 12 || attSum["present"] != 7 || attSum["late"] != 2 || attSum["absent"] != 2 || attSum["excused"] != 1 {
		t.Fatalf("unexpected attendance summary: %+v", attSum)
	}
	attRec := att["recent"].([]map[string]any)
	if len(attRec) != 8 {
		t.Fatalf("expected attRecent capped at 8, got %d", len(attRec))
	}

	// Verify weakNodes filtered (no mastered), sorted ascending by pKnow, capped at 8
	kgMap := got["knowledgeGraph"].(map[string]any)
	weakNodes := kgMap["weakNodes"].([]map[string]any)
	if len(weakNodes) != 8 {
		t.Fatalf("expected weakNodes capped at 8, got %d", len(weakNodes))
	}
	if weakNodes[0]["id"] != "kn_dev" || weakNodes[0]["pKnow"] != 5.0 {
		t.Fatalf("expected lowest pKnow node kn_dev first, got %+v", weakNodes[0])
	}
	for i := 1; i < len(weakNodes); i++ {
		if weakNodes[i-1]["pKnow"].(float64) > weakNodes[i]["pKnow"].(float64) {
			t.Fatalf("weakNodes not sorted ascending at index %d: %+v", i, weakNodes)
		}
	}

	// Verify linkedParents and hasLinkedParent propagation to homeSchoolLoopback
	if got["hasLinkedParent"] != true {
		t.Fatalf("expected hasLinkedParent=true, got %v", got["hasLinkedParent"])
	}
	parents := got["linkedParents"].([]map[string]any)
	if len(parents) != 1 || parents[0]["canMessage"] != true {
		t.Fatalf("unexpected linkedParents: %+v", parents)
	}
	loopback := got["homeSchoolLoopback"].(map[string]any)
	if loopback["hasLinkedParent"] != true {
		t.Fatalf("expected homeSchoolLoopback.hasLinkedParent=true, got %+v", loopback)
	}
	if len(src.loopbackSawHasParent) != 1 || !src.loopbackSawHasParent[0] {
		t.Fatalf("expected GetHomeSchoolLoopback called with hasLinkedParent=true, got %+v", src.loopbackSawHasParent)
	}
}

func TestStudentProfile360_PartialDegradationAndPanicRecovery(t *testing.T) {
	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_1", Role: "admin"}

	t.Run("partial branch errors degrade gracefully without failing request", func(t *testing.T) {
		src := &stubProfile360DataSource{
			ownsClass:     true,
			enrolled:      true,
			studentInfo:   &studentProfile360BasicInfo{DisplayName: "李雷", DisplayNameEn: "Li Lei", Email: "ll@edu"},
			classErr:      errors.New("class query timeout"),
			scoresErr:     errors.New("scores timeout"),
			attendanceErr: errors.New("attendance timeout"),
			mistakesErr:   errors.New("mistakes timeout"),
			kgErr:         errors.New("kg timeout"),
			parentsErr:    errors.New("parents timeout"),
			behavior:      map[string]any{"totalPoints": 5, "positiveCount": 2, "needsWorkCount": 0, "recentLogs": []map[string]any{}},
		}
		svc := NewTeacherWorkflowService(nil, nil, nil, nil)
		svc.profile360Source = src

		got, err := svc.GetStudentProfile360(context.Background(), teacher, "cls_1", "stu_1")
		if err != nil {
			t.Fatalf("expected graceful degradation, got error: %v", err)
		}
		if got["className"] != "" {
			t.Fatalf("expected empty className on error, got %v", got["className"])
		}
		if len(got["recentScores"].([]map[string]any)) != 0 {
			t.Fatalf("expected empty recentScores on error")
		}
		if len(got["mistakes"].([]map[string]any)) != 0 {
			t.Fatalf("expected empty mistakes on error")
		}
		if len(got["linkedParents"].([]map[string]any)) != 0 || got["hasLinkedParent"] != false {
			t.Fatalf("expected empty linkedParents and hasLinkedParent=false on error")
		}
		if got["behavior"].(map[string]any)["totalPoints"] != 5 {
			t.Fatalf("healthy behavior branch should still succeed, got %+v", got["behavior"])
		}
		if len(src.loopbackSawHasParent) != 1 || src.loopbackSawHasParent[0] != false {
			t.Fatalf("expected loopback called with hasLinkedParent=false when parents query fails")
		}
	})

	t.Run("goroutine panics are recovered and degrade locally without affecting healthy branches", func(t *testing.T) {
		src := &stubProfile360DataSource{
			ownsClass:   true,
			enrolled:    true,
			studentInfo: &studentProfile360BasicInfo{DisplayName: "韩梅梅", DisplayNameEn: "Han Meimei", Email: "hmm@edu"},
			classInfo:   &studentProfile360ClassInfo{ClassName: "九年级二班", ClassNameEn: "G9C2", ClassSubject: "英语"},
			attendance: []studentProfile360AttendanceRow{
				{RecordDate: "2026-12-20", Status: "present"},
			},
			panicBranches: map[string]bool{
				"recent_scores":   true,
				"knowledge_graph": true,
				"behavior":        true,
				"parents":         true,
			},
		}
		svc := NewTeacherWorkflowService(nil, nil, nil, nil)
		svc.profile360Source = src

		got, err := svc.GetStudentProfile360(context.Background(), teacher, "cls_1", "stu_1")
		if err != nil {
			t.Fatalf("expected panics to be recovered locally, got error: %v", err)
		}
		if got["className"] != "九年级二班" {
			t.Fatalf("healthy class_info branch lost data: %+v", got["className"])
		}
		attSum := got["attendance"].(map[string]any)["summary"].(map[string]int)
		if attSum["total"] != 1 || attSum["present"] != 1 {
			t.Fatalf("healthy attendance branch lost data: %+v", attSum)
		}
		if got["recentScores"] == nil || len(got["recentScores"].([]map[string]any)) != 0 {
			t.Fatalf("expected degraded empty recentScores after panic, got %#v", got["recentScores"])
		}
		if got["behavior"] == nil || got["behavior"].(map[string]any)["totalPoints"] != 0 {
			t.Fatalf("expected degraded empty behavior after panic, got %#v", got["behavior"])
		}
		if got["homeSchoolLoopback"] == nil || got["homeSchoolLoopback"].(map[string]any)["hasLinkedParent"] != false {
			t.Fatalf("expected degraded empty homeSchoolLoopback after panic, got %#v", got["homeSchoolLoopback"])
		}
	})
}

func TestStudentProfile360_BoundedConcurrencyAndLatencyComparison(t *testing.T) {
	// Simulate 10ms per database query across 7 independent branches (including
	// parents + loopback = 20ms in branch 7, total serial work >= 80ms; 9 stages ~ 90ms).
	const perQueryDelay = 12 * time.Millisecond
	src := &stubProfile360DataSource{
		ownsClass:     true,
		enrolled:      true,
		studentInfo:   &studentProfile360BasicInfo{DisplayName: "并发测试生", Email: "perf@edu"},
		classInfo:     &studentProfile360ClassInfo{ClassName: "压测班"},
		branchDelay:   perQueryDelay,
		loopbackDelay: perQueryDelay,
	}
	svc := NewTeacherWorkflowService(nil, nil, nil, nil)
	svc.profile360Source = src
	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_1", Role: "teacher"}

	start := time.Now()
	_, err := svc.GetStudentProfile360(context.Background(), teacher, "cls_1", "stu_1")
	elapsed := time.Since(start)
	if err != nil {
		t.Fatalf("GetStudentProfile360 failed: %v", err)
	}

	maxConc := src.maxInFlight.Load()
	if maxConc <= 1 {
		t.Fatalf("expected concurrent fan-out (maxInFlight > 1), got %d", maxConc)
	}
	if maxConc > studentProfile360FanoutLimit {
		t.Fatalf("expected bounded concurrency <= %d, got %d", studentProfile360FanoutLimit, maxConc)
	}

	// Serial execution of 7 branches + loopback would take >= 8 * 12ms = 96ms.
	// With concurrency limit 5, 7 branches complete in 2 waves (~24ms-36ms).
	// Assert strictly under 75ms so any regression back to serial fails deterministically.
	serialLowerBound := 8 * perQueryDelay
	if elapsed >= 75*time.Millisecond {
		t.Fatalf("fan-out latency regression: elapsed=%v (serial lower bound=%v, maxInFlight=%d)", elapsed, serialLowerBound, maxConc)
	}
	t.Logf("GetStudentProfile360 concurrent fan-out: elapsed=%v vs serial_est>=%v (maxInFlight=%d, limit=%d)",
		elapsed, serialLowerBound, maxConc, studentProfile360FanoutLimit)
}

func TestStudentProfile360_ConcurrentRaceStress(t *testing.T) {
	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_1", Role: "teacher"}
	src := &stubProfile360DataSource{
		ownsClass:   true,
		enrolled:    true,
		studentInfo: &studentProfile360BasicInfo{DisplayName: "竞态测试生", Email: "race@edu"},
		classInfo:   &studentProfile360ClassInfo{ClassName: "竞态班"},
		recentScores: []studentProfile360RecentScoreRow{
			{AssignmentID: "a1", TitleZh: "作业1", MaxScore: 100, DueAt: time.Now().UTC(), StudentScore: new(float64(90)), ClassAvg: new(float64(85))},
		},
		attendance: []studentProfile360AttendanceRow{
			{RecordDate: "2026-12-20", Status: "present"},
		},
		mistakes: []studentProfile360MistakeRow{
			{ID: "m1", Subject: "数学", KnowledgePoint: "函数", MasteryStatus: "new", CreatedAt: time.Now().UTC()},
		},
		parents: []studentProfile360ParentRow{
			{ParentID: "p1", DisplayName: "家长1", Relationship: "mother"},
		},
		branchDelay: 1 * time.Millisecond,
	}
	svc := NewTeacherWorkflowService(nil, nil, nil, nil)
	svc.profile360Source = src

	var wg sync.WaitGroup
	errCh := make(chan error, 16)
	for range 16 {
		wg.Go(func() {
			res, err := svc.GetStudentProfile360(context.Background(), teacher, "cls_1", "stu_1")
			if err != nil {
				errCh <- err
				return
			}
			if res["hasLinkedParent"] != true || res["className"] != "竞态班" {
				errCh <- fmt.Errorf("unexpected result under concurrent calls: %+v", res)
			}
		})
	}
	wg.Wait()
	close(errCh)
	for err := range errCh {
		t.Fatalf("concurrent race stress error: %v", err)
	}
}

func BenchmarkGetStudentProfile360_ConcurrentFanout(b *testing.B) {
	teacher := &auth.AuthUser{ID: "usr_t1", SchoolID: "sch_1", Role: "teacher"}
	src := &stubProfile360DataSource{
		ownsClass:     true,
		enrolled:      true,
		studentInfo:   &studentProfile360BasicInfo{DisplayName: "基准测试生", Email: "bench@edu"},
		classInfo:     &studentProfile360ClassInfo{ClassName: "基准班"},
		branchDelay:   2 * time.Millisecond,
		loopbackDelay: 2 * time.Millisecond,
	}
	svc := NewTeacherWorkflowService(nil, nil, nil, nil)
	svc.profile360Source = src
	ctx := context.Background()

	b.ResetTimer()
	for b.Loop() {
		if _, err := svc.GetStudentProfile360(ctx, teacher, "cls_1", "stu_1"); err != nil {
			b.Fatalf("GetStudentProfile360 failed: %v", err)
		}
	}
}

func TestStudentProfile360_RecentScoresCTE_PostgresIntegration(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 Profile360 CTE integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_p360_cte_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("CREATE SCHEMA failed: %v", err)
	}
	t.Cleanup(func() {
		cctx, ccancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer ccancel()
		_, _ = adminPool.Exec(cctx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   8,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema) failed: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	schoolID := "sch_triedu_01"
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: schoolID, Role: "teacher", DisplayName: "张老师"}
	classID := "cls_p360_cte_01"

	if _, err := pool.Exec(ctx,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, academic_year, subject, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级360测试班', 'Grade 8 P360', '2026-2027', '数学', $3)`,
		classID, schoolID, teacher.ID,
	); err != nil {
		t.Fatalf("seed class failed: %v", err)
	}
	if _, err := pool.Exec(ctx,
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role)
		 VALUES ('ct_p360_01', $1, $2, 'homeroom') ON CONFLICT DO NOTHING`,
		classID, teacher.ID,
	); err != nil {
		t.Fatalf("seed class_teachers failed: %v", err)
	}

	var courseID string
	if err := pool.QueryRow(ctx, `SELECT id FROM subjects_courses LIMIT 1`).Scan(&courseID); err != nil {
		t.Fatalf("query course_id failed: %v", err)
	}

	stu1, stu2 := "stu_p360_01", "stu_p360_02"
	for _, sid := range []string{stu1, stu2} {
		if _, err := pool.Exec(ctx,
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status)
			 VALUES ($1, $2, $3, $4, $5, 'student', 'active')`,
			sid, schoolID, sid+"@test.edu", "学生"+sid, "Student "+sid,
		); err != nil {
			t.Fatalf("seed student %s failed: %v", sid, err)
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ('ce_' || $1, $2, $1)`,
			sid, classID,
		); err != nil {
			t.Fatalf("seed enrollment %s failed: %v", sid, err)
		}
	}

	baseDue := time.Date(2026, 12, 1, 12, 0, 0, 0, time.UTC)
	// Seed 12 assignments:
	// - asg_01..asg_08: normal published class-wide assignments
	// - asg_09: published with NO submissions at all
	// - asg_10: published with unreleased submissions (grade_release_status = 'draft')
	// - asg_11: targeted exclusively to stu1
	// - asg_12: draft (must be excluded)
	for i := 1; i <= 12; i++ {
		aid := fmt.Sprintf("asg_p360_%02d", i)
		status := "published"
		targetJSON := "[]"
		if i == 11 {
			targetJSON = fmt.Sprintf(`["%s"]`, stu1)
		}
		if i == 12 {
			status = "draft"
		}
		if _, err := pool.Exec(ctx,
			`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, max_score, due_at, status, target_student_ids_json)
			 VALUES ($1, $2, $3, $4, $5, $6, 'homework', 100, $7, $8, $9)`,
			aid, courseID, classID, teacher.ID, fmt.Sprintf("作业%02d", i), fmt.Sprintf("HW %02d", i),
			baseDue.Add(time.Duration(i)*24*time.Hour), status, targetJSON,
		); err != nil {
			t.Fatalf("seed assignment %s failed: %v", aid, err)
		}
	}

	// Submissions for asg_01..asg_08 (released), asg_10 (unreleased), asg_11 (targeted stu1)
	for i := 1; i <= 8; i++ {
		aid := fmt.Sprintf("asg_p360_%02d", i)
		_, err := pool.Exec(ctx,
			`INSERT INTO submissions (id, assignment_id, student_user_id, score, status, grade_release_status)
			 VALUES ($1, $2, $3, $4, 'graded', 'released'),
			        ($5, $2, $6, $7, 'graded', 'released')`,
			"sub1_"+aid, aid, stu1, float64(70+i),
			"sub2_"+aid, stu2, float64(80+i),
		)
		if err != nil {
			t.Fatalf("seed submissions %s failed: %v", aid, err)
		}
	}
	// Unreleased grades on asg_10 -> class_avg must be NULL
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, score, status, grade_release_status)
		 VALUES ('sub1_10', 'asg_p360_10', $1, 92, 'graded', 'draft'),
		        ('sub2_10', 'asg_p360_10', $2, 88, 'graded', 'draft')`,
		stu1, stu2,
	); err != nil {
		t.Fatalf("seed unreleased submissions failed: %v", err)
	}
	// Targeted assignment asg_11 submission for stu1
	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, score, status, grade_release_status)
		 VALUES ('sub1_11', 'asg_p360_11', $1, 96, 'graded', 'released')`,
		stu1,
	); err != nil {
		t.Fatalf("seed targeted submission failed: %v", err)
	}

	// 1. Verify EXPLAIN (ANALYZE, BUFFERS) has no correlated SubPlan
	explainRows, err := pool.Query(ctx, "EXPLAIN (ANALYZE, BUFFERS) "+studentProfile360RecentScoresQuery, classID, stu1)
	if err != nil {
		t.Fatalf("EXPLAIN ANALYZE failed: %v", err)
	}
	var planLines []string
	for explainRows.Next() {
		var line string
		if err := explainRows.Scan(&line); err != nil {
			t.Fatalf("scan explain line failed: %v", err)
		}
		planLines = append(planLines, line)
	}
	explainRows.Close()
	planText := strings.Join(planLines, "\n")
	if strings.Contains(planText, "SubPlan") {
		t.Fatalf("expected CTE query plan without SubPlan, got:\n%s", planText)
	}

	// 2. Verify row-for-row equivalence against legacy correlated subquery for both stu1 and stu2
	legacyQuery := `SELECT a.id, a.title_zh, a.title_en, a.assignment_type, a.max_score, a.due_at,
	                       s.score, s.status,
	                       (SELECT AVG(s2.score) FROM submissions s2 WHERE s2.assignment_id = a.id AND s2.score IS NOT NULL AND COALESCE(s2.grade_release_status, 'released') = 'released') AS class_avg
	                FROM assignments a
	                LEFT JOIN submissions s ON s.assignment_id = a.id AND s.student_user_id = $2
	                WHERE a.class_id = $1 AND a.deleted_at IS NULL AND a.status != 'draft'
	                  AND (a.target_student_ids_json = '[]' OR a.target_student_ids_json::jsonb ? $2)
	                ORDER BY a.due_at DESC
	                LIMIT 10`

	fetch := func(q, sid string) []studentProfile360RecentScoreRow {
		rows, err := pool.Query(ctx, q, classID, sid)
		if err != nil {
			t.Fatalf("query failed: %v", err)
		}
		defer rows.Close()
		var out []studentProfile360RecentScoreRow
		for rows.Next() {
			var r studentProfile360RecentScoreRow
			if err := rows.Scan(&r.AssignmentID, &r.TitleZh, &r.TitleEn, &r.AssignmentType, &r.MaxScore, &r.DueAt, &r.StudentScore, &r.Status, &r.ClassAvg); err != nil {
				t.Fatalf("scan failed: %v", err)
			}
			out = append(out, r)
		}
		return out
	}

	for _, sid := range []string{stu1, stu2} {
		want := fetch(legacyQuery, sid)
		got := fetch(studentProfile360RecentScoresQuery, sid)
		if len(got) != len(want) {
			t.Fatalf("student %s: row count mismatch got=%d want=%d", sid, len(got), len(want))
		}
		for i := range want {
			w, g := want[i], got[i]
			if w.AssignmentID != g.AssignmentID || w.TitleZh != g.TitleZh || w.MaxScore != g.MaxScore || !w.DueAt.Equal(g.DueAt) {
				t.Fatalf("student %s row %d metadata mismatch: got=%+v want=%+v", sid, i, g, w)
			}
			if !reflect.DeepEqual(w.Status, g.Status) {
				t.Fatalf("student %s row %d status mismatch: got=%v want=%v", sid, i, g.Status, w.Status)
			}
			if (w.StudentScore == nil) != (g.StudentScore == nil) || (w.StudentScore != nil && math.Abs(*w.StudentScore-*g.StudentScore) > 1e-9) {
				t.Fatalf("student %s row %d studentScore mismatch: got=%v want=%v", sid, i, g.StudentScore, w.StudentScore)
			}
			if (w.ClassAvg == nil) != (g.ClassAvg == nil) || (w.ClassAvg != nil && math.Abs(*w.ClassAvg-*g.ClassAvg) > 1e-9) {
				t.Fatalf("student %s row %d classAvg mismatch: got=%v want=%v", sid, i, g.ClassAvg, w.ClassAvg)
			}
		}
	}

	// 3. End-to-end GetStudentProfile360 execution against PostgreSQL 16
	twSvc := NewTeacherWorkflowService(
		repository.NewTeacherWorkflowRepository(pool),
		repository.NewAssignmentRepository(pool),
		repository.NewClassRepository(pool),
		nil,
	)
	profile, err := twSvc.GetStudentProfile360(ctx, teacher, classID, stu1)
	if err != nil {
		t.Fatalf("GetStudentProfile360 end-to-end failed: %v", err)
	}
	recentScores := profile["recentScores"].([]map[string]any)
	if len(recentScores) != 10 {
		t.Fatalf("expected 10 recentScores for stu1, got %d", len(recentScores))
	}
	// First assignment is asg_p360_11 (targeted to stu1)
	if recentScores[0]["assignmentId"] != "asg_p360_11" {
		t.Fatalf("expected asg_p360_11 first for stu1, got %v", recentScores[0]["assignmentId"])
	}
	// Second assignment is asg_p360_10 (unreleased grades -> classAvgScore must be nil)
	if recentScores[1]["assignmentId"] != "asg_p360_10" || recentScores[1]["classAvgScore"].(*float64) != nil {
		t.Fatalf("expected asg_p360_10 with nil classAvgScore, got %+v", recentScores[1])
	}
	// Third assignment is asg_p360_09 (no submissions -> status pending, classAvgScore nil)
	if recentScores[2]["assignmentId"] != "asg_p360_09" || recentScores[2]["status"] != "pending" || recentScores[2]["classAvgScore"].(*float64) != nil {
		t.Fatalf("expected asg_p360_09 pending with nil classAvgScore, got %+v", recentScores[2])
	}
}
