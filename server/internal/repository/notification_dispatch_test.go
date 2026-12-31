package repository

import (
	"context"
	"errors"
	"log/slog"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

type fakeNotifPrefRecord struct {
	userID string
	pref   userNotifPrefRow
}

type fakeNotifRows struct {
	pgx.Rows
	records   []fakeNotifPrefRecord
	idx       int
	scanErrAt int // 1-based row index to fail Scan; 0 means never
	scanErr   error
	rowsErr   error
	closed    bool
}

func (r *fakeNotifRows) Close() {
	r.closed = true
}

func (r *fakeNotifRows) Err() error {
	return r.rowsErr
}

func (r *fakeNotifRows) CommandTag() pgconn.CommandTag {
	return pgconn.CommandTag{}
}

func (r *fakeNotifRows) FieldDescriptions() []pgconn.FieldDescription {
	return nil
}

func (r *fakeNotifRows) Next() bool {
	if r.closed || r.idx >= len(r.records) {
		return false
	}
	r.idx++
	return true
}

func (r *fakeNotifRows) Scan(dest ...any) error {
	if r.scanErrAt > 0 && r.idx == r.scanErrAt {
		return r.scanErr
	}
	rec := r.records[r.idx-1]
	*(dest[0].(*string)) = rec.userID
	*(dest[1].(*int)) = rec.pref.enableGrade
	*(dest[2].(*int)) = rec.pref.gradeThreshold
	*(dest[3].(*int)) = rec.pref.enableAssignment
	*(dest[4].(*int)) = rec.pref.enableAnnouncement
	*(dest[5].(*int)) = rec.pref.enableAttendance
	*(dest[6].(*int)) = rec.pref.enableMessage
	*(dest[7].(*int)) = rec.pref.enableAgent
	*(dest[8].(**string)) = rec.pref.quietStart
	*(dest[9].(**string)) = rec.pref.quietEnd
	return nil
}

func (r *fakeNotifRows) Values() ([]any, error) { return nil, nil }
func (r *fakeNotifRows) RawValues() [][]byte    { return nil }
func (r *fakeNotifRows) Conn() *pgx.Conn        { return nil }

type recordedNotifExec struct {
	sql             string
	ids             []string
	schoolIDs       []string
	userIDs         []string
	roles           []string
	categories      []string
	severities      []string
	titles          []string
	titleEns        []string
	bodies          []string
	bodyEns         []string
	targetViews     []string
	targetEntityIDs []*string
	childStudentIDs []*string
	isSilents       []int
}

type fakeNotificationDB struct {
	queryCalls []string
	queryArgs  [][]any
	queryRows  *fakeNotifRows
	queryErr   error

	execCalls  []recordedNotifExec
	execErrByN map[int]error // 1-based Exec call index -> error
}

func (f *fakeNotificationDB) Query(_ context.Context, sql string, args ...any) (pgx.Rows, error) {
	f.queryCalls = append(f.queryCalls, sql)
	f.queryArgs = append(f.queryArgs, args)
	if f.queryErr != nil {
		return nil, f.queryErr
	}
	if f.queryRows == nil {
		return &fakeNotifRows{}, nil
	}
	return f.queryRows, nil
}

func (f *fakeNotificationDB) Exec(_ context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	rec := recordedNotifExec{
		sql:             sql,
		ids:             append([]string(nil), arguments[0].([]string)...),
		schoolIDs:       append([]string(nil), arguments[1].([]string)...),
		userIDs:         append([]string(nil), arguments[2].([]string)...),
		roles:           append([]string(nil), arguments[3].([]string)...),
		categories:      append([]string(nil), arguments[4].([]string)...),
		severities:      append([]string(nil), arguments[5].([]string)...),
		titles:          append([]string(nil), arguments[6].([]string)...),
		titleEns:        append([]string(nil), arguments[7].([]string)...),
		bodies:          append([]string(nil), arguments[8].([]string)...),
		bodyEns:         append([]string(nil), arguments[9].([]string)...),
		targetViews:     append([]string(nil), arguments[10].([]string)...),
		targetEntityIDs: append([]*string(nil), arguments[11].([]*string)...),
		childStudentIDs: append([]*string(nil), arguments[12].([]*string)...),
		isSilents:       append([]int(nil), arguments[13].([]int)...),
	}
	f.execCalls = append(f.execCalls, rec)
	if err, ok := f.execErrByN[len(f.execCalls)]; ok && err != nil {
		return pgconn.CommandTag{}, err
	}
	return pgconn.NewCommandTag("INSERT"), nil
}

// fakeNotifTx embeds fakeTx (from tx_helpers_test.go) and forwards Query/Exec to fakeNotificationDB
// so (*pgAutoRemindTx).DispatchNotifications can be tested end-to-end without PostgreSQL.
type fakeNotifTx struct {
	fakeTx
	db *fakeNotificationDB
}

func (t *fakeNotifTx) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	return t.db.Query(ctx, sql, args...)
}

