package service

import "testing"

func TestTimesOverlapAndParseTime(t *testing.T) {
	if ParseTimeToMinutes("08:30") != 510 {
		t.Fatalf("expected 510, got %d", ParseTimeToMinutes("08:30"))
	}
	if ParseTimeToMinutes("24:00") != -1 || ParseTimeToMinutes("bad") != -1 {
		t.Fatalf("expected invalid time to return -1")
	}

	if !TimesOverlap("08:00", "08:45", "08:30", "09:15") {
		t.Fatalf("expected overlapping intervals to return true")
	}
	if TimesOverlap("08:00", "08:45", "08:45", "09:30") {
		t.Fatalf("adjacent intervals should not overlap")
	}
	if TimesOverlap("08:00", "08:45", "09:00", "09:45") {
		t.Fatalf("disjoint intervals should not overlap")
	}
}

func TestDetectTimetableSlotConflicts3D(t *testing.T) {
	existing := []TimetableSlotLike{
		{
			ID:            "slot_1",
			ClassID:       "cls_a",
			ClassName:     "高一(1)班",
			TeacherUserID: "usr_t1",
			TeacherName:   "林老师",
			DayOfWeek:     "Mon",
			StartTime:     "08:00",
			EndTime:       "08:45",
			Subject:       "数学",
			Room:          "教学楼 301",
		},
	}

	// 1. All 3 dimensions conflict (class + teacher + room with case/whitespace normalization).
	conflicts := DetectTimetableSlotConflicts(TimetableSlotLike{
		ID:            "slot_new",
		ClassID:       "cls_a",
		TeacherUserID: "usr_t1",
		DayOfWeek:     "Mon",
		StartTime:     "08:15",
		EndTime:       "09:00",
		Subject:       "物理",
		Room:          "  教学楼 301 ",
	}, existing, "")

	if len(conflicts) != 3 {
		t.Fatalf("expected 3 conflicts (class, teacher, room), got %d: %+v", len(conflicts), conflicts)
	}
	seenTypes := map[string]bool{}
	for _, c := range conflicts {
		seenTypes[c.Type] = true
	}
	for _, expected := range []string{"class", "teacher", "room"} {
		if !seenTypes[expected] {
			t.Fatalf("missing expected conflict type %q in %+v", expected, conflicts)
		}
	}

	// 2. Ignoring self slot ID produces 0 conflicts (update scenario).
	noConflicts := DetectTimetableSlotConflicts(TimetableSlotLike{
		ID:            "slot_1",
		ClassID:       "cls_a",
		TeacherUserID: "usr_t1",
		DayOfWeek:     "Mon",
		StartTime:     "08:00",
		EndTime:       "08:45",
		Subject:       "数学",
		Room:          "教学楼 301",
	}, existing, "slot_1")
	if len(noConflicts) != 0 {
		t.Fatalf("expected 0 conflicts when ignoring self slot ID, got %+v", noConflicts)
	}

	// 3. Batch intra-batch conflict detection (teacher double-booked in two different classes).
	batchConflicts := DetectBatchTimetableConflicts([]TimetableSlotLike{
		{ClassID: "cls_b", TeacherUserID: "usr_t2", DayOfWeek: "Tue", StartTime: "09:00", EndTime: "09:45", Subject: "英语", Room: "201"},
		{ClassID: "cls_c", TeacherUserID: "usr_t2", DayOfWeek: "Tue", StartTime: "09:30", EndTime: "10:15", Subject: "英语", Room: "202"},
	}, existing)
	if len(batchConflicts) != 1 || batchConflicts[0].Type != "teacher" {
		t.Fatalf("expected 1 teacher intra-batch conflict, got %+v", batchConflicts)
	}
}

func TestAllocateTeacherQuotas(t *testing.T) {
	// Empty input -> feasible optimal.
	empty := AllocateTeacherQuotas(TeacherQuotaInput{})
	if !empty.Feasible || empty.Status != "optimal" || len(empty.Assignments) != 0 {
		t.Fatalf("unexpected empty allocation result: %+v", empty)
	}

	// Optimal preference matching with capacity constraint forcing fallback for second class.
	res := AllocateTeacherQuotas(TeacherQuotaInput{
		Teachers: []TeacherQuotaSpec{
			{TeacherID: "t_math", MaxWeeklyPeriods: 5, PreferredSubjects: []string{"数学"}},
			{TeacherID: "t_all", MaxWeeklyPeriods: 10, PreferredSubjects: []string{"物理"}},
		},
		Requirements: []SubjectQuotaSpec{
			{ClassID: "cls_1", Subject: "数学", WeeklyPeriods: 5, EligibleTeacherIDs: []string{"t_math", "t_all"}},
			{ClassID: "cls_2", Subject: "数学", WeeklyPeriods: 4, EligibleTeacherIDs: []string{"t_math", "t_all"}},
			{ClassID: "cls_1", Subject: "物理", WeeklyPeriods: 3, EligibleTeacherIDs: []string{"t_all"}},
		},
	})
	if !res.Feasible || res.Status != "optimal" {
		t.Fatalf("expected feasible optimal result, got %+v", res)
	}
	if len(res.Assignments) != 3 {
		t.Fatalf("expected 3 assignments, got %d", len(res.Assignments))
	}
	if res.TeacherLoads["t_math"] != 5 || res.TeacherLoads["t_all"] != 7 {
		t.Fatalf("unexpected teacher loads: %+v", res.TeacherLoads)
	}

	// Infeasible when total required periods exceed available capacity.
	infeasible := AllocateTeacherQuotas(TeacherQuotaInput{
		Teachers: []TeacherQuotaSpec{
			{TeacherID: "t_only", MaxWeeklyPeriods: 4},
		},
		Requirements: []SubjectQuotaSpec{
			{ClassID: "cls_1", Subject: "化学", WeeklyPeriods: 3, EligibleTeacherIDs: []string{"t_only"}},
			{ClassID: "cls_2", Subject: "化学", WeeklyPeriods: 3, EligibleTeacherIDs: []string{"t_only"}},
		},
	})
	if infeasible.Feasible || infeasible.Status != "infeasible" {
		t.Fatalf("expected infeasible result, got %+v", infeasible)
	}
}
