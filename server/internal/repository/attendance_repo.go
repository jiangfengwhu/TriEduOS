package repository

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// AttendanceRepository handles PostgreSQL persistence for attendance_records,
// leave_requests, and related home_school_messages / notifications.
type AttendanceRepository struct {
	pool *pgxpool.Pool
}

func NewAttendanceRepository(pool *pgxpool.Pool) *AttendanceRepository {
	return &AttendanceRepository{pool: pool}
}

type AttendanceItem struct {
	ID              string `json:"id"`
	ClassID         string `json:"classId"`
	StudentID       string `json:"studentId"`
	StudentName     string `json:"studentName"`
	StudentNameEn   string `json:"studentNameEn"`
	RecordDate      string `json:"recordDate"`
	TimetableSlotID string `json:"timetableSlotId"`
	PeriodLabel     string `json:"periodLabel"`
	Status          string `json:"status"`
	NoteZh          string `json:"noteZh"`
	NoteEn          string `json:"noteEn"`
}

type AttendanceUpsertRow struct {
	ID              string
	StudentUserID   string
	TimetableSlotID string
	PeriodLabel     string
	Status          string
	NoteZh          string
	NoteEn          string
}

type LeaveSyncSlot struct {
	TimetableSlotID string
	PeriodLabel     string
}

type HomeSchoolMessageInsert struct {
	ID              string
	SchoolID        string
	ClassID         string
	SenderUserID    string
	RecipientUserID string
	StudentUserID   string
	Subject         string
	Body            string
	CreatedAt       time.Time
}

type LeaveRequest struct {
	ID             string  `json:"id"`
	SchoolID       string  `json:"schoolId"`
	ClassID        string  `json:"classId"`
	ClassName      string  `json:"className"`
	ClassNameEn    string  `json:"classNameEn"`
	StudentID      string  `json:"studentId"`
	StudentName    string  `json:"studentName"`
	StudentNameEn  string  `json:"studentNameEn"`
	ParentID       string  `json:"parentId"`
	ParentName     string  `json:"parentName"`
	ParentNameEn   string  `json:"parentNameEn"`
	LeaveType      string  `json:"leaveType"`
	DurationSlot   string  `json:"durationSlot"`
	StartDate      string  `json:"startDate"`
	EndDate        string  `json:"endDate"`
	Reason         string  `json:"reason"`
	AttachmentKey  *string `json:"attachmentKey"`
	AttachmentName *string `json:"attachmentName"`
	Status         string  `json:"status"`
	ReviewerID     *string `json:"reviewerId"`
	ReviewerName   *string `json:"reviewerName"`
	ReviewerNameEn *string `json:"reviewerNameEn"`
	ReviewNote     string  `json:"reviewNote"`
	ReviewedAt     *string `json:"reviewedAt"`
	CreatedAt      string  `json:"createdAt"`
	UpdatedAt      string  `json:"updatedAt"`
}

type StudentEnrolledClass struct {
	ClassID     string
	ClassName   string
	ClassNameEn string
}

func (r *AttendanceRepository) Pool() *pgxpool.Pool {
	return r.pool
}

func (r *AttendanceRepository) ListAttendanceRecords(
	ctx context.Context,
	classID, date, fromDate, toDate string,
	limit, offset int,
	timetableSlotID *string,
) ([]AttendanceItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	conditions := []string{"ar.class_id = $1"}
	args := []any{classID}
	argIdx := 2

	if date != "" {
		conditions = append(conditions, fmt.Sprintf("ar.record_date = $%d", argIdx))
		args = append(args, date)
		argIdx++
	} else {
		if fromDate != "" {
			conditions = append(conditions, fmt.Sprintf("ar.record_date >= $%d", argIdx))
			args = append(args, fromDate)
			argIdx++
		}
		if toDate != "" {
			conditions = append(conditions, fmt.Sprintf("ar.record_date <= $%d", argIdx))
			args = append(args, toDate)
			argIdx++
		}
	}
	if timetableSlotID != nil {
		conditions = append(conditions, fmt.Sprintf("ar.timetable_slot_id = $%d", argIdx))
		args = append(args, *timetableSlotID)
		argIdx++
	}

	sql := fmt.Sprintf(`
SELECT ar.id, ar.class_id, ar.student_user_id, ar.record_date,
       COALESCE(ar.timetable_slot_id, ''), COALESCE(ar.period_label, ''),
       ar.status, ar.note_zh, ar.note_en,
       u.display_name, u.display_name_en
FROM attendance_records ar
JOIN users u ON u.id = ar.student_user_id
WHERE %s
ORDER BY ar.record_date DESC, ar.timetable_slot_id ASC, u.display_name ASC
LIMIT $%d OFFSET $%d`,
		strings.Join(conditions, " AND "), argIdx, argIdx+1,
	)
	args = append(args, limit, offset)

	rows, err := r.pool.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	records := make([]AttendanceItem, 0)
	for rows.Next() {
		var rec AttendanceItem
		if err := rows.Scan(
			&rec.ID, &rec.ClassID, &rec.StudentID, &rec.RecordDate,
			&rec.TimetableSlotID, &rec.PeriodLabel,
			&rec.Status, &rec.NoteZh, &rec.NoteEn, &rec.StudentName, &rec.StudentNameEn,
		); err != nil {
			return nil, err
		}
		records = append(records, rec)
	}
	return records, rows.Err()
}

