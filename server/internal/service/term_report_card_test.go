package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

func TestComputeGradebookMatrix_ReturnedAndLateFields(t *testing.T) {
	students := []repository.ClassStudentSummary{
		{StudentID: "stu_1", DisplayName: "林星辰", DisplayNameEn: "Lin Xingchen"},
		{StudentID: "stu_2", DisplayName: "周子墨", DisplayNameEn: "Zhou Zimo"},
	}
	asgList := []gradebookAssignmentCol{
		{ID: "asg_1", TitleZh: "函数练习", TitleEn: "Functions", Type: "homework", MaxScore: 100, Status: "published"},
		{ID: "asg_2", TitleZh: "单元测验", TitleEn: "Unit Quiz", Type: "quiz", MaxScore: 100, Status: "published"},
	}

	score88 := 88.0
	score72 := 72.0
	retAt := "2026-12-20T10:00:00Z"
	subAt := "2026-12-19T18:30:00Z"

	subMatrix := map[string]map[string]gradebookCellData{
		"stu_1": {
			"asg_1": {
				SubmissionID:       "sub_1",
				Status:             "returned",
				Score:              nil,
				ReturnedAt:         &retAt,
				SubmittedAt:        &subAt,
				RevisionCount:      2,
				GradeReleaseStatus: GradeReleaseStatusReleased,
			},
			"asg_2": {
				SubmissionID:       "sub_2",
				Status:             "graded",
				Score:              &score88,
				IsLate:             true,
				LatePenaltyApplied: 5,
				SubmittedAt:        &subAt,
				GradeReleaseStatus: GradeReleaseStatusReleased,
			},
		},
		"stu_2": {
			"asg_1": {
				SubmissionID:       "sub_3",
				Status:             "graded",
				Score:              &score72,
				GradeReleaseStatus: GradeReleaseStatusDraft,
				IsDraftGrade:       true,
			},
		},
	}

	res := computeGradebookTargetedMatrixWithRules(students, asgList, subMatrix, false, nil, "normalize", nil)

	// Assignment 1: stu_1 returned (counted as submitted & returned), stu_2 draft-graded (counted as submitted, score masked)
	if asgList[0].SubmittedCount != 2 {
		t.Fatalf("expected asg_1 SubmittedCount=2 (including returned), got %d", asgList[0].SubmittedCount)
	}
	if asgList[0].ReturnedCount != 1 {
		t.Fatalf("expected asg_1 ReturnedCount=1, got %d", asgList[0].ReturnedCount)
	}
	if asgList[0].GradedCount != 0 {
		t.Fatalf("expected asg_1 GradedCount=0 (draft excluded), got %d", asgList[0].GradedCount)
	}

	// Student 1 row checks
	row1 := res.studentRows[0]
	if row1["submittedCount"].(int) != 2 {
		t.Fatalf("expected stu_1 submittedCount=2 (returned + graded), got %v", row1["submittedCount"])
	}
	if row1["returnedCount"].(int) != 1 {
		t.Fatalf("expected stu_1 returnedCount=1, got %v", row1["returnedCount"])
	}
	if row1["completionRate"].(float64) != 100.0 {
		t.Fatalf("expected stu_1 completionRate=100.0, got %v", row1["completionRate"])
	}

	cells1 := row1["scores"].(map[string]any)
	c1 := cells1["asg_1"].(gradebookCellData)
	if c1.Status != "returned" || c1.RevisionCount != 2 || c1.ReturnedAt == nil || *c1.ReturnedAt != retAt {
		t.Fatalf("unexpected returned cell data: %+v", c1)
	}
	c2 := cells1["asg_2"].(gradebookCellData)
	if !c2.IsLate || c2.LatePenaltyApplied != 5 {
		t.Fatalf("expected late metadata preserved, got %+v", c2)
	}

	// Snapshot excludes draft scores and preserves late & returned counts
	snap := buildTermReportCardSnapshot(
		row1,
		asgList,
		"八年级1班",
		"Grade 8 Class 1",
		"数学",
		"三元示范学校",
		repository.ClassStudentAttendanceAggregate{Present: 18, Late: 1, Absent: 1, Total: 20},
		repository.ClassStudentBehaviorAggregate{PositiveCount: 6, NeedsSupportCount: 1, TotalPoints: 11},
		[]string{"二次函数顶点式"},
		"2026-12-28T08:00:00Z",
	)
	if snap.ReturnedCount != 1 || snap.AttendanceSummary.Rate != 95.0 {
		t.Fatalf("unexpected snapshot aggregates: returned=%d attRate=%.2f", snap.ReturnedCount, snap.AttendanceSummary.Rate)
	}
	if len(snap.RecentScores) != 2 || !snap.RecentScores[1].IsLate || snap.RecentScores[1].LatePenaltyApplied != 5 {
		t.Fatalf("expected late penalty in snapshot recentScores, got %+v", snap.RecentScores)
	}

	// Student 2 draft score must NEVER leak into snapshot
	row2 := res.studentRows[1]
	snap2 := buildTermReportCardSnapshot(
		row2,
		asgList,
		"八年级1班",
		"Grade 8 Class 1",
		"数学",
		"三元示范学校",
		repository.ClassStudentAttendanceAggregate{},
		repository.ClassStudentBehaviorAggregate{},
		nil,
		"2026-12-28T08:00:00Z",
	)
	for _, entry := range snap2.RecentScores {
		if entry.AssignmentID == "asg_1" && entry.Score != nil {
			t.Fatalf("unreleased draft score leaked into report card snapshot: %v", *entry.Score)
		}
	}
}