func (t *fakeNotifTx) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	return t.db.Exec(ctx, sql, arguments...)
}

type capturedLogRecord struct {
	level slog.Level
	msg   string
	attrs map[string]any
}

type capturingLogHandler struct {
	mu      sync.Mutex
	records []capturedLogRecord
}

func (h *capturingLogHandler) Enabled(_ context.Context, _ slog.Level) bool { return true }
func (h *capturingLogHandler) Handle(_ context.Context, r slog.Record) error {
	h.mu.Lock()
	defer h.mu.Unlock()
	attrs := make(map[string]any)
	r.Attrs(func(a slog.Attr) bool {
		attrs[a.Key] = a.Value.Any()
		return true
	})
	h.records = append(h.records, capturedLogRecord{
		level: r.Level,
		msg:   r.Message,
		attrs: attrs,
	})
	return nil
}
func (h *capturingLogHandler) WithAttrs(_ []slog.Attr) slog.Handler { return h }
func (h *capturingLogHandler) WithGroup(_ string) slog.Handler      { return h }

func withCapturedSlog(t *testing.T) *capturingLogHandler {
	t.Helper()
	h := &capturingLogHandler{}
	prev := slog.Default()
	slog.SetDefault(slog.New(h))
	t.Cleanup(func() {
		slog.SetDefault(prev)
	})
	return h
}

func TestDispatchNotifications_NilGuards(t *testing.T) {
	ctx := context.Background()
	item := NotificationInput{UserID: "usr_1", Title: "hello"}

	// Pool nil guard should not panic.
	DispatchNotifications(ctx, nil, []NotificationInput{item})

	// AutoRemindTx nil guards should return nil.
	var nilTxRepo *pgAutoRemindTx
	if err := nilTxRepo.DispatchNotifications(ctx, []NotificationInput{item}); err != nil {
		t.Fatalf("expected nil from nil pgAutoRemindTx, got %v", err)
	}
	if err := (&pgAutoRemindTx{}).DispatchNotifications(ctx, []NotificationInput{item}); err != nil {
		t.Fatalf("expected nil from nil tx handle, got %v", err)
	}

	// AIRepository nil guards should return nil.
	var nilAIRepo *AIRepository
	if err := nilAIRepo.InsertUrgentGuardrailNotifications(ctx, []NotificationInput{item}); err != nil {
		t.Fatalf("expected nil from nil AIRepository, got %v", err)
	}
	if err := (&AIRepository{}).InsertUrgentGuardrailNotifications(ctx, []NotificationInput{item}); err != nil {
		t.Fatalf("expected nil from AIRepository with nil pool, got %v", err)
	}
}

