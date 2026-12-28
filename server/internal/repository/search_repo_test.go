package repository

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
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
		SearchEntityClassQA,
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
		SearchEntityClassQA,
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
		SearchEntityClassQA,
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

func TestSearchTextbooksSQL_ExcludesBuiltinTextbookDocuments(t *testing.T) {
	roleCases := []struct {
		role         string
		mustContain  []string
		mustNotMatch []string
	}{
		{
			role: "admin",
			mustContain: []string{
				"FROM textbooks tb",
				"(tb.school_id IS NULL OR tb.school_id = $1)",
				"COALESCE(td.r2_key, '') NOT LIKE 'builtin-textbooks/%'",
				"td.school_id = $1",
				"LIMIT $3",
			},
			mustNotMatch: []string{
				"source_type <> 'courseware'",
				"class_enrollments",
				"parent_student_links",
			},
		},
		{
			role: "teacher",
			mustContain: []string{
				"FROM textbooks tb",
				"COALESCE(td.r2_key, '') NOT LIKE 'builtin-textbooks/%'",
				"td.school_id = $1",
				"td.uploader_user_id = $2",
				"NULLIF(BTRIM(td.class_id), '') IS NULL",
				TeacherClassIDExistsPredicate("td.class_id", "$2", "$1", false),
				"LIMIT $4",
			},
			mustNotMatch: []string{
				"source_type <> 'courseware'",
			},
		},
		{
			role: "student",
			mustContain: []string{
				"FROM textbooks tb",
				"COALESCE(td.r2_key, '') NOT LIKE 'builtin-textbooks/%'",
				"td.school_id = $1",
				"td.uploader_user_id = $2",
				"NULLIF(BTRIM(td.class_id), '') IS NULL AND td.source_type <> 'courseware'",
				"FROM class_enrollments ce",
				"JOIN grades_classes gc ON gc.id = ce.class_id",
				"ce.class_id = td.class_id AND ce.student_user_id = $2 AND gc.school_id = $1",
				"LIMIT $4",
			},
		},
		{
			role: "parent",
			mustContain: []string{
				"FROM textbooks tb",
				"COALESCE(td.r2_key, '') NOT LIKE 'builtin-textbooks/%'",
				"td.school_id = $1",
				"td.uploader_user_id = $2",
				"NULLIF(BTRIM(td.class_id), '') IS NULL AND td.source_type <> 'courseware'",
				"FROM parent_student_links psl",
				"JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id",
				"JOIN grades_classes gc ON gc.id = ce.class_id",
				"psl.parent_user_id = $2 AND ce.class_id = td.class_id AND gc.school_id = $1",
				"LIMIT $4",
			},
		},
	}

	for _, tc := range roleCases {
		t.Run("role_"+tc.role, func(t *testing.T) {
			sqlQuery := buildSearchTextbooksSQL(tc.role)
			if sqlQuery == "" {
				t.Fatalf("expected non-empty SQL for role %q", tc.role)
			}
			for _, sub := range tc.mustContain {
				if !strings.Contains(sqlQuery, sub) {
					t.Errorf("role %q SQL missing expected clause %q:\n%s", tc.role, sub, sqlQuery)
				}
			}
			for _, forbid := range tc.mustNotMatch {
				if strings.Contains(sqlQuery, forbid) {
					t.Errorf("role %q SQL should not contain %q:\n%s", tc.role, forbid, sqlQuery)
				}
			}
		})
	}

	t.Run("unknown_role_fail_closed", func(t *testing.T) {
		for _, role := range []string{"", "guest", "superadmin"} {
			if got := buildSearchTextbooksSQL(role); got != "" {
				t.Errorf("buildSearchTextbooksSQL(%q) must return empty string (fail-closed), got:\n%s", role, got)
			}
			repo := NewSearchRepository(nil)
			items, err := repo.searchTextbooks(context.Background(), &auth.AuthUser{
				ID:       "usr_unknown",
				Role:     role,
				SchoolID: "sch_alpha",
			}, "%数学%", 10)
			if err != nil {
				t.Errorf("searchTextbooks(%q) unexpected error: %v", role, err)
			}
			if items == nil || len(items) != 0 {
				t.Errorf("searchTextbooks(%q) expected non-nil empty slice, got %#v", role, items)
			}
		}
	})
}

func setupSearchPostgresTestPool(t *testing.T) (*pgxpool.Pool, string) {
	t.Helper()
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping real PostgreSQL 16 search repository integration tests")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_search_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   6,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema=%s) failed: %v", schemaName, err)
	}
	t.Cleanup(func() { pool.Close() })

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	return pool, schemaName
}