func (r *AttendanceRepository) BulkUpsertAttendance(
	ctx context.Context,
	classID, recordedBy, recordDate string,
	entries []AttendanceUpsertRow,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	if len(entries) == 0 {
		return nil
	}

	// Deduplicate by (StudentUserID, TimetableSlotID) keeping the last entry so PostgreSQL
	// ON CONFLICT DO UPDATE does not fail with "cannot affect row a second time".
	type dedupeKey struct {
		studentID string
		slotID    string
	}
	deduped := make([]AttendanceUpsertRow, 0, len(entries))
	idxByKey := make(map[dedupeKey]int, len(entries))
	for _, e := range entries {
		k := dedupeKey{studentID: e.StudentUserID, slotID: e.TimetableSlotID}
		if idx, exists := idxByKey[k]; exists {
			deduped[idx] = e
		} else {
			idxByKey[k] = len(deduped)
			deduped = append(deduped, e)
		}
	}

	ids := make([]string, len(deduped))
	studentIDs := make([]string, len(deduped))
	slotIDs := make([]string, len(deduped))
	periodLabels := make([]string, len(deduped))
	statuses := make([]string, len(deduped))
	notesZh := make([]string, len(deduped))
	notesEn := make([]string, len(deduped))
	for i, e := range deduped {
		ids[i] = e.ID
		studentIDs[i] = e.StudentUserID
		slotIDs[i] = e.TimetableSlotID
		periodLabels[i] = e.PeriodLabel
		statuses[i] = e.Status
		notesZh[i] = e.NoteZh
		notesEn[i] = e.NoteEn
	}

	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, timetable_slot_id, period_label, status, note_zh, note_en)
		 SELECT id, $1, student_user_id, $2, $3, timetable_slot_id, period_label, status, note_zh, note_en
		 FROM UNNEST($4::text[], $5::text[], $6::text[], $7::text[], $8::text[], $9::text[], $10::text[])
		   AS t(id, student_user_id, timetable_slot_id, period_label, status, note_zh, note_en)
		 ON CONFLICT (class_id, student_user_id, record_date, timetable_slot_id) DO UPDATE SET
		   recorded_by = EXCLUDED.recorded_by,
		   period_label = CASE WHEN EXCLUDED.period_label <> '' THEN EXCLUDED.period_label ELSE attendance_records.period_label END,
		   status = EXCLUDED.status,
		   note_zh = EXCLUDED.note_zh,
		   note_en = EXCLUDED.note_en`,
		classID, recordedBy, recordDate, ids, studentIDs, slotIDs, periodLabels, statuses, notesZh, notesEn,
	)
	return err
}

func (r *AttendanceRepository) GetClassName(ctx context.Context, classID string) (string, error) {
	if err := RequirePool(r.pool); err != nil {
		return classID, err
	}
	var name string
	err := r.pool.QueryRow(ctx, `SELECT class_name FROM grades_classes WHERE id = $1 LIMIT 1`, classID).Scan(&name)
	if errors.Is(err, pgx.ErrNoRows) {
		return classID, nil
	}
	if err != nil {
		return classID, err
	}
	return name, nil
}

func (r *AttendanceRepository) ListLinkedParentIDs(ctx context.Context, studentID string) ([]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `SELECT parent_user_id FROM parent_student_links WHERE student_user_id = $1`, studentID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var ids []string
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

func (r *AttendanceRepository) ListLinkedParentIDsByStudents(ctx context.Context, studentIDs []string) (map[string][]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	result := make(map[string][]string)
	if len(studentIDs) == 0 {
		return result, nil
	}

	unique := make([]string, 0, len(studentIDs))
	seen := make(map[string]struct{}, len(studentIDs))
	for _, sid := range studentIDs {
		if sid == "" {
			continue
		}
		if _, ok := seen[sid]; !ok {
			seen[sid] = struct{}{}
			unique = append(unique, sid)
		}
	}
	if len(unique) == 0 {
		return result, nil
	}

	rows, err := r.pool.Query(
		ctx,
		`SELECT student_user_id, parent_user_id FROM parent_student_links WHERE student_user_id = ANY($1)`,
		unique,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var sid, pid string
		if err := rows.Scan(&sid, &pid); err != nil {
			return nil, err
		}
		result[sid] = append(result[sid], pid)
	}
	return result, rows.Err()
}

func (r *AttendanceRepository) BulkInsertHomeSchoolMessages(ctx context.Context, msgs []HomeSchoolMessageInsert) (int, error) {
	if err := RequirePool(r.pool); err != nil {
		return 0, err
	}
	if len(msgs) == 0 {
		return 0, nil
	}

	const batchSize = 500
	totalInserted := 0
	for start := 0; start < len(msgs); start += batchSize {
		end := min(start+batchSize, len(msgs))
		chunk := msgs[start:end]
		n := len(chunk)

		ids := make([]string, n)
		schoolIDs := make([]string, n)
		classIDs := make([]string, n)
		senderIDs := make([]string, n)
		recipientIDs := make([]string, n)
		studentIDs := make([]string, n)
		subjects := make([]string, n)
		bodies := make([]string, n)
		createdAts := make([]time.Time, n)

		for i, m := range chunk {
			id := m.ID
			if id == "" {
				id = auth.NewID("msg", 12)
			}
			ids[i] = id
			schoolIDs[i] = m.SchoolID
			classIDs[i] = m.ClassID
			senderIDs[i] = m.SenderUserID
			recipientIDs[i] = m.RecipientUserID
			studentIDs[i] = m.StudentUserID
			subjects[i] = m.Subject
			bodies[i] = m.Body
			createdAts[i] = m.CreatedAt.UTC()
		}

		tag, err := r.pool.Exec(
			ctx,
			`INSERT INTO home_school_messages (
				id, school_id, class_id, sender_user_id, recipient_user_id,
				student_user_id, subject, body, read_at, created_at
			)
			SELECT id, school_id, class_id, sender_user_id, recipient_user_id,
			       student_user_id, subject, body, NULL, created_at
			FROM UNNEST(
				$1::text[], $2::text[], $3::text[], $4::text[], $5::text[],
				$6::text[], $7::text[], $8::text[], $9::timestamptz[]
			) AS t(id, school_id, class_id, sender_user_id, recipient_user_id, student_user_id, subject, body, created_at)`,
			ids, schoolIDs, classIDs, senderIDs, recipientIDs,
			studentIDs, subjects, bodies, createdAts,
		)
		if err != nil {
			return totalInserted, err
		}
		totalInserted += int(tag.RowsAffected())
	}
	return totalInserted, nil
}

func (r *AttendanceRepository) InsertHomeSchoolMessage(
	ctx context.Context,
	schoolID, classID, senderUserID, recipientUserID, studentUserID, subject, body string,
	now time.Time,
) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO home_school_messages (
			id, school_id, class_id, sender_user_id, recipient_user_id,
			student_user_id, subject, body, read_at, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, $9)`,
		auth.NewID("msg", 12), schoolID, classID, senderUserID, recipientUserID, studentUserID, subject, body, now.UTC(),
	)
	return err
}

