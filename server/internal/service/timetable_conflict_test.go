package service

import (
	"encoding/json"
	"fmt"
	"reflect"
	"sort"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestTimesOverlapAndParseTime(t *testing.T) {
	if ParseTimeToMinutes("08:30") != 510 {
		t.Fatalf("expected 510, got %d", ParseTimeToMinutes("08:30"))
	}
	if ParseTimeToMinutes("8:05") != 485 {
		t.Fatalf("expected 485 for single-digit hour, got %d", ParseTimeToMinutes("8:05"))
	}
	if ParseTimeToMinutes("  23:59 ") != 1439 {
		t.Fatalf("expected 1439 for trimmed 23:59, got %d", ParseTimeToMinutes("  23:59 "))
	}
	if ParseTimeToMinutes("00:00") != 0 {
		t.Fatalf("expected 0 for 00:00, got %d", ParseTimeToMinutes("00:00"))
	}
	for _, invalid := range []string{"24:00", "23:60", "-1:00", "08:5", "8:5", "bad", "", "ab:cd", "08:30:00"} {
		if got := ParseTimeToMinutes(invalid); got != -1 {
			t.Fatalf("expected invalid time %q to return -1, got %d", invalid, got)
		}
	}

	if !TimesOverlap("08:00", "08:45", "08:30", "09:15") {
		t.Fatalf("expected overlapping intervals to return true")
	}
	if TimesOverlap("08:00", "09:00", "09:00", "10:00") {
		t.Fatalf("adjacent intervals 08:00-09:00 and 09:00-10:00 should not overlap")
	}
	if TimesOverlap("08:00", "08:45", "08:45", "09:30") {
		t.Fatalf("adjacent intervals should not overlap")
	}
	if TimesOverlap("08:00", "08:45", "09:00", "09:45") {
		t.Fatalf("disjoint intervals should not overlap")
	}
	if TimesOverlap("09:00", "08:00", "08:15", "08:45") {
		t.Fatalf("reversed range should not overlap")
	}
}

func TestExtractSchoolTimetableFacets(t *testing.T) {
	// Empty slice returns non-nil empty slices marshaling as []
	emptyTeachers, emptyRooms := ExtractSchoolTimetableFacets(nil)
	if emptyTeachers == nil || emptyRooms == nil || len(emptyTeachers) != 0 || len(emptyRooms) != 0 {
		t.Fatalf("expected non-nil empty slices, got teachers=%#v rooms=%#v", emptyTeachers, emptyRooms)
	}
	raw, err := json.Marshal(map[string]any{"teachers": emptyTeachers, "rooms": emptyRooms})
	if err != nil {
		t.Fatalf("marshal empty facets failed: %v", err)
	}
	if string(raw) != `{"rooms":[],"teachers":[]}` {
		t.Fatalf("expected JSON [] for empty facets, got %s", string(raw))
	}

	// Deduplication, lexicographical sort, TeacherName fallback to TeacherUserID, blank filtering
	slots := []repository.TimetableSlot{
		{TeacherUserID: "usr_t2", TeacherName: "  王老师 ", Room: "  302教室 "},
		{TeacherUserID: "usr_t1", TeacherName: "林梅", Room: "101教室"},
		{TeacherUserID: "usr_t3", TeacherName: "   ", Room: "   "},
		{TeacherUserID: "usr_t1", TeacherName: "林梅", Room: "101教室"},
		{TeacherUserID: "  ", TeacherName: "", Room: ""},
	}
	teachers, rooms := ExtractSchoolTimetableFacets(slots)
	wantTeachers := []string{"usr_t3", "林梅", "王老师"}
	sort.Strings(wantTeachers)
	if !reflect.DeepEqual(teachers, wantTeachers) {
		t.Fatalf("teachers mismatch: got %v, want %v", teachers, wantTeachers)
	}
	wantRooms := []string{"101教室", "302教室"}
	if !reflect.DeepEqual(rooms, wantRooms) {
		t.Fatalf("rooms mismatch: got %v, want %v", rooms, wantRooms)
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

	// 4. Batch multi-dimensional conflict against same untouched slot returns all 3 dimensions,
	//    while blank rooms do not trigger false room conflicts, and adjacent slots do not conflict.
	batchMulti := DetectBatchTimetableConflicts([]TimetableSlotLike{
		{
			ClassID:       "cls_a",
			TeacherUserID: "usr_t1",
			DayOfWeek:     "Mon",
			StartTime:     "08:15",
			EndTime:       "09:00",
			Subject:       "物理",
			Room:          "  教学楼 301 ",
		},
		// Adjacent to existing (08:45-09:30) and different class/teacher/room -> 0 conflicts
		{
			ClassID:       "cls_x",
			TeacherUserID: "usr_tx",
			DayOfWeek:     "Mon",
			StartTime:     "09:00",
			EndTime:       "10:00",
			Subject:       "化学",
			Room:          "   ",
		},
		// Same blank room as previous slot at same time -> must NOT trigger room conflict
		{
			ClassID:       "cls_y",
			TeacherUserID: "usr_ty",
			DayOfWeek:     "Mon",
			StartTime:     "09:00",
			EndTime:       "10:00",
			Subject:       "生物",
			Room:          "",
		},
		// Case-insensitive room conflict against existing
		{
			ClassID:       "cls_z",
			TeacherUserID: "usr_tz",
			DayOfWeek:     "Mon",
			StartTime:     "08:00",
			EndTime:       "08:30",
			Subject:       "历史",
			Room:          "LAB-A",
		},
		{
			ClassID:       "cls_w",
			TeacherUserID: "usr_tw",
			DayOfWeek:     "Mon",
			StartTime:     "08:15",
			EndTime:       "08:45",
			Subject:       "地理",
			Room:          " lab-a ",
		},
		// Invalid time range should be safely ignored without panicking
		{
			ClassID:       "cls_a",
			TeacherUserID: "usr_t1",
			DayOfWeek:     "Mon",
			StartTime:     "bad",
			EndTime:       "09:00",
			Subject:       "无效",
			Room:          "教学楼 301",
		},
	}, existing)
	if len(batchMulti) != 4 {
		t.Fatalf("expected 4 conflicts (3D on cls_a + 1 case-insensitive room), got %d: %+v", len(batchMulti), batchMulti)
	}
	typeCounts := map[string]int{}
	for _, c := range batchMulti {
		typeCounts[c.Type]++
	}
	if typeCounts["class"] != 1 || typeCounts["teacher"] != 1 || typeCounts["room"] != 2 {
		t.Fatalf("unexpected conflict type counts: %+v", typeCounts)
	}
}

func buildConflictFreeBatch900() []TimetableSlotLike {
	days := []string{"Mon", "Tue", "Wed", "Thu", "Fri"}
	periods := [][2]string{
		{"08:00", "08:45"},
		{"08:55", "09:40"},
		{"10:00", "10:45"},
		{"10:55", "11:40"},
		{"14:00", "14:45"},
		{"14:55", "15:40"},
	}
	// 30 classes * 5 days * 6 periods = 900 slots, zero conflicts
	slots := make([]TimetableSlotLike, 0, 900)
	for c := 0; c < 30; c++ {
		for d := 0; d < 5; d++ {
			for p := 0; p < 6; p++ {
				slots = append(slots, TimetableSlotLike{
					ClassID:       fmt.Sprintf("cls_%02d", c),
					TeacherUserID: fmt.Sprintf("teacher_%02d", c),
					DayOfWeek:     days[d],
					StartTime:     periods[p][0],
					EndTime:       periods[p][1],
					Subject:       "数学",
					Room:          fmt.Sprintf("教学楼-%d0%d", (c/10)+1, (c%10)+1),
				})
			}
		}
	}
	return slots
}

func TestBenchDetectBatch900Latency(t *testing.T) {
	slots := buildConflictFreeBatch900()
	durations := make([]time.Duration, 5)
	for run := 0; run < 5; run++ {
		start := time.Now()
		conflicts := DetectBatchTimetableConflicts(slots, nil)
		durations[run] = time.Since(start)
		if len(conflicts) != 0 {
			t.Fatalf("expected 0 conflicts for 900 conflict-free slots, got %d", len(conflicts))
		}
	}
	sort.Slice(durations, func(i, j int) bool { return durations[i] < durations[j] })
	median := durations[len(durations)/2]
	t.Logf("DetectBatchTimetableConflicts(900) durations=%v median=%v", durations, median)
	if median >= benchDetectBatch900MaxMedian {
		t.Fatalf("expected median duration well under %v (target <10ms), got %v", benchDetectBatch900MaxMedian, median)
	}
}

func BenchmarkDetectBatch900(b *testing.B) {
	slots := buildConflictFreeBatch900()
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		conflicts := DetectBatchTimetableConflicts(slots, nil)
		if len(conflicts) != 0 {
			b.Fatalf("unexpected conflicts: %d", len(conflicts))
		}
	}
}

func BenchmarkDetectBatch900WithConflicts(b *testing.B) {
	slots := buildConflictFreeBatch900()
	// Inject 30 conflicting slots
	for i := 0; i < 30; i++ {
		dup := slots[i]
		dup.ID = ""
		slots = append(slots, dup)
	}
	b.ResetTimer()
	for i := 0; i < b.N; i++ {
		conflicts := DetectBatchTimetableConflicts(slots, nil)
		if len(conflicts) == 0 {
			b.Fatalf("expected conflicts")
		}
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