func TestSearchRepository_Postgres_RoleIsolationAndTargetedAssignments(t *testing.T) {
	pool, schemaName := setupSearchPostgresTestPool(t)
	ctx := context.Background()
	repo := NewSearchRepository(pool)

	// 1. 验证 pg_trgm 扩展与迁移 0038 创建的全部索引均已就绪
	var trgmExists bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_trgm')`).Scan(&trgmExists); err != nil || !trgmExists {
		t.Fatalf("expected pg_trgm extension to be installed (exists=%v, err=%v)", trgmExists, err)
	}

	expectedIndexes := []string{
		"idx_assignments_target_student_ids_jsonb_gin",
		"idx_assignments_class_all_students",
		"idx_grades_classes_search_trgm",
		"idx_assignments_search_trgm",
		"idx_announcements_search_trgm",
		"idx_users_search_trgm",
		"idx_textbooks_search_trgm",
		"idx_textbook_documents_search_trgm",
		"idx_lesson_plans_search_trgm",
		"idx_student_mistakes_search_trgm",
		"idx_subjects_courses_search_trgm",
	}
	for _, idxName := range expectedIndexes {
		var exists bool
		err := pool.QueryRow(ctx, `
			SELECT EXISTS (
				SELECT 1 FROM pg_indexes
				WHERE schemaname = $1 AND indexname = $2
			)
		`, schemaName, idxName).Scan(&exists)
		if err != nil || !exists {
			t.Fatalf("expected index %q in schema %s (exists=%v, err=%v)", idxName, schemaName, exists, err)
		}
	}

	// 2. 构造跨角色、定向作业与跨租户测试数据
	const keyword = "星辰测验"
	setupSQL := []string{
		// 第二个租户学校用于验证多租户隔离
		`INSERT INTO schools (id, name, name_en, code) VALUES ('sch_other_search', '隔离测试学校', 'Other School', 'SCH-OTHER-SEARCH')`,
		`INSERT INTO users (id, school_id, email, role, display_name, display_name_en) VALUES
		  ('usr_search_admin', 'sch_triedu_01', 'search_admin@triedu.cn', 'admin', '检索管理员', 'Search Admin'),
		  ('usr_search_stu2', 'sch_triedu_01', 'search_stu2@triedu.cn', 'student', '李星辰测验同学', 'Li Star'),
		  ('usr_search_parent1', 'sch_triedu_01', 'search_parent1@triedu.cn', 'parent', '张家长', 'Parent Zhang'),
		  ('usr_other_teacher', 'sch_other_search', 'other_t@other.cn', 'teacher', '外校教师', 'Other Teacher'),
		  ('usr_other_stu', 'sch_other_search', 'other_stu@other.cn', 'student', '外校星辰测验学生', 'Other Student')`,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES
		  ('enr_search_stu2', 'cls_mid_8a', 'usr_search_stu2')
		 ON CONFLICT DO NOTHING`,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary) VALUES
		  ('psl_search_p1_s1', 'usr_search_parent1', 'usr_student_01', 'father', 1)
		 ON CONFLICT DO NOTHING`,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id) VALUES
		  ('cls_search_local', 'sch_triedu_01', 'middle', 8, '星辰测验实验班', 'Star Lab Class', '数学', '2025-2026', 'usr_teacher_01'),
		  ('cls_search_other', 'sch_other_search', 'middle', 8, '外校星辰测验班', 'Other Star Class', '数学', '2025-2026', 'usr_other_teacher')`,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage) VALUES
		  ('crs_search_local', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'STAR-101', '星辰测验专题课', 'Star Seminar', 'middle'),
		  ('crs_search_other', 'sch_other_search', 'cls_search_other', 'usr_other_teacher', 'STAR-999', '外校星辰测验课', 'Other Star Course', 'middle')`,
		// 作业：全班、仅学生1定向、仅学生2定向、草稿、非法 JSON 边界回退、外校作业
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en, due_at, status, target_student_ids_json) VALUES
		  ('asg_trgm_all', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '星辰测验全班作业', 'Star All Homework', '全班统一完成', 'All class', NOW() + INTERVAL '2 days', 'published', '[]'),
		  ('asg_trgm_stu1', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '星辰测验定向学生1', 'Star Targeted Stu1', '仅发给学生1', 'Stu1 only', NOW() + INTERVAL '2 days', 'published', '["usr_student_01"]'),
		  ('asg_trgm_stu2', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '星辰测验定向学生2', 'Star Targeted Stu2', '仅发给学生2', 'Stu2 only', NOW() + INTERVAL '2 days', 'published', '["usr_search_stu2"]'),
		  ('asg_trgm_draft', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '星辰测验草稿作业', 'Star Draft Homework', '草稿不可见', 'Draft', NOW() + INTERVAL '2 days', 'draft', '[]'),
		  ('asg_trgm_malformed', 'crs_math_8a', 'cls_mid_8a', 'usr_teacher_01', '星辰测验异常JSON回退', 'Star Malformed Fallback', '兼容非法JSON', 'Malformed JSON', NOW() + INTERVAL '2 days', 'published', '{broken-json'),
		  ('asg_trgm_other', 'crs_search_other', 'cls_search_other', 'usr_other_teacher', '外校星辰测验作业', 'Other School Star', '跨校隔离', 'Other school', NOW() + INTERVAL '2 days', 'published', '[]')`,
		// 公告：全员、仅学生、仅家长、外校
		`INSERT INTO announcements (id, school_id, class_id, author_user_id, audience, title_zh, title_en, body_zh, body_en, priority) VALUES
		  ('ann_trgm_all', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'all', '星辰测验全员通知', 'Star Notice All', '全员可见', 'All', 'normal'),
		  ('ann_trgm_stu', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'students', '星辰测验学生通知', 'Star Notice Students', '学生可见', 'Students', 'normal'),
		  ('ann_trgm_par', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'parents', '星辰测验家长通知', 'Star Notice Parents', '家长可见', 'Parents', 'important'),
		  ('ann_trgm_other', 'sch_other_search', 'cls_search_other', 'usr_other_teacher', 'all', '外校星辰测验通知', 'Other Notice', '跨校隔离', 'Other', 'normal')`,
		// 教案、错题、上传讲义
		`INSERT INTO lesson_plans (id, school_id, class_id, teacher_user_id, stage, grade_level, subject, topic, notes) VALUES
		  ('lp_trgm_local', 'sch_triedu_01', 'cls_mid_8a', 'usr_teacher_01', 'middle', 8, '数学', '星辰测验复习教案', '重点巩固'),
		  ('lp_trgm_other', 'sch_other_search', 'cls_search_other', 'usr_other_teacher', 'middle', 8, '数学', '外校星辰测验教案', '隔离')`,
		`INSERT INTO student_mistakes (id, school_id, student_user_id, class_id, subject, knowledge_point, question_text, notes) VALUES
		  ('mst_trgm_stu1', 'sch_triedu_01', 'usr_student_01', 'cls_mid_8a', '数学', '星辰测验压轴题', '已知星辰测验条件求极值', '易错点'),
		  ('mst_trgm_stu2', 'sch_triedu_01', 'usr_search_stu2', 'cls_mid_8a', '数学', '星辰测验学生2错题', '不应被学生1看到', '隔离')`,
		`INSERT INTO textbook_documents (id, school_id, uploader_user_id, class_id, r2_key, filename, mime_type, source_type, summary_text) VALUES
		  ('td_trgm_local', 'sch_triedu_01', 'usr_teacher_01', 'cls_mid_8a', 'r2/star_local.pdf', '星辰测验讲义.pdf', 'application/pdf', 'courseware', '本校讲义摘要'),
		  ('td_trgm_builtin', 'sch_triedu_01', 'usr_teacher_01', NULL, 'builtin-textbooks/tb_star_builtin.pdf', '星辰测验内置教材.pdf', 'application/pdf', 'textbook', '内置教材自动建档记录'),
		  ('td_trgm_other', 'sch_other_search', 'usr_other_teacher', 'cls_search_other', 'r2/star_other.pdf', '外校星辰测验讲义.pdf', 'application/pdf', 'courseware', '外校讲义摘要')`,
	}
	for _, stmt := range setupSQL {
		if _, err := pool.Exec(ctx, stmt); err != nil {
			t.Fatalf("seed SQL failed (%s): %v", stmt[:min(len(stmt), 60)], err)
		}
	}

	// 验证非法 JSON 在生成列 target_student_ids_jsonb 中安全回退为 '[]'::jsonb
	var fallbackVal string
	if err := pool.QueryRow(ctx, `SELECT target_student_ids_jsonb::text FROM assignments WHERE id = 'asg_trgm_malformed'`).Scan(&fallbackVal); err != nil {
		t.Fatalf("query target_student_ids_jsonb fallback: %v", err)
	}
	if fallbackVal != "[]" {
		t.Fatalf("expected malformed target_student_ids_json to fall back to [], got %q", fallbackVal)
	}

	idsByType := func(resp *SearchResponse, et SearchEntityType) []string {
		var out []string
		for _, g := range resp.Groups {
			if g.EntityType == et {
				for _, item := range g.Items {
					out = append(out, item.ID)
				}
			}
		}
		return out
	}

	// 3. 学生1（usr_student_01）：可见全班+定向学生1+非法JSON回退作业，不可见定向学生2/草稿/外校；仅见自身错题与学生公告
	stu1Resp, err := repo.Search(ctx, &auth.AuthUser{
		ID:       "usr_student_01",
		Role:     "student",
		SchoolID: "sch_triedu_01",
	}, SearchParams{Query: keyword, Limit: 20})
	if err != nil {
		t.Fatalf("student1 search failed: %v", err)
	}
	stu1Asgs := idsByType(stu1Resp, SearchEntityAssignment)
	for _, want := range []string{"asg_trgm_all", "asg_trgm_stu1", "asg_trgm_malformed"} {
		if !slices.Contains(stu1Asgs, want) {
			t.Errorf("student1 expected assignment %q, got %v", want, stu1Asgs)
		}
	}
	for _, forbid := range []string{"asg_trgm_stu2", "asg_trgm_draft", "asg_trgm_other"} {
		if slices.Contains(stu1Asgs, forbid) {
			t.Errorf("student1 must NOT see assignment %q, got %v", forbid, stu1Asgs)
		}
	}
	stu1Mistakes := idsByType(stu1Resp, SearchEntityMistake)
	if !slices.Equal(stu1Mistakes, []string{"mst_trgm_stu1"}) {
		t.Errorf("student1 expected only [mst_trgm_stu1], got %v", stu1Mistakes)
	}
	stu1Anns := idsByType(stu1Resp, SearchEntityAnnouncement)
	if !slices.Contains(stu1Anns, "ann_trgm_all") || !slices.Contains(stu1Anns, "ann_trgm_stu") ||
		slices.Contains(stu1Anns, "ann_trgm_par") || slices.Contains(stu1Anns, "ann_trgm_other") {
		t.Errorf("student1 unexpected announcements: %v", stu1Anns)
	}
	stu1Courses := idsByType(stu1Resp, SearchEntityCourse)
	if !slices.Equal(stu1Courses, []string{"crs_search_local"}) {
		t.Errorf("student1 expected course [crs_search_local], got %v", stu1Courses)
	}
	stu1Docs := idsByType(stu1Resp, SearchEntityTextbook)
	if !slices.Contains(stu1Docs, "td_trgm_local") || slices.Contains(stu1Docs, "td_trgm_other") || slices.Contains(stu1Docs, "td_trgm_builtin") {
		t.Errorf("student1 unexpected textbooks/docs (builtin must be excluded): %v", stu1Docs)
	}

	// 4. 学生2（usr_search_stu2）：可见全班+定向学生2+回退作业，不可见定向学生1/草稿
	stu2Resp, err := repo.Search(ctx, &auth.AuthUser{
		ID:       "usr_search_stu2",
		Role:     "student",
		SchoolID: "sch_triedu_01",
	}, SearchParams{Query: keyword, Limit: 20, Types: []SearchEntityType{SearchEntityAssignment}})
	if err != nil {
		t.Fatalf("student2 search failed: %v", err)
	}
	stu2Asgs := idsByType(stu2Resp, SearchEntityAssignment)
	if !slices.Contains(stu2Asgs, "asg_trgm_all") || !slices.Contains(stu2Asgs, "asg_trgm_stu2") ||
		slices.Contains(stu2Asgs, "asg_trgm_stu1") || slices.Contains(stu2Asgs, "asg_trgm_draft") {
		t.Errorf("student2 unexpected assignments: %v", stu2Asgs)
	}

	// 5. 家长1（绑定学生1）：可见全班+定向学生1+回退作业（附带 childStudentId=usr_student_01），不可见定向学生2/草稿/外校
	parentResp, err := repo.Search(ctx, &auth.AuthUser{
		ID:       "usr_search_parent1",
		Role:     "parent",
		SchoolID: "sch_triedu_01",
	}, SearchParams{Query: keyword, Limit: 20})
	if err != nil {
		t.Fatalf("parent search failed: %v", err)
	}
	parentAsgs := idsByType(parentResp, SearchEntityAssignment)
	for _, want := range []string{"asg_trgm_all", "asg_trgm_stu1", "asg_trgm_malformed"} {
		if !slices.Contains(parentAsgs, want) {
			t.Errorf("parent expected assignment %q, got %v", want, parentAsgs)
		}
	}
	for _, forbid := range []string{"asg_trgm_stu2", "asg_trgm_draft", "asg_trgm_other"} {
		if slices.Contains(parentAsgs, forbid) {
			t.Errorf("parent must NOT see assignment %q, got %v", forbid, parentAsgs)
		}
	}
	for _, item := range parentResp.Items {
		if item.EntityType == SearchEntityAssignment && item.ChildStudentID != "usr_student_01" {
			t.Errorf("parent assignment %s ChildStudentID = %q, want usr_student_01", item.ID, item.ChildStudentID)
		}
	}
	parentAnns := idsByType(parentResp, SearchEntityAnnouncement)
	if !slices.Contains(parentAnns, "ann_trgm_all") || !slices.Contains(parentAnns, "ann_trgm_par") ||
		slices.Contains(parentAnns, "ann_trgm_stu") || slices.Contains(parentAnns, "ann_trgm_other") {
		t.Errorf("parent unexpected announcements: %v", parentAnns)
	}

	// 6. 教师（usr_teacher_01）与管理员（usr_search_admin）：可见本校全量（含草稿与定向作业），严格隔离外校
	for _, tc := range []struct {
		name string
		user *auth.AuthUser
	}{
		{"teacher", &auth.AuthUser{ID: "usr_teacher_01", Role: "teacher", SchoolID: "sch_triedu_01"}},
		{"admin", &auth.AuthUser{ID: "usr_search_admin", Role: "admin", SchoolID: "sch_triedu_01"}},
	} {
		resp, err := repo.Search(ctx, tc.user, SearchParams{Query: keyword, Limit: 20})
		if err != nil {
			t.Fatalf("%s search failed: %v", tc.name, err)
		}
		asgs := idsByType(resp, SearchEntityAssignment)
		for _, want := range []string{"asg_trgm_all", "asg_trgm_stu1", "asg_trgm_stu2", "asg_trgm_draft", "asg_trgm_malformed"} {
			if !slices.Contains(asgs, want) {
				t.Errorf("%s expected assignment %q, got %v", tc.name, want, asgs)
			}
		}
		if slices.Contains(asgs, "asg_trgm_other") {
			t.Errorf("%s leaked cross-tenant assignment asg_trgm_other", tc.name)
		}
		classes := idsByType(resp, SearchEntityClass)
		if !slices.Contains(classes, "cls_search_local") || slices.Contains(classes, "cls_search_other") {
			t.Errorf("%s unexpected classes: %v", tc.name, classes)
		}
		students := idsByType(resp, SearchEntityStudent)
		if !slices.Contains(students, "usr_search_stu2") || slices.Contains(students, "usr_other_stu") {
			t.Errorf("%s unexpected students: %v", tc.name, students)
		}
		lessonPlans := idsByType(resp, SearchEntityLessonPlan)
		if !slices.Contains(lessonPlans, "lp_trgm_local") || slices.Contains(lessonPlans, "lp_trgm_other") {
			t.Errorf("%s unexpected lesson_plans: %v", tc.name, lessonPlans)
		}
	}
}

func TestSearchRepository_Postgres_ExplainUsesTrgmAndJsonbIndexes(t *testing.T) {
	pool, _ := setupSearchPostgresTestPool(t)
	ctx := context.Background()

	// 在独立事务中关闭顺序扫描以确定性验证 PostgreSQL 查询优化器可精准命中新建的 pg_trgm 与 JSONB GIN 索引
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatalf("begin tx: %v", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if _, err := tx.Exec(ctx, `SET LOCAL enable_seqscan = off`); err != nil {
		t.Fatalf("SET LOCAL enable_seqscan = off: %v", err)
	}

	planCases := []struct {
		name          string
		query         string
		args          []any
		expectedIndex string
	}{
		{
			name:          "grades_classes pg_trgm GIN",
			query:         `EXPLAIN SELECT id FROM grades_classes WHERE class_name ILIKE $1 ESCAPE '\' OR class_name_en ILIKE $1 ESCAPE '\' OR subject ILIKE $1 ESCAPE '\'`,
			args:          []any{"%一次函数%"},
			expectedIndex: "idx_grades_classes_search_trgm",
		},
		{
			name:          "assignments pg_trgm GIN",
			query:         `EXPLAIN SELECT id FROM assignments WHERE title_zh ILIKE $1 ESCAPE '\' OR title_en ILIKE $1 ESCAPE '\' OR description_zh ILIKE $1 ESCAPE '\' OR description_en ILIKE $1 ESCAPE '\'`,
			args:          []any{"%一次函数%"},
			expectedIndex: "idx_assignments_search_trgm",
		},
		{
			name:          "assignments target_student_ids_jsonb GIN",
			query:         `EXPLAIN SELECT id FROM assignments WHERE target_student_ids_jsonb ? $1`,
			args:          []any{"usr_student_01"},
			expectedIndex: "idx_assignments_target_student_ids_jsonb_gin",
		},
		{
			name:          "announcements pg_trgm GIN",
			query:         `EXPLAIN SELECT id FROM announcements WHERE title_zh ILIKE $1 ESCAPE '\' OR title_en ILIKE $1 ESCAPE '\' OR body_zh ILIKE $1 ESCAPE '\' OR body_en ILIKE $1 ESCAPE '\'`,
			args:          []any{"%一次函数%"},
			expectedIndex: "idx_announcements_search_trgm",
		},
		{
			name:          "users pg_trgm GIN",
			query:         `EXPLAIN SELECT id FROM users WHERE display_name ILIKE $1 ESCAPE '\' OR display_name_en ILIKE $1 ESCAPE '\' OR email ILIKE $1 ESCAPE '\'`,
			args:          []any{"%student%"},
			expectedIndex: "idx_users_search_trgm",
		},
		{
			name:          "textbooks pg_trgm GIN",
			query:         `EXPLAIN SELECT id FROM textbooks WHERE title_zh ILIKE $1 ESCAPE '\' OR title_en ILIKE $1 ESCAPE '\' OR subject_zh ILIKE $1 ESCAPE '\' OR subject_en ILIKE $1 ESCAPE '\' OR edition_name ILIKE $1 ESCAPE '\' OR curriculum_standard_zh ILIKE $1 ESCAPE '\'`,
			args:          []any{"%北京版数学%"},
			expectedIndex: "idx_textbooks_search_trgm",
		},
		{
			name:          "textbook_documents pg_trgm GIN",
			query:         `EXPLAIN SELECT id FROM textbook_documents WHERE filename ILIKE $1 ESCAPE '\' OR summary_text ILIKE $1 ESCAPE '\'`,
			args:          []any{"%教学讲义%"},
			expectedIndex: "idx_textbook_documents_search_trgm",
		},
		{
			name:          "lesson_plans pg_trgm GIN",
			query:         `EXPLAIN SELECT id FROM lesson_plans WHERE topic ILIKE $1 ESCAPE '\' OR subject ILIKE $1 ESCAPE '\' OR notes ILIKE $1 ESCAPE '\'`,
			args:          []any{"%一次函数%"},
			expectedIndex: "idx_lesson_plans_search_trgm",
		},
		{
			name:          "student_mistakes pg_trgm GIN",
			query:         `EXPLAIN SELECT id FROM student_mistakes WHERE knowledge_point ILIKE $1 ESCAPE '\' OR subject ILIKE $1 ESCAPE '\' OR question_text ILIKE $1 ESCAPE '\' OR notes ILIKE $1 ESCAPE '\'`,
			args:          []any{"%一次函数%"},
			expectedIndex: "idx_student_mistakes_search_trgm",
		},
		{
			name:          "subjects_courses pg_trgm GIN",
			query:         `EXPLAIN SELECT id FROM subjects_courses WHERE name_zh ILIKE $1 ESCAPE '\' OR name_en ILIKE $1 ESCAPE '\' OR code ILIKE $1 ESCAPE '\'`,
			args:          []any{"%MATH%"},
			expectedIndex: "idx_subjects_courses_search_trgm",
		},
	}

	for _, tc := range planCases {
		t.Run(tc.name, func(t *testing.T) {
			rows, err := tx.Query(ctx, tc.query, tc.args...)
			if err != nil {
				t.Fatalf("EXPLAIN failed: %v", err)
			}
			var lines []string
			for rows.Next() {
				var line string
				if err := rows.Scan(&line); err != nil {
					rows.Close()
					t.Fatalf("scan EXPLAIN row: %v", err)
				}
				lines = append(lines, line)
			}
			rows.Close()
			if err := rows.Err(); err != nil {
				t.Fatalf("iterate EXPLAIN rows: %v", err)
			}
			plan := strings.Join(lines, "\n")
			if !strings.Contains(plan, tc.expectedIndex) {
				t.Errorf("expected query plan to use index %q, got:\n%s", tc.expectedIndex, plan)
			}
		})
	}
}