func TestDispatchNotificationsWithDB_PoolDegradesOnQueryAndBatchErrors(t *testing.T) {
	logs := withCapturedSlog(t)
	score60 := 60.0

	db := &fakeNotificationDB{
		queryErr: errors.New("pref db timeout"),
		execErrByN: map[int]error{
			2: errors.New("batch 2 transient error"),
		},
	}

	opts := poolNotificationDispatchOptions()
	opts.batchSize = 2
	opts.now = time.Date(2026, 12, 26, 10, 0, 0, 0, time.UTC)

	items := []NotificationInput{
		{UserID: "", Title: "missing user should skip"},
		{UserID: "usr_skip", Title: ""},
		{
			SchoolID: "sch_1", UserID: "usr_1", Role: "student", Category: "grade",
			Title: "数学测验", TitleEn: "Math Quiz", NormalizedScore: &score60,
		},
		{SchoolID: "sch_1", UserID: "usr_2", Role: "student", Category: "assignment", Title: "作业 2"},
		{SchoolID: "sch_1", UserID: "usr_3", Role: "student", Category: "assignment", Title: "作业 3"},
		{SchoolID: "sch_1", UserID: "usr_4", Role: "student", Category: "assignment", Title: "作业 4"},
		{SchoolID: "sch_1", UserID: "usr_5", Role: "student", Category: "assignment", Title: "作业 5"},
	}

	if err := dispatchNotificationsWithDB(context.Background(), db, items, opts); err != nil {
		t.Fatalf("pool mode must degrade without returning error, got %v", err)
	}

	// Query was attempted once and included grade_threshold.
	if len(db.queryCalls) != 1 || !strings.Contains(db.queryCalls[0], "grade_threshold") {
		t.Fatalf("expected 1 preference query with grade_threshold, got %v", db.queryCalls)
	}

	// 5 valid items with batchSize=2 -> 3 Exec calls; batch 2 failure must NOT stop batch 3.
	if len(db.execCalls) != 3 {
		t.Fatalf("expected 3 batch Exec calls (continuing after batch 2 failure), got %d", len(db.execCalls))
	}
	if len(db.execCalls[0].userIDs) != 2 || len(db.execCalls[1].userIDs) != 2 || len(db.execCalls[2].userIDs) != 1 {
		t.Fatalf("unexpected batch sizes: %d, %d, %d",
			len(db.execCalls[0].userIDs), len(db.execCalls[1].userIDs), len(db.execCalls[2].userIDs))
	}

	// Verify fallback to default grade_threshold (75) still upgraded usr_1's 60-score grade alert.
	if db.execCalls[0].severities[0] != "warning" ||
		!strings.HasPrefix(db.execCalls[0].titles[0], lowScoreAlertPrefixZh) ||
		!strings.HasPrefix(db.execCalls[0].titleEns[0], lowScoreAlertPrefixEn) ||
		db.execCalls[0].targetViews[0] != "overview" {
		t.Fatalf("expected default grade_threshold upgrade & default target_view, got sev=%q title=%q titleEn=%q tv=%q",
			db.execCalls[0].severities[0], db.execCalls[0].titles[0], db.execCalls[0].titleEns[0], db.execCalls[0].targetViews[0])
	}
	if db.execCalls[0].severities[1] != "info" {
		t.Fatalf("expected default severity 'info' for usr_2, got %q", db.execCalls[0].severities[1])
	}

	// Verify both expected warning logs were emitted.
	var sawPrefWarn, sawBatchWarn bool
	for _, rec := range logs.records {
		if rec.level == slog.LevelWarn && rec.msg == "notifications_preference_batch_lookup_failed" {
			sawPrefWarn = true
		}
		if rec.level == slog.LevelWarn && rec.msg == "notifications_batch_dispatch_failed" {
			sawBatchWarn = true
			if gotCount, ok := rec.attrs["count"].(int64); !ok || gotCount != 2 {
				t.Fatalf("expected count=2 in batch warn log, got %#v", rec.attrs["count"])
			}
		}
	}
	if !sawPrefWarn || !sawBatchWarn {
		t.Fatalf("expected both warn logs, sawPrefWarn=%v sawBatchWarn=%v records=%+v", sawPrefWarn, sawBatchWarn, logs.records)
	}
}

