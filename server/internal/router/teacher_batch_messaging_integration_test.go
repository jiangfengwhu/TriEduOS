package router

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/middleware"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

func TestTeacherBatchMessaging_IdempotencyIsolationAuditAndRateLimit(t *testing.T) {
	env := setupPhase2AEnv(t)
	// Replace engine with a tight per-teacher batch rate limiter (3 req / min) to verify 429 behavior deterministically.
	var batchAIMetering *service.AIMeteringService
	env.engine = New(Dependencies{
		Config: config.Config{
			AppEnv:            "test",
			JWTSecret:         "test-jwt-secret",
			SessionCookieName: "trieduos_session",
			EnableDemoLogin:   true,
			CORSAllowOrigins:  []string{"*"},
			StaticDir:         t.TempDir(),
		},
		DB:                   env.pool,
		Storage:              env.store,
		BatchSendRateLimiter: middleware.NewBoundedRateLimiter(3, time.Minute, 100),
		OnAIMeteringReady: func(m *service.AIMeteringService) {
			batchAIMetering = m
		},
	})
	t.Cleanup(func() {
		if batchAIMetering != nil {
			shutCtx, shutCancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer shutCancel()
			_ = batchAIMetering.Shutdown(shutCtx)
		}
	})

	ctx := context.Background()
	schoolID := "sch_triedu_01"

	// Seed isolated fixture: Teacher 1 teaches Class 1 (Student 1 -> Parent 1).
	// Teacher 2 teaches Class 2 (Student 2 -> Parent 2).
	// Parent 3 is unlinked to Student 1.
	teacher1 := seedSecUser(t, env, "usr_bm_t1", schoolID, "bm.t1@trieduos.edu", "Passw0rd!123", "teacher", "王老师")
	teacher2 := seedSecUser(t, env, "usr_bm_t2", schoolID, "bm.t2@trieduos.edu", "Passw0rd!123", "teacher", "刘老师")
	student1 := seedSecUser(t, env, "usr_bm_s1", schoolID, "bm.s1@trieduos.edu", "Passw0rd!123", "student", "张小明")
	student2 := seedSecUser(t, env, "usr_bm_s2", schoolID, "bm.s2@trieduos.edu", "Passw0rd!123", "student", "李小红")
	parent1 := seedSecUser(t, env, "usr_bm_p1", schoolID, "bm.p1@trieduos.edu", "Passw0rd!123", "parent", "张妈妈")
	parent2 := seedSecUser(t, env, "usr_bm_p2", schoolID, "bm.p2@trieduos.edu", "Passw0rd!123", "parent", "李爸爸")
	parentUnlinked := seedSecUser(t, env, "usr_bm_p3", schoolID, "bm.p3@trieduos.edu", "Passw0rd!123", "parent", "赵家长")

	for _, stmt := range []struct {
		sql  string
		args []any
	}{
		{
			`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
			 VALUES ($1, $2, 'middle', 8, $3, $4, 'math', '2026-2027', $5)`,
			[]any{"cls_bm_1", schoolID, "八年级三班", "Grade 8 Class 3", teacher1.ID},
		},
		{
			`INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
			 VALUES ($1, $2, 'middle', 8, $3, $4, 'math', '2026-2027', $5)`,
			[]any{"cls_bm_2", schoolID, "八年级四班", "Grade 8 Class 4", teacher2.ID},
		},
		{
			`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
			[]any{"enr_bm_1", "cls_bm_1", student1.ID},
		},
		{
			`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
			[]any{"enr_bm_2", "cls_bm_2", student2.ID},
		},
		{
			`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'mother')`,
			[]any{"psl_bm_1", parent1.ID, student1.ID},
		},
		{
			`INSERT INTO parent_student_links (id, parent_user_id, student_user_id, relationship) VALUES ($1, $2, $3, 'father')`,
			[]any{"psl_bm_2", parent2.ID, student2.ID},
		},
	} {
		if _, err := env.pool.Exec(ctx, stmt.sql, stmt.args...); err != nil {
			t.Fatalf("seed SQL failed (%s): %v", stmt.sql, err)
		}
	}

	// 1. Role enforcement: parent and student cannot call POST /api/teacher/messages/batch.
	for _, actor := range []secTestActor{student1, parent1} {
		rec := env.doJSON(http.MethodPost, "/api/teacher/messages/batch", map[string]any{
			"idempotencyKey": "role-check-" + actor.Role,
			"recipients":     []map[string]any{{"studentId": student1.ID, "parentId": parent1.ID}},
			"bodyTemplate":   "测试",
		}, actor.Token)
		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 for role %s, got %d: %s", actor.Role, rec.Code, rec.Body.String())
		}
	}

	// 2. Mixed batch: 1 valid (student1/parent1), 1 unlinked (student1/parentUnlinked), 1 unauthorized class (student2/parent2).
	secretMarker := "PRIVATE_BODY_DO_NOT_AUDIT_98765"
	batchPayload := map[string]any{
		"idempotencyKey":  "batch-idem-001",
		"subjectTemplate": "作业提醒 — {{studentName}}（{{className}}）",
		"bodyTemplate":    "{{parentName}}您好，请提醒{{className}}的{{studentName}}今晚完成练习。" + secretMarker,
		"locale":          "zh-CN",
		"recipients": []map[string]any{
			{"studentId": student1.ID, "parentId": parent1.ID, "classId": "cls_bm_1"},
			{"studentId": student1.ID, "parentId": parentUnlinked.ID, "classId": "cls_bm_1"},
			{"studentId": student2.ID, "parentId": parent2.ID, "classId": "cls_bm_2"},
		},
	}

	rec1 := env.doJSON(http.MethodPost, "/api/teacher/messages/batch", batchPayload, teacher1.Token)
	if rec1.Code != http.StatusCreated {
		t.Fatalf("expected 201 Created, got %d: %s", rec1.Code, rec1.Body.String())
	}
	var resp1 service.BatchTeacherMessageResponse
	secDecodeJSON(t, rec1, &resp1)

	if resp1.BatchID == "" || resp1.Status != "partial_failed" {
		t.Fatalf("unexpected batch status: %+v", resp1)
	}
	if resp1.TotalCount != 3 || resp1.SentCount != 1 || resp1.FailedCount != 2 || resp1.IdempotentReplay {
		t.Fatalf("unexpected counts/replay flag: %+v", resp1)
	}
	if len(resp1.Results) != 3 {
		t.Fatalf("expected 3 item results, got %d", len(resp1.Results))
	}
	if resp1.Results[0].Status != "sent" || resp1.Results[0].MessageID == nil || *resp1.Results[0].MessageID == "" {
		t.Fatalf("expected first recipient sent with messageId, got %+v", resp1.Results[0])
	}
	if resp1.Results[1].Status != "failed" || resp1.Results[1].ErrorCode != "PARENT_NOT_LINKED" {
		t.Fatalf("expected second recipient PARENT_NOT_LINKED, got %+v", resp1.Results[1])
	}
	if resp1.Results[2].Status != "failed" || resp1.Results[2].ErrorCode != "FORBIDDEN_RECIPIENT" {
		t.Fatalf("expected third recipient FORBIDDEN_RECIPIENT, got %+v", resp1.Results[2])
	}

	// Verify rendered message content stored in DB for valid recipient.
	var storedSubject, storedBody string
	if err := env.pool.QueryRow(
		ctx,
		`SELECT subject, body FROM home_school_messages WHERE id = $1`,
		*resp1.Results[0].MessageID,
	).Scan(&storedSubject, &storedBody); err != nil {
		t.Fatalf("query stored message failed: %v", err)
	}
	if storedSubject != "作业提醒 — 张小明（八年级三班）" {
		t.Fatalf("unexpected rendered subject: %q", storedSubject)
	}
	if !strings.Contains(storedBody, "张妈妈您好，请提醒八年级三班的张小明今晚完成练习。") {
		t.Fatalf("unexpected rendered body: %q", storedBody)
	}

	// Verify notification count for parent1 is 1.
	var notifCountBefore int
	if err := env.pool.QueryRow(
		ctx,
		`SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND category = 'message'`,
		parent1.ID,
	).Scan(&notifCountBefore); err != nil {
		t.Fatalf("query notifications count failed: %v", err)
	}
	if notifCountBefore != 1 {
		t.Fatalf("expected 1 notification for parent1, got %d", notifCountBefore)
	}

	// 3. Idempotent replay with same idempotencyKey: zero duplicate messages, zero duplicate notifications.
	rec2 := env.doJSON(http.MethodPost, "/api/teacher/messages/batch", batchPayload, teacher1.Token)
	if rec2.Code != http.StatusOK {
		t.Fatalf("expected 200 OK on idempotent replay, got %d: %s", rec2.Code, rec2.Body.String())
	}
	var resp2 service.BatchTeacherMessageResponse
	secDecodeJSON(t, rec2, &resp2)

	if !resp2.IdempotentReplay || resp2.BatchID != resp1.BatchID {
		t.Fatalf("expected idempotent replay of batch %s, got %+v", resp1.BatchID, resp2)
	}
	if resp2.SentCount != 1 || resp2.FailedCount != 2 || len(resp2.Results) != 3 {
		t.Fatalf("replay receipt mismatch: %+v", resp2)
	}
	if resp2.Results[0].MessageID == nil || *resp2.Results[0].MessageID != *resp1.Results[0].MessageID {
		t.Fatalf("replay messageId mismatch: %+v vs %+v", resp2.Results[0], resp1.Results[0])
	}

	var msgCountAfter, notifCountAfter int
	_ = env.pool.QueryRow(ctx, `SELECT COUNT(*) FROM home_school_messages WHERE sender_user_id = $1`, teacher1.ID).Scan(&msgCountAfter)
	_ = env.pool.QueryRow(ctx, `SELECT COUNT(*) FROM notifications WHERE user_id = $1 AND category = 'message'`, parent1.ID).Scan(&notifCountAfter)
	if msgCountAfter != 1 || notifCountAfter != 1 {
		t.Fatalf("idempotent replay caused duplicate writes: msgs=%d notifs=%d", msgCountAfter, notifCountAfter)
	}

	// 4. Verify security_audit_logs has message.batch_send record and NEVER stores message body/subject.
	var (
		auditCount     int
		afterSnapRaw   string
		beforeSnapRaw  string
	)
	if err := env.pool.QueryRow(
		ctx,
		`SELECT COUNT(*) FROM security_audit_logs WHERE action = 'message.batch_send' AND resource_id = $1`,
		resp1.BatchID,
	).Scan(&auditCount); err != nil {
		t.Fatalf("query audit count failed: %v", err)
	}
	if auditCount != 1 {
		t.Fatalf("expected exactly 1 audit record for batch %s, got %d", resp1.BatchID, auditCount)
	}
	if err := env.pool.QueryRow(
		ctx,
		`SELECT before_snapshot::text, after_snapshot::text
		 FROM security_audit_logs
		 WHERE action = 'message.batch_send' AND resource_id = $1
		 LIMIT 1`,
		resp1.BatchID,
	).Scan(&beforeSnapRaw, &afterSnapRaw); err != nil {
		t.Fatalf("query audit snapshot failed: %v", err)
	}
	if strings.Contains(afterSnapRaw, secretMarker) || strings.Contains(beforeSnapRaw, secretMarker) {
		t.Fatalf("privacy violation: audit log must not contain message body! after=%s", afterSnapRaw)
	}
	var snap map[string]any
	if err := json.Unmarshal([]byte(afterSnapRaw), &snap); err != nil {
		t.Fatalf("unmarshal after_snapshot_json failed: %v", err)
	}
	if snap["batchId"] != resp1.BatchID {
		t.Fatalf("expected batchId in audit snapshot, got %+v", snap)
	}

	// 5. 200-recipient limit check (3rd request for teacher1, still within 3/min limit).
	overLimit := make([]map[string]any, service.MaxBatchMessageRecipients+1)
	for i := range overLimit {
		overLimit[i] = map[string]any{"studentId": student1.ID, "parentId": parent1.ID}
	}
	recOver := env.doJSON(http.MethodPost, "/api/teacher/messages/batch", map[string]any{
		"idempotencyKey": "batch-over-200",
		"recipients":     overLimit,
		"bodyTemplate":   "测试超限",
	}, teacher1.Token)
	if recOver.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for >200 recipients, got %d: %s", recOver.Code, recOver.Body.String())
	}

	// 6. Rate limiting: teacher1's 4th request within 1 minute must be rejected with 429 + Retry-After,
	// while teacher2 (same IP, different user ID) must still succeed!
	rec429 := env.doJSON(http.MethodPost, "/api/teacher/messages/batch", map[string]any{
		"idempotencyKey": "batch-rate-limit-hit",
		"recipients":     []map[string]any{{"studentId": student1.ID, "parentId": parent1.ID}},
		"bodyTemplate":   "触发限流",
	}, teacher1.Token)
	if rec429.Code != http.StatusTooManyRequests {
		t.Fatalf("expected 429 Too Many Requests for teacher1, got %d: %s", rec429.Code, rec429.Body.String())
	}
	if rec429.Header().Get("Retry-After") == "" {
		t.Fatalf("expected Retry-After header on 429 response")
	}

	recT2 := env.doJSON(http.MethodPost, "/api/teacher/messages/batch", map[string]any{
		"idempotencyKey": fmt.Sprintf("batch-t2-%d", time.Now().UnixNano()),
		"recipients":     []map[string]any{{"studentId": student2.ID, "parentId": parent2.ID, "classId": "cls_bm_2"}},
		"bodyTemplate":   "{{parentName}}您好，{{studentName}}今天表现很棒！",
	}, teacher2.Token)
	if recT2.Code != http.StatusCreated {
		t.Fatalf("expected teacher2 not to be blocked by teacher1 rate limit; got %d: %s", recT2.Code, recT2.Body.String())
	}
}