func TestSearchRepository_Postgres_TextbookAccessMatrix(t *testing.T) {
	pool, _ := setupSearchPostgresTestPool(t)
	ctx := context.Background()
	repo := NewSearchRepository(pool)

	const keyword = "量子矩阵"
	setupSQL := []string{
		`INSERT INTO schools (id, name, name_en, code) VALUES
		  ('sch_tb_other', '外校矩阵学校', 'Other Matrix School', 'SCH-TB-OTHER')`,
		`INSERT INTO users (id, school_id, email, role, display_name, display_name_en) VALUES
		  ('usr_tb_admin', 'sch_triedu_01', 'tb_admin@triedu.cn', 'admin', '教材管理员', 'TB Admin'),
		  ('usr_tb_teacher_assigned', 'sch_triedu_01', 'tb_ta@triedu.cn', 'teacher', '任课教师', 'Assigned Teacher'),
		  ('usr_tb_teacher_unassigned', 'sch_triedu_01', 'tb_tu@triedu.cn', 'teacher', '非任课教师', 'Unassigned Teacher'),
		  ('usr_tb_student', 'sch_triedu_01', 'tb_stu@triedu.cn', 'student', '矩阵学生', 'Matrix Student'),
		  ('usr_tb_parent', 'sch_triedu_01', 'tb_par@triedu.cn', 'parent', '矩阵家长', 'Matrix Parent'),
		  ('usr_tb_other_teacher', 'sch_tb_other', 'tb_other@other.cn', 'teacher', '外校教师', 'Other Teacher')`,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id) VALUES
		  ('cls_tb_a', 'sch_triedu_01', 'middle', 8, '矩阵A班', 'Matrix Class A', '数学', '2025-2026', 'usr_tb_teacher_assigned'),
		  ('cls_tb_b', 'sch_triedu_01', 'middle', 8, '矩阵B班', 'Matrix Class B', '数学', '2025-2026', 'usr_tb_admin'),
		  ('cls_tb_other', 'sch_tb_other', 'middle', 8, '外校矩阵班', 'Other Matrix Class', '数学', '2025-2026', 'usr_tb_other_teacher')`,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES
		  ('enr_tb_stu_a', 'cls_tb_a', 'usr_tb_student')`,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary) VALUES
		  ('psl_tb_par_stu', 'usr_tb_parent', 'usr_tb_student', 'mother', 1)`,
		`INSERT INTO textbook_documents (id, school_id, uploader_user_id, class_id, r2_key, filename, mime_type, source_type, summary_text) VALUES
		  ('td_mtx_school_cw', 'sch_triedu_01', 'usr_tb_teacher_assigned', NULL, 'r2/mtx_school_cw.pdf', '量子矩阵校级课件.pdf', 'application/pdf', 'courseware', '校级教师课件'),
		  ('td_mtx_blank_cw', 'sch_triedu_01', 'usr_tb_teacher_assigned', '   ', 'r2/mtx_blank_cw.pdf', '量子矩阵空白班课件.pdf', 'application/pdf', 'courseware', '空白class_id校级课件'),
		  ('td_mtx_school_tb', 'sch_triedu_01', 'usr_tb_teacher_assigned', NULL, 'r2/mtx_school_tb.pdf', '量子矩阵校级教材.pdf', 'application/pdf', 'textbook', '校级公共教材'),
		  ('td_mtx_blank_tb', 'sch_triedu_01', 'usr_tb_teacher_assigned', '  ', 'r2/mtx_blank_tb.pdf', '量子矩阵空白班教材.pdf', 'application/pdf', 'textbook', '空白class_id校级教材'),
		  ('td_mtx_class_a', 'sch_triedu_01', 'usr_tb_teacher_assigned', 'cls_tb_a', 'r2/mtx_class_a.pdf', '量子矩阵A班讲义.pdf', 'application/pdf', 'courseware', 'A班专属讲义'),
		  ('td_mtx_class_b', 'sch_triedu_01', 'usr_tb_admin', 'cls_tb_b', 'r2/mtx_class_b.pdf', '量子矩阵B班讲义.pdf', 'application/pdf', 'courseware', 'B班专属讲义'),
		  ('td_mtx_unassigned_own', 'sch_triedu_01', 'usr_tb_teacher_unassigned', 'cls_tb_b', 'r2/mtx_unassigned_own.pdf', '量子矩阵自传讲义.pdf', 'application/pdf', 'courseware', '非任课教师本人上传'),
		  ('td_mtx_builtin', 'sch_triedu_01', 'usr_tb_admin', NULL, 'builtin-textbooks/mtx_builtin.pdf', '量子矩阵内置教材.pdf', 'application/pdf', 'textbook', '内置教材排除'),
		  ('td_mtx_other_school', 'sch_tb_other', 'usr_tb_other_teacher', 'cls_tb_other', 'r2/mtx_other.pdf', '量子矩阵外校讲义.pdf', 'application/pdf', 'courseware', '外校讲义')`,
	}
	for _, stmt := range setupSQL {
		if _, err := pool.Exec(ctx, stmt); err != nil {
			t.Fatalf("seed SQL failed: %v\nSQL: %s", err, stmt)
		}
	}

	cases := []struct {
		name   string
		user   *auth.AuthUser
		want   []string
		forbid []string
	}{
		{
			name: "admin_sees_all_non_builtin_school_docs",
			user: &auth.AuthUser{ID: "usr_tb_admin", Role: "admin", SchoolID: "sch_triedu_01"},
			want: []string{
				"td_mtx_school_cw", "td_mtx_blank_cw",
				"td_mtx_school_tb", "td_mtx_blank_tb",
				"td_mtx_class_a", "td_mtx_class_b", "td_mtx_unassigned_own",
			},
			forbid: []string{"td_mtx_builtin", "td_mtx_other_school"},
		},
		{
			name: "assigned_teacher_sees_school_docs_and_own_class",
			user: &auth.AuthUser{ID: "usr_tb_teacher_assigned", Role: "teacher", SchoolID: "sch_triedu_01"},
			want: []string{
				"td_mtx_school_cw", "td_mtx_blank_cw",
				"td_mtx_school_tb", "td_mtx_blank_tb",
				"td_mtx_class_a",
			},
			forbid: []string{"td_mtx_class_b", "td_mtx_unassigned_own", "td_mtx_builtin", "td_mtx_other_school"},
		},
		{
			name: "unassigned_teacher_sees_school_docs_and_own_uploads_only",
			user: &auth.AuthUser{ID: "usr_tb_teacher_unassigned", Role: "teacher", SchoolID: "sch_triedu_01"},
			want: []string{
				"td_mtx_school_cw", "td_mtx_blank_cw",
				"td_mtx_school_tb", "td_mtx_blank_tb",
				"td_mtx_unassigned_own",
			},
			forbid: []string{"td_mtx_class_a", "td_mtx_class_b", "td_mtx_builtin", "td_mtx_other_school"},
		},
		{
			name: "student_sees_school_textbook_and_enrolled_class_only",
			user: &auth.AuthUser{ID: "usr_tb_student", Role: "student", SchoolID: "sch_triedu_01"},
			want: []string{
				"td_mtx_school_tb", "td_mtx_blank_tb",
				"td_mtx_class_a",
			},
			forbid: []string{
				"td_mtx_school_cw", "td_mtx_blank_cw",
				"td_mtx_class_b", "td_mtx_unassigned_own",
				"td_mtx_builtin", "td_mtx_other_school",
			},
		},
		{
			name: "parent_sees_school_textbook_and_child_class_only",
			user: &auth.AuthUser{ID: "usr_tb_parent", Role: "parent", SchoolID: "sch_triedu_01"},
			want: []string{
				"td_mtx_school_tb", "td_mtx_blank_tb",
				"td_mtx_class_a",
			},
			forbid: []string{
				"td_mtx_school_cw", "td_mtx_blank_cw",
				"td_mtx_class_b", "td_mtx_unassigned_own",
				"td_mtx_builtin", "td_mtx_other_school",
			},
		},
		{
			name: "cross_school_teacher_isolated_to_other_school",
			user: &auth.AuthUser{ID: "usr_tb_other_teacher", Role: "teacher", SchoolID: "sch_tb_other"},
			want: []string{"td_mtx_other_school"},
			forbid: []string{
				"td_mtx_school_cw", "td_mtx_blank_cw",
				"td_mtx_school_tb", "td_mtx_blank_tb",
				"td_mtx_class_a", "td_mtx_class_b", "td_mtx_unassigned_own",
				"td_mtx_builtin",
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp, err := repo.Search(ctx, tc.user, SearchParams{
				Query: keyword,
				Limit: 20,
				Types: []SearchEntityType{SearchEntityTextbook},
			})
			if err != nil {
				t.Fatalf("Search failed: %v", err)
			}
			gotIDs := make([]string, 0, len(resp.Items))
			for _, item := range resp.Items {
				if item.EntityType == SearchEntityTextbook {
					gotIDs = append(gotIDs, item.ID)
				}
			}
			for _, wantID := range tc.want {
				if !slices.Contains(gotIDs, wantID) {
					t.Errorf("expected textbook doc %q, got %v", wantID, gotIDs)
				}
			}
			for _, forbidID := range tc.forbid {
				if slices.Contains(gotIDs, forbidID) {
					t.Errorf("must NOT return textbook doc %q, got %v", forbidID, gotIDs)
				}
			}
		})
	}
}

func TestBuildSearchTextbooksSQL_ParentChildScope(t *testing.T) {
	unscoped := buildSearchTextbooksSQL("parent")
	if strings.Contains(unscoped, "psl.student_user_id = $5") {
		t.Fatalf("expected unscoped parent textbooks SQL not to filter by $5, got:\n%s", unscoped)
	}
	scoped := buildSearchTextbooksSQL("parent", "stu_child_a")
	if !strings.Contains(scoped, "psl.student_user_id = $5") {
		t.Fatalf("expected scoped parent textbooks SQL to filter by psl.student_user_id = $5, got:\n%s", scoped)
	}
	if !strings.Contains(scoped, "NULLIF(BTRIM(td.class_id), '') IS NULL AND td.source_type <> 'courseware'") {
		t.Fatalf("expected scoped parent textbooks SQL to retain public school textbooks, got:\n%s", scoped)
	}
}

func TestSearchRepository_Postgres_ParentMultiChildScoping(t *testing.T) {
	pool, _ := setupSearchPostgresTestPool(t)
	ctx := context.Background()
	repo := NewSearchRepository(pool)

	const kw = "双子女作用域"
	setupSQL := []string{
		`INSERT INTO schools (id, name, name_en, code) VALUES
		  ('sch_mc_other', '外校双子女测试学校', 'Other MC School', 'SCH-MC-OTHER')`,
		`INSERT INTO users (id, school_id, email, role, display_name, display_name_en) VALUES
		  ('usr_mc_teacher', 'sch_triedu_01', 'mc_t@triedu.cn', 'teacher', '作用域教师', 'MC Teacher'),
		  ('usr_mc_parent', 'sch_triedu_01', 'mc_p@triedu.cn', 'parent', '多子女家长', 'MC Parent'),
		  ('usr_mc_child_a', 'sch_triedu_01', 'mc_ca@triedu.cn', 'student', '双子女作用域甲同学', 'Child A'),
		  ('usr_mc_child_b', 'sch_triedu_01', 'mc_cb@triedu.cn', 'student', '双子女作用域乙同学', 'Child B'),
		  ('usr_mc_unlinked', 'sch_triedu_01', 'mc_u@triedu.cn', 'student', '双子女作用域未绑定同学', 'Unlinked Child'),
		  ('usr_mc_other_stu', 'sch_mc_other', 'mc_os@other.cn', 'student', '双子女作用域外校同学', 'Other School Child')`,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id) VALUES
		  ('cls_mc_a', 'sch_triedu_01', 'middle', 8, '甲班', 'Class A', '数学', '2025-2026', 'usr_mc_teacher'),
		  ('cls_mc_b', 'sch_triedu_01', 'middle', 7, '乙班', 'Class B', '数学', '2025-2026', 'usr_mc_teacher'),
		  ('cls_mc_u', 'sch_triedu_01', 'middle', 9, '未绑定班', 'Class U', '数学', '2025-2026', 'usr_mc_teacher')`,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES
		  ('enr_mc_a', 'cls_mc_a', 'usr_mc_child_a'),
		  ('enr_mc_b', 'cls_mc_b', 'usr_mc_child_b'),
		  ('enr_mc_u', 'cls_mc_u', 'usr_mc_unlinked')`,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary) VALUES
		  ('psl_mc_a', 'usr_mc_parent', 'usr_mc_child_a', 'mother', 1),
		  ('psl_mc_b', 'usr_mc_parent', 'usr_mc_child_b', 'mother', 0),
		  ('psl_mc_cross', 'usr_mc_parent', 'usr_mc_other_stu', 'mother', 0)`,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage) VALUES
		  ('crs_mc_a', 'sch_triedu_01', 'cls_mc_a', 'usr_mc_teacher', 'MATH-MCA', '甲班数学', 'Class A Math', 'middle'),
		  ('crs_mc_b', 'sch_triedu_01', 'cls_mc_b', 'usr_mc_teacher', 'MATH-MCB', '乙班数学', 'Class B Math', 'middle'),
		  ('crs_mc_u', 'sch_triedu_01', 'cls_mc_u', 'usr_mc_teacher', 'MATH-MCU', '未绑定班数学', 'Class U Math', 'middle')`,
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en, status, due_at) VALUES
		  ('asg_mc_a', 'crs_mc_a', 'cls_mc_a', 'usr_mc_teacher', '双子女作用域甲班作业', 'Child A HW', '甲班作业内容', 'Child A HW desc', 'published', NOW() + INTERVAL '2 days'),
		  ('asg_mc_b', 'crs_mc_b', 'cls_mc_b', 'usr_mc_teacher', '双子女作用域乙班作业', 'Child B HW', '乙班作业内容', 'Child B HW desc', 'published', NOW() + INTERVAL '2 days'),
		  ('asg_mc_u', 'crs_mc_u', 'cls_mc_u', 'usr_mc_teacher', '双子女作用域未绑定作业', 'Unlinked HW', '未绑定内容', 'Unlinked desc', 'published', NOW() + INTERVAL '2 days')`,
		`INSERT INTO announcements (id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en, audience, priority) VALUES
		  ('ann_mc_public', 'sch_triedu_01', NULL, 'usr_mc_teacher', '双子女作用域全校公告', 'School Ann', '全校公告内容', 'School body', 'all', 'normal'),
		  ('ann_mc_a', 'sch_triedu_01', 'cls_mc_a', 'usr_mc_teacher', '双子女作用域甲班公告', 'Class A Ann', '甲班公告内容', 'Class A body', 'parents', 'normal'),
		  ('ann_mc_b', 'sch_triedu_01', 'cls_mc_b', 'usr_mc_teacher', '双子女作用域乙班公告', 'Class B Ann', '乙班公告内容', 'Class B body', 'parents', 'normal')`,
		`INSERT INTO textbook_documents (id, school_id, uploader_user_id, class_id, r2_key, filename, mime_type, source_type, summary_text) VALUES
		  ('td_mc_public', 'sch_triedu_01', 'usr_mc_teacher', NULL, 'r2/mc_pub.pdf', '双子女作用域公共教材.pdf', 'application/pdf', 'textbook', '公共教材'),
		  ('td_mc_a', 'sch_triedu_01', 'usr_mc_teacher', 'cls_mc_a', 'r2/mc_a.pdf', '双子女作用域甲班讲义.pdf', 'application/pdf', 'courseware', '甲班讲义'),
		  ('td_mc_b', 'sch_triedu_01', 'usr_mc_teacher', 'cls_mc_b', 'r2/mc_b.pdf', '双子女作用域乙班讲义.pdf', 'application/pdf', 'courseware', '乙班讲义')`,
	}
	for _, stmt := range setupSQL {
		if _, err := pool.Exec(ctx, stmt); err != nil {
			t.Fatalf("seed multi-child SQL failed: %v\nSQL: %s", err, stmt)
		}
	}

	parent := &auth.AuthUser{ID: "usr_mc_parent", Role: "parent", SchoolID: "sch_triedu_01"}

	collectIDs := func(resp *SearchResponse) []string {
		ids := make([]string, 0, len(resp.Items))
		for _, it := range resp.Items {
			ids = append(ids, it.ID)
		}
		return ids
	}

	t.Run("scoped to childA returns only childA entities plus school-wide public announcements and textbooks", func(t *testing.T) {
		resp, err := repo.Search(ctx, parent, SearchParams{
			Query:     kw,
			Limit:     20,
			StudentID: "usr_mc_child_a",
		})
		if err != nil {
			t.Fatalf("scoped Search failed: %v", err)
		}
		ids := collectIDs(resp)
		for _, want := range []string{"usr_mc_child_a", "asg_mc_a", "ann_mc_a", "ann_mc_public", "td_mc_a", "td_mc_public"} {
			if !slices.Contains(ids, want) {
				t.Errorf("expected %q in childA scoped search results, got %v", want, ids)
			}
		}
		for _, forbid := range []string{"usr_mc_child_b", "usr_mc_unlinked", "asg_mc_b", "asg_mc_u", "ann_mc_b", "td_mc_b"} {
			if slices.Contains(ids, forbid) {
				t.Errorf("must NOT return %q when scoped to childA, got %v", forbid, ids)
			}
		}
	})

	t.Run("unlinked or cross-school studentId silently returns empty results", func(t *testing.T) {
		for _, badChildID := range []string{"usr_mc_unlinked", "usr_mc_other_stu", "usr_nonexistent"} {
			resp, err := repo.Search(ctx, parent, SearchParams{
				Query:     kw,
				Limit:     20,
				StudentID: badChildID,
			})
			if err != nil {
				t.Fatalf("expected silent empty result without error for %q, got %v", badChildID, err)
			}
			if resp.Total != 0 || len(resp.Items) != 0 || len(resp.Groups) != 0 {
				t.Fatalf("expected empty response for unauthorized studentId %q, got %+v", badChildID, resp)
			}
		}
	})

	t.Run("omitting studentId preserves cross-child global search for CommandCenterDialog", func(t *testing.T) {
		resp, err := repo.Search(ctx, parent, SearchParams{
			Query: kw,
			Limit: 20,
		})
		if err != nil {
			t.Fatalf("unscoped Search failed: %v", err)
		}
		ids := collectIDs(resp)
		for _, want := range []string{"usr_mc_child_a", "usr_mc_child_b", "asg_mc_a", "asg_mc_b", "ann_mc_a", "ann_mc_b", "ann_mc_public", "td_mc_a", "td_mc_b", "td_mc_public"} {
			if !slices.Contains(ids, want) {
				t.Errorf("expected %q in unscoped parent global search, got %v", want, ids)
			}
		}
		for _, forbid := range []string{"usr_mc_unlinked", "asg_mc_u"} {
			if slices.Contains(ids, forbid) {
				t.Errorf("must NOT return unlinked entity %q, got %v", forbid, ids)
			}
		}
	})
}

