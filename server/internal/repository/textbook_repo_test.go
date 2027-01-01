package repository

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestTextbookBinding_JSONContractIncludesNestedTextbookAndStage(t *testing.T) {
	tb := TextbookItem{
		ID:                   "tb_math_8a_pep",
		RegionCode:           "national",
		RegionNameZh:         "全国统编/通用",
		RegionNameEn:         "National Standard",
		Stage:                "middle",
		SchoolSystem:         "6-3",
		GradeLevel:           8,
		Semester:             "上册",
		SemesterEn:           "Semester 1",
		SubjectCode:          "math",
		SubjectZh:            "数学",
		SubjectEn:            "Mathematics",
		TitleZh:              "义务教育教科书·数学八年级上册",
		TitleEn:              "Mathematics Grade 8 Semester 1",
		EditionName:          "人教版",
		Publisher:            "人民教育出版社",
		RevisionYear:         2024,
		CurriculumStandardZh: "义务教育数学课程标准（2022年版）",
		CurriculumStandardEn: "Compulsory Education Math Standards (2022)",
		ChapterCount:         12,
	}
	binding := TextbookBinding{
		ID:          "ctb_001",
		SchoolID:    "sch_001",
		ClassID:     "cls_8a",
		ClassName:   "八年级(1)班",
		ClassNameEn: "Grade 8 Class 1",
		Stage:       "middle",
		SubjectCode: "math",
		SubjectZh:   "数学",
		TextbookID:  tb.ID,
		TitleZh:     tb.TitleZh,
		TitleEn:     tb.TitleEn,
		RegionCode:  tb.RegionCode,
		EditionName: tb.EditionName,
		Publisher:   tb.Publisher,
		GradeLevel:  tb.GradeLevel,
		Semester:    tb.Semester,
		BoundByID:   "usr_teacher_1",
		Note:        "主教材",
		CreatedAt:   "2026-01-01T00:00:00Z",
		UpdatedAt:   "2026-01-01T00:00:00Z",
		Textbook:    tb,
	}

	raw, err := json.Marshal(binding)
	if err != nil {
		t.Fatalf("marshal TextbookBinding: %v", err)
	}

	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal TextbookBinding: %v", err)
	}

	if decoded["stage"] != "middle" {
		t.Fatalf("expected stage=middle, got %v", decoded["stage"])
	}
	nested, ok := decoded["textbook"].(map[string]any)
	if !ok || nested == nil {
		t.Fatalf("expected nested textbook object, got %T (%v)", decoded["textbook"], decoded["textbook"])
	}

	requiredStringFields := map[string]string{
		"id":           "tb_math_8a_pep",
		"regionCode":   "national",
		"regionNameZh": "全国统编/通用",
		"regionNameEn": "National Standard",
		"schoolSystem": "6-3",
		"titleZh":      "义务教育教科书·数学八年级上册",
		"titleEn":      "Mathematics Grade 8 Semester 1",
		"editionName":  "人教版",
		"publisher":    "人民教育出版社",
	}
	for k, want := range requiredStringFields {
		if got, _ := nested[k].(string); got != want {
			t.Errorf("nested textbook.%s = %q, want %q", k, got, want)
		}
	}
	if chCnt, _ := nested["chapterCount"].(float64); int(chCnt) != 12 {
		t.Errorf("nested textbook.chapterCount = %v, want 12", nested["chapterCount"])
	}
}

func TestTextbookBinding_EmptySliceSerializesAsJSONArray(t *testing.T) {
	empty := make([]TextbookBinding, 0)
	payload, err := json.Marshal(map[string]any{"bindings": empty})
	if err != nil {
		t.Fatalf("marshal empty bindings: %v", err)
	}
	if string(payload) != `{"bindings":[]}` {
		t.Fatalf("expected {\"bindings\":[]}, got %s", string(payload))
	}
}