func TestDispatchNotificationsWithDB_PoolSkipsBadScanRowAndContinues(t *testing.T) {
	quietStart := "00:00"
	quietEnd := "23:59"
	rows := &fakeNotifRows{
		records: []fakeNotifPrefRecord{
			{userID: "usr_bad_scan"},
			{
				userID: "usr_disabled",
				pref: userNotifPrefRow{
					enableGrade: 1, gradeThreshold: 75,
					enableAssignment: 0, enableAnnouncement: 1, enableAttendance: 1, enableMessage: 1, enableAgent: 1,
				},
			},
			{
				userID: "usr_quiet",
				pref: userNotifPrefRow{
					enableGrade: 1, gradeThreshold: 75,
					enableAssignment: 1, enableAnnouncement: 1, enableAttendance: 1, enableMessage: 1, enableAgent: 1,
					quietStart: &quietStart, quietEnd: &quietEnd,
				},
			},
		},
		scanErrAt: 1,
		scanErr:   errors.New("corrupt row"),
	}
	db := &fakeNotificationDB{queryRows: rows}
	opts := poolNotificationDispatchOptions()
	opts.now = time.Date(2026, 12, 26, 12, 0, 0, 0, time.UTC)

	err := dispatchNotificationsWithDB(context.Background(), db, []NotificationInput{
		{UserID: "usr_bad_scan", Category: "assignment", Title: "A1"},
		{UserID: "usr_disabled", Category: "assignment", Title: "A2"},
		{UserID: "usr_quiet", Category: "assignment", Title: "A3"},
	}, opts)
	if err != nil {
		t.Fatalf("expected nil in pool mode on single row scan error, got %v", err)
	}
	if !rows.closed {
		t.Fatal("expected rows to be closed")
	}
	if len(db.execCalls) != 1 {
		t.Fatalf("expected 1 Exec call, got %d", len(db.execCalls))
	}
	if !reflect.DeepEqual(db.execCalls[0].userIDs, []string{"usr_bad_scan", "usr_quiet"}) {
		t.Fatalf("unexpected dispatched users: %v", db.execCalls[0].userIDs)
	}
	if !reflect.DeepEqual(db.execCalls[0].isSilents, []int{0, 1}) {
		t.Fatalf("expected is_silent=[0,1], got %v", db.execCalls[0].isSilents)
	}
}

func TestAutoRemindTx_DispatchNotifications_StrictErrorPropagation(t *testing.T) {
	ctx := context.Background()
	item := NotificationInput{SchoolID: "sch_1", UserID: "usr_1", Role: "student", Category: "assignment", Title: "作业催交"}

	t.Run("query error returns immediately without exec", func(t *testing.T) {
		sentinel := errors.New("tx query aborted")
		db := &fakeNotificationDB{queryErr: sentinel}
		txRepo := &pgAutoRemindTx{tx: &fakeNotifTx{db: db}}

		err := txRepo.DispatchNotifications(ctx, []NotificationInput{item})
		if !errors.Is(err, sentinel) {
			t.Fatalf("expected %v, got %v", sentinel, err)
		}
		if len(db.execCalls) != 0 {
			t.Fatalf("expected 0 Exec calls after Query error, got %d", len(db.execCalls))
		}
	})

	t.Run("scan error closes rows and returns immediately", func(t *testing.T) {
		sentinel := errors.New("scan type mismatch")
		rows := &fakeNotifRows{
			records:   []fakeNotifPrefRecord{{userID: "usr_1"}},
			scanErrAt: 1,
			scanErr:   sentinel,
		}
		db := &fakeNotificationDB{queryRows: rows}
		txRepo := &pgAutoRemindTx{tx: &fakeNotifTx{db: db}}

		err := txRepo.DispatchNotifications(ctx, []NotificationInput{item})
		if !errors.Is(err, sentinel) {
			t.Fatalf("expected %v, got %v", sentinel, err)
		}
		if !rows.closed {
			t.Fatal("expected rows.Close() to be called on scan error")
		}
		if len(db.execCalls) != 0 {
			t.Fatalf("expected 0 Exec calls after Scan error, got %d", len(db.execCalls))
		}
	})

	t.Run("rows.Err closes rows and returns immediately", func(t *testing.T) {
		sentinel := errors.New("cursor stream broken")
		rows := &fakeNotifRows{
			records: []fakeNotifPrefRecord{},
			rowsErr: sentinel,
		}
		db := &fakeNotificationDB{queryRows: rows}
		txRepo := &pgAutoRemindTx{tx: &fakeNotifTx{db: db}}

		err := txRepo.DispatchNotifications(ctx, []NotificationInput{item})
		if !errors.Is(err, sentinel) {
			t.Fatalf("expected %v, got %v", sentinel, err)
		}
		if !rows.closed {
			t.Fatal("expected rows.Close() to be called on rows.Err()")
		}
		if len(db.execCalls) != 0 {
			t.Fatalf("expected 0 Exec calls after rows.Err(), got %d", len(db.execCalls))
		}
	})

	t.Run("exec error stops subsequent batches and returns immediately", func(t *testing.T) {
		sentinel := errors.New("insert failed in tx")
		db := &fakeNotificationDB{
			execErrByN: map[int]error{1: sentinel},
		}
		opts := txNotificationDispatchOptions()
		opts.batchSize = 1

		err := dispatchNotificationsWithDB(ctx, db, []NotificationInput{
			item,
			{SchoolID: "sch_1", UserID: "usr_2", Role: "student", Category: "assignment", Title: "作业催交 2"},
		}, opts)
		if !errors.Is(err, sentinel) {
			t.Fatalf("expected %v, got %v", sentinel, err)
		}
		if len(db.execCalls) != 1 {
			t.Fatalf("expected strict error mode to stop after batch 1, got %d Exec calls", len(db.execCalls))
		}
	})
}