const leaveRequestSelectCols = `
SELECT lr.id, lr.school_id, lr.class_id,
       gc.class_name, gc.class_name_en,
       lr.student_id, s.display_name, s.display_name_en,
       lr.parent_id, p.display_name, p.display_name_en,
       lr.leave_type, COALESCE(lr.duration_slot, 'full_day'), lr.start_date, lr.end_date, lr.reason,
       lr.attachment_key, lr.attachment_name, lr.status,
       lr.reviewer_id, rv.display_name, rv.display_name_en,
       lr.review_note, lr.reviewed_at, lr.created_at, lr.updated_at
FROM leave_requests lr
JOIN grades_classes gc ON gc.id = lr.class_id
JOIN users s ON s.id = lr.student_id
JOIN users p ON p.id = lr.parent_id
LEFT JOIN users rv ON rv.id = lr.reviewer_id`

func scanLeaveRequest(row pgx.Row) (*LeaveRequest, error) {
	var (
		lr         LeaveRequest
		reviewedAt *time.Time
		createdAt  time.Time
		updatedAt  time.Time
	)
	err := row.Scan(
		&lr.ID, &lr.SchoolID, &lr.ClassID,
		&lr.ClassName, &lr.ClassNameEn,
		&lr.StudentID, &lr.StudentName, &lr.StudentNameEn,
		&lr.ParentID, &lr.ParentName, &lr.ParentNameEn,
		&lr.LeaveType, &lr.DurationSlot, &lr.StartDate, &lr.EndDate, &lr.Reason,
		&lr.AttachmentKey, &lr.AttachmentName, &lr.Status,
		&lr.ReviewerID, &lr.ReviewerName, &lr.ReviewerNameEn,
		&lr.ReviewNote, &reviewedAt, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	lr.ReviewedAt = FormatISOPtr(reviewedAt)
	lr.CreatedAt = FormatISO(createdAt)
	lr.UpdatedAt = FormatISO(updatedAt)
	return &lr, nil
}

func (r *AttendanceRepository) ListClassLeaveRequests(ctx context.Context, classID, statusFilter string) ([]LeaveRequest, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		rows pgx.Rows
		err  error
	)
	if statusFilter != "" {
		rows, err = r.pool.Query(
			ctx,
			leaveRequestSelectCols+` WHERE lr.class_id = $1 AND lr.status = $2 ORDER BY lr.created_at DESC LIMIT 100`,
			classID, statusFilter,
		)
	} else {
		rows, err = r.pool.Query(
			ctx,
			leaveRequestSelectCols+` WHERE lr.class_id = $1 ORDER BY CASE WHEN lr.status = 'pending' THEN 0 ELSE 1 END, lr.created_at DESC LIMIT 100`,
			classID,
		)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]LeaveRequest, 0)
	for rows.Next() {
		lr, err := scanLeaveRequest(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *lr)
	}
	return list, rows.Err()
}

