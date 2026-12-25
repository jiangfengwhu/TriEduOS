package repository

import (
	"context"
	"encoding/json"
	"slices"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

func TestNormalizeSearchLimit(t *testing.T) {
	cases := []struct {
		in   int
		want int
	}{
		{-10, DefaultSearchLimit},
		{0, DefaultSearchLimit},
		{1, 1},
		{5, 5},
		{20, 20},
		{50, MaxSearchLimit},
		{999, MaxSearchLimit},
	}
	for _, tc := range cases {
		if got := NormalizeSearchLimit(tc.in); got != tc.want {
			t.Errorf("NormalizeSearchLimit(%d) = %d, want %d", tc.in, got, tc.want)
		}
	}
}

func TestEscapeLikePattern(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{"一次函数", "%一次函数%"},
		{"100%_test\\path", `%100\%\_test\\path%`},
		{"' OR 1=1 -- %", `%' OR 1=1 -- \%%`},
	}
	for _, tc := range cases {
		if got := EscapeLikePattern(tc.raw); got != tc.want {
			t.Errorf("EscapeLikePattern(%q) = %q, want %q", tc.raw, got, tc.want)
		}
	}
}

func TestRoleEntityIsolationMatrix(t *testing.T) {
	teacherTypes := AllowedEntityTypesForRole("teacher")
	for _, expected := range []SearchEntityType{
		SearchEntityClass,
		SearchEntityAssignment,
		SearchEntityAnnouncement,
		SearchEntityStudent,
		SearchEntityTextbook,
		SearchEntityLessonPlan,
	} {
		if !slices.Contains(teacherTypes, expected) {
			t.Errorf("expected teacher to search %q, got %v", expected, teacherTypes)
		}
	}
	if slices.Contains(teacherTypes, SearchEntityMistake) {
		t.Errorf("teacher should not directly search student_mistakes via global search")
	}

	studentTypes := AllowedEntityTypesForRole("student")
	if slices.Contains(studentTypes, SearchEntityStudent) {
		t.Errorf("student must NOT be allowed to search other students")
	}
	if slices.Contains(studentTypes, SearchEntityLessonPlan) {
		t.Errorf("student must NOT be allowed to search teacher lesson plans")
	}
	for _, expected := range []SearchEntityType{
		SearchEntityAssignment,
		SearchEntityMistake,
		SearchEntityAnnouncement,
		SearchEntityTextbook,
		SearchEntityCourse,
		SearchEntityClass,
	} {
		if !slices.Contains(studentTypes, expected) {
			t.Errorf("expected student to search %q, got %v", expected, studentTypes)
		}
	}

	parentTypes := AllowedEntityTypesForRole("parent")
	if slices.Contains(parentTypes, SearchEntityMistake) || slices.Contains(parentTypes, SearchEntityLessonPlan) {
		t.Errorf("parent must NOT search mistakes or lesson plans, got %v", parentTypes)
	}
	for _, expected := range []SearchEntityType{
		SearchEntityStudent,
		SearchEntityAssignment,
		SearchEntityAnnouncement,
		SearchEntityTextbook,
	} {
		if !slices.Contains(parentTypes, expected) {
			t.Errorf("expected parent to search %q, got %v", expected, parentTypes)
		}
	}

	// 请求越权实体类型时必须被角色白名单拦截过滤
	filteredStudent := ResolveTargetEntityTypes("student", []SearchEntityType{SearchEntityStudent, SearchEntityLessonPlan})
	if len(filteredStudent) != 0 {
		t.Errorf("expected empty filtered types when student requests restricted entities, got %v", filteredStudent)
	}

	filteredParent := ResolveTargetEntityTypes("parent", []SearchEntityType{SearchEntityAssignment, SearchEntityLessonPlan})
	if !slices.Equal(filteredParent, []SearchEntityType{SearchEntityAssignment}) {
		t.Errorf("expected only [assignment] for parent, got %v", filteredParent)
	}
}