func TestSearchAssignmentsSQL_FiltersFutureScheduledForStudentAndParentOnly(t *testing.T) {
	studentSQL := buildSearchAssignmentsSQL("student", "")
	for _, must := range []string{
		"a.deleted_at IS NULL",
		"a.status != 'draft'",
		"a.publish_at IS NULL OR a.publish_at <= NOW()",
	} {
		if !strings.Contains(studentSQL, must) {
			t.Errorf("student assignment search SQL missing %q:\n%s", must, studentSQL)
		}
	}

	parentSQL := buildSearchAssignmentsSQL("parent", "")
	for _, must := range []string{
		"a.deleted_at IS NULL",
		"a.status != 'draft'",
		"a.publish_at IS NULL OR a.publish_at <= NOW()",
	} {
		if !strings.Contains(parentSQL, must) {
			t.Errorf("parent assignment search SQL missing %q:\n%s", must, parentSQL)
		}
	}

	parentScopedSQL := buildSearchAssignmentsSQL("parent", "usr_stu_1")
	if !strings.Contains(parentScopedSQL, "AND psl.student_user_id = $5") {
		t.Errorf("scoped parent assignment search SQL missing child filter:\n%s", parentScopedSQL)
	}
	if !strings.Contains(parentScopedSQL, "a.publish_at IS NULL OR a.publish_at <= NOW()") {
		t.Errorf("scoped parent assignment search SQL missing publish_at guard:\n%s", parentScopedSQL)
	}

	// 教师与管理员仍可搜索自己管理的定时/草稿作业，不受发布时间过滤限制
	for _, staffRole := range []string{"teacher", "admin"} {
		staffSQL := buildSearchAssignmentsSQL(staffRole, "")
		if strings.Contains(staffSQL, "publish_at <= NOW()") {
			t.Errorf("%s assignment search SQL should NOT filter out scheduled assignments:\n%s", staffRole, staffSQL)
		}
		if strings.Contains(staffSQL, "a.status != 'draft'") {
			t.Errorf("%s assignment search SQL should NOT filter out draft assignments:\n%s", staffRole, staffSQL)
		}
	}
}

