package repository

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
)

func TestListClassesForUserByStatus_DeterministicPrioritySorting(t *testing.T) {
	dsn := os.Getenv("TEST_DATABASE_URL")
	if dsn == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL class sorting integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatalf("connect postgres: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, ""); err != nil {
		t.Fatalf("run migrations: %v", err)
	}

	suffix := time.Now().UTC().Format("20060102150405.000000")
	schoolID := "sch_sort_" + suffix
	teacherID := "usr_sort_t_" + suffix
	otherTeacherID := "usr_sort_t2_" + suffix
	adminID := "usr_sort_adm_" + suffix
	studentID := "usr_sort_stu_" + suffix

	_, err = pool.Exec(ctx, `
		INSERT INTO schools (id, name, name_en, code) VALUES ($1, '排序测试校', 'Sort School', $2)
	`, schoolID, "SORT"+suffix[len(suffix)-6:])
	if err != nil {
		t.Fatalf("insert school: %v", err)
	}
	defer func() {
		_, _ = pool.Exec(context.Background(), `DELETE FROM schools WHERE id = $1`, schoolID)
	}()

	for _, u := range []struct {
		id, email, name, role string
	}{
		{teacherID, "t_" + suffix + "@sort.test", "张老师", "teacher"},
		{otherTeacherID, "t2_" + suffix + "@sort.test", "李老师", "teacher"},
		{adminID, "adm_" + suffix + "@sort.test", "管理员", "admin"},
		{studentID, "stu_" + suffix + "@sort.test", "王同学", "student"},
	} {
		if _, err := pool.Exec(ctx, `
			INSERT INTO users (id, school_id, email, display_name, display_name_en, role)
			VALUES ($1, $2, $3, $4, $4, $5)
		`, u.id, schoolID, u.email, u.name, u.role); err != nil {
			t.Fatalf("insert user %s: %v", u.id, err)
		}
	}

	baseTime := time.Now().UTC().Add(-10 * time.Hour)
	clsHomeroomPop := "cls_homeroom_pop_" + suffix
	clsSubjectPop := "cls_subject_pop_" + suffix
	clsEmptyNewest := "cls_empty_newest_" + suffix
	clsOldYearPop := "cls_old_year_pop_" + suffix
	clsArchivedPop := "cls_archived_pop_" + suffix

	// 1. 较早创建的 2025-2026 学年有学生班主任班（应排第 1）
	_, err = pool.Exec(ctx, `
		INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id, created_at)
		VALUES ($1, $2, 'middle', 8, '八年级2班', 'G8C2', '数学', '2025-2026', $3, $4)
	`, clsHomeroomPop, schoolID, teacherID, baseTime.Add(1*time.Hour))
	if err != nil {
		t.Fatalf("insert clsHomeroomPop: %v", err)
	}

	// 2. 更晚创建的 2025-2026 学年有学生任课班（应排第 2，次于班主任班）
	_, err = pool.Exec(ctx, `
		INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id, created_at)
		VALUES ($1, $2, 'middle', 8, '八年级3班', 'G8C3', '数学', '2025-2026', $3, $4)
	`, clsSubjectPop, schoolID, otherTeacherID, baseTime.Add(2*time.Hour))
	if err != nil {
		t.Fatalf("insert clsSubjectPop: %v", err)
	}
	_, err = pool.Exec(ctx, `
		INSERT INTO class_teachers (id, class_id, teacher_user_id, role, subject_label)
		VALUES ($1, $2, $3, 'subject_teacher', '数学')
	`, "ct_"+suffix, clsSubjectPop, teacherID)
	if err != nil {
		t.Fatalf("insert class_teachers: %v", err)
	}

	// 3. 最新创建的 2025-2026 学年 0 学生空班（应排第 3，位于有学生班之后）
	_, err = pool.Exec(ctx, `
		INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id, created_at)
		VALUES ($1, $2, 'high', 10, '高一3班(空)', 'G10C3', '数学', '2025-2026', $3, $4)
	`, clsEmptyNewest, schoolID, teacherID, baseTime.Add(5*time.Hour))
	if err != nil {
		t.Fatalf("insert clsEmptyNewest: %v", err)
	}

	// 4. 上一学年 2024-2025 有学生班主任班（应排第 4，位于 2025-2026 之后）
	_, err = pool.Exec(ctx, `
		INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id, created_at)
		VALUES ($1, $2, 'middle', 7, '七年级2班', 'G7C2', '数学', '2024-2025', $3, $4)
	`, clsOldYearPop, schoolID, teacherID, baseTime.Add(6*time.Hour))
	if err != nil {
		t.Fatalf("insert clsOldYearPop: %v", err)
	}

	// 5. 已归档的 2025-2026 有学生班主任班（active 过滤不返回，all 状态下应排最后）
	_, err = pool.Exec(ctx, `
		INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id, archived_at, created_at)
		VALUES ($1, $2, 'middle', 8, '已归档班', 'Archived', '数学', '2025-2026', $3, NOW(), $4)
	`, clsArchivedPop, schoolID, teacherID, baseTime.Add(7*time.Hour))
	if err != nil {
		t.Fatalf("insert clsArchivedPop: %v", err)
	}

	for i, cid := range []string{clsHomeroomPop, clsSubjectPop, clsOldYearPop, clsArchivedPop} {
		if _, err := pool.Exec(ctx, `
			INSERT INTO class_enrollments (id, class_id, student_user_id)
			VALUES ($1, $2, $3)
		`, "enr_"+suffix+"_"+string(rune('a'+i)), cid, studentID); err != nil {
			t.Fatalf("insert enrollment for %s: %v", cid, err)
		}
	}

	repo := NewClassRepository(pool)
	teacher := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}
	admin := &auth.AuthUser{ID: adminID, SchoolID: schoolID, Role: "admin"}

	t.Run("教师active视图按学年->有学生->班主任->创建时间排序", func(t *testing.T) {
		got, err := repo.ListClassesForUserByStatus(ctx, teacher, "active")
		if err != nil {
			t.Fatalf("ListClassesForUserByStatus(teacher, active): %v", err)
		}
		want := []string{clsHomeroomPop, clsSubjectPop, clsEmptyNewest, clsOldYearPop}
		if len(got) != len(want) {
			t.Fatalf("len(got) = %d, want %d", len(got), len(want))
		}
		for i := range want {
			if got[i].ID != want[i] {
				t.Errorf("teacher active[%d] = %s, want %s", i, got[i].ID, want[i])
			}
		}
	})

	t.Run("教师all视图非归档优先且已归档排在末尾", func(t *testing.T) {
		got, err := repo.ListClassesForUserByStatus(ctx, teacher, "all")
		if err != nil {
			t.Fatalf("ListClassesForUserByStatus(teacher, all): %v", err)
		}
		want := []string{clsHomeroomPop, clsSubjectPop, clsEmptyNewest, clsOldYearPop, clsArchivedPop}
		if len(got) != len(want) {
			t.Fatalf("len(got) = %d, want %d", len(got), len(want))
		}
		for i := range want {
			if got[i].ID != want[i] {
				t.Errorf("teacher all[%d] = %s, want %s", i, got[i].ID, want[i])
			}
		}
	})

	t.Run("管理员all视图按非归档->学年->有学生->创建时间排序", func(t *testing.T) {
		got, err := repo.ListClassesForUserByStatus(ctx, admin, "all")
		if err != nil {
			t.Fatalf("ListClassesForUserByStatus(admin, all): %v", err)
		}
		// 管理员分支不含班主任优先，因此同为 2025-2026 有学生时 clsSubjectPop（创建时间更晚）排在 clsHomeroomPop 之前
		want := []string{clsSubjectPop, clsHomeroomPop, clsEmptyNewest, clsOldYearPop, clsArchivedPop}
		if len(got) != len(want) {
			t.Fatalf("len(got) = %d, want %d", len(got), len(want))
		}
		for i := range want {
			if got[i].ID != want[i] {
				t.Errorf("admin all[%d] = %s, want %s", i, got[i].ID, want[i])
			}
		}
	})
}
