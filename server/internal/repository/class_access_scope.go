package repository

import (
	"context"
	"fmt"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// 班级协作者与校级管理员角色常量定义。
const (
	ClassRoleAdmin          = "admin"
	ClassRoleHomeroom       = "homeroom"
	ClassRoleSubjectTeacher = "subject_teacher"
	ClassRoleAssistant      = "assistant"
	ClassRoleSubstitute     = "substitute"
)

// ClassAction 表示针对班级资源执行的具体操作能力枚举。
type ClassAction string

const (
	// ClassActionRead 班级与学生信息读取、公告查看、全局搜索、AI 班级与学生学情读取。
	ClassActionRead ClassAction = "read"
	// ClassActionAssignmentRead 班级作业目录只读查看（代课角色仅可见已发布作业且剥离标准答案）。
	ClassActionAssignmentRead ClassAction = "assignment_read"
	// ClassActionAttendance 当日课堂点名与考勤读取/提交。
	ClassActionAttendance ClassAction = "attendance"
	// ClassActionBehavior 课堂行为加减分规则读取与记分。
	ClassActionBehavior ClassAction = "behavior"
	// ClassActionCommunicate 家校私信、家长联系人列表与批量群发。
	ClassActionCommunicate ClassAction = "communicate"
	// ClassActionNotify 接收请假待审批等班级协作通知。
	ClassActionNotify ClassAction = "notify"
	// ClassActionAnnouncementManage 班级公告的协作编辑、置顶与删除管理。
	ClassActionAnnouncementManage ClassAction = "announcement_manage"
	// ClassActionTimetableWrite 班级课表排课写入与批量覆盖保存。
	ClassActionTimetableWrite ClassAction = "timetable_write"
	// ClassActionLifecycleManage 班级归档、晋级与协作者增删等高敏生命周期管理。
	ClassActionLifecycleManage ClassAction = "lifecycle_manage"
)

// CanClassRolePerform 按分级权限矩阵判定指定班级角色是否具备目标操作能力。
// 采用 fail-closed 原则：未知或空角色一律返回 false。
// ClassRoleSubstitute 仅授予当日最小必要权限（只读、已发布作业只读、考勤点名、课堂行为记分），严禁授予高敏管理、批改与群发权限。
func CanClassRolePerform(role string, action ClassAction) bool {
	switch strings.TrimSpace(role) {
	case ClassRoleAdmin, ClassRoleHomeroom:
		switch action {
		case ClassActionRead,
			ClassActionAssignmentRead,
			ClassActionAttendance,
			ClassActionBehavior,
			ClassActionCommunicate,
			ClassActionNotify,
			ClassActionAnnouncementManage,
			ClassActionTimetableWrite,
			ClassActionLifecycleManage:
			return true
		default:
			return false
		}
	case ClassRoleSubjectTeacher:
		switch action {
		case ClassActionRead,
			ClassActionAssignmentRead,
			ClassActionAttendance,
			ClassActionBehavior,
			ClassActionCommunicate,
			ClassActionNotify,
			ClassActionAnnouncementManage,
			ClassActionTimetableWrite:
			return true
		default:
			return false
		}
	case ClassRoleAssistant:
		switch action {
		case ClassActionRead,
			ClassActionAssignmentRead,
			ClassActionAttendance,
			ClassActionBehavior,
			ClassActionCommunicate,
			ClassActionNotify:
			return true
		default:
			return false
		}
	case ClassRoleSubstitute:
		switch action {
		case ClassActionRead,
			ClassActionAssignmentRead,
			ClassActionAttendance,
			ClassActionBehavior:
			return true
		default:
			return false
		}
	default:
		return false
	}
}

// SchoolTodayDateSQL 返回按学校所属时区（默认 Asia/Shanghai）计算的当日 YYYY-MM-DD 标量子查询表达式。
func SchoolTodayDateSQL(schoolIDExpr string) string {
	return fmt.Sprintf(
		"COALESCE((SELECT to_char(NOW() AT TIME ZONE COALESCE(NULLIF(s_tz.timezone, ''), '%s'), 'YYYY-MM-DD') FROM schools s_tz WHERE s_tz.id = %s LIMIT 1), to_char(NOW() AT TIME ZONE '%s', 'YYYY-MM-DD'))",
		DefaultTimezone,
		schoolIDExpr,
		DefaultTimezone,
	)
}

// TeacherTodaySubstitutePredicate 构造基于 timetable_date_overrides 的当日有效代课临时访问谓词。
// 严格限定 override_type = 'substitute'、school_id、teacher_user_id 与学校当日日期，撤销或跨日即时失效。
func TeacherTodaySubstitutePredicate(classAlias, teacherParam, schoolParam string) string {
	return fmt.Sprintf(
		"EXISTS (SELECT 1 FROM timetable_date_overrides tdo WHERE tdo.class_id = %s.id AND tdo.school_id = %s AND tdo.teacher_user_id = %s AND tdo.override_type = 'substitute' AND tdo.override_date = %s)",
		classAlias,
		schoolParam,
		teacherParam,
		SchoolTodayDateSQL(schoolParam),
	)
}

// TeacherClassAccessPredicate 构造标准化的教师班级访问 SQL 布尔谓词。
// 严格绑定 school_id 实现多租户强隔离，优先使用 EXISTS 半连接命中
// idx_class_teachers_teacher 与 idx_class_teachers_class_role 索引，避免行膨胀。
// 当 includeTimetableSlots 为 true 时，额外兼容排课只读场景下的 class_timetable_slots 关联。
func TeacherClassAccessPredicate(classAlias, teacherParam, schoolParam string, includeTimetableSlots bool) string {
	var b strings.Builder
	fmt.Fprintf(&b, "(%s.school_id = %s AND (", classAlias, schoolParam)
	fmt.Fprintf(&b, "%s.homeroom_teacher_id = %s", classAlias, teacherParam)
	fmt.Fprintf(&b, " OR EXISTS (SELECT 1 FROM class_teachers ct WHERE ct.class_id = %s.id AND ct.teacher_user_id = %s)", classAlias, teacherParam)
	fmt.Fprintf(&b, " OR EXISTS (SELECT 1 FROM subjects_courses sc WHERE sc.class_id = %s.id AND sc.school_id = %s AND sc.teacher_user_id = %s)", classAlias, schoolParam, teacherParam)
	if includeTimetableSlots {
		fmt.Fprintf(&b, " OR EXISTS (SELECT 1 FROM class_timetable_slots cts WHERE cts.class_id = %s.id AND cts.school_id = %s AND cts.teacher_user_id = %s)", classAlias, schoolParam, teacherParam)
		fmt.Fprintf(&b, " OR %s", TeacherTodaySubstitutePredicate(classAlias, teacherParam, schoolParam))
	}
	b.WriteString("))")
	return b.String()
}

// TeacherClassIDExistsPredicate 构造基于 class_id 列的教师可访问班级 EXISTS 子查询谓词，
// 适用于公告等未直接 JOIN grades_classes 的外层查询。
func TeacherClassIDExistsPredicate(classIDExpr, teacherParam, schoolParam string, includeTimetableSlots bool) string {
	return fmt.Sprintf(
		"EXISTS (SELECT 1 FROM grades_classes gc_scope WHERE gc_scope.id = %s AND %s)",
		classIDExpr,
		TeacherClassAccessPredicate("gc_scope", teacherParam, schoolParam, includeTimetableSlots),
	)
}

// ClassAccessScope 是全后端唯一的班级协作者权限查询单一事实来源。
type ClassAccessScope struct {
	pool *pgxpool.Pool
}

// NewClassAccessScope 创建基于 PostgreSQL 连接池的统一班级访问辅助实例。
func NewClassAccessScope(pool *pgxpool.Pool) *ClassAccessScope {
	return &ClassAccessScope{pool: pool}
}

// ListAccessibleClassIDs 返回用户在当前学校内可访问的全部班级 ID 列表。
func (s *ClassAccessScope) ListAccessibleClassIDs(ctx context.Context, user *auth.AuthUser, includeTimetableSlots bool) ([]string, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" || strings.TrimSpace(user.SchoolID) == "" {
		return make([]string, 0), nil
	}
	if err := RequirePool(s.pool); err != nil {
		return nil, err
	}

	var (
		query string
		args  []any
	)
	switch user.Role {
	case ClassRoleAdmin:
		query = `SELECT id FROM grades_classes WHERE school_id = $1 ORDER BY id ASC`
		args = []any{user.SchoolID}
	case "teacher":
		query = `SELECT gc.id FROM grades_classes gc WHERE ` +
			TeacherClassAccessPredicate("gc", "$2", "$1", includeTimetableSlots) +
			` ORDER BY gc.id ASC`
		args = []any{user.SchoolID, user.ID}
	default:
		return make([]string, 0), nil
	}

	rows, err := s.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	ids := make([]string, 0)
	for rows.Next() {
		var cid string
		if err := rows.Scan(&cid); err != nil {
			return nil, err
		}
		ids = append(ids, cid)
	}
	return ids, rows.Err()
}