func TestAutoRemindTx_DispatchNotifications_GradeThresholdAndQuietHours(t *testing.T) {
	nowCST := time.Now().In(loadSchoolLocation(DefaultSchoolTimezone))
	quietStart := nowCST.Add(-2 * time.Hour).Format("15:04")
	quietEnd := nowCST.Add(2 * time.Hour).Format("15:04")
	score68 := 68.0
	score90 := 90.0

	rows := &fakeNotifRows{
		records: []fakeNotifPrefRecord{
			{
				userID: "usr_parent",
				pref: userNotifPrefRow{
					enableGrade: 1, gradeThreshold: 80,
					enableAssignment: 1, enableAnnouncement: 1, enableAttendance: 1, enableMessage: 1, enableAgent: 1,
					quietStart: &quietStart, quietEnd: &quietEnd,
				},
			},
			{
				userID: "usr_muted_assign",
				pref: userNotifPrefRow{
					enableGrade: 1, gradeThreshold: 80,
					enableAssignment: 0, enableAnnouncement: 1, enableAttendance: 1, enableMessage: 1, enableAgent: 1,
				},
			},
		},
	}
	db := &fakeNotificationDB{queryRows: rows}
	txRepo := &pgAutoRemindTx{tx: &fakeNotifTx{db: db}}

	err := txRepo.DispatchNotifications(context.Background(), []NotificationInput{
		{
			SchoolID: "sch_1", UserID: "usr_parent", Role: "parent", Category: "grade",
			Title: "数学测验（68/100）", TitleEn: "Math Quiz (68/100)", NormalizedScore: &score68,
		},
		{
			SchoolID: "sch_1", UserID: "usr_parent", Role: "parent", Category: "grade",
			Severity: "urgent", Title: "紧急成绩复核（90/100）", NormalizedScore: &score90,
		},
		{
			SchoolID: "sch_1", UserID: "usr_muted_assign", Role: "student", Category: "assignment",
			Title: "应被作业开关过滤",
		},
		{
			SchoolID: "sch_1", UserID: "usr_default_student", Role: "student", Category: "assignment",
			Title: "未保存偏好的作业催交",
		},
	})
	if err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(db.queryCalls) != 1 || !strings.Contains(db.queryCalls[0], "grade_threshold") {
		t.Fatalf("expected tx path to query grade_threshold, got %v", db.queryCalls)
	}
	if len(db.execCalls) != 1 {
		t.Fatalf("expected 1 Exec call, got %d", len(db.execCalls))
	}

	got := db.execCalls[0]
	if !reflect.DeepEqual(got.userIDs, []string{"usr_parent", "usr_parent", "usr_default_student"}) {
		t.Fatalf("unexpected dispatched users: %v", got.userIDs)
	}
	// Item 0: parent role keeps info severity without low-score prefix, and quiet hours -> is_silent=1
	if got.severities[0] != "info" ||
		strings.HasPrefix(got.titles[0], lowScoreAlertPrefixZh) ||
		strings.HasPrefix(got.titleEns[0], lowScoreAlertPrefixEn) ||
		got.isSilents[0] != 1 {
		t.Fatalf("unexpected item 0: sev=%q title=%q titleEn=%q silent=%d",
			got.severities[0], got.titles[0], got.titleEns[0], got.isSilents[0])
	}
	// Item 1: urgent severity penetrates quiet hours -> is_silent=0
	if got.severities[1] != "urgent" || got.isSilents[1] != 0 {
		t.Fatalf("expected urgent notification to bypass quiet hours, got sev=%q silent=%d",
			got.severities[1], got.isSilents[1])
	}
	// Item 2: assignment for user without saved preferences -> default enabled, info, is_silent=0
	if got.categories[2] != "assignment" || got.severities[2] != "info" || got.isSilents[2] != 0 {
		t.Fatalf("unexpected item 2: cat=%q sev=%q silent=%d",
			got.categories[2], got.severities[2], got.isSilents[2])
	}
}

