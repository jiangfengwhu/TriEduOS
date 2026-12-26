package service

import (
	"context"
	"errors"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func assertAPIErrorStatus(t *testing.T, err error, wantStatus int, label string) {
	t.Helper()
	if err == nil {
		t.Fatalf("%s: expected error with status %d, got nil", label, wantStatus)
	}
	apiErr, ok := errors.AsType[*apierror.AppError](err)
	if !ok {
		t.Fatalf("%s: expected *apierror.AppError with status %d, got %T (%v)", label, wantStatus, err, err)
	}
	if apiErr.Status != wantStatus {
		t.Fatalf("%s: expected HTTP status %d, got %d (code=%s, msg=%s)", label, wantStatus, apiErr.Status, apiErr.Code, apiErr.Message)
	}
}

func TestValidateDocumentR2Key(t *testing.T) {
	teacherA := &auth.AuthUser{ID: "usr_1", Role: "teacher", SchoolID: "sch_a"}
	adminA := &auth.AuthUser{ID: "adm_1", Role: "admin", SchoolID: "sch_a"}
	emptySchool := &auth.AuthUser{ID: "usr_1", Role: "teacher", SchoolID: ""}

	cases := []struct {
		name string
		user *auth.AuthUser
		key  string
		want bool
	}{
		{"4-segment textbook-docs rejected", teacherA, "schools/sch_a/textbook-docs/unit1.pdf", false},
		{"valid 5-segment textbook-docs own scope", teacherA, "schools/sch_a/textbook-docs/usr_1/unit1.pdf", true},
		{"5-segment textbook-docs other user scope rejected for teacher", teacherA, "schools/sch_a/textbook-docs/usr_2/unit1.pdf", false},
		{"5-segment textbook-docs other scope allowed for same-school admin", adminA, "schools/sch_a/textbook-docs/usr_2/unit1.pdf", true},
		{"5-segment lesson-materials own scope", teacherA, "schools/sch_a/lesson-materials/usr_1/slides.pdf", true},
		{"5-segment lesson-materials other scope rejected for teacher", teacherA, "schools/sch_a/lesson-materials/cls_1/slides.pdf", false},
		{"cross-school rejected for teacher", teacherA, "schools/sch_b/textbook-docs/usr_1/unit1.pdf", false},
		{"cross-school rejected for admin", adminA, "schools/sch_b/textbook-docs/adm_1/unit1.pdf", false},
		{"path traversal rejected", teacherA, "schools/sch_a/textbook-docs/../sch_b/unit1.pdf", false},
		{"dot segment rejected", teacherA, "schools/sch_a/textbook-docs/./unit1.pdf", false},
		{"backslash rejected", teacherA, `schools/sch_a/textbook-docs\usr_1\unit1.pdf`, false},
		{"leading slash rejected", teacherA, "/schools/sch_a/textbook-docs/usr_1/unit1.pdf", false},
		{"empty segment rejected", teacherA, "schools/sch_a/textbook-docs//unit1.pdf", false},
		{"colon rejected", teacherA, "schools/sch_a/textbook-docs/usr_1/c:unit1.pdf", false},
		{"disallowed category messages", teacherA, "schools/sch_a/messages/usr_1/att.pdf", false},
		{"disallowed category homework", teacherA, "schools/sch_a/homework/usr_1/sub.pdf", false},
		{"legacy unprefixed key rejected", teacherA, "textbook-docs/usr_1/unit1.pdf", false},
		{"empty schoolID rejected", emptySchool, "schools/sch_a/textbook-docs/usr_1/unit1.pdf", false},
		{"nil user rejected", nil, "schools/sch_a/textbook-docs/usr_1/unit1.pdf", false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			if got := validateDocumentR2Key(tc.user, tc.key); got != tc.want {
				t.Fatalf("validateDocumentR2Key(%+v, %q) = %v, want %v", tc.user, tc.key, got, tc.want)
			}
		})
	}
}

