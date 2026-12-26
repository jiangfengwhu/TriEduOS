package router

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/db"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

type queryCounterTracer struct {
	count atomic.Int64
}

func (q *queryCounterTracer) TraceQueryStart(ctx context.Context, _ *pgx.Conn, _ pgx.TraceQueryStartData) context.Context {
	q.count.Add(1)
	return ctx
}

func (q *queryCounterTracer) TraceQueryEnd(_ context.Context, _ *pgx.Conn, _ pgx.TraceQueryEndData) {}

func (q *queryCounterTracer) Reset() {
	q.count.Store(0)
}

func (q *queryCounterTracer) Count() int64 {
	return q.count.Load()
}

type badgeSummaryTestEnv struct {
	*phase2AEnv
	tracer *queryCounterTracer
}

func setupBadgeSummaryEnv(t *testing.T) *badgeSummaryTestEnv {
	t.Helper()
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping real PostgreSQL 16 badge summary integration tests")
	}

	gin.SetMode(gin.TestMode)
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	adminPool, err := db.OpenPostgres(ctx, db.PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	t.Cleanup(func() { adminPool.Close() })

	schemaName := fmt.Sprintf("test_badge_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated test schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	tracer := &queryCounterTracer{}
	poolCfg, err := pgxpool.ParseConfig(testDSN)
	if err != nil {
		t.Fatalf("pgxpool.ParseConfig failed: %v", err)
	}
	poolCfg.MaxConns = 8
	poolCfg.MinConns = 1
	if poolCfg.ConnConfig.RuntimeParams == nil {
		poolCfg.ConnConfig.RuntimeParams = make(map[string]string)
	}
	poolCfg.ConnConfig.RuntimeParams["search_path"] = schemaName
	poolCfg.ConnConfig.Tracer = tracer

	pool, err := pgxpool.NewWithConfig(ctx, poolCfg)
	if err != nil {
		t.Fatalf("pgxpool.NewWithConfig failed: %v", err)
	}
	t.Cleanup(func() { pool.Close() })

	if _, err := db.RunMigrations(ctx, pool, filepath.Join("..", "..", "migrations")); err != nil {
		t.Fatalf("RunMigrations failed: %v", err)
	}

	store, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("NewLocalStorage failed: %v", err)
	}

	baseEnv := &phase2AEnv{
		t:          t,
		pool:       pool,
		store:      store,
		resetToken: make(map[string]string),
	}
	baseEnv.engine = New(Dependencies{
		Config: config.Config{
			AppEnv:            "test",
			JWTSecret:         "test-jwt-secret",
			SessionCookieName: "trieduos_session",
			EnableDemoLogin:   true,
			CORSAllowOrigins:  []string{"*"},
			StaticDir:         t.TempDir(),
		},
		DB:      pool,
		Storage: store,
	})

	return &badgeSummaryTestEnv{
		phase2AEnv: baseEnv,
		tracer:     tracer,
	}
}

func (e *badgeSummaryTestEnv) registerAndPromoteAdmin(t *testing.T, schoolID string) (string, string) {
	t.Helper()
	email := fmt.Sprintf("badge_admin_%d@trieduos.edu", time.Now().UTC().UnixNano())
	password := "AdminPass2026!"
	regRec := e.doJSON(http.MethodPost, "/api/auth/register", map[string]any{
		"email":       email,
		"password":    password,
		"displayName": "角标测试管理员",
		"role":        "teacher",
		"schoolId":    schoolID,
	}, "")
	if regRec.Code != http.StatusCreated && regRec.Code != http.StatusOK {
		t.Fatalf("register admin candidate failed (%d): %s", regRec.Code, regRec.Body.String())
	}
	regBody := decodeBody(t, regRec.Body.Bytes())
	userObj := regBody["user"].(map[string]any)
	adminID := userObj["id"].(string)

	ctx := context.Background()
	if _, err := e.pool.Exec(ctx, `UPDATE users SET role = 'admin', school_id = $1 WHERE id = $2`, schoolID, adminID); err != nil {
		t.Fatalf("promote admin failed: %v", err)
	}

	loginRec := e.doJSON(http.MethodPost, "/api/auth/login", map[string]any{
		"email":    email,
		"password": password,
	}, "")
	if loginRec.Code != http.StatusOK {
		t.Fatalf("login admin failed (%d): %s", loginRec.Code, loginRec.Body.String())
	}
	loginBody := decodeBody(t, loginRec.Body.Bytes())
	return loginBody["token"].(string), adminID
}