func (r *AttendanceRepository) FindClassLeaveRequest(ctx context.Context, classID, requestID string) (*LeaveRequest, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	lr, err := scanLeaveRequest(r.pool.QueryRow(
		ctx,
		leaveRequestSelectCols+` WHERE lr.id = $1 AND lr.class_id = $2 LIMIT 1`,
		requestID, classID,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return lr, nil
}

func (r *AttendanceRepository) ReviewLeaveRequestTx(
	ctx context.Context,
	existing *LeaveRequest,
	reviewer *auth.AuthUser,
	decision, reviewNote string,
	syncDates []string,
	slotsByDate map[string][]LeaveSyncSlot,
	now time.Time,
) (syncedDays int, overwrittenPresentDays int, err error) {
	if err := RequirePool(r.pool); err != nil {
		return 0, 0, err
	}
	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return 0, 0, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	_, err = tx.Exec(
		ctx,
		`UPDATE leave_requests
		 SET status = $1, reviewer_id = $2, review_note = $3, reviewed_at = $4, updated_at = $5
		 WHERE id = $6`,
		decision, reviewer.ID, reviewNote, now.UTC(), now.UTC(), existing.ID,
	)
	if err != nil {
		return 0, 0, err
	}

	if decision == "approved" && len(syncDates) > 0 {
		noteZh := "事假审批自动回写"
		noteEn := "Auto-synced from approved personal leave"
		if existing.LeaveType == "sick" {
			noteZh = "病假审批自动回写"
			noteEn = "Auto-synced from approved sick leave"
		}

		for _, dateStr := range syncDates {
			targets := slotsByDate[dateStr]
			if len(targets) == 0 {
				targets = []LeaveSyncSlot{{TimetableSlotID: "", PeriodLabel: ""}}
			}

			dateOverwritten := false
			for _, target := range targets {
				var prevStatus string
				scanErr := tx.QueryRow(
					ctx,
					`SELECT status FROM attendance_records
					 WHERE class_id = $1 AND student_user_id = $2 AND record_date = $3 AND timetable_slot_id = $4
					 LIMIT 1`,
					existing.ClassID, existing.StudentID, dateStr, target.TimetableSlotID,
				).Scan(&prevStatus)
				if scanErr == nil && prevStatus == "present" {
					dateOverwritten = true
				} else if scanErr != nil && !errors.Is(scanErr, pgx.ErrNoRows) {
					return 0, 0, scanErr
				}

				_, err = tx.Exec(
					ctx,
					`INSERT INTO attendance_records (id, class_id, student_user_id, recorded_by, record_date, timetable_slot_id, period_label, status, note_zh, note_en)
					 VALUES ($1, $2, $3, $4, $5, $6, $7, 'excused', $8, $9)
					 ON CONFLICT (class_id, student_user_id, record_date, timetable_slot_id) DO UPDATE SET
					   recorded_by = EXCLUDED.recorded_by,
					   period_label = CASE WHEN EXCLUDED.period_label <> '' THEN EXCLUDED.period_label ELSE attendance_records.period_label END,
					   status = 'excused',
					   note_zh = EXCLUDED.note_zh,
					   note_en = EXCLUDED.note_en`,
					auth.NewID("att", 10), existing.ClassID, existing.StudentID, reviewer.ID, dateStr,
					target.TimetableSlotID, target.PeriodLabel, noteZh, noteEn,
				)
				if err != nil {
					return 0, 0, err
				}
			}

			if dateOverwritten {
				overwrittenPresentDays++
			}
			syncedDays++
		}
	}

	decisionZh := "已驳回"
	decisionEn := "Rejected"
	syncLine := ""
	if decision == "approved" {
		decisionZh = "已批准"
		decisionEn = "Approved"
		syncLine = fmt.Sprintf(" 已自动同步 %d 天考勤为「已请假」。", syncedDays)
	}
	noteLine := ""
	if reviewNote != "" {
		noteLine = " 审批备注：" + reviewNote
	}

	_, err = tx.Exec(
		ctx,
		`INSERT INTO home_school_messages (
			id, school_id, class_id, sender_user_id, recipient_user_id,
			student_user_id, subject, body, read_at, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NULL, $9)`,
		auth.NewID("msg", 12),
		existing.SchoolID,
		existing.ClassID,
		reviewer.ID,
		existing.ParentID,
		existing.StudentID,
		fmt.Sprintf("请假审批结果 / Leave Request %s", decisionEn),
		fmt.Sprintf("%s（%s 至 %s）的请假申请%s。%s%s", existing.StudentName, existing.StartDate, existing.EndDate, decisionZh, syncLine, noteLine),
		now.UTC(),
	)
	if err != nil {
		return 0, 0, err
	}

	if err := tx.Commit(ctx); err != nil {
		return 0, 0, err
	}
	return syncedDays, overwrittenPresentDays, nil
}

func (r *AttendanceRepository) ListParentLeaveRequests(ctx context.Context, parentID, studentID string) ([]LeaveRequest, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		leaveRequestSelectCols+` WHERE lr.student_id = $1 AND lr.parent_id = $2 ORDER BY lr.created_at DESC LIMIT 50`,
		studentID, parentID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]LeaveRequest, 0)
	for rows.Next() {
		lr, err := scanLeaveRequest(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *lr)
	}
	return list, rows.Err()
}