// ListTeacherClassRoles 批量查询用户对一组班级的有效角色映射（classID -> role）。
// 角色解析优先级：admin（校管）> homeroom（班主任或 class_teachers.role='homeroom'）
// > class_teachers 显式协作者角色（subject_teacher / assistant）
// > 存量 subjects_courses 授课教师（兼容映射为 subject_teacher）。
// 严格绑定 school_id，外校或无关联班级不会出现在返回映射中。
func (s *ClassAccessScope) ListTeacherClassRoles(ctx context.Context, user *auth.AuthUser, classIDs []string) (map[string]string, error) {
	roles := make(map[string]string)
	if user == nil || strings.TrimSpace(user.ID) == "" || strings.TrimSpace(user.SchoolID) == "" || len(classIDs) == 0 {
		return roles, nil
	}
	if err := RequirePool(s.pool); err != nil {
		return nil, err
	}

	switch user.Role {
	case ClassRoleAdmin:
		rows, err := s.pool.Query(
			ctx,
			`SELECT id FROM grades_classes WHERE school_id = $1 AND id = ANY($2)`,
			user.SchoolID, classIDs,
		)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var cid string
			if err := rows.Scan(&cid); err != nil {
				return nil, err
			}
			roles[cid] = ClassRoleAdmin
		}
		return roles, rows.Err()

	case "teacher":
		rows, err := s.pool.Query(
			ctx,
			`SELECT gc.id,
			        COALESCE(gc.homeroom_teacher_id, ''),
			        COALESCE((
			          SELECT ct.role
			          FROM class_teachers ct
			          WHERE ct.class_id = gc.id AND ct.teacher_user_id = $2
			          LIMIT 1
			        ), ''),
			        EXISTS (
			          SELECT 1
			          FROM subjects_courses sc
			          WHERE sc.class_id = gc.id AND sc.school_id = $1 AND sc.teacher_user_id = $2
			        ),
			        `+TeacherTodaySubstitutePredicate("gc", "$2", "$1")+`
			 FROM grades_classes gc
			 WHERE gc.school_id = $1
			   AND gc.id = ANY($3)`,
			user.SchoolID, user.ID, classIDs,
		)
		if err != nil {
			return nil, err
		}
		defer rows.Close()
		for rows.Next() {
			var (
				cid           string
				homeroomID    string
				collabRole    string
				hasCourse     bool
				hasSubstitute bool
			)
			if err := rows.Scan(&cid, &homeroomID, &collabRole, &hasCourse, &hasSubstitute); err != nil {
				return nil, err
			}
			switch {
			case homeroomID == user.ID || collabRole == ClassRoleHomeroom:
				roles[cid] = ClassRoleHomeroom
			case collabRole != "":
				roles[cid] = collabRole
			case hasCourse:
				roles[cid] = ClassRoleSubjectTeacher
			case hasSubstitute:
				roles[cid] = ClassRoleSubstitute
			}
		}
		return roles, rows.Err()

	default:
		return roles, nil
	}
}