func TestResolveAnnouncementSearchTargetTab(t *testing.T) {
	if got := resolveAnnouncementSearchTargetTab("parent"); got != "timetable" {
		t.Fatalf("resolveAnnouncementSearchTargetTab(parent) = %q, want %q", got, "timetable")
	}
	if got := resolveAnnouncementSearchTargetTab("student"); got != "overview" {
		t.Fatalf("resolveAnnouncementSearchTargetTab(student) = %q, want %q", got, "overview")
	}
	if got := resolveAnnouncementSearchTargetTab("teacher"); got != "admin" {
		t.Fatalf("resolveAnnouncementSearchTargetTab(teacher) = %q, want %q", got, "admin")
	}
}

func TestBuildSearchClassQASQL_AssignmentVisibilityAndTargeting(t *testing.T) {
	studentSQL := buildSearchClassQASQL("student", "")
	for _, must := range []string{
		"LEFT JOIN assignments a ON c.target_type = 'assignment' AND a.id = c.target_id",
		"c.target_type = 'class_qa'",
		"a.id IS NOT NULL",
		"a.deleted_at IS NULL",
		"a.status != 'draft'",
		"a.publish_at IS NULL OR a.publish_at <= NOW()",
		"a.target_student_ids_jsonb = '[]'::jsonb OR a.target_student_ids_jsonb ? $2",
	} {
		if !strings.Contains(studentSQL, must) {
			t.Errorf("student class_qa search SQL missing %q:\n%s", must, studentSQL)
		}
	}

	for _, tc := range []struct {
		name            string
		scopedStudentID string
		extraMust       string
	}{
		{name: "unscoped_parent", scopedStudentID: "", extraMust: "LIMIT $4"},
		{name: "scoped_parent", scopedStudentID: "usr_stu_1", extraMust: "ce.student_user_id = $3"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			parentSQL := buildSearchClassQASQL("parent", tc.scopedStudentID)
			for _, must := range []string{
				"LEFT JOIN assignments a ON c.target_type = 'assignment' AND a.id = c.target_id",
				"c.target_type = 'class_qa'",
				"a.id IS NOT NULL",
				"a.deleted_at IS NULL",
				"a.status != 'draft'",
				"a.publish_at IS NULL OR a.publish_at <= NOW()",
				"a.target_student_ids_jsonb = '[]'::jsonb OR a.target_student_ids_jsonb ? psl.student_user_id",
				tc.extraMust,
			} {
				if !strings.Contains(parentSQL, must) {
					t.Errorf("%s class_qa search SQL missing %q:\n%s", tc.name, must, parentSQL)
				}
			}
		})
	}

	// 教师与管理员视角仍可检索草稿与未发布作业讨论，不受学生/家长发布时间过滤限制
	for _, staffRole := range []string{"teacher", "admin"} {
		staffSQL := buildSearchClassQASQL(staffRole, "")
		if strings.Contains(staffSQL, "publish_at <= NOW()") {
			t.Errorf("%s class_qa search SQL should NOT filter out scheduled assignments:\n%s", staffRole, staffSQL)
		}
		if strings.Contains(staffSQL, "a.status != 'draft'") {
			t.Errorf("%s class_qa search SQL should NOT filter out draft assignments:\n%s", staffRole, staffSQL)
		}
	}
}