func (r *AttendanceRepository) ListStudentEnrolledClasses(ctx context.Context, studentID string) ([]StudentEnrolledClass, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT ce.class_id, gc.class_name, gc.class_name_en
		 FROM class_enrollments ce
		 JOIN grades_classes gc ON gc.id = ce.class_id
		 WHERE ce.student_user_id = $1
		 ORDER BY ce.created_at ASC`,
		studentID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	var classes []StudentEnrolledClass
	for rows.Next() {
		var c StudentEnrolledClass
		if err := rows.Scan(&c.ClassID, &c.ClassName, &c.ClassNameEn); err != nil {
			return nil, err
		}
		classes = append(classes, c)
	}
	return classes, rows.Err()
}

func (r *AttendanceRepository) FindStudentFallbackClass(ctx context.Context, studentID string) (*StudentEnrolledClass, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var c StudentEnrolledClass
	err := r.pool.QueryRow(
		ctx,
		`SELECT rp.class_id, gc.class_name, gc.class_name_en
		 FROM role_profiles rp
		 JOIN grades_classes gc ON gc.id = rp.class_id
		 WHERE rp.user_id = $1 AND rp.class_id IS NOT NULL
		 LIMIT 1`,
		studentID,
	).Scan(&c.ClassID, &c.ClassName, &c.ClassNameEn)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &c, nil
}

type ActiveLeaveWindow struct {
	ID           string
	StartDate    string
	EndDate      string
	DurationSlot string
	Status       string
}

func (r *AttendanceRepository) ListActiveStudentLeaveRequests(ctx context.Context, studentID string) ([]ActiveLeaveWindow, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, start_date, end_date, COALESCE(duration_slot, 'full_day'), status
		 FROM leave_requests
		 WHERE student_id = $1 AND status IN ('pending', 'approved')
		 ORDER BY start_date ASC`,
		studentID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]ActiveLeaveWindow, 0)
	for rows.Next() {
		var w ActiveLeaveWindow
		if err := rows.Scan(&w.ID, &w.StartDate, &w.EndDate, &w.DurationSlot, &w.Status); err != nil {
			return nil, err
		}
		list = append(list, w)
	}
	return list, rows.Err()
}

