package service

import (
	"bytes"
	"context"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type fakeAttachmentBindingFinder struct {
	bindings     map[string][]repository.AttachmentBinding
	classSchools map[string]string
}

func (f *fakeAttachmentBindingFinder) FindAttachmentBindingsByKey(_ context.Context, key string) ([]repository.AttachmentBinding, error) {
	if f == nil || f.bindings == nil {
		return nil, nil
	}
	return f.bindings[key], nil
}

func (f *fakeAttachmentBindingFinder) IsClassInSchool(_ context.Context, classID, schoolID string) (bool, error) {
	if f == nil || f.classSchools == nil {
		return false, nil
	}
	return f.classSchools[classID] == schoolID, nil
}

func TestValidateAttachmentKeyForWrite_AllSixModulesSecurityMatrix(t *testing.T) {
	ctx := context.Background()

	teacher1 := &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: "sch_a"}
	teacher2 := &auth.AuthUser{ID: "tch_2", Role: "teacher", SchoolID: "sch_a"}
	student1 := &auth.AuthUser{ID: "stu_1", Role: "student", SchoolID: "sch_a"}
	student2 := &auth.AuthUser{ID: "stu_2", Role: "student", SchoolID: "sch_a"}
	parent1 := &auth.AuthUser{ID: "par_1", Role: "parent", SchoolID: "sch_a"}
	parent2 := &auth.AuthUser{ID: "par_2", Role: "parent", SchoolID: "sch_a"}
	adminA := &auth.AuthUser{ID: "adm_1", Role: "admin", SchoolID: "sch_a"}

	draftAsgKey := "schools/sch_a/homework/tch_1/draft-exam.pdf"
	stu2SubKey := "schools/sch_a/homework/stu_2/sub2.pdf"
	stu1OwnSubKey := "schools/sch_a/homework/stu_1/sub1.pdf"
	tch1OwnHwKey := "schools/sch_a/homework/tch_1/prompt.pdf"
	tch1LessonKey := "schools/sch_a/lesson-materials/tch_1/slides.pdf"
	cls1LessonKey := "schools/sch_a/lesson-materials/cls_1/class-slides.pdf"
	tch2LessonKey := "schools/sch_a/lesson-materials/tch_2/other-slides.pdf"
	tch1AnnKey := "schools/sch_a/announcements/tch_1/notice.pdf"
	tch2AnnKey := "schools/sch_a/announcements/tch_2/notice2.pdf"
	par1MsgKey := "schools/sch_a/messages/par_1/msg1.pdf"
	par2MsgKey := "schools/sch_a/messages/par_2/msg2.pdf"
	par1LeaveKey := "schools/sch_a/leave-attachments/par_1/note.pdf"
	par2LeaveKey := "schools/sch_a/leave-attachments/par_2/note2.pdf"
	tch1DocKey := "schools/sch_a/textbook-docs/tch_1/doc1.pdf"
	tch2DocKey := "schools/sch_a/textbook-docs/tch_2/doc2.pdf"

	finder := &fakeAttachmentBindingFinder{
		bindings: map[string][]repository.AttachmentBinding{
			draftAsgKey: {
				{EntityType: repository.AttachmentEntityAssignment, EntityID: "asg_draft", OwnerUserID: teacher1.ID, SchoolID: "sch_a"},
			},
			stu2SubKey: {
				{EntityType: repository.AttachmentEntitySubmission, EntityID: "sub_2", OwnerUserID: student2.ID, SchoolID: "sch_a"},
			},
			tch1OwnHwKey: {
				{EntityType: repository.AttachmentEntityAssignment, EntityID: "asg_cls1", OwnerUserID: teacher1.ID, SchoolID: "sch_a"},
			},
			tch1LessonKey: {
				{EntityType: repository.AttachmentEntityTextbookDocument, EntityID: "doc_cw1", OwnerUserID: teacher1.ID, SchoolID: "sch_a"},
			},
			tch2LessonKey: {
				{EntityType: repository.AttachmentEntityLessonPlan, EntityID: "lp_2", OwnerUserID: teacher2.ID, SchoolID: "sch_a"},
			},
			tch2AnnKey: {
				{EntityType: repository.AttachmentEntityAnnouncement, EntityID: "ann_2", OwnerUserID: teacher2.ID, SchoolID: "sch_a"},
			},
			par2MsgKey: {
				{EntityType: repository.AttachmentEntityMessage, EntityID: "msg_2", OwnerUserID: parent2.ID, SchoolID: "sch_a"},
			},
			par2LeaveKey: {
				{EntityType: repository.AttachmentEntityLeaveRequest, EntityID: "lv_2", OwnerUserID: parent2.ID, SchoolID: "sch_a"},
			},
			tch2DocKey: {
				{EntityType: repository.AttachmentEntityTextbookDocument, EntityID: "doc_2", OwnerUserID: teacher2.ID, SchoolID: "sch_a"},
			},
		},
		classSchools: map[string]string{
			"cls_1": "sch_a",
			"cls_2": "sch_a",
		},
	}

	classAuth := &fakeClassAuthChecker{
		teacherClasses: map[string]bool{
			"tch_1:cls_1": true,
			"tch_2:cls_2": true,
		},
	}

	// 1. Submission module: blocks teacher draft assignment key, another student's submission key,
	// cross-school key, wrong category, and allows student's own canonical homework key.
	t.Run("Submission_BlocksInjectionAndAllowsOwnKey", func(t *testing.T) {
		basePolicy := attachmentWritePolicy{
			User:              student1,
			AllowedCategories: []storage.Category{storage.CategoryHomework},
			EntityType:        repository.AttachmentEntitySubmission,
			Finder:            finder,
		}
		// Injecting teacher draft assignment key -> 403
		_, err := validateAttachmentKeyForWrite(ctx, draftAsgKey, basePolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Injecting another student's submission key -> 403
		_, err = validateAttachmentKeyForWrite(ctx, stu2SubKey, basePolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Cross-school key -> 403
		_, err = validateAttachmentKeyForWrite(ctx, "schools/sch_b/homework/stu_1/sub1.pdf", basePolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Wrong category -> 400
		_, err = validateAttachmentKeyForWrite(ctx, "schools/sch_a/messages/stu_1/sub1.pdf", basePolicy)
		assertAPIStatus(t, err, 400, "VALIDATION_ERROR")

		// Path traversal -> 400
		_, err = validateAttachmentKeyForWrite(ctx, "schools/sch_a/homework/stu_1/../tch_1/draft-exam.pdf", basePolicy)
		assertAPIStatus(t, err, 400, "VALIDATION_ERROR")

		// Same key already bound to an assignment even if scopeID somehow matched student1 -> 403
		finder.bindings[stu1OwnSubKey] = []repository.AttachmentBinding{
			{EntityType: repository.AttachmentEntityAssignment, EntityID: "asg_x", OwnerUserID: teacher1.ID, SchoolID: "sch_a"},
		}
		_, err = validateAttachmentKeyForWrite(ctx, stu1OwnSubKey, basePolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")
		delete(finder.bindings, stu1OwnSubKey)

		// Own canonical homework key -> OK
		got, err := validateAttachmentKeyForWrite(ctx, stu1OwnSubKey, basePolicy)
		if err != nil || got != stu1OwnSubKey {
			t.Fatalf("expected student own homework key to succeed, got (%q, %v)", got, err)
		}
	})

	// 2. Assignment module: allows same-teacher multi-class reuse & legacy update preservation,
	// blocks cross-school, other teacher's key, and submission-occupied key.
	t.Run("Assignment_AllowsMultiClassReuseAndLegacyUpdate", func(t *testing.T) {
		createPolicy := attachmentWritePolicy{
			User:                teacher1,
			AllowedCategories:   []storage.Category{storage.CategoryHomework},
			EntityType:          repository.AttachmentEntityAssignment,
			AllowSameOwnerReuse: true,
			Finder:              finder,
		}
		// Same teacher reusing own assignment attachment across multiple classes -> OK
		got, err := validateAttachmentKeyForWrite(ctx, tch1OwnHwKey, createPolicy)
		if err != nil || got != tch1OwnHwKey {
			t.Fatalf("expected same teacher multi-class reuse to succeed, got (%q, %v)", got, err)
		}

		// Another teacher trying to reuse teacher1's key -> 403
		otherTeacherPolicy := createPolicy
		otherTeacherPolicy.User = teacher2
		_, err = validateAttachmentKeyForWrite(ctx, tch1OwnHwKey, otherTeacherPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Cross-school key -> 403
		_, err = validateAttachmentKeyForWrite(ctx, "schools/sch_b/homework/tch_1/prompt.pdf", createPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Update preserving legacy key with old non-user scopeID -> OK
		legacyKey := "schools/sch_a/homework/crs_math_8a/legacy-prompt.pdf"
		updatePolicy := createPolicy
		updatePolicy.EntityID = "asg_legacy"
		updatePolicy.ExistingKeys = []string{legacyKey}
		got, err = validateAttachmentKeyForWrite(ctx, legacyKey, updatePolicy)
		if err != nil || got != legacyKey {
			t.Fatalf("expected unchanged legacy key on update to succeed, got (%q, %v)", got, err)
		}

		// Update switching to another teacher's key -> 403
		_, err = validateAttachmentKeyForWrite(ctx, "schools/sch_a/homework/tch_2/stolen.pdf", updatePolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	})

	// 3. LessonPlan module: allows own prefix, verified class scope, and own courseware in textbook_documents;
	// rejects other teacher's prefix, unauthorized class scope, and cross-school.
	t.Run("LessonPlan_OwnershipAndClassScope", func(t *testing.T) {
		lpPolicy := attachmentWritePolicy{
			User:                      teacher1,
			AllowedCategories:         []storage.Category{storage.CategoryLessonMaterials},
			EntityType:                repository.AttachmentEntityLessonPlan,
			AllowSameOwnerReuse:       true,
			AllowCrossEntitySameOwner: []repository.AttachmentEntityType{repository.AttachmentEntityTextbookDocument},
			AllowClassScopeMatch:      true,
			Finder:                    finder,
			ClassAuth:                 classAuth,
		}
		// Own courseware already registered in textbook_documents -> OK
		if _, err := validateAttachmentKeyForWrite(ctx, tch1LessonKey, lpPolicy); err != nil {
			t.Fatalf("expected own courseware to be attachable to lesson plan: %v", err)
		}
		// Verified class-scoped lesson-materials for own class cls_1 -> OK
		if _, err := validateAttachmentKeyForWrite(ctx, cls1LessonKey, lpPolicy); err != nil {
			t.Fatalf("expected own class lesson-materials to succeed: %v", err)
		}
		// Class-scoped lesson-materials for cls_2 (not taught by teacher1) -> 403
		_, err := validateAttachmentKeyForWrite(ctx, "schools/sch_a/lesson-materials/cls_2/slides.pdf", lpPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Another teacher's lesson material -> 403
		_, err = validateAttachmentKeyForWrite(ctx, tch2LessonKey, lpPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Cross-school -> 403
		_, err = validateAttachmentKeyForWrite(ctx, "schools/sch_b/lesson-materials/tch_1/slides.pdf", lpPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	})

	// 4. Announcement module: blocks cross-school, non-owner prefix, occupied key; allows own key and unchanged legacy update.
	t.Run("Announcement_OwnershipAndOccupancy", func(t *testing.T) {
		annPolicy := attachmentWritePolicy{
			User:              teacher1,
			AllowedCategories: []storage.Category{storage.CategoryAnnouncements},
			EntityType:        repository.AttachmentEntityAnnouncement,
			Finder:            finder,
		}
		if _, err := validateAttachmentKeyForWrite(ctx, tch1AnnKey, annPolicy); err != nil {
			t.Fatalf("expected own announcement key to succeed: %v", err)
		}
		_, err := validateAttachmentKeyForWrite(ctx, tch2AnnKey, annPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		_, err = validateAttachmentKeyForWrite(ctx, "schools/sch_b/announcements/tch_1/notice.pdf", annPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Admin also blocked from cross-entity/cross-announcement reuse of already bound announcement key
		adminAnnPolicy := annPolicy
		adminAnnPolicy.User = adminA
		_, err = validateAttachmentKeyForWrite(ctx, tch2AnnKey, adminAnnPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Update preserving existing legacy key -> OK
		legacyAnn := "schools/sch_a/announcements/cls_1/old-notice.pdf"
		updPolicy := annPolicy
		updPolicy.EntityID = "ann_1"
		updPolicy.ExistingKeys = []string{legacyAnn}
		if _, err := validateAttachmentKeyForWrite(ctx, legacyAnn, updPolicy); err != nil {
			t.Fatalf("expected unchanged legacy announcement key to succeed: %v", err)
		}
	})

	// 5. Home-school messaging module: validateMessageAttachment unified with canonical schools/<schoolID>/messages/<userID>/...
	t.Run("Messages_CanonicalOwnershipAndEmptyHandling", func(t *testing.T) {
		commSvc := &CommunicationService{attachmentFinder: finder}

		// Empty/nil key -> nil, nil
		empty := "   "
		if got, err := commSvc.validateMessageAttachment(ctx, parent1, nil, false); err != nil || got != nil {
			t.Fatalf("expected nil key to return (nil, nil), got (%v, %v)", got, err)
		}
		if got, err := commSvc.validateMessageAttachment(ctx, parent1, &empty, false); err != nil || got != nil {
			t.Fatalf("expected empty key to return (nil, nil), got (%v, %v)", got, err)
		}

		// Legacy unprefixed "messages/foo.pdf" -> 400
		legacyMsg := "messages/foo.pdf"
		_, err := commSvc.validateMessageAttachment(ctx, parent1, &legacyMsg, false)
		assertAPIStatus(t, err, 400, "VALIDATION_ERROR")

		// Cross-school -> 403
		crossSchoolMsg := "schools/sch_b/messages/par_1/msg.pdf"
		_, err = commSvc.validateMessageAttachment(ctx, parent1, &crossSchoolMsg, false)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Other parent's occupied key -> 403
		_, err = commSvc.validateMessageAttachment(ctx, parent1, &par2MsgKey, false)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Own canonical message key -> OK
		got, err := commSvc.validateMessageAttachment(ctx, parent1, &par1MsgKey, false)
		if err != nil || got == nil || *got != par1MsgKey {
			t.Fatalf("expected own message key to succeed, got (%v, %v)", got, err)
		}
	})

	// 6. Leave requests module: blocks cross-school, other parent's prefix, occupied key; allows own canonical key.
	t.Run("LeaveRequest_OwnershipAndOccupancy", func(t *testing.T) {
		leavePolicy := attachmentWritePolicy{
			User:              parent1,
			AllowedCategories: []storage.Category{storage.CategoryLeaveAttachments},
			EntityType:        repository.AttachmentEntityLeaveRequest,
			Finder:            finder,
		}
		if _, err := validateAttachmentKeyForWrite(ctx, par1LeaveKey, leavePolicy); err != nil {
			t.Fatalf("expected own leave attachment key to succeed: %v", err)
		}
		_, err := validateAttachmentKeyForWrite(ctx, par2LeaveKey, leavePolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		_, err = validateAttachmentKeyForWrite(ctx, "schools/sch_b/leave-attachments/par_1/note.pdf", leavePolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")
	})

	// 7. Textbook documents module: blocks cross-school, other teacher's key, occupied doc by other teacher;
	// allows own textbook-docs key and same-school admin re-parse of existing textbook doc.
	t.Run("TextbookDocument_OwnershipAndAdminOverwrite", func(t *testing.T) {
		docPolicy := attachmentWritePolicy{
			User:                      teacher1,
			AllowedCategories:         []storage.Category{storage.CategoryTextbookDocs, storage.CategoryLessonMaterials},
			EntityType:                repository.AttachmentEntityTextbookDocument,
			AllowSameOwnerReuse:       true,
			AllowAdminSameEntityReuse: true,
			AllowCrossEntitySameOwner: []repository.AttachmentEntityType{repository.AttachmentEntityLessonPlan},
			AllowClassScopeMatch:      true,
			Finder:                    finder,
			ClassAuth:                 classAuth,
		}
		if _, err := validateAttachmentKeyForWrite(ctx, tch1DocKey, docPolicy); err != nil {
			t.Fatalf("expected own textbook doc key to succeed: %v", err)
		}
		// Other teacher's occupied textbook doc -> 403
		_, err := validateAttachmentKeyForWrite(ctx, tch2DocKey, docPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Same-school admin overwriting existing textbook doc -> OK
		adminDocPolicy := docPolicy
		adminDocPolicy.User = adminA
		if _, err := validateAttachmentKeyForWrite(ctx, tch2DocKey, adminDocPolicy); err != nil {
			t.Fatalf("expected same-school admin textbook doc overwrite to succeed: %v", err)
		}

		// Cross-school -> 403 (both teacher and admin)
		_, err = validateAttachmentKeyForWrite(ctx, "schools/sch_b/textbook-docs/tch_1/doc1.pdf", docPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")
		_, err = validateAttachmentKeyForWrite(ctx, "schools/sch_b/textbook-docs/adm_1/doc1.pdf", adminDocPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		// Malformed keys & disallowed categories -> 400
		for _, badKey := range []string{
			"schools/sch_a/textbook-docs/unit1.pdf",
			"schools/sch_a/textbook-docs/../sch_b/unit1.pdf",
			"schools/sch_a/textbook-docs/./unit1.pdf",
			`schools/sch_a/textbook-docs\tch_1\unit1.pdf`,
			"/schools/sch_a/textbook-docs/tch_1/unit1.pdf",
			"schools/sch_a/textbook-docs//unit1.pdf",
			"schools/sch_a/textbook-docs/tch_1/c:unit1.pdf",
			"schools/sch_a/messages/tch_1/att.pdf",
			"schools/sch_a/homework/tch_1/sub.pdf",
			"textbook-docs/tch_1/unit1.pdf",
		} {
			_, err = validateAttachmentKeyForWrite(ctx, badKey, docPolicy)
			assertAPIStatus(t, err, 400, "VALIDATION_ERROR")
		}

		// Empty schoolID -> 403; nil user -> 401
		emptySchoolPolicy := docPolicy
		emptySchoolPolicy.User = &auth.AuthUser{ID: "tch_1", Role: "teacher", SchoolID: ""}
		_, err = validateAttachmentKeyForWrite(ctx, tch1DocKey, emptySchoolPolicy)
		assertAPIStatus(t, err, 403, "FORBIDDEN")

		nilUserPolicy := docPolicy
		nilUserPolicy.User = nil
		_, err = validateAttachmentKeyForWrite(ctx, tch1DocKey, nilUserPolicy)
		assertAPIStatus(t, err, 401, "UNAUTHORIZED")
	})
}

func TestAttachmentOwnershipAndDifferentiatedDownload_PostgresIntegration(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 attachment ownership integration tests")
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

	sfx := auth.NewID("att", 6)
	schoolA := "sch_att_a_" + sfx
	schoolB := "sch_att_b_" + sfx
	classA1 := "cls_att_a1_" + sfx
	classA2 := "cls_att_a2_" + sfx

	teacher1 := &auth.AuthUser{ID: "usr_att_t1_" + sfx, SchoolID: schoolA, Role: "teacher", DisplayName: "Teacher 1", DisplayNameEn: "Teacher 1", Email: "att_t1_" + sfx + "@test.edu"}
	teacher2 := &auth.AuthUser{ID: "usr_att_t2_" + sfx, SchoolID: schoolA, Role: "teacher", DisplayName: "Teacher 2", DisplayNameEn: "Teacher 2", Email: "att_t2_" + sfx + "@test.edu"}
	stuTarget := &auth.AuthUser{ID: "usr_att_s1_" + sfx, SchoolID: schoolA, Role: "student", DisplayName: "Student Target", DisplayNameEn: "Student Target", Email: "att_s1_" + sfx + "@test.edu"}
	stuOther := &auth.AuthUser{ID: "usr_att_s2_" + sfx, SchoolID: schoolA, Role: "student", DisplayName: "Student Other", DisplayNameEn: "Student Other", Email: "att_s2_" + sfx + "@test.edu"}
	parTarget := &auth.AuthUser{ID: "usr_att_p1_" + sfx, SchoolID: schoolA, Role: "parent", DisplayName: "Parent Target", DisplayNameEn: "Parent Target", Email: "att_p1_" + sfx + "@test.edu"}
	parOther := &auth.AuthUser{ID: "usr_att_p2_" + sfx, SchoolID: schoolA, Role: "parent", DisplayName: "Parent Other", DisplayNameEn: "Parent Other", Email: "att_p2_" + sfx + "@test.edu"}

	mustExec := func(sql string, args ...any) {
		t.Helper()
		if _, err := pool.Exec(ctx, sql, args...); err != nil {
			t.Fatalf("exec %q: %v", sql, err)
		}
	}

	mustExec(`INSERT INTO schools (id, name, name_en, code) VALUES ($1, '附件学校A', 'Att School A', $2), ($3, '附件学校B', 'Att School B', $4)`,
		schoolA, "ATT-A-"+sfx, schoolB, "ATT-B-"+sfx)
	for _, u := range []*auth.AuthUser{teacher1, teacher2, stuTarget, stuOther, parTarget, parOther} {
		mustExec(`INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status) VALUES ($1, $2, $3, $4, $5, $6, 'active')`,
			u.ID, u.SchoolID, u.Email, u.DisplayName, u.DisplayNameEn, u.Role)
	}
	mustExec(`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
		VALUES ($1, $2, 'middle', 8, '附件测试1班', 'Att Class 1', 'math', '2025-2026', $3),
		       ($4, $2, 'middle', 8, '附件测试2班', 'Att Class 2', 'math', '2025-2026', $3)`,
		classA1, schoolA, teacher1.ID, classA2)
	mustExec(`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3), ($4, $2, $5)`,
		"enr_att_1_"+sfx, classA1, stuTarget.ID,
		"enr_att_2_"+sfx, stuOther.ID)
	mustExec(`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'mother'), ($4, $5, $6, 'father')`,
		"psl_att_1_"+sfx, parTarget.ID, stuTarget.ID,
		"psl_att_2_"+sfx, parOther.ID, stuOther.ID)

	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage: %v", err)
	}
	storageAuthRepo := repository.NewStorageAuthRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	asgRepo := repository.NewAssignmentRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	authRepo := repository.NewAuthRepository(pool)
	attRepo := repository.NewAttendanceRepository(pool)
	tbRepo := repository.NewTextbookRepository(pool)

	storageSvc := NewStorageService(localStore, storageAuthRepo, classRepo)
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, localStore)
	commSvc := NewCommunicationService(commRepo, classRepo, authRepo)
	attSvc := NewAttendanceService(attRepo, classRepo, authRepo)
	tbSvc := NewTextbookService(tbRepo, classRepo, localStore)

	// Teacher1 uploads a draft exam attachment, a targeted assignment attachment, and a multi-class shared attachment
	draftObj, err := storageSvc.UploadJSON(ctx, teacher1, "homework", "", "draft-exam.txt", "text/plain", "secret draft exam")
	if err != nil {
		t.Fatalf("upload draft exam: %v", err)
	}
	targetedObj, err := storageSvc.UploadJSON(ctx, teacher1, "homework", "", "targeted-hw.txt", "text/plain", "targeted homework")
	if err != nil {
		t.Fatalf("upload targeted hw: %v", err)
	}
	sharedObj, err := storageSvc.UploadJSON(ctx, teacher1, "homework", "", "shared-hw.txt", "text/plain", "shared homework")
	if err != nil {
		t.Fatalf("upload shared hw: %v", err)
	}
	stuTargetSubObj, err := storageSvc.UploadJSON(ctx, stuTarget, "homework", "", "stu1-sub.txt", "text/plain", "student1 answer")
	if err != nil {
		t.Fatalf("upload stuTarget sub: %v", err)
	}

	dueStr := time.Now().UTC().Add(48 * time.Hour).Format(time.RFC3339)

	// Create draft assignment with draftObj.Key
	if _, _, err := asgSvc.CreateClassAssignment(ctx, teacher1, classA1, CreateAssignmentInput{
		TitleZh:       "草稿试卷",
		Status:        "draft",
		DueAt:         dueStr,
		AttachmentKey: &draftObj.Key,
	}); err != nil {
		t.Fatalf("create draft assignment: %v", err)
	}

	// Create published targeted assignment for stuTarget only
	if _, _, err := asgSvc.CreateClassAssignment(ctx, teacher1, classA1, CreateAssignmentInput{
		TitleZh:          "分层作业",
		Status:           "published",
		DueAt:            dueStr,
		AttachmentKey:    &targetedObj.Key,
		TargetScope:      "students",
		TargetStudentIDs: []string{stuTarget.ID},
	}); err != nil {
		t.Fatalf("create targeted assignment: %v", err)
	}

	// Create multi-class published assignment reusing sharedObj.Key
	primaryAsg, batchList, err := asgSvc.CreateClassAssignment(ctx, teacher1, classA1, CreateAssignmentInput{
		TitleZh:        "多班共享作业",
		Status:         "published",
		DueAt:          dueStr,
		AttachmentKey:  &sharedObj.Key,
		TargetClassIDs: []string{classA1, classA2},
	})
	if err != nil || len(batchList) != 2 {
		t.Fatalf("multi-class assignment failed: len=%d err=%v", len(batchList), err)
	}
	pubAsgID := primaryAsg["id"].(string)

	// Student Target submits own attachment successfully
	if _, err := asgSvc.SubmitAssignment(ctx, stuTarget, pubAsgID, SubmitAssignmentInput{
		Content:       "my answer",
		AttachmentKey: &stuTargetSubObj.Key,
	}); err != nil {
		t.Fatalf("stuTarget legitimate submit failed: %v", err)
	}

	// Student Other tries to inject teacher's draft exam key -> 403, download -> 403
	_, err = asgSvc.SubmitAssignment(ctx, stuOther, pubAsgID, SubmitAssignmentInput{
		Content:       "inject draft",
		AttachmentKey: &draftObj.Key,
	})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "stuOther inject draft assignment key")
	_, err = storageSvc.Download(ctx, stuOther, draftObj.Key, "")
	assertAPIErrorStatus(t, err, http.StatusForbidden, "stuOther download draft exam key")

	// Student Other tries to inject stuTarget's submission key -> 403, download -> 403
	_, err = asgSvc.SubmitAssignment(ctx, stuOther, pubAsgID, SubmitAssignmentInput{
		Content:       "inject peer submission",
		AttachmentKey: &stuTargetSubObj.Key,
	})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "stuOther inject peer submission key")
	_, err = storageSvc.Download(ctx, stuOther, stuTargetSubObj.Key, "")
	assertAPIErrorStatus(t, err, http.StatusForbidden, "stuOther download peer submission key")

	// Differentiated assignment download: target student & parent succeed; non-target student & parent get 403
	for _, allowed := range []*auth.AuthUser{stuTarget, parTarget, teacher1} {
		res, err := storageSvc.Download(ctx, allowed, targetedObj.Key, "")
		if err != nil {
			t.Fatalf("expected %s to download targeted assignment, got %v", allowed.Role, err)
		}
		_ = res.Body.Close()
	}
	for _, denied := range []*auth.AuthUser{stuOther, parOther} {
		_, err := storageSvc.Download(ctx, denied, targetedObj.Key, "")
		assertAPIErrorStatus(t, err, http.StatusForbidden, denied.Role+" non-target download targeted assignment")
	}

	// Parent compliant message & leave attachment succeed; injecting another parent's key is rejected
	parMsgObj, err := storageSvc.UploadJSON(ctx, parTarget, "messages", "", "msg.txt", "text/plain", "hello")
	if err != nil {
		t.Fatalf("upload parent msg: %v", err)
	}
	if _, err := commSvc.SendParentThreadMessage(ctx, parTarget, stuTarget.ID, teacher1.ID, SendThreadMessageInput{
		Body:          "请查收附件",
		AttachmentKey: &parMsgObj.Key,
	}); err != nil {
		t.Fatalf("compliant parent message failed: %v", err)
	}
	_, err = commSvc.SendParentThreadMessage(ctx, parOther, stuOther.ID, teacher1.ID, SendThreadMessageInput{
		Body:          "stolen attachment",
		AttachmentKey: &parMsgObj.Key,
	})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "parOther inject parTarget message key")

	// Real minimal 1x1 PNG (passes strict image sanitization as well as magic-byte sniffing).
	leavePNG := []byte{
		0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
		0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
		0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
		0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
		0x89, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x44, 0x41,
		0x54, 0x78, 0x9c, 0x63, 0x64, 0xf8, 0xcf, 0x50,
		0x0f, 0x00, 0x03, 0x86, 0x01, 0x80, 0x5a, 0x34,
		0x7d, 0x6b, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45,
		0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
	}
	parLeaveObj, err := storageSvc.UploadMultipartStream(ctx, parTarget, "leave-attachments", "", "sick.png", "image/png", bytes.NewReader(leavePNG))
	if err != nil {
		t.Fatalf("upload parent leave attachment: %v", err)
	}
	if _, err := attSvc.CreateParentLeaveRequest(ctx, parTarget, stuTarget.ID, CreateLeaveRequestInput{
		LeaveType:     "sick",
		StartDate:     "2026-12-28",
		EndDate:       "2026-12-28",
		Reason:        "发烧请假",
		AttachmentKey: &parLeaveObj.Key,
	}); err != nil {
		t.Fatalf("compliant parent leave request failed: %v", err)
	}
	_, err = attSvc.CreateParentLeaveRequest(ctx, parOther, stuOther.ID, CreateLeaveRequestInput{
		LeaveType:     "sick",
		StartDate:     "2026-12-29",
		EndDate:       "2026-12-29",
		Reason:        "盗用他人附件",
		AttachmentKey: &parLeaveObj.Key,
	})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "parOther inject parTarget leave key")

	// Textbook doc registration rejects cross-teacher prefix
	docObj, err := storageSvc.UploadJSON(ctx, teacher1, "textbook-docs", "", "notes.txt", "text/plain", "textbook notes")
	if err != nil {
		t.Fatalf("upload textbook doc: %v", err)
	}
	if _, err := tbSvc.RegisterAndParseDocument(ctx, teacher1, ParseDocumentInput{
		R2Key:    docObj.Key,
		Filename: "notes.txt",
		PreparsedChunks: []PreparsedChunkInput{
			{PageNumber: 1, Heading: "H1", Content: "textbook notes"},
		},
	}); err != nil {
		t.Fatalf("teacher1 register own textbook doc failed: %v", err)
	}
	_, err = tbSvc.RegisterAndParseDocument(ctx, teacher2, ParseDocumentInput{
		R2Key:    docObj.Key,
		Filename: "hijack.txt",
	})
	assertAPIErrorStatus(t, err, http.StatusForbidden, "teacher2 register teacher1 textbook doc key")
}