func TestComputeTermReportCardProgressAndFallbackComment(t *testing.T) {
	ackTime := "2026-12-28T09:00:00Z"
	cards := []repository.TermReportCardRecord{
		{ID: "c1", Status: "draft"},
		{ID: "c2", Status: "published", ParentAcknowledgedAt: &ackTime},
		{ID: "c3", Status: "published"},
		{ID: "c4", Status: "recalled"},
	}
	summary := ComputeTermReportCardProgress(cards)
	if summary["total"] != 4 || summary["draft"] != 1 || summary["published"] != 2 || summary["recalled"] != 1 || summary["acknowledged"] != 1 {
		t.Fatalf("unexpected summary: %+v", summary)
	}

	avg := 92.5
	comment := buildDeterministicTermComment(
		&repository.TermReportCardRecord{
			StudentName:   "林星辰",
			StudentNameEn: "Lin Xingchen",
			TermName:      "2026年秋季学期期末",
		},
		TermReportCardSnapshot{
			AveragePercent:      &avg,
			CompletionRate:      96,
			AttendanceSummary:   TermReportCardAttendanceSnapshot{Rate: 98},
			BehaviorSummary:     TermReportCardBehaviorSnapshot{PositiveCount: 5},
			WeakKnowledgePoints: []string{"一次函数图像"},
		},
	)
	if !strings.Contains(comment.TeacherCommentZh, "林星辰") || !strings.Contains(comment.TeacherCommentEn, "Lin Xingchen") {
		t.Fatalf("unexpected fallback comment: %+v", comment)
	}
	if comment.Source != "template" {
		t.Fatalf("expected template source, got %q", comment.Source)
	}
}