func TestSearchRepository_Postgres_ClassQA_AssignmentVisibilityAndTargeting(t *testing.T) {
	pool, _ := setupSearchPostgresTestPool(t)
	ctx := context.Background()
	repo := NewSearchRepository(pool)

	const kw = "作业讨论隔离校验"
	setupSQL := []string{
		`INSERT INTO users (id, school_id, email, role, display_name, display_name_en) VALUES
		  ('usr_cqa_admin', 'sch_triedu_01', 'cqa_adm@triedu.cn', 'admin', '答疑校管', 'CQA Admin'),
		  ('usr_cqa_teacher', 'sch_triedu_01', 'cqa_tea@triedu.cn', 'teacher', '答疑教师', 'CQA Teacher'),
		  ('usr_cqa_stu_a', 'sch_triedu_01', 'cqa_sa@triedu.cn', 'student', '定向甲同学', 'Student A'),
		  ('usr_cqa_stu_b', 'sch_triedu_01', 'cqa_sb@triedu.cn', 'student', '定向乙同学', 'Student B'),
		  ('usr_cqa_par_b', 'sch_triedu_01', 'cqa_pb@triedu.cn', 'parent', '乙同学家长', 'Parent B'),
		  ('usr_cqa_par_ab', 'sch_triedu_01', 'cqa_pab@triedu.cn', 'parent', '双子女家长', 'Parent AB')`,
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id) VALUES
		  ('cls_cqa_1', 'sch_triedu_01', 'middle', 8, '答疑隔离1班', 'CQA Class 1', '数学', '2025-2026', 'usr_cqa_teacher')`,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES
		  ('enr_cqa_a', 'cls_cqa_1', 'usr_cqa_stu_a'),
		  ('enr_cqa_b', 'cls_cqa_1', 'usr_cqa_stu_b')`,
		`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary) VALUES
		  ('psl_cqa_b', 'usr_cqa_par_b', 'usr_cqa_stu_b', 'mother', 1),
		  ('psl_cqa_ab_a', 'usr_cqa_par_ab', 'usr_cqa_stu_a', 'father', 1),
		  ('psl_cqa_ab_b', 'usr_cqa_par_ab', 'usr_cqa_stu_b', 'father', 0)`,
		`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage) VALUES
		  ('crs_cqa_1', 'sch_triedu_01', 'cls_cqa_1', 'usr_cqa_teacher', 'MATH-CQA1', '答疑数学', 'CQA Math', 'middle')`,
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en, status, publish_at, deleted_at, due_at, target_student_ids_json) VALUES
		  ('asg_cqa_pub_all', 'crs_cqa_1', 'cls_cqa_1', 'usr_cqa_teacher', '全班已发布作业', 'All Published', 'd', 'd', 'published', NOW() - INTERVAL '1 hour', NULL, NOW() + INTERVAL '2 days', '[]'),
		  ('asg_cqa_draft', 'crs_cqa_1', 'cls_cqa_1', 'usr_cqa_teacher', '草稿作业', 'Draft HW', 'd', 'd', 'draft', NULL, NULL, NOW() + INTERVAL '2 days', '[]'),
		  ('asg_cqa_future', 'crs_cqa_1', 'cls_cqa_1', 'usr_cqa_teacher', '定时未发布作业', 'Future HW', 'd', 'd', 'published', NOW() + INTERVAL '3 hours', NULL, NOW() + INTERVAL '2 days', '[]'),
		  ('asg_cqa_deleted', 'crs_cqa_1', 'cls_cqa_1', 'usr_cqa_teacher', '已软删作业', 'Deleted HW', 'd', 'd', 'published', NULL, NOW() - INTERVAL '5 minutes', NOW() + INTERVAL '2 days', '[]'),
		  ('asg_cqa_target_a', 'crs_cqa_1', 'cls_cqa_1', 'usr_cqa_teacher', '仅甲同学定向作业', 'Target A HW', 'd', 'd', 'published', NULL, NULL, NOW() + INTERVAL '2 days', '["usr_cqa_stu_a"]')`,
		`INSERT INTO class_comments (id, school_id, class_id, target_type, target_id, visibility, author_user_id, author_role, body) VALUES
		  ('cmt_cqa_board', 'sch_triedu_01', 'cls_cqa_1', 'class_qa', 'cls_cqa_1', 'public', 'usr_cqa_teacher', 'teacher', '作业讨论隔离校验：班级答疑置顶说明'),
		  ('cmt_cqa_pub_all', 'sch_triedu_01', 'cls_cqa_1', 'assignment', 'asg_cqa_pub_all', 'public', 'usr_cqa_teacher', 'teacher', '作业讨论隔离校验：全班已发布作业提示'),
		  ('cmt_cqa_draft', 'sch_triedu_01', 'cls_cqa_1', 'assignment', 'asg_cqa_draft', 'public', 'usr_cqa_teacher', 'teacher', '作业讨论隔离校验：草稿作业内部备课讨论'),
		  ('cmt_cqa_future', 'sch_triedu_01', 'cls_cqa_1', 'assignment', 'asg_cqa_future', 'public', 'usr_cqa_teacher', 'teacher', '作业讨论隔离校验：定时未发布作业提前答疑'),
		  ('cmt_cqa_deleted', 'sch_triedu_01', 'cls_cqa_1', 'assignment', 'asg_cqa_deleted', 'public', 'usr_cqa_teacher', 'teacher', '作业讨论隔离校验：已软删作业遗留评论'),
		  ('cmt_cqa_target_a', 'sch_triedu_01', 'cls_cqa_1', 'assignment', 'asg_cqa_target_a', 'public', 'usr_cqa_teacher', 'teacher', '作业讨论隔离校验：仅甲同学定向拔高题解析')`,
	}
	for _, stmt := range setupSQL {
		if _, err := pool.Exec(ctx, stmt); err != nil {
			t.Fatalf("seed class_qa visibility SQL failed: %v\nSQL: %s", err, stmt)
		}
	}

	cases := []struct {
		name      string
		user      *auth.AuthUser
		studentID string
		want      []string
		forbid    []string
	}{
		{
			name:   "targeted_student_a_sees_class_qa_published_all_and_target_a_only",
			user:   &auth.AuthUser{ID: "usr_cqa_stu_a", Role: "student", SchoolID: "sch_triedu_01"},
			want:   []string{"cmt_cqa_board", "cmt_cqa_pub_all", "cmt_cqa_target_a"},
			forbid: []string{"cmt_cqa_draft", "cmt_cqa_future", "cmt_cqa_deleted"},
		},
		{
			name:   "non_targeted_student_b_blocked_from_draft_future_deleted_and_target_a",
			user:   &auth.AuthUser{ID: "usr_cqa_stu_b", Role: "student", SchoolID: "sch_triedu_01"},
			want:   []string{"cmt_cqa_board", "cmt_cqa_pub_all"},
			forbid: []string{"cmt_cqa_draft", "cmt_cqa_future", "cmt_cqa_deleted", "cmt_cqa_target_a"},
		},
		{
			name:   "parent_of_non_targeted_b_blocked_from_draft_future_deleted_and_target_a",
			user:   &auth.AuthUser{ID: "usr_cqa_par_b", Role: "parent", SchoolID: "sch_triedu_01"},
			want:   []string{"cmt_cqa_board", "cmt_cqa_pub_all"},
			forbid: []string{"cmt_cqa_draft", "cmt_cqa_future", "cmt_cqa_deleted", "cmt_cqa_target_a"},
		},
		{
			name:   "multi_child_parent_unscoped_sees_target_a_but_not_draft_future_deleted",
			user:   &auth.AuthUser{ID: "usr_cqa_par_ab", Role: "parent", SchoolID: "sch_triedu_01"},
			want:   []string{"cmt_cqa_board", "cmt_cqa_pub_all", "cmt_cqa_target_a"},
			forbid: []string{"cmt_cqa_draft", "cmt_cqa_future", "cmt_cqa_deleted"},
		},
		{
			name:      "multi_child_parent_scoped_to_a_sees_target_a",
			user:      &auth.AuthUser{ID: "usr_cqa_par_ab", Role: "parent", SchoolID: "sch_triedu_01"},
			studentID: "usr_cqa_stu_a",
			want:      []string{"cmt_cqa_board", "cmt_cqa_pub_all", "cmt_cqa_target_a"},
			forbid:    []string{"cmt_cqa_draft", "cmt_cqa_future", "cmt_cqa_deleted"},
		},
		{
			name:      "multi_child_parent_scoped_to_b_hides_target_a",
			user:      &auth.AuthUser{ID: "usr_cqa_par_ab", Role: "parent", SchoolID: "sch_triedu_01"},
			studentID: "usr_cqa_stu_b",
			want:      []string{"cmt_cqa_board", "cmt_cqa_pub_all"},
			forbid:    []string{"cmt_cqa_draft", "cmt_cqa_future", "cmt_cqa_deleted", "cmt_cqa_target_a"},
		},
		{
			name: "teacher_unaffected_and_sees_all_class_comments",
			user: &auth.AuthUser{ID: "usr_cqa_teacher", Role: "teacher", SchoolID: "sch_triedu_01"},
			want: []string{"cmt_cqa_board", "cmt_cqa_pub_all", "cmt_cqa_draft", "cmt_cqa_future", "cmt_cqa_target_a"},
		},
		{
			name: "admin_unaffected_and_sees_all_school_comments",
			user: &auth.AuthUser{ID: "usr_cqa_admin", Role: "admin", SchoolID: "sch_triedu_01"},
			want: []string{"cmt_cqa_board", "cmt_cqa_pub_all", "cmt_cqa_draft", "cmt_cqa_future", "cmt_cqa_target_a"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			resp, err := repo.Search(ctx, tc.user, SearchParams{
				Query:     kw,
				Limit:     20,
				Types:     []SearchEntityType{SearchEntityClassQA},
				StudentID: tc.studentID,
			})
			if err != nil {
				t.Fatalf("Search failed: %v", err)
			}
			gotIDs := make([]string, 0, len(resp.Items))
			for _, it := range resp.Items {
				gotIDs = append(gotIDs, it.ID)
			}
			for _, wantID := range tc.want {
				if !slices.Contains(gotIDs, wantID) {
					t.Errorf("expected comment %q, got %v", wantID, gotIDs)
				}
			}
			for _, forbidID := range tc.forbid {
				if slices.Contains(gotIDs, forbidID) {
					t.Errorf("must NOT return comment %q, got %v", forbidID, gotIDs)
				}
			}
		})
	}
}