func TestMultiTenantAndRoleAuthzGuards(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 multi-tenant authz integration tests")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	pool, err := pgxpool.New(ctx, testDSN)
	if err != nil {
		t.Fatalf("connect test db: %v", err)
	}
	defer pool.Close()

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("run migrations: %v", err)
	}

	// Unique suffix per run to keep test isolated and repeatable
	sfx := auth.NewID("mt", 6)
	schoolA := "sch_a_" + sfx
	schoolB := "sch_b_" + sfx
	classA1 := "cls_a1_" + sfx
	classA2 := "cls_a2_" + sfx
	classB1 := "cls_b1_" + sfx
	courseB1 := "crs_b1_" + sfx
	asgB1 := "asg_b1_" + sfx
	subB1 := "sub_b1_" + sfx
	msgB1 := "msg_b1_" + sfx
	slotB1 := "tt_b1_" + sfx

	adminA := &auth.AuthUser{ID: "usr_adma_" + sfx, SchoolID: schoolA, Role: "admin", DisplayName: "Admin A", DisplayNameEn: "Admin A", Email: "adma_" + sfx + "@test.edu"}
	adminB := &auth.AuthUser{ID: "usr_admb_" + sfx, SchoolID: schoolB, Role: "admin", DisplayName: "Admin B", DisplayNameEn: "Admin B", Email: "admb_" + sfx + "@test.edu"}
	teacherA1 := &auth.AuthUser{ID: "usr_ta1_" + sfx, SchoolID: schoolA, Role: "teacher", DisplayName: "Teacher A1", DisplayNameEn: "Teacher A1", Email: "ta1_" + sfx + "@test.edu"}
	teacherA2 := &auth.AuthUser{ID: "usr_ta2_" + sfx, SchoolID: schoolA, Role: "teacher", DisplayName: "Teacher A2", DisplayNameEn: "Teacher A2", Email: "ta2_" + sfx + "@test.edu"}
	teacherB1 := &auth.AuthUser{ID: "usr_tb1_" + sfx, SchoolID: schoolB, Role: "teacher", DisplayName: "Teacher B1", DisplayNameEn: "Teacher B1", Email: "tb1_" + sfx + "@test.edu"}
	studentA1 := &auth.AuthUser{ID: "usr_sa1_" + sfx, SchoolID: schoolA, Role: "student", DisplayName: "Student A1", DisplayNameEn: "Student A1", Email: "sa1_" + sfx + "@test.edu"}
	studentA2 := &auth.AuthUser{ID: "usr_sa2_" + sfx, SchoolID: schoolA, Role: "student", DisplayName: "Student A2", DisplayNameEn: "Student A2", Email: "sa2_" + sfx + "@test.edu"}
	studentB1 := &auth.AuthUser{ID: "usr_sb1_" + sfx, SchoolID: schoolB, Role: "student", DisplayName: "Student B1", DisplayNameEn: "Student B1", Email: "sb1_" + sfx + "@test.edu"}
	parentA1 := &auth.AuthUser{ID: "usr_pa1_" + sfx, SchoolID: schoolA, Role: "parent", DisplayName: "Parent A1", DisplayNameEn: "Parent A1", Email: "pa1_" + sfx + "@test.edu"}
	parentUnbound := &auth.AuthUser{ID: "usr_pub_" + sfx, SchoolID: schoolA, Role: "parent", DisplayName: "Parent Unbound", DisplayNameEn: "Parent Unbound", Email: "pub_" + sfx + "@test.edu"}
	parentB1 := &auth.AuthUser{ID: "usr_pb1_" + sfx, SchoolID: schoolB, Role: "parent", DisplayName: "Parent B1", DisplayNameEn: "Parent B1", Email: "pb1_" + sfx + "@test.edu"}
	orphanUser := &auth.AuthUser{ID: "usr_orph_" + sfx, SchoolID: "sch_missing_" + sfx, Role: "student", DisplayName: "Orphan Student", DisplayNameEn: "Orphan Student", Email: "orph_" + sfx + "@test.edu"}

	// Seed two schools, users, classes, enrollments, parent links, timetable slot, submission, message, textbook bindings
	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %q: %v", sql, err)
		}
	}

	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, '学校A', 'School A', $2), ($3, '学校B', 'School B', $4)`,
		schoolA, "SCH-A-"+sfx, schoolB, "SCH-B-"+sfx)

	for _, u := range []*auth.AuthUser{adminA, adminB, teacherA1, teacherA2, teacherB1, studentA1, studentA2, studentB1, parentA1, parentUnbound, parentB1} {
		mustExec(`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status) VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
			u.ID, u.SchoolID, u.Email, u.DisplayName, u.DisplayNameEn, u.Role)
	}

	mustExec(`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		VALUES ($1, $2, 'middle', 8, 'A校八(1)班', 'School A 8(1)', 'math', '2025-2026', $3),
		       ($4, $2, 'middle', 8, 'A校八(2)班', 'School A 8(2)', 'math', '2025-2026', $5),
		       ($6, $7, 'middle', 8, 'B校八(1)班', 'School B 8(1)', 'math', '2025-2026', $8)`,
		classA1, schoolA, teacherA1.ID, classA2, teacherA2.ID, classB1, schoolB, teacherB1.ID)

	mustExec(`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)`,
		"enr_a1_"+sfx, classA1, studentA1.ID,
		"enr_a2_"+sfx, classA2, studentA2.ID,
		"enr_b1_"+sfx, classB1, studentB1.ID)

	mustExec(`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'mother'), ($4, $5, $6, 'father')`,
		"psl_a1_"+sfx, parentA1.ID, studentA1.ID,
		"psl_b1_"+sfx, parentB1.ID, studentB1.ID)

	// School B timetable slot
	mustExec(`INSERT INTO class_timetable_slots (id, school_id, class_id, teacher_user_id, day_of_week, period_label, start_time, end_time, subject, room, note)
		VALUES ($1, $2, $3, $4, 'Mon', '第1节', '08:00', '08:45', '数学', 'B101', '')`,
		slotB1, schoolB, classB1, teacherB1.ID)

	// School B course, assignment, submission
	mustExec(`INSERT INTO subjects_courses (id, school_id, class_id, teacher_user_id, code, name_zh, name_en, stage)
		VALUES ($1, $2, $3, $4, $5, '数学', 'Math', 'middle')`,
		courseB1, schoolB, classB1, teacherB1.ID, "MATH-B-"+sfx)
	mustExec(`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, description_zh, description_en, assignment_type, due_at, max_score, status)
		VALUES ($1, $2, $3, $4, 'B校作业', 'School B HW', '描述', 'Desc', 'homework', NOW() + INTERVAL '1 day', 100, 'published')`,
		asgB1, courseB1, classB1, teacherB1.ID)
	mustExec(`INSERT INTO submissions (id, assignment_id, student_user_id, content, status, submitted_at)
		VALUES ($1, $2, $3, 'x = 2', 'submitted', NOW())`,
		subB1, asgB1, studentB1.ID)

	// School B home-school message
	mustExec(`INSERT INTO home_school_messages (id, school_id, class_id, student_user_id, sender_user_id, recipient_user_id, subject, body)
		VALUES ($1, $2, $3, $4, $5, $6, 'B校私信', 'Hello from School B')`,
		msgB1, schoolB, classB1, studentB1.ID, parentB1.ID, teacherB1.ID)

	// Pick an existing seeded textbook ID for binding tests
	var textbookID string
	if err := pool.QueryRow(ctx, `SELECT id FROM textbooks LIMIT 1`).Scan(&textbookID); err != nil {
		t.Fatalf("select seeded textbook: %v", err)
	}
	mustExec(`INSERT INTO class_textbooks (id, school_id, class_id, subject_code, subject_zh, textbook_id, bound_by_user_id, note)
		VALUES ($1, $2, $3, 'math', '数学', $4, $5, 'A1绑定'),
		       ($6, $2, $7, 'math', '数学', $4, $8, 'A2绑定'),
		       ($9, $10, $11, 'math', '数学', $4, $12, 'B1绑定')`,
		"ctb_a1_"+sfx, schoolA, classA1, textbookID, teacherA1.ID,
		"ctb_a2_"+sfx, classA2, teacherA2.ID,
		"ctb_b1_"+sfx, schoolB, classB1, teacherB1.ID)

	// Build repositories & services
	classRepo := repository.NewClassRepository(pool)
	ttRepo := repository.NewTimetableRepository(pool)
	storageAuthRepo := repository.NewStorageAuthRepository(pool)
	aiRepo := repository.NewAIRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	authRepo := repository.NewAuthRepository(pool)
	tbRepo := repository.NewTextbookRepository(pool)

	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("new local store: %v", err)
	}
	ttSvc := NewTimetableService(ttRepo, classRepo)
	storageSvc := NewStorageService(localStore, storageAuthRepo, classRepo)
	aiReg := ai.NewRegistry(config.AIConfig{DefaultProvider: "mock"}, nil)
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, localStore)
	tbSvc := NewTextbookService(tbRepo, classRepo, localStore)
	aiSvc := NewAIService(aiReg, aiRepo, classRepo, repository.NewMistakeRepository(pool), tbSvc)
	commSvc := NewCommunicationService(commRepo, classRepo, authRepo)

	// -------------------------------------------------------------------------
	// 1. Admin cross-school isolation (class_repo, timetable, storage, AI, workspace)
	// -------------------------------------------------------------------------
	t.Run("AdminCrossSchoolIsolation", func(t *testing.T) {
		if ok, err := classRepo.IsTeacherOfClass(ctx, adminA, classB1); err != nil || ok {
			t.Fatalf("IsTeacherOfClass(adminA, classB1) = (%v, %v), want (false, nil)", ok, err)
		}
		if ok, err := classRepo.IsTeacherOfClass(ctx, adminA, classA1); err != nil || !ok {
			t.Fatalf("IsTeacherOfClass(adminA, classA1) = (%v, %v), want (true, nil)", ok, err)
		}
		if ok, err := classRepo.IsTeacherOfStudent(ctx, adminA, studentB1.ID); err != nil || ok {
			t.Fatalf("IsTeacherOfStudent(adminA, studentB1) = (%v, %v), want (false, nil)", ok, err)
		}
		if ok, err := classRepo.IsTeacherOfStudent(ctx, adminA, studentA1.ID); err != nil || !ok {
			t.Fatalf("IsTeacherOfStudent(adminA, studentA1) = (%v, %v), want (true, nil)", ok, err)
		}
		if ok, err := classRepo.CanReadClass(ctx, adminA, classB1); err != nil || ok {
			t.Fatalf("CanReadClass(adminA, classB1) = (%v, %v), want (false, nil)", ok, err)
		}
		if ok, err := classRepo.CanReadClass(ctx, adminA, classA1); err != nil || !ok {
			t.Fatalf("CanReadClass(adminA, classA1) = (%v, %v), want (true, nil)", ok, err)
		}

		// Timetable cross-school blocked for adminA
		_, err := ttSvc.ListClassTimetable(ctx, adminA, classB1)
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA ListClassTimetable(classB1)")

		_, err = ttSvc.CreateTimetableSlot(ctx, adminA, classB1, CreateTimetableSlotInput{
			DayOfWeek: "Tue", StartTime: "09:00", EndTime: "09:45", Subject: "物理",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA CreateTimetableSlot(classB1)")

		newSubj := "化学"
		_, err = ttSvc.UpdateTimetableSlot(ctx, adminA, slotB1, UpdateTimetableSlotInput{Subject: &newSubj})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA UpdateTimetableSlot(slotB1)")

		err = ttSvc.DeleteTimetableSlot(ctx, adminA, slotB1)
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA DeleteTimetableSlot(slotB1)")

		_, err = ttSvc.BulkSaveTimetableSlots(ctx, adminA, TimetableBulkSaveInput{
			ReplaceClassIDs: []string{classA1, classB1},
			Slots: []BulkTimetableSlotItem{
				{ClassID: classB1, DayOfWeek: "Wed", StartTime: "10:00", EndTime: "10:45", Subject: "数学"},
			},
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA BulkSaveTimetableSlots(classB1)")

		// Same-school adminA succeeds on classA1
		if _, err := ttSvc.CreateTimetableSlot(ctx, adminA, classA1, CreateTimetableSlotInput{
			DayOfWeek: "Mon", StartTime: "08:00", EndTime: "08:45", Subject: "数学",
		}); err != nil {
			t.Fatalf("adminA CreateTimetableSlot(classA1) unexpected err: %v", err)
		}

		// Storage download cross-school blocked for adminA, same-school allowed for adminB
		objB, err := localStore.Upload(ctx, storage.UploadInput{
			SchoolID:    schoolB,
			Category:    storage.CategoryTextbookDocs,
			ScopeID:     teacherB1.ID,
			Filename:    "b_doc.txt",
			ContentType: "text/plain",
			Body:        []byte("school B secret"),
		})
		if err != nil {
			t.Fatalf("upload school B object: %v", err)
		}
		_, err = storageSvc.Download(ctx, adminA, objB.Key, "")
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA Download(schoolB object)")
		dlRes, err := storageSvc.Download(ctx, adminB, objB.Key, "")
		if err != nil {
			t.Fatalf("adminB Download(schoolB object) unexpected err: %v", err)
		}
		_ = dlRes.Body.Close()

		// AI grading, lesson plan, and message translation cross-school blocked for adminA
		_, err = aiSvc.GenerateLessonPlan(ctx, adminA, ai.GenerateLessonPlanInput{
			ClassID: classB1, Subject: "数学", Topic: "一次函数",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA GenerateLessonPlan(classB1)")

		_, err = aiSvc.GenerateSubmissionAIGrade(ctx, adminA, subB1, ai.RequestProviderConfig{Provider: "mock"})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA GenerateSubmissionAIGrade(subB1)")
		if _, err := aiSvc.GenerateSubmissionAIGrade(ctx, adminB, subB1, ai.RequestProviderConfig{Provider: "mock"}); err != nil {
			t.Fatalf("adminB GenerateSubmissionAIGrade(subB1) unexpected err: %v", err)
		}

		_, err = aiSvc.TranslateMessage(ctx, adminA, msgB1, TranslateMessageInput{
			RequestProviderConfig: ai.RequestProviderConfig{Provider: "mock"},
			TargetLocale:          "zh-CN",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA TranslateMessage(msgB1)")
		if _, err := aiSvc.TranslateMessage(ctx, adminB, msgB1, TranslateMessageInput{
			RequestProviderConfig: ai.RequestProviderConfig{Provider: "mock"},
			TargetLocale:          "zh-CN",
		}); err != nil {
			t.Fatalf("adminB TranslateMessage(msgB1) unexpected err: %v", err)
		}

		// Workspace dashboard missing school does NOT fall back to another school
		_, err = asgSvc.GetWorkspaceDashboard(ctx, orphanUser, "student", "")
		assertAPIErrorStatus(t, err, http.StatusNotFound, "orphanUser GetWorkspaceDashboard")

		dashA, err := asgSvc.GetWorkspaceDashboard(ctx, studentA1, "student", "")
		if err != nil {
			t.Fatalf("studentA1 GetWorkspaceDashboard unexpected err: %v", err)
		}
		if dashA.School.ID != schoolA || dashA.School.Name != "学校A" {
			t.Fatalf("studentA1 dashboard school = %+v, want schoolA", dashA.School)
		}
	})

	// -------------------------------------------------------------------------
	// 2. BYOD document isolation, conflict ownership & textbook bindings authz
	// -------------------------------------------------------------------------
	t.Run("BYODDocumentsAndTextbookBindingsAuthz", func(t *testing.T) {
		// Cross-school / traversal / unauthorized classId rejected
		_, err := tbSvc.RegisterAndParseDocument(ctx, teacherA1, ParseDocumentInput{
			R2Key:    "schools/" + schoolB + "/textbook-docs/evil.pdf",
			Filename: "evil.pdf",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA1 cross-school r2Key")

		_, err = tbSvc.RegisterAndParseDocument(ctx, teacherA1, ParseDocumentInput{
			R2Key:    "schools/" + schoolA + "/textbook-docs/../" + schoolB + "/evil.pdf",
			Filename: "evil.pdf",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA1 path traversal r2Key")

		_, err = tbSvc.RegisterAndParseDocument(ctx, teacherA1, ParseDocumentInput{
			R2Key:    "schools/" + schoolA + "/textbook-docs/a2.pdf",
			Filename: "a2.pdf",
			ClassID:  &classA2,
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA1 unauthorized classA2")

		// TeacherA1 registers class-scoped textbook doc with 2 chunks
		keyClassA1 := "schools/" + schoolA + "/textbook-docs/" + teacherA1.ID + "/class_a1_" + sfx + ".pdf"
		docRes, err := tbSvc.RegisterAndParseDocument(ctx, teacherA1, ParseDocumentInput{
			R2Key:      keyClassA1,
			Filename:   "class_a1.pdf",
			SourceType: "textbook",
			ClassID:    &classA1,
			PreparsedChunks: []PreparsedChunkInput{
				{PageNumber: 1, Heading: "P1", Content: "Original chunk 1"},
				{PageNumber: 2, Heading: "P2", Content: "Original chunk 2"},
			},
		})
		if err != nil {
			t.Fatalf("teacherA1 RegisterAndParseDocument failed: %v", err)
		}
		docA1 := docRes["document"].(*repository.TextbookDocumentItem)

		// TeacherA2 (same school, different uploader) tries to overwrite -> 403 and chunks preserved
		_, err = tbSvc.RegisterAndParseDocument(ctx, teacherA2, ParseDocumentInput{
			R2Key:    keyClassA1,
			Filename: "hijacked.pdf",
			PreparsedChunks: []PreparsedChunkInput{
				{PageNumber: 1, Heading: "H", Content: "Hijacked"},
			},
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA2 overwrite teacherA1 doc")

		// Verify original 2 chunks are still intact
		var chunkCount int
		if err := pool.QueryRow(ctx, `SELECT COUNT(*) FROM textbook_document_chunks WHERE document_id = $1`, docA1.ID).Scan(&chunkCount); err != nil {
			t.Fatalf("count chunks: %v", err)
		}
		if chunkCount != 2 {
			t.Fatalf("expected 2 intact chunks after rejected overwrite, got %d", chunkCount)
		}

		// Same-school adminA can overwrite
		if _, err := tbSvc.RegisterAndParseDocument(ctx, adminA, ParseDocumentInput{
			R2Key:    keyClassA1,
			Filename: "admin_updated.pdf",
			PreparsedChunks: []PreparsedChunkInput{
				{PageNumber: 1, Heading: "P1", Content: "Admin updated chunk 1"},
				{PageNumber: 2, Heading: "P2", Content: "Admin updated chunk 2"},
			},
		}); err != nil {
			t.Fatalf("adminA overwrite same-school doc unexpected err: %v", err)
		}

		// Teacher-only courseware (no classId)
		keyCourseware := "schools/" + schoolA + "/lesson-materials/" + teacherA1.ID + "/cw_" + sfx + ".pdf"
		cwRes, err := tbSvc.RegisterAndParseDocument(ctx, teacherA1, ParseDocumentInput{
			R2Key:      keyCourseware,
			Filename:   "teacher_only_cw.pdf",
			SourceType: "courseware",
			PreparsedChunks: []PreparsedChunkInput{
				{PageNumber: 1, Heading: "CW", Content: "Teacher only slides"},
			},
		})
		if err != nil {
			t.Fatalf("teacherA1 register courseware failed: %v", err)
		}
		cwDoc := cwRes["document"].(*repository.TextbookDocumentItem)

		// StudentA1 cannot view/annotate teacher-only courseware, nor see it in ListDocuments
		_, err = tbSvc.GetDocumentDetail(ctx, studentA1, cwDoc.ID)
		assertAPIErrorStatus(t, err, http.StatusForbidden, "studentA1 GetDocumentDetail(teacher courseware)")
		_, err = tbSvc.CreateAnnotation(ctx, studentA1, cwDoc.ID, CreateAnnotationInput{PageNumber: 1, NoteContent: "hi"})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "studentA1 CreateAnnotation(teacher courseware)")

		docsForStudentA1, err := tbSvc.ListDocuments(ctx, studentA1, "", "", "", []string{keyClassA1, keyCourseware})
		if err != nil {
			t.Fatalf("studentA1 ListDocuments failed: %v", err)
		}
		if len(docsForStudentA1) != 1 || docsForStudentA1[0].ID != docA1.ID {
			t.Fatalf("studentA1 ListDocuments expected only docA1, got %+v", docsForStudentA1)
		}

		// StudentA2 (other class) cannot view/annotate classA1 doc
		_, err = tbSvc.GetDocumentDetail(ctx, studentA2, docA1.ID)
		assertAPIErrorStatus(t, err, http.StatusForbidden, "studentA2 GetDocumentDetail(classA1 doc)")
		_, err = tbSvc.CreateAnnotation(ctx, studentA2, docA1.ID, CreateAnnotationInput{PageNumber: 1, NoteContent: "x"})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "studentA2 CreateAnnotation(classA1 doc)")

		// StudentA1 (enrolled in classA1) can view & annotate classA1 doc
		if _, err := tbSvc.GetDocumentDetail(ctx, studentA1, docA1.ID); err != nil {
			t.Fatalf("studentA1 GetDocumentDetail(classA1 doc) unexpected err: %v", err)
		}
		if _, err := tbSvc.CreateAnnotation(ctx, studentA1, docA1.ID, CreateAnnotationInput{PageNumber: 1, NoteContent: "good"}); err != nil {
			t.Fatalf("studentA1 CreateAnnotation(classA1 doc) unexpected err: %v", err)
		}

		// ListBindings authorization
		_, err = tbSvc.ListBindings(ctx, studentA2, "", studentA1.ID)
		assertAPIErrorStatus(t, err, http.StatusForbidden, "studentA2 ListBindings(studentA1)")

		_, err = tbSvc.ListBindings(ctx, teacherA2, "", studentA1.ID)
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA2 ListBindings(studentA1)")

		_, err = tbSvc.ListBindings(ctx, parentUnbound, "", studentA1.ID)
		assertAPIErrorStatus(t, err, http.StatusForbidden, "parentUnbound ListBindings(studentA1)")

		_, err = tbSvc.ListBindings(ctx, adminB, "", studentA1.ID)
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminB ListBindings(studentA1)")

		// Unbound parent with no params gets empty list, NOT school-wide bindings
		unboundBindings, err := tbSvc.ListBindings(ctx, parentUnbound, "", "")
		if err != nil {
			t.Fatalf("parentUnbound ListBindings() unexpected err: %v", err)
		}
		if len(unboundBindings) != 0 {
			t.Fatalf("parentUnbound ListBindings() expected 0 bindings, got %d", len(unboundBindings))
		}

		// Bound parentA1 with no params gets ONLY classA1 bindings (not classA2)
		parentA1Bindings, err := tbSvc.ListBindings(ctx, parentA1, "", "")
		if err != nil {
			t.Fatalf("parentA1 ListBindings() unexpected err: %v", err)
		}
		if len(parentA1Bindings) != 1 || parentA1Bindings[0].ClassID != classA1 {
			t.Fatalf("parentA1 ListBindings() expected only classA1 binding, got %+v", parentA1Bindings)
		}

		// Legitimate callers for studentA1
		for _, caller := range []*auth.AuthUser{studentA1, parentA1, teacherA1, adminA} {
			list, err := tbSvc.ListBindings(ctx, caller, "", studentA1.ID)
			if err != nil {
				t.Fatalf("%s ListBindings(studentA1) unexpected err: %v", caller.Role, err)
			}
			if len(list) != 1 || list[0].ClassID != classA1 {
				t.Fatalf("%s ListBindings(studentA1) expected classA1 binding, got %+v", caller.Role, list)
			}
		}
	})

	// -------------------------------------------------------------------------
	// 3. Direct message same-school/relationship checks & announcement broadcast guard
	// -------------------------------------------------------------------------
	t.Run("DirectMessagesAndAnnouncementsAuthz", func(t *testing.T) {
		// Cross-school direct messages rejected
		_, err := commSvc.SendDirectMessage(ctx, teacherA1, DirectMessageInput{
			RecipientID: teacherB1.ID, Subject: "Hi", Body: "Cross school",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA1 -> teacherB1")

		_, err = commSvc.SendDirectMessage(ctx, adminA, DirectMessageInput{
			RecipientID: teacherB1.ID, Subject: "Hi", Body: "Admin cross school",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA -> teacherB1")

		// Same-school unrelated roles rejected
		_, err = commSvc.SendDirectMessage(ctx, studentA1, DirectMessageInput{
			RecipientID: teacherA2.ID, Subject: "Hi", Body: "Not my teacher",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "studentA1 -> unrelated teacherA2")

		_, err = commSvc.SendDirectMessage(ctx, studentA1, DirectMessageInput{
			RecipientID: studentA2.ID, Subject: "Hi", Body: "Student to student",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "studentA1 -> studentA2")

		_, err = commSvc.SendDirectMessage(ctx, parentA1, DirectMessageInput{
			RecipientID: teacherA2.ID, Subject: "Hi", Body: "Not child's teacher",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "parentA1 -> unrelated teacherA2")

		_, err = commSvc.SendDirectMessage(ctx, parentUnbound, DirectMessageInput{
			RecipientID: teacherA1.ID, Subject: "Hi", Body: "Unbound parent",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "parentUnbound -> teacherA1")

		_, err = commSvc.SendDirectMessage(ctx, teacherA2, DirectMessageInput{
			RecipientID: studentA1.ID, Subject: "Hi", Body: "Not my student",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA2 -> unrelated studentA1")

		_, err = commSvc.SendDirectMessage(ctx, teacherA2, DirectMessageInput{
			RecipientID: parentA1.ID, Subject: "Hi", Body: "Not my student's parent",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA2 -> unrelated parentA1")

		// Legitimate same-school direct messages succeed
		validMsgs := []struct {
			name      string
			sender    *auth.AuthUser
			recipient *auth.AuthUser
			studentID *string
		}{
			{"adminA -> parentA1", adminA, parentA1, nil},
			{"parentA1 -> adminA", parentA1, adminA, nil},
			{"teacherA1 -> colleague teacherA2", teacherA1, teacherA2, nil},
			{"teacherA1 -> studentA1", teacherA1, studentA1, &studentA1.ID},
			{"teacherA1 -> parentA1", teacherA1, parentA1, &studentA1.ID},
			{"studentA1 -> teacherA1", studentA1, teacherA1, nil},
			{"parentA1 -> teacherA1", parentA1, teacherA1, &studentA1.ID},
		}
		for _, tc := range validMsgs {
			if _, err := commSvc.SendDirectMessage(ctx, tc.sender, DirectMessageInput{
				RecipientID: tc.recipient.ID,
				StudentID:   tc.studentID,
				Subject:     "合法私信",
				Body:        tc.name,
			}); err != nil {
				t.Fatalf("expected valid direct message %s to succeed, got err: %v", tc.name, err)
			}
		}

		// Announcement broadcast guard
		_, err = commSvc.CreateAnnouncement(ctx, teacherA1, CreateAnnouncementInput{
			ClassID: nil, TitleZh: "全校公告", BodyZh: "普通教师越权广播",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA1 nil classId announcement")

		emptyCID := "   "
		_, err = commSvc.CreateAnnouncement(ctx, teacherA1, CreateAnnouncementInput{
			ClassID: &emptyCID, TitleZh: "全校公告", BodyZh: "普通教师空字符串广播",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA1 empty classId announcement")

		_, err = commSvc.CreateAnnouncement(ctx, teacherA1, CreateAnnouncementInput{
			ClassID: &classA2, TitleZh: "他班公告", BodyZh: "越权班级",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "teacherA1 classA2 announcement")

		_, err = commSvc.CreateAnnouncement(ctx, adminA, CreateAnnouncementInput{
			ClassID: &classB1, TitleZh: "他校公告", BodyZh: "管理员跨校班级",
		})
		assertAPIErrorStatus(t, err, http.StatusForbidden, "adminA classB1 announcement")

		// Legitimate announcements succeed
		if _, err := commSvc.CreateAnnouncement(ctx, teacherA1, CreateAnnouncementInput{
			ClassID: &classA1, TitleZh: "本班公告", BodyZh: "合法班级公告",
		}); err != nil {
			t.Fatalf("teacherA1 classA1 announcement unexpected err: %v", err)
		}
		if _, err := commSvc.CreateAnnouncement(ctx, adminA, CreateAnnouncementInput{
			ClassID: nil, TitleZh: "本校全校公告", BodyZh: "合法管理员全校广播",
		}); err != nil {
			t.Fatalf("adminA school-wide announcement unexpected err: %v", err)
		}
	})

	// -------------------------------------------------------------------------
	// 4. Cross-school class invite code, parent link code, and legacy dirty data defense-in-depth
	// -------------------------------------------------------------------------
	t.Run("CrossSchoolInviteAndParentLinkIsolation", func(t *testing.T) {
		classSvc := NewClassService(classRepo)
		authSvc := NewAuthService(authRepo, classRepo)
		behaviorRepo := repository.NewBehaviorRepository(pool)
		behaviorSvc := NewBehaviorService(behaviorRepo, classRepo, repository.NewAttendanceRepository(pool), authRepo)

		studentA3 := &auth.AuthUser{ID: "usr_sa3_" + sfx, SchoolID: schoolA, Role: "student", DisplayName: "Student A3", DisplayNameEn: "Student A3", Email: "sa3_" + sfx + "@test.edu"}
		studentB2 := &auth.AuthUser{ID: "usr_sb2_" + sfx, SchoolID: schoolB, Role: "student", DisplayName: "Student B2", DisplayNameEn: "Student B2", Email: "sb2_" + sfx + "@test.edu"}
		parentA2 := &auth.AuthUser{ID: "usr_pa2_" + sfx, SchoolID: schoolA, Role: "parent", DisplayName: "Parent A2", DisplayNameEn: "Parent A2", Email: "pa2_" + sfx + "@test.edu"}
		for _, u := range []*auth.AuthUser{studentA3, studentB2, parentA2} {
			mustExec(`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status) VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
				u.ID, u.SchoolID, u.Email, u.DisplayName, u.DisplayNameEn, u.Role)
		}
		mustExec(`INSERT INTO role_profiles (id, user_id, role, class_id) VALUES ($1, $2, 'student', NULL), ($3, $4, 'student', NULL)`,
			"prf_sa3_"+sfx, studentA3.ID, "prf_sb2_"+sfx, studentB2.ID)

		// Active invite code for classA1
		activeCodeA := strings.ToUpper("INV" + sfx)
		inviteA1ID := "inv_a1_" + sfx
		mustExec(`INSERT INTO class_invite_codes (id, class_id, code, created_by, is_active, use_count) VALUES ($1, $2, $3, $4, 1, 0)`,
			inviteA1ID, classA1, activeCodeA, teacherA1.ID)

		// Archived class in schoolA with an inactive invite code
		classAArchived := "cls_a_arch_" + sfx
		archivedCodeA := strings.ToUpper("ARC" + sfx)
		mustExec(`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id, archived_at)
			VALUES ($1, $2, 'middle', 8, 'A校归档班', 'School A Archived', 'math', '2024-2025', $3, NOW())`,
			classAArchived, schoolA, teacherA1.ID)
		mustExec(`INSERT INTO class_invite_codes (id, class_id, code, created_by, is_active, use_count) VALUES ($1, $2, $3, $4, 0, 0)`,
			"inv_arch_"+sfx, classAArchived, archivedCodeA, teacherA1.ID)

		// 4.1 Cross-school student using School A active invite code -> 404 INVALID_INVITE_CODE, zero DB mutations
		_, err := classSvc.JoinClassByCode(ctx, studentB2, activeCodeA)
		assertAppError(t, err, http.StatusNotFound, "INVALID_INVITE_CODE")

		var useCount int
		if qErr := pool.QueryRow(ctx, `SELECT use_count FROM class_invite_codes WHERE id = $1`, inviteA1ID).Scan(&useCount); qErr != nil || useCount != 0 {
			t.Fatalf("expected invite use_count=0 after cross-school attempt, got count=%d err=%v", useCount, qErr)
		}
		var enrollCount int
		if qErr := pool.QueryRow(ctx, `SELECT COUNT(*) FROM class_enrollments WHERE class_id = $1 AND student_user_id = $2`, classA1, studentB2.ID).Scan(&enrollCount); qErr != nil || enrollCount != 0 {
			t.Fatalf("expected 0 cross-school enrollments, got %d err=%v", enrollCount, qErr)
		}
		var profileClassID *string
		if qErr := pool.QueryRow(ctx, `SELECT class_id FROM role_profiles WHERE user_id = $1`, studentB2.ID).Scan(&profileClassID); qErr != nil || profileClassID != nil {
			t.Fatalf("expected studentB2 role_profiles.class_id to remain NULL, got %v err=%v", profileClassID, qErr)
		}

		// 4.2 Cross-school student using School A archived invite code -> 404 INVALID_INVITE_CODE (no archived oracle)
		_, err = classSvc.JoinClassByCode(ctx, studentB2, archivedCodeA)
		assertAppError(t, err, http.StatusNotFound, "INVALID_INVITE_CODE")
		// Same-school student still sees 400 CLASS_ARCHIVED
		_, err = classSvc.JoinClassByCode(ctx, studentA3, archivedCodeA)
		assertAppError(t, err, http.StatusBadRequest, "CLASS_ARCHIVED")

		// 4.3 Direct repository EnrollStudentByInvite defense-in-depth rejects cross-school enrollment
		if _, repoErr := classRepo.EnrollStudentByInvite(ctx, auth.NewID("enr", 8), classA1, studentB2.ID, inviteA1ID, activeCodeA); !errors.Is(repoErr, repository.ErrCrossSchoolEnrollment) {
			t.Fatalf("expected ErrCrossSchoolEnrollment from repo, got %v", repoErr)
		}

		// 4.4 Same-school student joining classA1 succeeds normally
		joinRes, err := classSvc.JoinClassByCode(ctx, studentA3, activeCodeA)
		if err != nil || joinRes == nil || joinRes.SchoolClass.ID != classA1 {
			t.Fatalf("same-school studentA3 JoinClassByCode expected success, got res=%+v err=%v", joinRes, err)
		}

		// 4.5 Cross-school parent redeeming School A student's parent link code -> 404 INVALID_LINK_CODE, zero DB mutations
		linkCodeInfo, err := authSvc.CreateParentLinkCode(ctx, studentA1, studentA1.ID, 2)
		if err != nil {
			t.Fatalf("CreateParentLinkCode(studentA1) err: %v", err)
		}
		_, err = authSvc.RedeemParentLinkCode(ctx, parentB1, linkCodeInfo.Code, "father")
		assertAppError(t, err, http.StatusNotFound, "INVALID_LINK_CODE")

		var plcUseCount, plcIsUsed int
		if qErr := pool.QueryRow(ctx, `SELECT use_count, is_used FROM parent_link_codes WHERE id = $1`, linkCodeInfo.ID).Scan(&plcUseCount, &plcIsUsed); qErr != nil || plcUseCount != 0 || plcIsUsed != 0 {
			t.Fatalf("expected parent link code untouched (use_count=0, is_used=0), got (%d, %d) err=%v", plcUseCount, plcIsUsed, qErr)
		}
		var crossLinkCnt int
		if qErr := pool.QueryRow(ctx, `SELECT COUNT(*) FROM parent_student_links WHERE parent_user_id = $1 AND student_user_id = $2`, parentB1.ID, studentA1.ID).Scan(&crossLinkCnt); qErr != nil || crossLinkCnt != 0 {
			t.Fatalf("expected 0 cross-school parent_student_links, got %d err=%v", crossLinkCnt, qErr)
		}

		// 4.6 Direct repository RedeemParentLinkCode defense-in-depth rejects cross-school link
		if repoErr := authRepo.RedeemParentLinkCode(ctx, auth.NewID("psl", 8), linkCodeInfo.ID, parentB1.ID, studentA1.ID, "father", time.Now().UTC()); !errors.Is(repoErr, repository.ErrParentLinkCrossSchool) {
			t.Fatalf("expected ErrParentLinkCrossSchool from repo, got %v", repoErr)
		}

		// 4.7 Same-school parent redeeming School A student's parent link code succeeds normally
		linkedChild, err := authSvc.RedeemParentLinkCode(ctx, parentA2, linkCodeInfo.Code, "mother")
		if err != nil || linkedChild == nil || linkedChild.StudentID != studentA1.ID {
			t.Fatalf("same-school parentA2 RedeemParentLinkCode expected success, got child=%+v err=%v", linkedChild, err)
		}

		// 4.8 Legacy dirty cross-school parent_student_links record is filtered out in ListLinkedChildren & blocked in ListParentChildBehavior
		mustExec(`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'guardian')`,
			"psl_dirty_"+sfx, parentB1.ID, studentA1.ID)
		mustExec(`INSERT INTO classroom_behavior_logs (id, school_id, class_id, student_user_id, teacher_user_id, category, label_zh, label_en, delta)
			VALUES ($1, $2, $3, $4, $5, 'positive', '课堂积极', 'Active', 2)`,
			"beh_a1_"+sfx, schoolA, classA1, studentA1.ID, teacherA1.ID)

		childrenB1, err := authRepo.ListLinkedChildren(ctx, parentB1.ID)
		if err != nil {
			t.Fatalf("ListLinkedChildren(parentB1) err: %v", err)
		}
		for _, ch := range childrenB1 {
			if ch.StudentID == studentA1.ID {
				t.Fatalf("legacy cross-school studentA1 must be filtered out of parentB1 ListLinkedChildren")
			}
		}
		if linked, lErr := authRepo.IsParentLinkedToStudent(ctx, parentB1.ID, studentA1.ID); lErr != nil || linked {
			t.Fatalf("expected IsParentLinkedToStudent(parentB1, studentA1)=false for cross-school dirty link, got (%v, %v)", linked, lErr)
		}
		_, err = behaviorSvc.ListParentChildBehavior(ctx, parentB1, studentA1.ID, 20)
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		// Even with legacy dirty link present, repo RedeemParentLinkCode must reject instead of taking idempotent branch
		if repoErr := authRepo.RedeemParentLinkCode(ctx, auth.NewID("psl", 8), linkCodeInfo.ID, parentB1.ID, studentA1.ID, "father", time.Now().UTC()); !errors.Is(repoErr, repository.ErrParentLinkCrossSchool) {
			t.Fatalf("expected ErrParentLinkCrossSchool even when dirty link exists, got %v", repoErr)
		}
	})

	// -------------------------------------------------------------------------
	// 5. Wave 28 write-endpoint authorization guards (timetable teacherUserId,
	//    UpdateLessonPlan target classId, SubmitDocumentOCRPage writer, KG/OER adminOnly)
	// -------------------------------------------------------------------------
	t.Run("Wave28WriteEndpointAuthz", func(t *testing.T) {
		// 5.1 Timetable teacherUserId validation: reject cross-school user & same-school non-teacher
		_, err := ttSvc.CreateTimetableSlot(ctx, teacherA1, classA1, CreateTimetableSlotInput{
			TeacherUserID: teacherB1.ID,
			DayOfWeek:     "Wed",
			StartTime:     "08:00",
			EndTime:       "08:45",
			Subject:       "数学",
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		_, err = ttSvc.CreateTimetableSlot(ctx, teacherA1, classA1, CreateTimetableSlotInput{
			TeacherUserID: studentA1.ID,
			DayOfWeek:     "Wed",
			StartTime:     "08:00",
			EndTime:       "08:45",
			Subject:       "数学",
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		// Valid same-school teacher succeeds
		createdSlot, err := ttSvc.CreateTimetableSlot(ctx, teacherA1, classA1, CreateTimetableSlotInput{
			TeacherUserID: teacherA2.ID,
			DayOfWeek:     "Wed",
			StartTime:     "08:00",
			EndTime:       "08:45",
			Subject:       "数学",
		})
		if err != nil || createdSlot == nil {
			t.Fatalf("CreateTimetableSlot with same-school teacherA2 failed: %v", err)
		}

		// UpdateTimetableSlot rejects cross-school teacher and student
		crossTeacherID := teacherB1.ID
		_, err = ttSvc.UpdateTimetableSlot(ctx, teacherA1, createdSlot.ID, UpdateTimetableSlotInput{
			TeacherUserID: &crossTeacherID,
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		studentID := studentA1.ID
		_, err = ttSvc.UpdateTimetableSlot(ctx, teacherA1, createdSlot.ID, UpdateTimetableSlotInput{
			TeacherUserID: &studentID,
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		// BulkSaveTimetableSlots rejects batch containing cross-school teacher
		_, err = ttSvc.BulkSaveTimetableSlots(ctx, teacherA1, TimetableBulkSaveInput{
			ReplaceClassIDs: []string{classA1},
			Slots: []BulkTimetableSlotItem{
				{
					ClassID:       classA1,
					TeacherUserID: teacherA1.ID,
					DayOfWeek:     "Thu",
					StartTime:     "08:00",
					EndTime:       "08:45",
					Subject:       "数学",
				},
				{
					ClassID:       classA1,
					TeacherUserID: teacherB1.ID,
					DayOfWeek:     "Thu",
					StartTime:     "09:00",
					EndTime:       "09:45",
					Subject:       "物理",
				},
			},
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		// CreateTimetableDateOverride rejects cross-school teacher for both substitute and cancelled
		_, err = ttSvc.CreateTimetableDateOverride(ctx, teacherA1, classA1, CreateTimetableDateOverrideInput{
			OverrideDate:  "2026-09-02",
			OverrideType:  "substitute",
			TeacherUserID: teacherB1.ID,
			StartTime:     "10:00",
			EndTime:       "10:45",
			Subject:       "数学",
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		_, err = ttSvc.CreateTimetableDateOverride(ctx, teacherA1, classA1, CreateTimetableDateOverrideInput{
			OverrideDate:  "2026-09-02",
			OverrideType:  "cancelled",
			TeacherUserID: teacherB1.ID,
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		// Cancelled override with empty teacherUserId succeeds
		if ov, err := ttSvc.CreateTimetableDateOverride(ctx, teacherA1, classA1, CreateTimetableDateOverrideInput{
			OverrideDate: "2026-09-03",
			OverrideType: "cancelled",
			Reason:       "运动会停课",
		}); err != nil || ov == nil {
			t.Fatalf("cancelled override with empty teacherUserId expected success, got ov=%+v err=%v", ov, err)
		}

		// 5.2 UpdateLessonPlan target classId authorization & unbind normalization
		lpClassA1 := classA1
		lp, err := asgSvc.CreateLessonPlan(ctx, teacherA1, LessonPlanInput{
			ClassID: &lpClassA1,
			Subject: "数学",
			Topic:   "一次函数",
		})
		if err != nil || lp == nil {
			t.Fatalf("CreateLessonPlan(teacherA1, classA1) failed: %v", err)
		}

		// Reassign to same-school unmanaged classA2 -> 403
		lpClassA2 := classA2
		_, err = asgSvc.UpdateLessonPlan(ctx, teacherA1, lp.ID, LessonPlanInput{ClassID: &lpClassA2})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		// Reassign to cross-school classB1 -> 403
		lpClassB1 := classB1
		_, err = asgSvc.UpdateLessonPlan(ctx, teacherA1, lp.ID, LessonPlanInput{ClassID: &lpClassB1})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		// Empty string normalizes to nil (unbind class)
		emptyClass := "   "
		unboundLP, err := asgSvc.UpdateLessonPlan(ctx, teacherA1, lp.ID, LessonPlanInput{ClassID: &emptyClass})
		if err != nil || unboundLP == nil || unboundLP.ClassID != nil {
			t.Fatalf("UpdateLessonPlan empty classId expected nil binding, got lp=%+v err=%v", unboundLP, err)
		}

		// Reassign back to managed classA1 succeeds
		reboundLP, err := asgSvc.UpdateLessonPlan(ctx, teacherA1, lp.ID, LessonPlanInput{ClassID: &lpClassA1})
		if err != nil || reboundLP == nil || reboundLP.ClassID == nil || *reboundLP.ClassID != classA1 {
			t.Fatalf("UpdateLessonPlan managed classA1 expected success, got lp=%+v err=%v", reboundLP, err)
		}

		// 5.3 SubmitDocumentOCRPage write authorization (uploader or same-school admin only; no builtin)
		docA1ID := "doc_w28_" + sfx
		mustExec(`INSERT INTO textbook_documents (id, school_id, uploader_user_id, textbook_id, filename, r2_key, mime_type, file_size, source_type, parse_status)
			VALUES ($1, $2, $3, $4, 'a1.pdf', $5, 'application/pdf', 1024, 'textbook', 'ready')`,
			docA1ID, schoolA, teacherA1.ID, textbookID, "schools/"+schoolA+"/textbook-docs/"+teacherA1.ID+"/a1.pdf")

		// Same-school non-uploader teacherA2 -> 403
		_, err = aiSvc.SubmitDocumentOCRPage(ctx, teacherA2, docA1ID, SubmitOCRPageInput{
			PageNumber:    1,
			ExtractedText: "unauthorized overwrite",
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		// Cross-school teacherB1 -> 403
		_, err = aiSvc.SubmitDocumentOCRPage(ctx, teacherB1, docA1ID, SubmitOCRPageInput{
			PageNumber:    1,
			ExtractedText: "cross-school overwrite",
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		// Uploader teacherA1 -> succeeds
		if _, err := aiSvc.SubmitDocumentOCRPage(ctx, teacherA1, docA1ID, SubmitOCRPageInput{
			PageNumber:    1,
			ExtractedText: "owner ocr text",
		}); err != nil {
			t.Fatalf("SubmitDocumentOCRPage(uploader teacherA1) expected success, got %v", err)
		}

		// Same-school adminA -> succeeds
		if _, err := aiSvc.SubmitDocumentOCRPage(ctx, adminA, docA1ID, SubmitOCRPageInput{
			PageNumber:    2,
			ExtractedText: "admin ocr text",
		}); err != nil {
			t.Fatalf("SubmitDocumentOCRPage(same-school adminA) expected success, got %v", err)
		}

		// Built-in textbook document -> 403 even for admin
		docBuiltinID := "doc_bi_" + sfx
		mustExec(`INSERT INTO textbook_documents (id, school_id, uploader_user_id, textbook_id, filename, r2_key, mime_type, file_size, source_type, parse_status)
			VALUES ($1, $2, $3, $4, 'builtin.pdf', $5, 'application/pdf', 2048, 'textbook', 'ready')`,
			docBuiltinID, schoolA, adminA.ID, textbookID, storage.BuiltinTextbookPrefix+textbookID+".pdf")
		_, err = aiSvc.SubmitDocumentOCRPage(ctx, adminA, docBuiltinID, SubmitOCRPageInput{
			PageNumber:    1,
			ExtractedText: "overwrite builtin",
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		// 5.4 Knowledge graph edge & OER import service-level admin-only defense-in-depth
		_, err = tbSvc.CreateKnowledgeEdge(ctx, teacherA1, CreateKnowledgeEdgeInput{
			SourceNodeID: "node_a",
			TargetNodeID: "node_b",
			RelationType: "prerequisite",
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")

		_, err = tbSvc.ImportOERSource(ctx, teacherA1, ImportOERSourceInput{
			Name:           "Teacher OER",
			CodeLicense:    "MIT",
			ContentLicense: "CC-BY-4.0",
		})
		assertAppError(t, err, http.StatusForbidden, "FORBIDDEN")
	})
}