func TestTermReportCardsAndGradebookPostgresIntegration(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_trc_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("CREATE SCHEMA failed: %v", err)
	}
	t.Cleanup(func() {
		cctx, ccancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer ccancel()
		_, _ = adminPool.Exec(cctx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := db.OpenPostgres(ctx, db.PoolConfig{
		URL:        testDSN,
		MaxConns:   4,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema) failed: %v", err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")
	if _, err := db.RunMigrations(ctx, pool, migrationsDir); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	// Seed users, class, scheduled assignment (future publish_at), published assignment with returned & late submissions
	schoolID := "sch_triedu_01"
	classID := "cls_mid_8a"
	teacher := &auth.AuthUser{ID: "usr_teacher_01", SchoolID: schoolID, Role: "teacher", DisplayName: "张老师"}
	student := &auth.AuthUser{ID: "usr_student_01", SchoolID: schoolID, Role: "student", DisplayName: "林星辰"}
	parentLinked := &auth.AuthUser{ID: "usr_parent_01", SchoolID: schoolID, Role: "parent", DisplayName: "林妈妈"}
	parentUnlinked := &auth.AuthUser{ID: "usr_parent_unlinked_trc", SchoolID: schoolID, Role: "parent", DisplayName: "无关家长"}

	if _, err := pool.Exec(ctx,
		`INSERT INTO users (id, school_id, email, role, display_name, display_name_en)
		 VALUES ($1, $2, 'unlinked_trc@example.com', 'parent', '无关家长', 'Unlinked Parent')
		 ON CONFLICT (id) DO NOTHING`,
		parentUnlinked.ID, schoolID,
	); err != nil {
		t.Fatalf("seed unlinked parent failed: %v", err)
	}

	var courseID string
	if err := pool.QueryRow(ctx, `SELECT id FROM subjects_courses LIMIT 1`).Scan(&courseID); err != nil {
		t.Fatalf("query course_id failed: %v", err)
	}

	futureAsgID := "asg_future_scheduled_trc"
	activeAsgID := "asg_active_trc"
	if _, err := pool.Exec(ctx,
		`INSERT INTO assignments (id, course_id, class_id, teacher_user_id, title_zh, title_en, assignment_type, max_score, due_at, status, publish_at)
		 VALUES
		   ($1, $3, $4, $5, '未来定时作业', 'Future Scheduled', 'homework', 100, NOW() + INTERVAL '5 days', 'published', NOW() + INTERVAL '2 days'),
		   ($2, $3, $4, $5, '已发布测试作业', 'Active Published', 'homework', 100, NOW() + INTERVAL '1 day', 'published', NOW() - INTERVAL '1 hour')`,
		futureAsgID, activeAsgID, courseID, classID, teacher.ID,
	); err != nil {
		t.Fatalf("seed assignments failed: %v", err)
	}

	if _, err := pool.Exec(ctx,
		`INSERT INTO submissions (id, assignment_id, student_user_id, status, score, is_late, late_penalty_applied, submitted_at, returned_at, revision_count, grade_release_status)
		 VALUES ('sub_trc_ret_1', $1, $2, 'returned', NULL, TRUE, 5, NOW() - INTERVAL '30 minutes', NOW() - INTERVAL '10 minutes', 1, 'released')`,
		activeAsgID, student.ID,
	); err != nil {
		t.Fatalf("seed returned submission failed: %v", err)
	}

	asgRepo := repository.NewAssignmentRepository(pool)
	classRepo := repository.NewClassRepository(pool)
	commRepo := repository.NewCommunicationRepository(pool)
	asgSvc := NewAssignmentService(asgRepo, classRepo, commRepo, nil)
	trcRepo := repository.NewTermReportCardRepository(pool)
	trcSvc := NewTermReportCardService(trcRepo, classRepo, asgSvc, nil)

	// 1. Verify GetClassGradebook filters out future scheduled assignment and exposes returned & late fields
	gb, err := asgSvc.GetClassGradebook(ctx, teacher, classID)
	if err != nil {
		t.Fatalf("GetClassGradebook failed: %v", err)
	}
	asgs := gb["assignments"].([]gradebookAssignmentCol)
	foundActive := false
	for _, a := range asgs {
		if a.ID == futureAsgID {
			t.Fatalf("scheduled future assignment %s must be filtered out of GetClassGradebook", futureAsgID)
		}
		if a.ID == activeAsgID {
			foundActive = true
			if a.ReturnedCount != 1 || a.SubmittedCount < 1 {
				t.Fatalf("expected activeAsg ReturnedCount=1 and SubmittedCount>=1, got returned=%d submitted=%d", a.ReturnedCount, a.SubmittedCount)
			}
		}
	}
	if !foundActive {
		t.Fatalf("expected active published assignment %s to appear in GetClassGradebook", activeAsgID)
	}

	// 2. Teacher generates class report card drafts
	termName := "2026年秋季学期 · 期中评语"
	genRes, err := trcSvc.GenerateClassReportCards(ctx, teacher, classID, GenerateTermReportCardsInput{
		TermName: termName,
		TermType: "midterm",
	})
	if err != nil {
		t.Fatalf("GenerateClassReportCards failed: %v", err)
	}
	cards := genRes["reportCards"].([]repository.TermReportCardRecord)
	if len(cards) == 0 {
		t.Fatalf("expected generated report cards for class %s", classID)
	}

	var stuCard repository.TermReportCardRecord
	for _, c := range cards {
		if c.StudentUserID == student.ID {
			stuCard = c
			break
		}
	}
	if stuCard.ID == "" {
		t.Fatalf("expected report card for student %s", student.ID)
	}

	// 3. Before publishing, parent and student MUST NOT see drafts
	parentCardsBefore, err := trcSvc.ListParentChildReportCards(ctx, parentLinked, student.ID)
	if err != nil {
		t.Fatalf("ListParentChildReportCards failed: %v", err)
	}
	if len(parentCardsBefore) != 0 {
		t.Fatalf("expected 0 published cards for parent before publish, got %d", len(parentCardsBefore))
	}
	studentCardsBefore, err := trcSvc.ListStudentOwnReportCards(ctx, student)
	if err != nil {
		t.Fatalf("ListStudentOwnReportCards failed: %v", err)
	}
	if len(studentCardsBefore) != 0 {
		t.Fatalf("expected 0 published cards for student before publish, got %d", len(studentCardsBefore))
	}

	// 4. Teacher edits structured comment and publishes
	updatedCard, err := trcSvc.UpdateReportCardComment(ctx, teacher, classID, stuCard.ID, UpdateTermReportCardCommentInput{
		TeacherCommentZh:    "本学期学习踏实认真，思考深入。",
		TeacherCommentEn:    "Consistent effort and thoughtful progress this term.",
		StrengthsZh:         "课堂专注度高，积极提问。",
		GrowthSuggestionsZh: "继续保持错题复盘习惯。",
	})
	if err != nil || updatedCard.TeacherCommentZh != "本学期学习踏实认真，思考深入。" {
		t.Fatalf("UpdateReportCardComment failed: %v", err)
	}

	pubRes, err := trcSvc.PublishReportCards(ctx, teacher, classID, PublishTermReportCardsInput{
		CardIDs:  []string{stuCard.ID},
		TermName: termName,
	})
	if err != nil || pubRes["publishedCount"].(int) != 1 {
		t.Fatalf("PublishReportCards failed: res=%+v err=%v", pubRes, err)
	}

	// 5. Published card is immutable: editing fails with 409 Conflict, and re-generating skips published card
	_, editAfterPubErr := trcSvc.UpdateReportCardComment(ctx, teacher, classID, stuCard.ID, UpdateTermReportCardCommentInput{
		TeacherCommentZh: "尝试修改已签发内容",
	})
	var apiErr *apierror.AppError
	if editAfterPubErr == nil || !errors.As(editAfterPubErr, &apiErr) || apiErr.Status != http.StatusConflict {
		t.Fatalf("expected 409 Conflict editing published card, got %v", editAfterPubErr)
	}

	// 6. Parent of linked child sees published card and acknowledges; unlinked parent gets 403 IDOR
	parentCardsAfter, err := trcSvc.ListParentChildReportCards(ctx, parentLinked, student.ID)
	if err != nil || len(parentCardsAfter) != 1 {
		t.Fatalf("expected 1 published card for linked parent, got len=%d err=%v", len(parentCardsAfter), err)
	}
	var snap TermReportCardSnapshot
	if err := json.Unmarshal(parentCardsAfter[0].Snapshot, &snap); err != nil {
		t.Fatalf("unmarshal snapshot failed: %v", err)
	}
	if snap.StudentName == "" {
		t.Fatalf("expected populated snapshot StudentName")
	}

	ackedCard, err := trcSvc.AcknowledgeParentReportCard(ctx, parentLinked, student.ID, stuCard.ID)
	if err != nil || ackedCard.ParentAcknowledgedAt == nil {
		t.Fatalf("AcknowledgeParentReportCard failed: card=%+v err=%v", ackedCard, err)
	}

	_, idorErr := trcSvc.ListParentChildReportCards(ctx, parentUnlinked, student.ID)
	if idorErr == nil || !errors.As(idorErr, &apiErr) || apiErr.Status != http.StatusForbidden {
		t.Fatalf("expected 403 Forbidden for unlinked parent IDOR, got %v", idorErr)
	}

	// 7. Student sees own published card
	studentCardsAfter, err := trcSvc.ListStudentOwnReportCards(ctx, student)
	if err != nil || len(studentCardsAfter) != 1 {
		t.Fatalf("expected 1 published card for student, got len=%d err=%v", len(studentCardsAfter), err)
	}

	// 8. Recall allows revision again
	recalledCard, err := trcSvc.RecallReportCard(ctx, teacher, classID, stuCard.ID)
	if err != nil || recalledCard.Status != "recalled" {
		t.Fatalf("RecallReportCard failed: card=%+v err=%v", recalledCard, err)
	}
}

type fakeTermReportCardCommentAckStore struct {
	cards        map[string]*repository.TermReportCardRecord
	linkedParent bool
}

func (f *fakeTermReportCardCommentAckStore) GetByID(_ context.Context, cardID string) (*repository.TermReportCardRecord, error) {
	rec, ok := f.cards[cardID]
	if !ok {
		return nil, nil
	}
	cp := *rec
	return &cp, nil
}

func (f *fakeTermReportCardCommentAckStore) UpdateComment(
	_ context.Context,
	schoolID, classID, cardID string,
	commentZh, commentEn, strengthsZh, growthSuggestionsZh, updatedBy string,
) (*repository.TermReportCardRecord, error) {
	rec, ok := f.cards[cardID]
	if !ok || rec.SchoolID != schoolID || rec.ClassID != classID || rec.Status == "published" {
		return nil, nil
	}
	rec.TeacherCommentZh = commentZh
	rec.TeacherCommentEn = commentEn
	rec.StrengthsZh = strengthsZh
	rec.GrowthSuggestionsZh = growthSuggestionsZh
	rec.UpdatedByUserID = &updatedBy
	cp := *rec
	return &cp, nil
}

func (f *fakeTermReportCardCommentAckStore) IsParentLinkedToStudentInSchool(_ context.Context, _, _, _ string) (bool, error) {
	return f.linkedParent, nil
}

func (f *fakeTermReportCardCommentAckStore) AcknowledgeByParent(_ context.Context, schoolID, studentUserID, cardID, parentUserID string) (*repository.TermReportCardRecord, error) {
	rec, ok := f.cards[cardID]
	if !ok || rec.SchoolID != schoolID || rec.StudentUserID != studentUserID || rec.Status != "published" {
		return nil, nil
	}
	ackAt := "2026-12-28T10:30:00Z"
	rec.ParentAcknowledgedAt = &ackAt
	rec.ParentAcknowledgedByUserID = &parentUserID
	cp := *rec
	return &cp, nil
}

type fakeTermReportCardClassAccess struct {
	owns bool
}

func (f *fakeTermReportCardClassAccess) IsTeacherOfClass(_ context.Context, _ *auth.AuthUser, _ string) (bool, error) {
	return f.owns, nil
}

func TestTermReportCardService_AuditUpdateCommentAndParentAcknowledge(t *testing.T) {
	auditStore := &schoolScopedMemAuditStore{}
	auditSvc := NewAuditService(auditStore)

	ctx := WithAuditRequestMeta(context.Background(), AuditRequestMeta{
		IPAddress: "10.0.1.9",
		UserAgent: "TriEduOS-ReportCardTest/1.0",
		RequestID: "req-trc-audit-01",
	})

	teacher := &auth.AuthUser{ID: "tch_1", SchoolID: "sch_1", Role: "teacher"}
	parent := &auth.AuthUser{ID: "par_1", SchoolID: "sch_1", Role: "parent"}
	admin := &auth.AuthUser{ID: "adm_1", SchoolID: "sch_1", Role: "admin"}

	store := &fakeTermReportCardCommentAckStore{
		linkedParent: true,
		cards: map[string]*repository.TermReportCardRecord{
			"trc_draft_1": {
				ID:                  "trc_draft_1",
				SchoolID:            "sch_1",
				ClassID:             "cls_1",
				StudentUserID:       "stu_1",
				Status:              "draft",
				TeacherCommentZh:    "旧中文评语",
				TeacherCommentEn:    "Old English comment",
				StrengthsZh:         "旧优势亮点",
				GrowthSuggestionsZh: "旧成长建议",
			},
			"trc_pub_1": {
				ID:            "trc_pub_1",
				SchoolID:      "sch_1",
				ClassID:       "cls_1",
				StudentUserID: "stu_1",
				Status:        "published",
			},
		},
	}
	classAccess := &fakeTermReportCardClassAccess{owns: true}
	svc := &TermReportCardService{
		commentAckStore: store,
		classAccess:     classAccess,
	}
	svc.SetAuditService(auditSvc)

	// 1. UpdateReportCardComment success emits BeforeSnapshot & AfterSnapshot
	if _, err := svc.UpdateReportCardComment(ctx, teacher, "cls_1", "trc_draft_1", UpdateTermReportCardCommentInput{
		TeacherCommentZh:    "新中文评语：思考深入且表达清晰。",
		TeacherCommentEn:    "New English comment: thoughtful and clear.",
		StrengthsZh:         "新优势亮点：课堂互动积极。",
		GrowthSuggestionsZh: "新成长建议：坚持每周错题复盘。",
	}); err != nil {
		t.Fatalf("UpdateReportCardComment failed: %v", err)
	}

	commentLogs, _, err := auditSvc.ListAuditLogs(ctx, admin, repository.SecurityAuditLogFilter{
		Action: "term_report_card.update_comment",
	})
	if err != nil || len(commentLogs) != 1 {
		t.Fatalf("expected 1 term_report_card.update_comment log, got len=%d err=%v", len(commentLogs), err)
	}
	cLog := commentLogs[0]
	if cLog.ResourceType != "term_report_card" || cLog.ResourceID != "trc_draft_1" || cLog.RequestID != "req-trc-audit-01" {
		t.Fatalf("unexpected update_comment audit metadata: %+v", cLog)
	}
	if cLog.BeforeSnapshot["teacherCommentZh"] != "旧中文评语" ||
		cLog.BeforeSnapshot["teacherCommentEn"] != "Old English comment" ||
		cLog.BeforeSnapshot["strengthsZh"] != "旧优势亮点" ||
		cLog.BeforeSnapshot["growthSuggestionsZh"] != "旧成长建议" {
		t.Fatalf("unexpected update_comment BeforeSnapshot: %#v", cLog.BeforeSnapshot)
	}
	if cLog.AfterSnapshot["teacherCommentZh"] != "新中文评语：思考深入且表达清晰。" ||
		cLog.AfterSnapshot["teacherCommentEn"] != "New English comment: thoughtful and clear." ||
		cLog.AfterSnapshot["strengthsZh"] != "新优势亮点：课堂互动积极。" ||
		cLog.AfterSnapshot["growthSuggestionsZh"] != "新成长建议：坚持每周错题复盘。" {
		t.Fatalf("unexpected update_comment AfterSnapshot: %#v", cLog.AfterSnapshot)
	}

	// 2. AcknowledgeParentReportCard success emits term_report_card.parent_acknowledge
	if _, err := svc.AcknowledgeParentReportCard(ctx, parent, "stu_1", "trc_pub_1"); err != nil {
		t.Fatalf("AcknowledgeParentReportCard failed: %v", err)
	}

	ackLogs, _, err := auditSvc.ListAuditLogs(ctx, admin, repository.SecurityAuditLogFilter{
		Action: "term_report_card.parent_acknowledge",
	})
	if err != nil || len(ackLogs) != 1 {
		t.Fatalf("expected 1 term_report_card.parent_acknowledge log, got len=%d err=%v", len(ackLogs), err)
	}
	aLog := ackLogs[0]
	if aLog.ResourceType != "term_report_card" || aLog.ResourceID != "trc_pub_1" || aLog.ActorID != parent.ID {
		t.Fatalf("unexpected parent_acknowledge audit metadata: %+v", aLog)
	}
	if aLog.AfterSnapshot["studentId"] != "stu_1" || aLog.AfterSnapshot["status"] != "published" || aLog.AfterSnapshot["acknowledged"] != true || aLog.AfterSnapshot["parentAcknowledgedAt"] != "2026-12-28T10:30:00Z" {
		t.Fatalf("unexpected parent_acknowledge AfterSnapshot: %#v", aLog.AfterSnapshot)
	}

	// 3. Forbidden paths record denied audit
	classAccess.owns = false
	if _, err := svc.UpdateReportCardComment(ctx, teacher, "cls_1", "trc_draft_1", UpdateTermReportCardCommentInput{TeacherCommentZh: "越权"}); err == nil {
		t.Fatalf("expected forbidden error for unauthorized teacher")
	}
	store.linkedParent = false
	if _, err := svc.AcknowledgeParentReportCard(ctx, parent, "stu_1", "trc_pub_1"); err == nil {
		t.Fatalf("expected forbidden error for unlinked parent")
	}
	if logs, _, _ := auditSvc.ListAuditLogs(ctx, admin, repository.SecurityAuditLogFilter{Action: "term_report_card.update_denied"}); len(logs) != 1 {
		t.Fatalf("expected 1 term_report_card.update_denied log, got %d", len(logs))
	}
	if logs, _, _ := auditSvc.ListAuditLogs(ctx, admin, repository.SecurityAuditLogFilter{Action: "term_report_card.parent_ack_idor_denied"}); len(logs) != 1 {
		t.Fatalf("expected 1 term_report_card.parent_ack_idor_denied log, got %d", len(logs))
	}

	// 4. auditSvc == nil and failing audit store are safe and non-blocking
	classAccess.owns = true
	store.linkedParent = true
	svc.SetAuditService(nil)
	if _, err := svc.UpdateReportCardComment(ctx, teacher, "cls_1", "trc_draft_1", UpdateTermReportCardCommentInput{TeacherCommentZh: "空审计更新"}); err != nil {
		t.Fatalf("UpdateReportCardComment with nil auditSvc failed: %v", err)
	}
	if _, err := svc.AcknowledgeParentReportCard(ctx, parent, "stu_1", "trc_pub_1"); err != nil {
		t.Fatalf("AcknowledgeParentReportCard with nil auditSvc failed: %v", err)
	}

	svc.SetAuditService(NewAuditService(&schoolScopedMemAuditStore{insertErr: errors.New("audit unavailable")}))
	if _, err := svc.AcknowledgeParentReportCard(ctx, parent, "stu_1", "trc_pub_1"); err != nil {
		t.Fatalf("AcknowledgeParentReportCard must be non-blocking when audit fails, got: %v", err)
	}
}