func (r *AttendanceRepository) CreateLeaveRequest(
	ctx context.Context,
	id, schoolID, classID, studentID, parentID, leaveType, durationSlot, startDate, endDate, reason string,
	attachmentKey, attachmentName *string,
	now time.Time,
) (*LeaveRequest, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if durationSlot == "" {
		durationSlot = "full_day"
	}
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO leave_requests (
			id, school_id, class_id, student_id, parent_id, leave_type, duration_slot,
			start_date, end_date, reason, attachment_key, attachment_name,
			status, reviewer_id, review_note, reviewed_at, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'pending', NULL, '', NULL, $13, $14)`,
		id, schoolID, classID, studentID, parentID, leaveType, durationSlot,
		startDate, endDate, reason, attachmentKey, attachmentName,
		now.UTC(), now.UTC(),
	)
	if err != nil {
		return nil, err
	}
	return scanLeaveRequest(r.pool.QueryRow(ctx, leaveRequestSelectCols+` WHERE lr.id = $1 LIMIT 1`, id))
}

type LeaveRequestBasic struct {
	ID        string
	ParentID  string
	StudentID string
	Status    string
}

func (r *AttendanceRepository) FindLeaveRequestBasic(ctx context.Context, requestID string) (*LeaveRequestBasic, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var b LeaveRequestBasic
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, parent_id, student_id, status FROM leave_requests WHERE id = $1 LIMIT 1`,
		requestID,
	).Scan(&b.ID, &b.ParentID, &b.StudentID, &b.Status)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &b, nil
}

func (r *AttendanceRepository) CancelLeaveRequest(ctx context.Context, requestID string, now time.Time) (*LeaveRequest, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if _, err := r.pool.Exec(
		ctx,
		`UPDATE leave_requests SET status = 'cancelled', updated_at = $1 WHERE id = $2`,
		now.UTC(), requestID,
	); err != nil {
		return nil, err
	}
	return scanLeaveRequest(r.pool.QueryRow(ctx, leaveRequestSelectCols+` WHERE lr.id = $1 LIMIT 1`, requestID))
}

func (r *AttendanceRepository) ListClassTeacherIDs(ctx context.Context, classID string) ([]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	set := make(map[string]struct{})
	var homeroom *string
	err := r.pool.QueryRow(ctx, `SELECT homeroom_teacher_id FROM grades_classes WHERE id = $1 LIMIT 1`, classID).Scan(&homeroom)
	if err == nil && homeroom != nil && *homeroom != "" {
		set[*homeroom] = struct{}{}
	}

	rows, err := r.pool.Query(ctx, `SELECT DISTINCT teacher_user_id FROM subjects_courses WHERE class_id = $1`, classID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var tid string
			if scanErr := rows.Scan(&tid); scanErr == nil && tid != "" {
				set[tid] = struct{}{}
			}
		}
	}

	ids := make([]string, 0, len(set))
	for id := range set {
		ids = append(ids, id)
	}
	return ids, nil
}