func TestDispatchNotificationsWithDB_UrgentGuardrailPenetratesPreferencesAndQuietHours(t *testing.T) {
	ctx := context.Background()
	entityID := "sess_crisis_1"
	childID := "stu_1"
	db := &fakeNotificationDB{}

	items := []NotificationInput{
		{
			SchoolID: "sch_1", UserID: "usr_parent", Role: "parent",
			Category: "   ", Severity: "info", TargetView: "",
			Title: "紧急安全预警", TitleEn: "Urgent Safety Alert",
			Body: "请立即联系班主任", BodyEn: "Please contact homeroom teacher immediately",
			TargetEntityID: &entityID, ChildStudentID: &childID,
		},
		{
			SchoolID: "sch_1", UserID: "usr_teacher", Role: "teacher",
			Category: "  safety  ", Severity: "warning", TargetView: "  incidents  ",
			Title: "护栏触发",
		},
	}

	if err := dispatchNotificationsWithDB(ctx, db, items, urgentGuardrailNotificationDispatchOptions()); err != nil {
		t.Fatalf("unexpected error: %v", err)
	}
	if len(db.queryCalls) != 0 {
		t.Fatalf("urgent guardrail must skip notification_preferences query, got %d queries", len(db.queryCalls))
	}
	if len(db.execCalls) != 1 {
		t.Fatalf("expected 1 Exec call, got %d", len(db.execCalls))
	}

	got := db.execCalls[0]
	if !reflect.DeepEqual(got.categories, []string{"agent", "safety"}) {
		t.Fatalf("expected categories [agent safety], got %v", got.categories)
	}
	if !reflect.DeepEqual(got.severities, []string{"urgent", "urgent"}) {
		t.Fatalf("expected forced severity urgent, got %v", got.severities)
	}
	if !reflect.DeepEqual(got.targetViews, []string{"overview", "incidents"}) {
		t.Fatalf("expected targetViews [overview incidents], got %v", got.targetViews)
	}
	if !reflect.DeepEqual(got.isSilents, []int{0, 0}) {
		t.Fatalf("expected is_silent [0 0], got %v", got.isSilents)
	}
	for _, id := range got.ids {
		if !strings.HasPrefix(id, "ntf_") {
			t.Fatalf("expected ntf_ id prefix, got %q", id)
		}
	}

	// Verify Exec error is propagated.
	sentinel := errors.New("guardrail insert failed")
	errDB := &fakeNotificationDB{execErrByN: map[int]error{1: sentinel}}
	if err := dispatchNotificationsWithDB(ctx, errDB, items, urgentGuardrailNotificationDispatchOptions()); !errors.Is(err, sentinel) {
		t.Fatalf("expected %v, got %v", sentinel, err)
	}
}