func decodeBadgeSummary(t *testing.T, raw []byte) repository.BadgeSummaryResponse {
	t.Helper()
	var res repository.BadgeSummaryResponse
	if err := json.Unmarshal(raw, &res); err != nil {
		t.Fatalf("unmarshal BadgeSummaryResponse failed: %v\nbody: %s", err, string(raw))
	}
	return res
}

func TestBadgeSummary_AllRolesParityPayloadSizeAndQueryCount(t *testing.T) {
	env := setupBadgeSummaryEnv(t)
	ctx := context.Background()
	repo := repository.NewCommunicationRepository(env.pool)

	teacherTok, teacherID := env.loginDemo(t, "teacher@triedu.cn", "")
	parentTok, parentID := env.loginDemo(t, "parent@triedu.cn", "")
	studentTok, studentID := env.loginDemo(t, "student@triedu.cn", "")

	var schoolID string
	if err := env.pool.QueryRow(ctx, `SELECT school_id FROM users WHERE id = $1`, teacherID).Scan(&schoolID); err != nil {
		t.Fatalf("lookup school_id failed: %v", err)
	}
	adminTok, adminID := env.registerAndPromoteAdmin(t, schoolID)

	// Unauthenticated request must be rejected.
	unauthRec := env.doJSON(http.MethodGet, "/api/badges/summary", nil, "")
	if unauthRec.Code != http.StatusUnauthorized {
		t.Fatalf("expected 401 for unauthenticated /api/badges/summary, got %d", unauthRec.Code)
	}

	// Seed deterministic unread & silent notifications across all 4 roles.
	seedNotif := func(id, userID, role string, isRead, isSilent int) {
		t.Helper()
		_, err := env.pool.Exec(
			ctx,
			`INSERT INTO notifications (id, school_id, user_id, role, category, severity, title, title_en, body, body_en, target_view, is_read, is_silent)
			 VALUES ($1, $2, $3, $4, 'announcement', 'info', '通知标题', 'Notification', '通知正文', 'Body', 'overview', $5, $6)`,
			id, schoolID, userID, role, isRead, isSilent,
		)
		if err != nil {
			t.Fatalf("insert notification %s failed: %v", id, err)
		}
	}
	seedNotif("notif_badge_p1", parentID, "parent", 0, 0)
	seedNotif("notif_badge_p2", parentID, "parent", 0, 1) // silent -> excluded
	seedNotif("notif_badge_p3", parentID, "parent", 1, 0) // read -> excluded
	seedNotif("notif_badge_t1", teacherID, "teacher", 0, 0)
	seedNotif("notif_badge_t2", teacherID, "teacher", 0, 0)
	seedNotif("notif_badge_s1", studentID, "student", 0, 0)
	seedNotif("notif_badge_a1", adminID, "admin", 0, 0)

	// Seed an announcement with a large bilingual body to verify payload slimming.
	largeBody := strings.Repeat("这是一段很长的校园公告正文内容用于验证角标聚合接口不返回正文。", 40)
	annRec := env.doJSON(http.MethodPost, "/api/announcements", map[string]any{
		"classId":  "cls_mid_8a",
		"titleZh":  "期末家长会通知",
		"titleEn":  "Final Parent Meeting",
		"bodyZh":   largeBody,
		"bodyEn":   strings.Repeat("Large English announcement body content. ", 40),
		"audience": "parents",
		"priority": "important",
	}, teacherTok)
	if annRec.Code != http.StatusCreated {
		t.Fatalf("create announcement failed (%d): %s", annRec.Code, annRec.Body.String())
	}

	// Parent sends 2 unread messages to teacher; teacher sends 1 unread message to parent.
	for i := 0; i < 2; i++ {
		mRec := env.doJSON(
			http.MethodPost,
			fmt.Sprintf("/api/parent/children/%s/threads/%s/messages", studentID, teacherID),
			map[string]any{"body": fmt.Sprintf("家长消息 %d", i+1)},
			parentTok,
		)
		if mRec.Code != http.StatusCreated {
			t.Fatalf("parent send message failed (%d): %s", mRec.Code, mRec.Body.String())
		}
	}
	tMsgRec := env.doJSON(
		http.MethodPost,
		fmt.Sprintf("/api/teacher/messages/threads/%s/%s", studentID, parentID),
		map[string]any{"body": "教师回复消息"},
		teacherTok,
	)
	if tMsgRec.Code != http.StatusCreated {
		t.Fatalf("teacher send message failed (%d): %s", tMsgRec.Code, tMsgRec.Body.String())
	}

	// ---- 1. Parent parity, payload size, and SQL query count ----
	parentUser := &auth.AuthUser{ID: parentID, SchoolID: schoolID, Role: "parent"}
	parentNotifs, err := repo.ListNotifications(ctx, parentID, true, "", 1, 0)
	if err != nil {
		t.Fatalf("ListNotifications(parent) failed: %v", err)
	}
	parentAnns, err := repo.ListAnnouncements(ctx, parentUser, "")
	if err != nil {
		t.Fatalf("ListAnnouncements(parent) failed: %v", err)
	}
	expectedParentUnack := 0
	for _, a := range parentAnns {
		if !a.AcknowledgedByMe {
			expectedParentUnack++
		}
	}
	parentMsgSummary, err := repo.GetUnreadSummaryForParent(ctx, parentID)
	if err != nil {
		t.Fatalf("GetUnreadSummaryForParent failed: %v", err)
	}

	pRec := env.doJSON(http.MethodGet, "/api/badges/summary", nil, parentTok)
	if pRec.Code != http.StatusOK {
		t.Fatalf("GET /api/badges/summary (parent) failed (%d): %s", pRec.Code, pRec.Body.String())
	}
	if len(pRec.Body.Bytes()) >= 512 {
		t.Fatalf("parent badge summary payload too large (%d bytes): %s", len(pRec.Body.Bytes()), pRec.Body.String())
	}
	if strings.Contains(pRec.Body.String(), "校园公告正文") || strings.Contains(pRec.Body.String(), "contacts") {
		t.Fatalf("parent badge summary leaked announcement body or contacts: %s", pRec.Body.String())
	}
	pBadge := decodeBadgeSummary(t, pRec.Body.Bytes())
	if pBadge.UnreadNotifications != parentNotifs.UnreadCount {
		t.Fatalf("parent unreadNotifications mismatch: got %d want %d", pBadge.UnreadNotifications, parentNotifs.UnreadCount)
	}
	if pBadge.UnreadAnnouncements != expectedParentUnack {
		t.Fatalf("parent unreadAnnouncements mismatch: got %d want %d", pBadge.UnreadAnnouncements, expectedParentUnack)
	}
	if pBadge.UnreadMessages != parentMsgSummary.TotalUnread {
		t.Fatalf("parent unreadMessages mismatch: got %d want %d", pBadge.UnreadMessages, parentMsgSummary.TotalUnread)
	}
	if pBadge.UnreadByChild[studentID] != parentMsgSummary.UnreadByChild[studentID] {
		t.Fatalf("parent unreadByChild[%s] mismatch: got %d want %d", studentID, pBadge.UnreadByChild[studentID], parentMsgSummary.UnreadByChild[studentID])
	}

	// Parent with skipMessages=1
	pSkipRec := env.doJSON(http.MethodGet, "/api/badges/summary?skipMessages=1", nil, parentTok)
	if pSkipRec.Code != http.StatusOK {
		t.Fatalf("GET /api/badges/summary?skipMessages=1 (parent) failed (%d): %s", pSkipRec.Code, pSkipRec.Body.String())
	}
	pSkipBadge := decodeBadgeSummary(t, pSkipRec.Body.Bytes())
	if pSkipBadge.UnreadNotifications != parentNotifs.UnreadCount || pSkipBadge.UnreadAnnouncements != expectedParentUnack {
		t.Fatalf("parent skipMessages=1 unexpected notif/ann counts: %+v", pSkipBadge)
	}
	if pSkipBadge.UnreadMessages != 0 || len(pSkipBadge.UnreadByChild) != 0 {
		t.Fatalf("parent skipMessages=1 should omit message counts, got %+v", pSkipBadge)
	}

	// SQL query count assertions via pgx.QueryTracer on repository method
	env.tracer.Reset()
	if _, err := repo.GetBadgeSummary(ctx, parentUser, false); err != nil {
		t.Fatalf("repo.GetBadgeSummary(parent, false) failed: %v", err)
	}
	if got := env.tracer.Count(); got != 4 {
		t.Fatalf("parent GetBadgeSummary(skipMessages=false) SQL count = %d, want 4", got)
	}

	env.tracer.Reset()
	if _, err := repo.GetBadgeSummary(ctx, parentUser, true); err != nil {
		t.Fatalf("repo.GetBadgeSummary(parent, true) failed: %v", err)
	}
	if got := env.tracer.Count(); got != 2 {
		t.Fatalf("parent GetBadgeSummary(skipMessages=true) SQL count = %d, want 2", got)
	}

	// ---- 2. Teacher parity, payload size, and SQL query count ----
	teacherUser := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}
	teacherNotifs, err := repo.ListNotifications(ctx, teacherID, true, "", 1, 0)
	if err != nil {
		t.Fatalf("ListNotifications(teacher) failed: %v", err)
	}
	teacherThreads, err := repo.ListTeacherThreads(ctx, teacherUser, "")
	if err != nil {
		t.Fatalf("ListTeacherThreads failed: %v", err)
	}

	tRec := env.doJSON(http.MethodGet, "/api/badges/summary", nil, teacherTok)
	if tRec.Code != http.StatusOK {
		t.Fatalf("GET /api/badges/summary (teacher) failed (%d): %s", tRec.Code, tRec.Body.String())
	}
	if len(tRec.Body.Bytes()) >= 160 {
		t.Fatalf("teacher badge summary payload too large (%d bytes): %s", len(tRec.Body.Bytes()), tRec.Body.String())
	}
	tBadge := decodeBadgeSummary(t, tRec.Body.Bytes())
	if tBadge.UnreadNotifications != teacherNotifs.UnreadCount {
		t.Fatalf("teacher unreadNotifications mismatch: got %d want %d", tBadge.UnreadNotifications, teacherNotifs.UnreadCount)
	}
	if tBadge.UnreadMessages != teacherThreads.TotalUnread || tBadge.UnreadMessages < 2 {
		t.Fatalf("teacher unreadMessages mismatch: got %d want %d", tBadge.UnreadMessages, teacherThreads.TotalUnread)
	}
	if tBadge.UnreadAnnouncements != 0 {
		t.Fatalf("teacher unreadAnnouncements expected 0, got %d", tBadge.UnreadAnnouncements)
	}

	tSkipRec := env.doJSON(http.MethodGet, "/api/badges/summary?skipMessages=true", nil, teacherTok)
	if tSkipRec.Code != http.StatusOK {
		t.Fatalf("GET /api/badges/summary?skipMessages=true (teacher) failed (%d): %s", tSkipRec.Code, tSkipRec.Body.String())
	}
	tSkipBadge := decodeBadgeSummary(t, tSkipRec.Body.Bytes())
	if tSkipBadge.UnreadNotifications != teacherNotifs.UnreadCount || tSkipBadge.UnreadMessages != 0 {
		t.Fatalf("teacher skipMessages=true mismatch: %+v", tSkipBadge)
	}

	env.tracer.Reset()
	if _, err := repo.GetBadgeSummary(ctx, teacherUser, false); err != nil {
		t.Fatalf("repo.GetBadgeSummary(teacher, false) failed: %v", err)
	}
	if got := env.tracer.Count(); got != 2 {
		t.Fatalf("teacher GetBadgeSummary(skipMessages=false) SQL count = %d, want 2", got)
	}

	env.tracer.Reset()
	if _, err := repo.GetBadgeSummary(ctx, teacherUser, true); err != nil {
		t.Fatalf("repo.GetBadgeSummary(teacher, true) failed: %v", err)
	}
	if got := env.tracer.Count(); got != 1 {
		t.Fatalf("teacher GetBadgeSummary(skipMessages=true) SQL count = %d, want 1", got)
	}

	// ---- 3. Student & Admin parity, payload size, and SQL query count ----
	for _, tc := range []struct {
		name string
		tok  string
		user *auth.AuthUser
	}{
		{"student", studentTok, &auth.AuthUser{ID: studentID, SchoolID: schoolID, Role: "student"}},
		{"admin", adminTok, &auth.AuthUser{ID: adminID, SchoolID: schoolID, Role: "admin"}},
	} {
		notifs, err := repo.ListNotifications(ctx, tc.user.ID, true, "", 1, 0)
		if err != nil {
			t.Fatalf("ListNotifications(%s) failed: %v", tc.name, err)
		}
		rec := env.doJSON(http.MethodGet, "/api/badges/summary", nil, tc.tok)
		if rec.Code != http.StatusOK {
			t.Fatalf("GET /api/badges/summary (%s) failed (%d): %s", tc.name, rec.Code, rec.Body.String())
		}
		if len(rec.Body.Bytes()) >= 160 {
			t.Fatalf("%s badge summary payload too large (%d bytes): %s", tc.name, len(rec.Body.Bytes()), rec.Body.String())
		}
		badge := decodeBadgeSummary(t, rec.Body.Bytes())
		if badge.UnreadNotifications != notifs.UnreadCount {
			t.Fatalf("%s unreadNotifications mismatch: got %d want %d", tc.name, badge.UnreadNotifications, notifs.UnreadCount)
		}
		if badge.UnreadMessages != 0 || badge.UnreadAnnouncements != 0 || len(badge.UnreadByChild) != 0 {
			t.Fatalf("%s expected zero messages/announcements, got %+v", tc.name, badge)
		}

		env.tracer.Reset()
		if _, err := repo.GetBadgeSummary(ctx, tc.user, false); err != nil {
			t.Fatalf("repo.GetBadgeSummary(%s, false) failed: %v", tc.name, err)
		}
		if got := env.tracer.Count(); got != 1 {
			t.Fatalf("%s GetBadgeSummary SQL count = %d, want 1", tc.name, got)
		}
	}
}