func TestTextbookChapter_EmptyChildrenSerializesAsJSONArray(t *testing.T) {
	ch := TextbookChapter{
		ID:        "ch_pep_math_9a_u1",
		TextbookID: "tb_pep_g9_math_1",
		SortOrder: 1,
		NodeType:  "unit",
		Code:      "第21章",
		TitleZh:   "一元二次方程",
		KeyPoints: make([]string, 0),
		Children:  make([]TextbookChapter, 0),
	}

	raw, err := json.Marshal(ch)
	if err != nil {
		t.Fatalf("marshal TextbookChapter: %v", err)
	}
	if !strings.Contains(string(raw), `"children":[]`) {
		t.Fatalf("expected serialized TextbookChapter to include \"children\":[], got %s", string(raw))
	}
	if !strings.Contains(string(raw), `"keyPoints":[]`) {
		t.Fatalf("expected serialized TextbookChapter to include \"keyPoints\":[], got %s", string(raw))
	}
}

func TestBuildListDocumentsQuery_ExcludesBuiltinUnlessR2KeysSpecified(t *testing.T) {
	t.Run("default list excludes builtin-textbooks prefix", func(t *testing.T) {
		query, args := buildListDocumentsQuery("sch_01", "", "", "", nil)
		if !strings.Contains(query, "COALESCE(r2_key, '') NOT LIKE $2") {
			t.Fatalf("expected builtin-textbooks exclusion predicate, got query:\n%s", query)
		}
		if len(args) != 2 || args[0] != "sch_01" || args[1] != "builtin-textbooks/%" {
			t.Fatalf("unexpected args: %#v", args)
		}
	})

	t.Run("explicit r2Keys bypasses builtin exclusion for direct lookup", func(t *testing.T) {
		keys := []string{"builtin-textbooks/tb_pep_g9_math_1.pdf"}
		query, args := buildListDocumentsQuery("sch_01", "tb_pep_g9_math_1", "", "", keys)
		if strings.Contains(query, "NOT LIKE") {
			t.Fatalf("expected explicit r2Keys query not to exclude builtin keys, got query:\n%s", query)
		}
		if !strings.Contains(query, "r2_key = ANY($3)") {
			t.Fatalf("expected r2_key = ANY($3) predicate, got query:\n%s", query)
		}
		if len(args) != 3 {
			t.Fatalf("expected 3 args, got %d (%#v)", len(args), args)
		}
	})
}

func sampleTextbookValues(includeChapterCount bool, regionZh, regionEn, pdfSourceID string, schoolID, createdBy *string) []any {
	vals := []any{
		"tb_math_8a", "national", regionZh, regionEn, "middle", "6-3",
		8, "上册", "Semester 1", "math", "数学", "Mathematics",
		"义务教育教科书·数学八年级上册", "Mathematics Grade 8 Semester 1", "人教版", "人民教育出版社", 2024,
		"课标中文", "Standard EN",
	}
	if includeChapterCount {
		vals = append(vals, 14)
	}
	vals = append(vals,
		"r2", pdfSourceID, "math8a.pdf", int64(204800),
		"#2f5d50", "2024修订版", schoolID, createdBy,
	)
	return vals
}