// ListClassCollaboratorTeacherIDs 统一聚合指定班级的全部关联教师 ID（去重且按字典序排序），
// 包含班主任（homeroom_teacher_id）、class_teachers 全部协作者（homeroom / subject_teacher / assistant）
// 以及存量 subjects_courses 授课教师。当 schoolID 非空时强制校验班级归属该校。
func (s *ClassAccessScope) ListClassCollaboratorTeacherIDs(ctx context.Context, schoolID, classID string) ([]string, error) {
	if strings.TrimSpace(classID) == "" {
		return make([]string, 0), nil
	}
	if err := RequirePool(s.pool); err != nil {
		return nil, err
	}

	rows, err := s.pool.Query(
		ctx,
		`SELECT DISTINCT teacher_id FROM (
		   SELECT gc.homeroom_teacher_id AS teacher_id
		   FROM grades_classes gc
		   WHERE gc.id = $1
		     AND ($2 = '' OR gc.school_id = $2)
		     AND gc.homeroom_teacher_id IS NOT NULL
		     AND gc.homeroom_teacher_id <> ''
		   UNION
		   SELECT ct.teacher_user_id AS teacher_id
		   FROM class_teachers ct
		   JOIN grades_classes gc ON gc.id = ct.class_id
		   WHERE ct.class_id = $1
		     AND ($2 = '' OR gc.school_id = $2)
		   UNION
		   SELECT sc.teacher_user_id AS teacher_id
		   FROM subjects_courses sc
		   JOIN grades_classes gc ON gc.id = sc.class_id
		   WHERE sc.class_id = $1
		     AND sc.school_id = gc.school_id
		     AND ($2 = '' OR gc.school_id = $2)
		 ) t
		 WHERE teacher_id IS NOT NULL AND teacher_id <> ''
		 ORDER BY teacher_id ASC`,
		classID, strings.TrimSpace(schoolID),
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	ids := make([]string, 0)
	for rows.Next() {
		var tid string
		if err := rows.Scan(&tid); err != nil {
			return nil, err
		}
		ids = append(ids, tid)
	}
	return ids, rows.Err()
}

// CanTeacherReadClass 判定教师或校级管理员是否拥有指定班级的读取权限。
// 数据库异常会显式返回，绝不静默吞错。
func (s *ClassAccessScope) CanTeacherReadClass(ctx context.Context, user *auth.AuthUser, classID string, includeTimetableSlots bool) (bool, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" || strings.TrimSpace(user.SchoolID) == "" || strings.TrimSpace(classID) == "" {
		return false, nil
	}
	if err := RequirePool(s.pool); err != nil {
		return false, err
	}

	var allowed bool
	switch user.Role {
	case ClassRoleAdmin:
		err := s.pool.QueryRow(
			ctx,
			`SELECT EXISTS(SELECT 1 FROM grades_classes gc WHERE gc.id = $1 AND gc.school_id = $2)`,
			classID, user.SchoolID,
		).Scan(&allowed)
		if err != nil {
			return false, err
		}
		return allowed, nil

	case "teacher":
		query := `SELECT EXISTS(SELECT 1 FROM grades_classes gc WHERE gc.id = $1 AND ` +
			TeacherClassAccessPredicate("gc", "$3", "$2", includeTimetableSlots) + `)`
		err := s.pool.QueryRow(ctx, query, classID, user.SchoolID, user.ID).Scan(&allowed)
		if err != nil {
			return false, err
		}
		return allowed, nil

	default:
		return false, nil
	}
}