func TestBadgeSummary_EdgeCases_TeacherTransferUnlinkedParentAndUntruncatedAnnouncements(t *testing.T) {
	env := setupBadgeSummaryEnv(t)
	ctx := context.Background()
	repo := repository.NewCommunicationRepository(env.pool)

	teacherTok, teacherID := env.loginDemo(t, "teacher@triedu.cn", "")
	parentTok, parentID := env.loginDemo(t, "parent@triedu.cn", "")
	_, studentID := env.loginDemo(t, "student@triedu.cn", "")

	var schoolID string
	if err := env.pool.QueryRow(ctx, `SELECT school_id FROM users WHERE id = $1`, teacherID).Scan(&schoolID); err != nil {
		t.Fatalf("lookup school_id failed: %v", err)
	}
	teacherUser := &auth.AuthUser{ID: teacherID, SchoolID: schoolID, Role: "teacher"}

	threadsBaseline, err := repo.ListTeacherThreads(ctx, teacherUser, "")
	if err != nil {
		t.Fatalf("ListTeacherThreads baseline failed: %v", err)
	}
	baseTeacherUnread := threadsBaseline.TotalUnread

	// Create a second class taught by the same teacher and enroll the same student in both classes
	// to verify multi-class enrollment does not double-count unread messages.
	cls2Rec := env.doJSON(http.MethodPost, "/api/classes", map[string]any{
		"className":   "数学竞赛拓展班",
		"classNameEn": "Math Olympiad Class",
		"gradeLevel":  8,
		"stage":       "middle",
	}, teacherTok)
	if cls2Rec.Code != http.StatusCreated {
		t.Fatalf("create second class failed (%d): %s", cls2Rec.Code, cls2Rec.Body.String())
	}
	cls2ID := decodeBody(t, cls2Rec.Body.Bytes())["class"].(map[string]any)["id"].(string)
	if _, err := env.pool.Exec(
		ctx,
		`INSERT INTO class_enrollments (id, class_id, student_user_id) VALUES ($1, $2, $3)`,
		"enr_multi_cls_badge", cls2ID, studentID,
	); err != nil {
		t.Fatalf("enroll student in second class failed: %v", err)
	}

	// Send 1 unread message from linked parent to teacher.
	mRec := env.doJSON(
		http.MethodPost,
		fmt.Sprintf("/api/parent/children/%s/threads/%s/messages", studentID, teacherID),
		map[string]any{"body": "双班学生测试消息"},
		parentTok,
	)
	if mRec.Code != http.StatusCreated {
		t.Fatalf("send parent message failed (%d): %s", mRec.Code, mRec.Body.String())
	}

	// Insert an orphaned unread message from an unlinked user (not in parent_student_links)
	// and a message with NULL student_user_id: neither should be counted.
	if _, err := env.pool.Exec(
		ctx,
		`INSERT INTO home_school_messages (id, school_id, class_id, student_user_id, sender_user_id, recipient_user_id, subject, body)
		 VALUES
		   ('msg_unlinked_sender', $1, 'cls_mid_8a', $2, $3, $4, 'orphaned', '未关联发送者'),
		   ('msg_null_student', $1, 'cls_mid_8a', NULL, $5, $4, 'direct', '无学生关联消息')`,
		schoolID, studentID, studentID, teacherID, parentID,
	); err != nil {
		t.Fatalf("insert edge-case messages failed: %v", err)
	}

	threadsBefore, err := repo.ListTeacherThreads(ctx, teacherUser, "")
	if err != nil {
		t.Fatalf("ListTeacherThreads before transfer failed: %v", err)
	}
	summaryBefore, err := repo.GetBadgeSummary(ctx, teacherUser, false)
	if err != nil {
		t.Fatalf("GetBadgeSummary before transfer failed: %v", err)
	}
	if summaryBefore.UnreadMessages != threadsBefore.TotalUnread || summaryBefore.UnreadMessages != baseTeacherUnread+1 {
		t.Fatalf("expected %d unread messages (baseline %d + 1, no multi-class double count, no unlinked/null-student), summary=%d threads=%d",
			baseTeacherUnread+1, baseTeacherUnread, summaryBefore.UnreadMessages, threadsBefore.TotalUnread)
	}

	// Simulate teacher transfer away from all classes containing this student.
	if _, err := env.pool.Exec(ctx, `DELETE FROM class_enrollments WHERE student_user_id = $1`, studentID); err != nil {
		t.Fatalf("remove student class enrollments failed: %v", err)
	}
	threadsAfterTransfer, err := repo.ListTeacherThreads(ctx, teacherUser, "")
	if err != nil {
		t.Fatalf("ListTeacherThreads after transfer failed: %v", err)
	}
	summaryAfterTransfer, err := repo.GetBadgeSummary(ctx, teacherUser, false)
	if err != nil {
		t.Fatalf("GetBadgeSummary after transfer failed: %v", err)
	}
	if summaryAfterTransfer.UnreadMessages != threadsAfterTransfer.TotalUnread || summaryAfterTransfer.UnreadMessages != 0 {
		t.Fatalf("after teacher class transfer expected 0 unread messages, summary=%d threads=%d",
			summaryAfterTransfer.UnreadMessages, threadsAfterTransfer.TotalUnread)
	}

	// Verify parent untruncated unacknowledged announcements count (> 80 rows).
	// ListAnnouncements truncates at LIMIT 80, whereas GetBadgeSummary COUNT(*) returns the true total.
	var baseUnack int
	if err := env.pool.QueryRow(
		ctx,
		`SELECT COUNT(*)
		 FROM announcements a
		 LEFT JOIN announcement_receipts ar ON ar.announcement_id = a.id AND ar.user_id = $1
		 WHERE a.school_id = $2
		   AND a.audience IN ('all', 'parents')
		   AND a.class_id IS NULL
		   AND ar.acknowledged_at IS NULL`,
		parentID, schoolID,
	).Scan(&baseUnack); err != nil {
		t.Fatalf("count baseline school-wide unack announcements failed: %v", err)
	}

	const extraAnnouncements = 85
	for i := 0; i < extraAnnouncements; i++ {
		if _, err := env.pool.Exec(
			ctx,
			`INSERT INTO announcements (id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en, audience, priority)
			 VALUES ($1, $2, NULL, $3, $4, $4, '正文', 'body', 'parents', 'normal')`,
			fmt.Sprintf("ann_overflow_%03d", i), schoolID, teacherID, fmt.Sprintf("校园公告 %d", i),
		); err != nil {
			t.Fatalf("insert overflow announcement %d failed: %v", i, err)
		}
	}

	pRec := env.doJSON(http.MethodGet, "/api/badges/summary?skipMessages=1", nil, parentTok)
	if pRec.Code != http.StatusOK {
		t.Fatalf("GET /api/badges/summary (parent overflow) failed (%d): %s", pRec.Code, pRec.Body.String())
	}
	pBadge := decodeBadgeSummary(t, pRec.Body.Bytes())
	expectedTotal := baseUnack + extraAnnouncements
	if pBadge.UnreadAnnouncements != expectedTotal {
		t.Fatalf("parent untruncated unreadAnnouncements = %d, want %d (must exceed LIMIT 80 truncation)", pBadge.UnreadAnnouncements, expectedTotal)
	}
}