func TestScanTextbookItem(t *testing.T) {
	schoolID := "sch_01"
	creatorID := "usr_t1"

	t.Run("with chapter count, PDF, and custom school", func(t *testing.T) {
		got, err := scanTextbookItem(fakeRowScanner{
			values: sampleTextbookValues(true, "全国统编", "National", "pdf_key_01", &schoolID, &creatorID),
		}, true)
		if err != nil {
			t.Fatalf("scanTextbookItem unexpected error: %v", err)
		}
		if got.ID != "tb_math_8a" || got.ChapterCount != 14 {
			t.Fatalf("unexpected textbook identity/chapterCount: %+v", got)
		}
		if !got.HasPDF || got.PDFURL != "/api/textbooks/tb_math_8a/pdf" {
			t.Fatalf("expected hydrated PDF fields, got HasPDF=%v PDFURL=%q", got.HasPDF, got.PDFURL)
		}
		if !got.IsCustom || got.SchoolID == nil || *got.SchoolID != schoolID {
			t.Fatalf("expected IsCustom=true with schoolId=%q, got IsCustom=%v schoolId=%v", schoolID, got.IsCustom, got.SchoolID)
		}
	})

	t.Run("without chapter count, missing region COALESCE empty strings, no PDF, builtin", func(t *testing.T) {
		got, err := scanTextbookItem(fakeRowScanner{
			values: sampleTextbookValues(false, "", "", "", (*string)(nil), (*string)(nil)),
		}, false)
		if err != nil {
			t.Fatalf("scanTextbookItem unexpected error: %v", err)
		}
		if got.ChapterCount != 0 || got.RegionNameZh != "" || got.RegionNameEn != "" {
			t.Fatalf("expected zero chapterCount and empty coalesced region names, got %+v", got)
		}
		if got.HasPDF || got.PDFURL != "" || got.IsCustom {
			t.Fatalf("expected builtin non-PDF textbook, got HasPDF=%v PDFURL=%q IsCustom=%v", got.HasPDF, got.PDFURL, got.IsCustom)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan textbook boom")
		if _, err := scanTextbookItem(fakeRowScanner{err: wantErr}, true); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestScanTextbookItemWithExtras(t *testing.T) {
	created := time.Date(2026, 5, 1, 8, 0, 0, 0, time.UTC)
	updated := time.Date(2026, 5, 2, 9, 0, 0, 0, time.UTC)

	t.Run("composite row with prefix and suffix columns", func(t *testing.T) {
		var (
			bindingID string
			note      string
			ca, ua    time.Time
		)
		vals := append([]any{"ctb_01"}, sampleTextbookValues(true, "", "", "pdf_1", (*string)(nil), (*string)(nil))...)
		vals = append(vals, "主教材", created, updated)

		tb, err := scanTextbookItemWithExtras(
			fakeRowScanner{values: vals},
			[]any{&bindingID},
			true,
			&note, &ca, &ua,
		)
		if err != nil {
			t.Fatalf("scanTextbookItemWithExtras unexpected error: %v", err)
		}
		if bindingID != "ctb_01" || note != "主教材" || !ca.Equal(created) || !ua.Equal(updated) {
			t.Fatalf("unexpected extra fields: id=%q note=%q ca=%v ua=%v", bindingID, note, ca, ua)
		}
		if tb.ID != "tb_math_8a" || !tb.HasPDF || tb.ChapterCount != 14 {
			t.Fatalf("unexpected embedded textbook: %+v", tb)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan composite boom")
		var docCount int
		if _, err := scanTextbookItemWithExtras(fakeRowScanner{err: wantErr}, []any{&docCount}, true); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestScanOERQuestionItem(t *testing.T) {
	created := time.Date(2026, 5, 15, 10, 0, 0, 0, time.UTC)
	nodeID := "kn_math_01"

	t.Run("valid JSON options and routes", func(t *testing.T) {
		got, err := scanOERQuestionItem(fakeRowScanner{
			values: []any{
				"oer_q1", "oer_s1", "OpenMath", "CC-BY-4.0", "ext_1", "math",
				"medium", "1+1=?", `["1","2","3","4"]`, "2", "1+1=2",
				`["math/arith/add"]`, &nodeID, "zh-CN", created,
			},
		})
		if err != nil {
			t.Fatalf("scanOERQuestionItem unexpected error: %v", err)
		}
		if len(got.Options) != 4 || got.Options[1] != "2" {
			t.Fatalf("unexpected options: %#v", got.Options)
		}
		if len(got.KnowledgePointRoutes) != 1 || got.KnowledgePointRoutes[0] != "math/arith/add" {
			t.Fatalf("unexpected routes: %#v", got.KnowledgePointRoutes)
		}
		if got.KnowledgeNodeID == nil || *got.KnowledgeNodeID != nodeID || got.CreatedAt != FormatISO(created) {
			t.Fatalf("unexpected metadata: %+v", got)
		}
	})

	t.Run("null or invalid JSON yields non-nil empty slices", func(t *testing.T) {
		got, err := scanOERQuestionItem(fakeRowScanner{
			values: []any{
				"oer_q2", "oer_s1", "OpenMath", "CC-BY-4.0", "ext_2", "math",
				"easy", "2+2=?", "null", "4", "",
				"", (*string)(nil), "en", created,
			},
		})
		if err != nil {
			t.Fatalf("scanOERQuestionItem unexpected error: %v", err)
		}
		if got.Options == nil || len(got.Options) != 0 {
			t.Fatalf("expected non-nil empty Options, got %#v", got.Options)
		}
		if got.KnowledgePointRoutes == nil || len(got.KnowledgePointRoutes) != 0 {
			t.Fatalf("expected non-nil empty KnowledgePointRoutes, got %#v", got.KnowledgePointRoutes)
		}
		if got.KnowledgeNodeID != nil {
			t.Fatalf("expected nil KnowledgeNodeID, got %v", got.KnowledgeNodeID)
		}
	})

	t.Run("propagates scan error", func(t *testing.T) {
		wantErr := errors.New("scan oer boom")
		if _, err := scanOERQuestionItem(fakeRowScanner{err: wantErr}); !errors.Is(err, wantErr) {
			t.Fatalf("expected error %v, got %v", wantErr, err)
		}
	})
}

func TestTextbookSQLConstants_UseLeftJoinAndCoalesce(t *testing.T) {
	if !strings.Contains(textbookRegionLeftJoin, "LEFT JOIN curriculum_regions cr ON cr.code = t.region_code") {
		t.Fatalf("expected LEFT JOIN curriculum_regions, got %q", textbookRegionLeftJoin)
	}
	for name, cols := range map[string]string{
		"textbookItemColumns":                 textbookItemColumns,
		"textbookItemColumnsWithChapterCount": textbookItemColumnsWithChapterCount,
	} {
		if !strings.Contains(cols, "COALESCE(cr.name_zh, '')") || !strings.Contains(cols, "COALESCE(cr.name_en, '')") {
			t.Fatalf("%s must COALESCE curriculum_regions names, got:\n%s", name, cols)
		}
	}
}

func TestKnowledgeNodeRow_JSONContractIncludesMistakeCount(t *testing.T) {
	node := KnowledgeNodeRow{
		ID:           "kn_math_linear_func",
		SubjectCode:  "math",
		SubjectZh:    "数学",
		SubjectEn:    "Mathematics",
		NameZh:       "一次函数斜率与象限判断",
		NameEn:       "Linear Function Slope & Quadrants",
		Stage:        "middle",
		GradeLevel:   8,
		Difficulty:   "medium",
		PKnow:        0.38,
		MasteryBand:  "weak",
		Attempts:     3,
		CorrectCnt:   1,
		MistakeCount: 2,
	}
	raw, err := json.Marshal(node)
	if err != nil {
		t.Fatalf("marshal KnowledgeNodeRow: %v", err)
	}
	var decoded map[string]any
	if err := json.Unmarshal(raw, &decoded); err != nil {
		t.Fatalf("unmarshal KnowledgeNodeRow: %v", err)
	}
	if got, ok := decoded["mistakeCount"].(float64); !ok || int(got) != 2 {
		t.Fatalf("expected mistakeCount=2, got %v (raw=%s)", decoded["mistakeCount"], string(raw))
	}
}

func TestBuildKnowledgeNodesQuery_AggregatesActiveMistakesWithScopeAndBilingualMatch(t *testing.T) {
	t.Run("with schoolID and subject", func(t *testing.T) {
		q, args := buildKnowledgeNodesQuery("sch_01", "stu_01", "math")
		if len(args) != 3 || args[0] != "stu_01" || args[1] != "math" || args[2] != "sch_01" {
			t.Fatalf("unexpected args: %#v", args)
		}
		for _, mustContain := range []string{
			"COALESCE(mc.mistake_count, 0)",
			"LEFT JOIN (",
			"sm.student_user_id = $1",
			"sm.mastery_status != 'mastered'",
			"AND sm.school_id = $3",
			"SPLIT_PART(sm.subject, '/', 1)",
			"SPLIT_PART(sm.subject, '/', 2)",
			"LOWER(BTRIM(kn_m.name_zh))",
			"LOWER(BTRIM(kn_m.name_en))",
			"GROUP BY kn_m.id",
			"(kn.subject_code = $2 OR kn.subject_zh = $2)",
			"(tb.school_id IS NULL OR tb.school_id = $3)",
		} {
			if !strings.Contains(q, mustContain) {
				t.Fatalf("expected query to contain %q, got:\n%s", mustContain, q)
			}
		}
	})

	t.Run("with schoolID and empty subject", func(t *testing.T) {
		q, args := buildKnowledgeNodesQuery("sch_01", "stu_01", "")
		if len(args) != 2 || args[0] != "stu_01" || args[1] != "sch_01" {
			t.Fatalf("unexpected args: %#v", args)
		}
		if !strings.Contains(q, "AND sm.school_id = $2") {
			t.Fatalf("expected mistake school_id=$2 scope, got:\n%s", q)
		}
		if !strings.Contains(q, "(tb.school_id IS NULL OR tb.school_id = $2)") {
			t.Fatalf("expected textbook school_id=$2 scope, got:\n%s", q)
		}
	})

	t.Run("without schoolID", func(t *testing.T) {
		q, args := buildKnowledgeNodesQuery("", "stu_01", "")
		if len(args) != 1 || args[0] != "stu_01" {
			t.Fatalf("unexpected args: %#v", args)
		}
		if strings.Contains(q, "sm.school_id =") {
			t.Fatalf("expected no sm.school_id filter when schoolID is empty, got:\n%s", q)
		}
		if !strings.Contains(q, "WHERE tb.school_id IS NULL") {
			t.Fatalf("expected global textbook filter when schoolID is empty, got:\n%s", q)
		}
	})
}

func TestListKnowledgeNodesAndEdgesForSchool_AggregatesActiveMistakeCount_PG(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL 未设置，跳过 PostgreSQL 16 知识图谱错题数聚合集成测试")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: dsn})
	if err != nil {
		t.Fatalf("failed to open postgres: %v", err)
	}
	defer pool.Close()

	if _, _, err := db.RunMigrationsWithEmbeddedFallback(ctx, pool, ""); err != nil {
		t.Fatalf("failed to run migrations: %v", err)
	}

	suffix := auth.NewID("kgmc", 6)
	schoolA := "sch_a_" + suffix
	schoolB := "sch_b_" + suffix
	student1 := "stu_1_" + suffix
	student2 := "stu_2_" + suffix
	nodeLinear := "kn_linear_" + suffix
	nodeArchimedes := "kn_arch_" + suffix
	nodeZero := "kn_zero_" + suffix

	defer func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM knowledge_nodes WHERE id IN ($1, $2, $3)`, nodeLinear, nodeArchimedes, nodeZero)
		_, _ = pool.Exec(context.Background(), `DELETE FROM schools WHERE id IN ($1, $2)`, schoolA, schoolB)
	}()

	stmts := []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO schools (id, name, name_en, code) VALUES ($1, '测试学校A', 'Test School A', $2)`, []any{schoolA, "KGMA_" + suffix}},
		{`INSERT INTO schools (id, name, name_en, code) VALUES ($1, '测试学校B', 'Test School B', $2)`, []any{schoolB, "KGMB_" + suffix}},
		{`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status) VALUES ($1, $2, $3, 'student', '学生甲', 'Student One', 'active')`, []any{student1, schoolA, student1 + "@test.local"}},
		{`INSERT INTO users (id, school_id, email, role, display_name, display_name_en, status) VALUES ($1, $2, $3, 'student', '学生乙', 'Student Two', 'active')`, []any{student2, schoolB, student2 + "@test.local"}},
		{`INSERT INTO knowledge_nodes (id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level, difficulty, description) VALUES ($1, 'math', '数学', 'Mathematics', $2, $3, 'middle', 8, 'medium', '测试节点1')`, []any{nodeLinear, "一次函数斜率测试_" + suffix, "Linear Slope Test " + suffix}},
		{`INSERT INTO knowledge_nodes (id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level, difficulty, description) VALUES ($1, 'physics', '物理', 'Physics', $2, $3, 'middle', 8, 'medium', '测试节点2')`, []any{nodeArchimedes, "阿基米德测试_" + suffix, "Archimedes Test " + suffix}},
		{`INSERT INTO knowledge_nodes (id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level, difficulty, description) VALUES ($1, 'math', '数学', 'Mathematics', $2, $3, 'middle', 8, 'easy', '零错题节点')`, []any{nodeZero, "零错题节点_" + suffix, "Zero Mistake Node " + suffix}},
		// 双语学科 + 中文知识点（active: reviewing） -> 应计入 nodeLinear
		{`INSERT INTO student_mistakes (id, school_id, student_user_id, subject, knowledge_point, question_text, mastery_status) VALUES ($1, $2, $3, '数学 / Mathematics', $4, 'Q1', 'reviewing')`, []any{"mst_1_" + suffix, schoolA, student1, " 一次函数斜率测试_" + suffix + " "}},
		// 英文学科代码 + 英文知识点大小写变化（active: unmastered） -> 应计入 nodeLinear（共 2 道，且节点行不重复）
		{`INSERT INTO student_mistakes (id, school_id, student_user_id, subject, knowledge_point, question_text, mastery_status) VALUES ($1, $2, $3, 'MATH', $4, 'Q2', 'unmastered')`, []any{"mst_2_" + suffix, schoolA, student1, "linear slope test " + strings.ToUpper(suffix)}},
		// 已掌握错题（mastered） -> 必须排除
		{`INSERT INTO student_mistakes (id, school_id, student_user_id, subject, knowledge_point, question_text, mastery_status) VALUES ($1, $2, $3, '数学', $4, 'Q3', 'mastered')`, []any{"mst_3_" + suffix, schoolA, student1, "一次函数斜率测试_" + suffix}},
		// 其他学生/其他学校错题 -> 必须隔离
		{`INSERT INTO student_mistakes (id, school_id, student_user_id, subject, knowledge_point, question_text, mastery_status) VALUES ($1, $2, $3, '数学 / Mathematics', $4, 'Q4', 'unmastered')`, []any{"mst_4_" + suffix, schoolB, student2, "一次函数斜率测试_" + suffix}},
		// 物理双语错题（active） -> 应计入 nodeArchimedes
		{`INSERT INTO student_mistakes (id, school_id, student_user_id, subject, knowledge_point, question_text, mastery_status) VALUES ($1, $2, $3, '物理 / Physics', $4, 'Q5', 'unmastered')`, []any{"mst_5_" + suffix, schoolA, student1, "阿基米德测试_" + suffix}},
	}
	for _, st := range stmts {
		if _, err := pool.Exec(ctx, st.sql, st.args...); err != nil {
			t.Fatalf("seed failed (%s): %v", st.sql, err)
		}
	}

	repo := NewTextbookRepository(pool)
	nodes, _, err := repo.ListKnowledgeNodesAndEdgesForSchool(ctx, schoolA, student1, "")
	if err != nil {
		t.Fatalf("ListKnowledgeNodesAndEdgesForSchool failed: %v", err)
	}

	counts := make(map[string]int)
	occurrences := make(map[string]int)
	for _, n := range nodes {
		if n.ID == nodeLinear || n.ID == nodeArchimedes || n.ID == nodeZero {
			counts[n.ID] = n.MistakeCount
			occurrences[n.ID]++
		}
	}

	if occurrences[nodeLinear] != 1 {
		t.Fatalf("expected nodeLinear to appear once (no duplicate join rows), got %d", occurrences[nodeLinear])
	}
	if counts[nodeLinear] != 2 {
		t.Fatalf("expected nodeLinear mistakeCount=2 (bilingual + en active, excluding mastered & other student), got %d", counts[nodeLinear])
	}
	if counts[nodeArchimedes] != 1 {
		t.Fatalf("expected nodeArchimedes mistakeCount=1, got %d", counts[nodeArchimedes])
	}
	if counts[nodeZero] != 0 {
		t.Fatalf("expected nodeZero mistakeCount=0, got %d", counts[nodeZero])
	}
}