func TestSearchRepositoryShortCircuitsEmptyAndMissingTenant(t *testing.T) {
	// pool 为 nil 时，空查询与缺失 school_id 租户边界应安全短路返回空集而非报错或查库
	repo := NewSearchRepository(nil)
	ctx := context.Background()

	t.Run("nil user returns empty response", func(t *testing.T) {
		resp, err := repo.Search(ctx, nil, SearchParams{Query: "数学", Limit: 5})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if resp.Total != 0 || len(resp.Groups) != 0 || len(resp.Items) != 0 {
			t.Fatalf("expected empty response, got %+v", resp)
		}
	})

	t.Run("whitespace query returns empty response", func(t *testing.T) {
		user := &auth.AuthUser{ID: "usr_teacher_1", Role: "teacher", SchoolID: "sch_alpha"}
		resp, err := repo.Search(ctx, user, SearchParams{Query: "   \t\n ", Limit: 10})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if resp.Query != "" || resp.Limit != 10 || resp.Total != 0 || len(resp.Groups) != 0 {
			t.Fatalf("unexpected response for blank query: %+v", resp)
		}
	})

	t.Run("missing school_id tenant boundary returns empty response", func(t *testing.T) {
		user := &auth.AuthUser{ID: "usr_teacher_1", Role: "teacher", SchoolID: "   "}
		resp, err := repo.Search(ctx, user, SearchParams{Query: "数学", Limit: 5})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if resp.Total != 0 || len(resp.Groups) != 0 {
			t.Fatalf("expected tenant guard to block query without school_id, got %+v", resp)
		}
	})

	t.Run("unknown role returns empty response", func(t *testing.T) {
		user := &auth.AuthUser{ID: "usr_guest", Role: "guest", SchoolID: "sch_alpha"}
		resp, err := repo.Search(ctx, user, SearchParams{Query: "数学", Limit: 5})
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if resp.Total != 0 || len(resp.Groups) != 0 {
			t.Fatalf("expected unknown role to return empty response, got %+v", resp)
		}
	})
}

func TestSearchResponseJSONContract(t *testing.T) {
	resp := SearchResponse{
		Query: "一次函数",
		Limit: 5,
		Total: 2,
		Groups: []SearchResultGroup{
			{
				EntityType: SearchEntityAssignment,
				Items: []SearchResultItem{
					{
						EntityType: SearchEntityAssignment,
						ID:         "asg_01",
						Title:      "一次函数单元测试",
						TitleEn:    "Linear Functions Unit Test",
						Subtitle:   "初二(1)班",
						TargetTab:  "grading",
						ClassID:    "cls_mid_8a",
					},
				},
			},
			{
				EntityType: SearchEntityTextbook,
				Items: []SearchResultItem{
					{
						EntityType: SearchEntityTextbook,
						ID:         "tb_bj_mid_8_math_1",
						Title:      "北京版数学八年级上册",
						Subtitle:   "数学 · 北京版",
						TargetTab:  "textbooks",
					},
				},
			},
		},
		Items: []SearchResultItem{
			{
				EntityType: SearchEntityAssignment,
				ID:         "asg_01",
				Title:      "一次函数单元测试",
				TargetTab:  "grading",
				ClassID:    "cls_mid_8a",
			},
			{
				EntityType: SearchEntityTextbook,
				ID:         "tb_bj_mid_8_math_1",
				Title:      "北京版数学八年级上册",
				TargetTab:  "textbooks",
			},
		},
		DurationMs: 12,
	}

	raw, err := json.Marshal(resp)
	if err != nil {
		t.Fatalf("marshal SearchResponse: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal SearchResponse: %v", err)
	}
	for _, key := range []string{"query", "limit", "total", "groups", "items", "durationMs"} {
		if _, ok := decoded[key]; !ok {
			t.Errorf("missing expected key %q in SearchResponse JSON: %s", key, string(raw))
		}
	}
}
