package repository

import (
	"context"
	"errors"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestAICustomInstructionsRepository_NilAndNonTeacherListAccessibleClasses(t *testing.T) {
	repo := NewAICustomInstructionsRepository(nil)
	ctx := context.Background()

	// nil / empty user or non-teacher/non-admin role returns empty slice without touching pool
	cases := []*auth.AuthUser{
		nil,
		{ID: "", SchoolID: "sch_1", Role: "teacher"},
		{ID: "u_1", SchoolID: "", Role: "teacher"},
		{ID: "u_stu", SchoolID: "sch_1", Role: "student"},
		{ID: "u_par", SchoolID: "sch_1", Role: "parent"},
	}
	for _, user := range cases {
		items, err := repo.ListAccessibleClasses(ctx, user)
		if err != nil {
			t.Fatalf("expected nil error for user %+v, got %v", user, err)
		}
		if len(items) != 0 {
			t.Fatalf("expected empty class list for user %+v, got %+v", user, items)
		}
	}
}

func TestAICustomInstructionsRepository_PGIntegration(t *testing.T) {
	dsn := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if dsn == "" {
		t.Skip("未设置 TEST_DATABASE_URL，跳过 PostgreSQL 16 AI 自定义指令与提示词模板集成测试")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("连接测试数据库失败: %v", err)
	}
	t.Cleanup(pool.Close)

	if _, err := db.RunMigrations(ctx, pool, ""); err != nil {
		t.Fatalf("执行数据库迁移失败: %v", err)
	}

	suffix := auth.NewID("aci", 6)
	schoolID := "sch_" + suffix
	classHomeroomID := "cls_hr_" + suffix
	classCollabID := "cls_col_" + suffix
	adminID := "u_adm_" + suffix
	teacherID := "u_tch_" + suffix
	studentID := "u_stu_" + suffix
	parentID := "u_par_" + suffix

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %q failed: %v", sql, err)
		}
	}

	t.Cleanup(func() {
		cleanCtx, cleanCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanCancel()
		_, _ = pool.Exec(cleanCtx, `DELETE FROM ai_prompt_templates WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cleanCtx, `DELETE FROM ai_custom_instructions WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cleanCtx, `DELETE FROM class_teachers WHERE class_id IN ($1, $2)`, classHomeroomID, classCollabID)
		_, _ = pool.Exec(cleanCtx, `DELETE FROM grades_classes WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cleanCtx, `DELETE FROM users WHERE school_id = $1`, schoolID)
		_, _ = pool.Exec(cleanCtx, `DELETE FROM schools WHERE id = $1`, schoolID)
	})

	mustExec(
		`INSERT INTO schools (id, name, name_en, code, stage_range) VALUES ($1, $2, $3, $4, 'k12')`,
		schoolID, "测试实验学校-"+suffix, "Test School "+suffix, "SCH"+suffix,
	)

	insertUser := func(id, role, name string) {
		mustExec(
			`INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
			 VALUES ($1, $2, $3, $4, $5, $6)`,
			id, schoolID, id+"@test.trieduos.local", name, name, role,
		)
	}
	insertUser(adminID, "admin", "管理员")
	insertUser(teacherID, "teacher", "张老师")
	insertUser(studentID, "student", "李同学")
	insertUser(parentID, "parent", "李家长")

	mustExec(
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 8, '八年级(1)班', 'Grade 8 Class 1', '2026-2027', $3)`,
		classHomeroomID, schoolID, teacherID,
	)
	mustExec(
		`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, academic_year, homeroom_teacher_id)
		 VALUES ($1, $2, 'middle', 9, '九年级(2)班', 'Grade 9 Class 2', '2026-2027', $3)`,
		classCollabID, schoolID, adminID,
	)
	mustExec(
		`INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label, added_by)
		 VALUES ($1, $2, $3, 'subject_teacher', '数学', $4)`,
		"ct_"+suffix, classCollabID, teacherID, adminID,
	)

	repo := NewAICustomInstructionsRepository(pool)

	// 1. Verify ListAccessibleClasses uses grades_classes.class_name without SQL errors
	adminClasses, err := repo.ListAccessibleClasses(ctx, &auth.AuthUser{
		ID: adminID, SchoolID: schoolID, Role: "admin",
	})
	if err != nil {
		t.Fatalf("admin ListAccessibleClasses failed: %v", err)
	}
	if len(adminClasses) != 2 || adminClasses[0].Name != "八年级(1)班" || adminClasses[1].Name != "九年级(2)班" {
		t.Fatalf("unexpected admin accessible classes: %+v", adminClasses)
	}

	teacherClasses, err := repo.ListAccessibleClasses(ctx, &auth.AuthUser{
		ID: teacherID, SchoolID: schoolID, Role: "teacher",
	})
	if err != nil {
		t.Fatalf("teacher ListAccessibleClasses failed: %v", err)
	}
	if len(teacherClasses) != 2 || teacherClasses[0].Name != "八年级(1)班" || teacherClasses[1].Name != "九年级(2)班" {
		t.Fatalf("unexpected teacher accessible classes: %+v", teacherClasses)
	}

	// 2. Verify teacher personal + class instructions round-trip (Upsert, List, GetEffective, Delete)
	personalSaved, err := repo.UpsertInstruction(ctx, UpsertAICustomInstructionInput{
		SchoolID:  schoolID,
		UserID:    teacherID,
		Scope:     InstructionScopeUser,
		ClassID:   "",
		Content:   "讲解数学例题时先给出思路提示，再展示规范步骤。",
		IsEnabled: true,
	})
	if err != nil {
		t.Fatalf("teacher UpsertInstruction(user) failed: %v", err)
	}
	if personalSaved.Scope != InstructionScopeUser || personalSaved.ClassName != "" {
		t.Fatalf("unexpected teacher personal instruction: %+v", personalSaved)
	}

	classSaved, err := repo.UpsertInstruction(ctx, UpsertAICustomInstructionInput{
		SchoolID:  schoolID,
		UserID:    teacherID,
		Scope:     InstructionScopeClass,
		ClassID:   classHomeroomID,
		Content:   "八年级(1)班注重基础概念辨析与分层例题。",
		IsEnabled: true,
	})
	if err != nil {
		t.Fatalf("teacher UpsertInstruction(class) failed: %v", err)
	}
	if classSaved.ClassName != "八年级(1)班" {
		t.Fatalf("expected classSaved.ClassName = '八年级(1)班', got %q", classSaved.ClassName)
	}

	teacherList, err := repo.ListInstructions(ctx, schoolID, teacherID)
	if err != nil {
		t.Fatalf("teacher ListInstructions failed: %v", err)
	}
	if len(teacherList) != 2 {
		t.Fatalf("expected 2 instructions for teacher, got %d", len(teacherList))
	}
	if teacherList[0].Scope != InstructionScopeUser || teacherList[1].Scope != InstructionScopeClass || teacherList[1].ClassName != "八年级(1)班" {
		t.Fatalf("unexpected teacher ListInstructions result: %+v", teacherList)
	}

	gotPersonal, gotClass, gotClassName, err := repo.GetEffectiveInstructions(ctx, schoolID, teacherID, classHomeroomID)
	if err != nil {
		t.Fatalf("teacher GetEffectiveInstructions failed: %v", err)
	}
	if gotPersonal != personalSaved.Content || gotClass != classSaved.Content || gotClassName != "八年级(1)班" {
		t.Fatalf("unexpected effective instructions: personal=%q class=%q className=%q", gotPersonal, gotClass, gotClassName)
	}

	// 3. Verify student and parent personal instructions + prompt templates round-trip
	for _, tc := range []struct {
		role        string
		userID      string
		instruction string
		command     string
	}{
		{
			role:        "teacher",
			userID:      teacherID,
			instruction: "出题时附带评分细则与常见易错点。",
			command:     "rubric",
		},
		{
			role:        "student",
			userID:      studentID,
			instruction: "请用苏格拉底式提问引导我，不要直接给最终答案。",
			command:     "hint",
		},
		{
			role:        "parent",
			userID:      parentID,
			instruction: "请用通俗鼓励的语气总结孩子本周学习亮点与家庭陪伴建议。",
			command:     "weekly-care",
		},
	} {
		savedInstr, err := repo.UpsertInstruction(ctx, UpsertAICustomInstructionInput{
			SchoolID:  schoolID,
			UserID:    tc.userID,
			Scope:     InstructionScopeUser,
			ClassID:   "",
			Content:   tc.instruction,
			IsEnabled: true,
		})
		if err != nil {
			t.Fatalf("%s UpsertInstruction failed: %v", tc.role, err)
		}
		if savedInstr.Content != tc.instruction {
			t.Fatalf("%s instruction content mismatch: got %q", tc.role, savedInstr.Content)
		}

		listed, err := repo.ListInstructions(ctx, schoolID, tc.userID)
		if err != nil {
			t.Fatalf("%s ListInstructions failed: %v", tc.role, err)
		}
		if len(listed) == 0 || listed[0].Content != tc.instruction {
			t.Fatalf("%s ListInstructions unexpected: %+v", tc.role, listed)
		}

		effPersonal, _, _, err := repo.GetEffectiveInstructions(ctx, schoolID, tc.userID, "")
		if err != nil {
			t.Fatalf("%s GetEffectiveInstructions failed: %v", tc.role, err)
		}
		if effPersonal != tc.instruction {
			t.Fatalf("%s effective personal instruction mismatch: got %q", tc.role, effPersonal)
		}

		tpl, err := repo.CreatePromptTemplate(ctx, CreateAIPromptTemplateInput{
			SchoolID:    schoolID,
			UserID:      tc.userID,
			Command:     tc.command,
			Title:       tc.role + "常用模板",
			Description: "测试模板描述",
			Content:     "请针对当前内容生成" + tc.role + "视角反馈。",
			Keywords:    []string{tc.role, "模板"},
			IsPinned:    true,
		})
		if err != nil {
			t.Fatalf("%s CreatePromptTemplate failed: %v", tc.role, err)
		}

		// Duplicate command returns 409 Conflict
		_, dupErr := repo.CreatePromptTemplate(ctx, CreateAIPromptTemplateInput{
			SchoolID: schoolID,
			UserID:   tc.userID,
			Command:  tc.command,
			Title:    "重复命令",
			Content:  "重复内容",
		})
		if appErr, ok := errors.AsType[*apierror.AppError](dupErr); !ok || appErr.Status != 409 {
			t.Fatalf("%s expected 409 conflict on duplicate command, got %v", tc.role, dupErr)
		}

		updatedTpl, err := repo.UpdatePromptTemplate(ctx, UpdateAIPromptTemplateInput{
			ID:          tpl.ID,
			SchoolID:    schoolID,
			UserID:      tc.userID,
			Command:     tc.command,
			Title:       tc.role + "常用模板（已更新）",
			Description: "更新后的描述",
			Content:     tpl.Content,
			Keywords:    []string{tc.role, "已更新"},
			IsPinned:    true,
		})
		if err != nil || updatedTpl.Title != tc.role+"常用模板（已更新）" {
			t.Fatalf("%s UpdatePromptTemplate failed: tpl=%+v err=%v", tc.role, updatedTpl, err)
		}

		usedTpl, err := repo.IncrementPromptTemplateUseCount(ctx, schoolID, tc.userID, tpl.ID)
		if err != nil || usedTpl.UseCount != 1 {
			t.Fatalf("%s IncrementPromptTemplateUseCount failed: tpl=%+v err=%v", tc.role, usedTpl, err)
		}

		templates, err := repo.ListPromptTemplates(ctx, schoolID, tc.userID)
		if err != nil || len(templates) != 1 || templates[0].ID != tpl.ID {
			t.Fatalf("%s ListPromptTemplates failed: templates=%+v err=%v", tc.role, templates, err)
		}

		deletedTpl, err := repo.DeletePromptTemplate(ctx, schoolID, tc.userID, tpl.ID)
		if err != nil || !deletedTpl {
			t.Fatalf("%s DeletePromptTemplate failed: deleted=%v err=%v", tc.role, deletedTpl, err)
		}
	}

	deletedClassInstr, err := repo.DeleteInstruction(ctx, schoolID, teacherID, InstructionScopeClass, classHomeroomID)
	if err != nil || !deletedClassInstr {
		t.Fatalf("DeleteInstruction(class) failed: deleted=%v err=%v", deletedClassInstr, err)
	}
}