// IsTeacherOfStudentInSchool 校验教师在指定学校内是否与目标学生存在班级教学/协作关系
// （联合判定 homeroom_teacher_id、class_teachers 与存量 subjects_courses）。
func (s *ClassAccessScope) IsTeacherOfStudentInSchool(ctx context.Context, schoolID, teacherID, studentID string) (bool, error) {
	if strings.TrimSpace(schoolID) == "" || strings.TrimSpace(teacherID) == "" || strings.TrimSpace(studentID) == "" {
		return false, nil
	}
	if err := RequirePool(s.pool); err != nil {
		return false, err
	}

	query := `SELECT EXISTS(
		SELECT 1
		FROM class_enrollments ce
		JOIN grades_classes gc ON gc.id = ce.class_id
		WHERE ce.student_user_id = $1
		  AND ` + TeacherClassAccessPredicate("gc", "$2", "$3", false) + `
	)`
	var allowed bool
	if err := s.pool.QueryRow(ctx, query, studentID, teacherID, schoolID).Scan(&allowed); err != nil {
		return false, err
	}
	return allowed, nil
}

// IsTeacherOfParentInSchool 校验教师在指定学校内是否与目标家长（及其绑定子女）存在家校协作关系。
func (s *ClassAccessScope) IsTeacherOfParentInSchool(ctx context.Context, schoolID, teacherID, parentID string, studentID *string) (bool, error) {
	if strings.TrimSpace(schoolID) == "" || strings.TrimSpace(teacherID) == "" || strings.TrimSpace(parentID) == "" {
		return false, nil
	}
	if err := RequirePool(s.pool); err != nil {
		return false, err
	}

	var (
		allowed bool
		err     error
	)
	if studentID != nil && strings.TrimSpace(*studentID) != "" {
		query := `SELECT EXISTS(
			SELECT 1
			FROM parent_student_links psl
			JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
			JOIN grades_classes gc ON gc.id = ce.class_id
			WHERE psl.parent_user_id = $1
			  AND psl.student_user_id = $4
			  AND ` + TeacherClassAccessPredicate("gc", "$2", "$3", false) + `
		)`
		err = s.pool.QueryRow(ctx, query, parentID, teacherID, schoolID, strings.TrimSpace(*studentID)).Scan(&allowed)
	} else {
		query := `SELECT EXISTS(
			SELECT 1
			FROM parent_student_links psl
			JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
			JOIN grades_classes gc ON gc.id = ce.class_id
			WHERE psl.parent_user_id = $1
			  AND ` + TeacherClassAccessPredicate("gc", "$2", "$3", false) + `
		)`
		err = s.pool.QueryRow(ctx, query, parentID, teacherID, schoolID).Scan(&allowed)
	}
	if err != nil {
		return false, err
	}
	return allowed, nil
}
