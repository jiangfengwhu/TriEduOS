package repository

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// ParentConferenceEvent 表示一场家长会或教师答疑预约活动。
type ParentConferenceEvent struct {
	ID                  string  `json:"id"`
	SchoolID            string  `json:"schoolId"`
	ClassID             string  `json:"classId"`
	ClassName           string  `json:"className"`
	ClassNameEn         string  `json:"classNameEn"`
	TeacherUserID       string  `json:"teacherUserId"`
	TeacherName         string  `json:"teacherName"`
	TeacherNameEn       string  `json:"teacherNameEn"`
	Title               string  `json:"title"`
	Description         string  `json:"description"`
	EventType           string  `json:"eventType"`
	EventDate           string  `json:"eventDate"`
	StartTime           string  `json:"startTime"`
	EndTime             string  `json:"endTime"`
	SlotDurationMinutes int     `json:"slotDurationMinutes"`
	SlotCapacity        int     `json:"slotCapacity"`
	Location            string  `json:"location"`
	MeetingLink         string  `json:"meetingLink"`
	Status              string  `json:"status"`
	ChangeDeadlineAt    *string `json:"changeDeadlineAt,omitempty"`
	RemindBeforeMinutes int     `json:"remindBeforeMinutes"`
	LastRemindedAt      *string `json:"lastRemindedAt,omitempty"`
	TotalSlots          int     `json:"totalSlots"`
	OpenSlots           int     `json:"openSlots"`
	TotalCapacity       int     `json:"totalCapacity"`
	BookedCount         int     `json:"bookedCount"`
	CreatedByUserID     string  `json:"createdByUserId"`
	CreatedAt           string  `json:"createdAt"`
	UpdatedAt           string  `json:"updatedAt"`
}

// ParentConferenceSlotInsert 为批量建档输入结构。
type ParentConferenceSlotInsert struct {
	ID        string
	SlotIndex int
	StartAt   time.Time
	EndAt     time.Time
	StartTime string
	EndTime   string
	Capacity  int
}

// ParentConferenceEventInsert 为新建活动输入结构。
type ParentConferenceEventInsert struct {
	ID                  string
	SchoolID            string
	ClassID             string
	TeacherUserID       string
	Title               string
	Description         string
	EventType           string
	EventDate           string
	StartTime           string
	EndTime             string
	SlotDurationMinutes int
	SlotCapacity        int
	Location            string
	MeetingLink         string
	ChangeDeadlineAt    *time.Time
	RemindBeforeMinutes int
	CreatedByUserID     string
}

// ParentConferenceEventUpdate 为编辑活动字段的补丁结构。
type ParentConferenceEventUpdate struct {
	Title               *string
	Description         *string
	Location            *string
	MeetingLink         *string
	Status              *string
	ChangeDeadlineAt    **time.Time
	RemindBeforeMinutes *int
}

// TeacherConferenceSlotBooking 为教师端可见的单条有效预约明细。
type TeacherConferenceSlotBooking struct {
	BookingID     string `json:"bookingId"`
	SlotID        string `json:"slotId"`
	StartTime     string `json:"startTime"`
	EndTime       string `json:"endTime"`
	StudentID     string `json:"studentId"`
	StudentName   string `json:"studentName"`
	StudentNameEn string `json:"studentNameEn"`
	ParentID      string `json:"parentId"`
	ParentName    string `json:"parentName"`
	ParentNameEn  string `json:"parentNameEn"`
	Note          string `json:"note"`
	BookedAt      string `json:"bookedAt"`
}

// TeacherConferenceSlot 为教师端可见的分档详情（含该档预约名单）。
type TeacherConferenceSlot struct {
	ID           string                         `json:"id"`
	EventID      string                         `json:"eventId"`
	SlotIndex    int                            `json:"slotIndex"`
	StartAt      string                         `json:"startAt"`
	EndAt        string                         `json:"endAt"`
	StartTime    string                         `json:"startTime"`
	EndTime      string                         `json:"endTime"`
	Capacity     int                            `json:"capacity"`
	BookedCount  int                            `json:"bookedCount"`
	Remaining    int                            `json:"remaining"`
	Status       string                         `json:"status"`
	CancelReason string                         `json:"cancelReason,omitempty"`
	Bookings     []TeacherConferenceSlotBooking `json:"bookings"`
}

// UnbookedConferenceStudent 表示班级中尚未预约该活动的学生及其关联家长。
type UnbookedConferenceStudent struct {
	StudentID     string   `json:"studentId"`
	StudentName   string   `json:"studentName"`
	StudentNameEn string   `json:"studentNameEn"`
	ParentIDs     []string `json:"parentIds"`
	ParentNames   []string `json:"parentNames"`
}

// TeacherConferenceDetailResponse 为教师端活动详情全量视图。
type TeacherConferenceDetailResponse struct {
	Event            ParentConferenceEvent          `json:"event"`
	Slots            []TeacherConferenceSlot        `json:"slots"`
	BookedStudents   []TeacherConferenceSlotBooking `json:"bookedStudents"`
	UnbookedStudents []UnbookedConferenceStudent    `json:"unbookedStudents"`
}

// ParentConferenceSlotView 为家长端隐私脱敏后的分档视图（严禁包含其他家庭任何个人信息）。
type ParentConferenceSlotView struct {
	ID           string `json:"id"`
	EventID      string `json:"eventId"`
	SlotIndex    int    `json:"slotIndex"`
	StartAt      string `json:"startAt"`
	EndAt        string `json:"endAt"`
	StartTime    string `json:"startTime"`
	EndTime      string `json:"endTime"`
	Capacity     int    `json:"capacity"`
	BookedCount  int    `json:"bookedCount"`
	Remaining    int    `json:"remaining"`
	Status       string `json:"status"`
	Availability string `json:"availability"` // "available" | "full" | "booked_by_me" | "cancelled"
	IsBookedByMe bool   `json:"isBookedByMe"`
}

// ParentConferenceMyBooking 为家长本人当前学生的预约详情。
type ParentConferenceMyBooking struct {
	ID            string `json:"id"`
	EventID       string `json:"eventId"`
	SlotID        string `json:"slotId"`
	StudentID     string `json:"studentId"`
	StartAt       string `json:"startAt"`
	EndAt         string `json:"endAt"`
	StartTime     string `json:"startTime"`
	EndTime       string `json:"endTime"`
	Note          string `json:"note"`
	Status        string `json:"status"`
	CanModify     bool   `json:"canModify"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

// ParentConferenceEventView 为家长端可见的活动卡片与分档列表。
type ParentConferenceEventView struct {
	Event     ParentConferenceEvent      `json:"event"`
	Slots     []ParentConferenceSlotView `json:"slots"`
	MyBooking *ParentConferenceMyBooking `json:"myBooking,omitempty"`
}

// CancelledSlotBookingRecord 表示教师取消时段时受影响的家长预约记录。
type CancelledSlotBookingRecord struct {
	BookingID     string
	ParentUserID  string
	StudentUserID string
	StudentName   string
	StartTime     string
	EndTime       string
}

// UpcomingConferenceReminder 表示待推送会前提醒的有效预约记录。
type UpcomingConferenceReminder struct {
	BookingID     string
	SchoolID      string
	EventID       string
	EventTitle    string
	EventDate     string
	StartTime     string
	EndTime       string
	Location      string
	MeetingLink   string
	TeacherUserID string
	TeacherName   string
	ParentUserID  string
	StudentUserID string
	StudentName   string
}

// ParentConferenceRepository 负责家长会活动、分档与预约的 PostgreSQL 16 持久化与事务控制。
type ParentConferenceRepository struct {
	pool *pgxpool.Pool
}

// NewParentConferenceRepository 构造家长会预约仓储。
func NewParentConferenceRepository(pool *pgxpool.Pool) *ParentConferenceRepository {
	return &ParentConferenceRepository{pool: pool}
}

// Pool 返回底层 PostgreSQL 连接池。
func (r *ParentConferenceRepository) Pool() *pgxpool.Pool {
	if r == nil {
		return nil
	}
	return r.pool
}

// GetSchoolTimezone 查询学校时区，不存在时回退至默认时区。
func (r *ParentConferenceRepository) GetSchoolTimezone(ctx context.Context, schoolID string) string {
	if r == nil || r.pool == nil || strings.TrimSpace(schoolID) == "" {
		return DefaultTimezone
	}
	var tz string
	if err := r.pool.QueryRow(ctx, `SELECT COALESCE(timezone, '') FROM schools WHERE id = $1`, schoolID).Scan(&tz); err != nil {
		return DefaultTimezone
	}
	if strings.TrimSpace(tz) == "" {
		return DefaultTimezone
	}
	return tz
}

// ClassLinkedParentStudent 表示班级在籍学生与关联活跃家长的配对关系。
type ClassLinkedParentStudent struct {
	ParentUserID  string
	StudentUserID string
}

// ListClassLinkedParentStudents 返回某班级所有在籍学生与关联活跃家长的配对关系（去重并排序）。
func (r *ParentConferenceRepository) ListClassLinkedParentStudents(
	ctx context.Context,
	schoolID, classID string,
) ([]ClassLinkedParentStudent, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT DISTINCT psl.parent_user_id, ce.student_user_id
		 FROM class_enrollments ce
		 JOIN users stu ON stu.id = ce.student_user_id AND stu.school_id = $1
		 JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id
		 JOIN users u ON u.id = psl.parent_user_id AND u.school_id = $1 AND u.status = 'active'
		 WHERE ce.class_id = $2
		 ORDER BY psl.parent_user_id ASC, ce.student_user_id ASC`,
		schoolID, classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	pairs := make([]ClassLinkedParentStudent, 0)
	for rows.Next() {
		var pair ClassLinkedParentStudent
		if err := rows.Scan(&pair.ParentUserID, &pair.StudentUserID); err != nil {
			return nil, err
		}
		pairs = append(pairs, pair)
	}
	return pairs, rows.Err()
}

// ListClassLinkedParentIDs 返回某班级所有在籍学生关联的家长用户 ID（去重）。
func (r *ParentConferenceRepository) ListClassLinkedParentIDs(ctx context.Context, schoolID, classID string) ([]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT DISTINCT psl.parent_user_id
		 FROM class_enrollments ce
		 JOIN users stu ON stu.id = ce.student_user_id AND stu.school_id = $1
		 JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id
		 JOIN users u ON u.id = psl.parent_user_id AND u.school_id = $1 AND u.status = 'active'
		 WHERE ce.class_id = $2
		 ORDER BY psl.parent_user_id ASC`,
		schoolID, classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	ids := make([]string, 0)
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids = append(ids, id)
	}
	return ids, rows.Err()
}

// IsParentLinkedToStudentInClass 校验家长与学生在同校绑定且学生位于目标班级。
func (r *ParentConferenceRepository) IsParentLinkedToStudentInClass(
	ctx context.Context,
	schoolID, parentUserID, studentUserID, classID string,
) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var exists bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS(
			SELECT 1
			FROM parent_student_links psl
			JOIN users par ON par.id = psl.parent_user_id AND par.school_id = $1
			JOIN users stu ON stu.id = psl.student_user_id AND stu.school_id = $1
			JOIN class_enrollments ce ON ce.student_user_id = psl.student_user_id
			JOIN grades_classes gc ON gc.id = ce.class_id AND gc.school_id = $1
			WHERE psl.parent_user_id = $2
			  AND psl.student_user_id = $3
			  AND ce.class_id = $4
		)`,
		schoolID, parentUserID, studentUserID, classID,
	).Scan(&exists)
	return exists, err
}

// IsParentLinkedToStudent 校验家长与学生在同校绑定。
func (r *ParentConferenceRepository) IsParentLinkedToStudent(
	ctx context.Context,
	schoolID, parentUserID, studentUserID string,
) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var exists bool
	err := r.pool.QueryRow(
		ctx,
		`SELECT EXISTS(
			SELECT 1
			FROM parent_student_links psl
			JOIN users par ON par.id = psl.parent_user_id AND par.school_id = $1
			JOIN users stu ON stu.id = psl.student_user_id AND stu.school_id = $1
			WHERE psl.parent_user_id = $2
			  AND psl.student_user_id = $3
		)`,
		schoolID, parentUserID, studentUserID,
	).Scan(&exists)
	return exists, err
}

const selectConferenceEventBase = `
SELECT e.id, e.school_id, e.class_id,
       COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, ''),
       e.teacher_user_id,
       COALESCE(t.display_name, ''), COALESCE(t.display_name_en, ''),
       e.title, e.description, e.event_type,
       TO_CHAR(e.event_date, 'YYYY-MM-DD'),
       e.start_time, e.end_time, e.slot_duration_minutes, e.slot_capacity,
       e.location, e.meeting_link, e.status,
       e.change_deadline_at, e.remind_before_minutes, e.last_reminded_at,
       COALESCE(agg.total_slots, 0),
       COALESCE(agg.open_slots, 0),
       COALESCE(agg.total_capacity, 0),
       COALESCE(agg.booked_count, 0),
       e.created_by_user_id, e.created_at, e.updated_at
FROM parent_conference_events e
LEFT JOIN grades_classes gc ON gc.id = e.class_id
LEFT JOIN users t ON t.id = e.teacher_user_id
LEFT JOIN LATERAL (
  SELECT COUNT(*)::int AS total_slots,
         COUNT(*) FILTER (WHERE s.status = 'open')::int AS open_slots,
         COALESCE(SUM(s.capacity) FILTER (WHERE s.status = 'open'), 0)::int AS total_capacity,
         COALESCE(SUM(s.booked_count) FILTER (WHERE s.status = 'open'), 0)::int AS booked_count
  FROM parent_conference_slots s
  WHERE s.event_id = e.id
) agg ON TRUE`

func scanConferenceEvent(row pgx.Row) (*ParentConferenceEvent, error) {
	var (
		ev             ParentConferenceEvent
		changeDeadline *time.Time
		lastReminded   *time.Time
		createdAt      time.Time
		updatedAt      time.Time
	)
	err := row.Scan(
		&ev.ID, &ev.SchoolID, &ev.ClassID,
		&ev.ClassName, &ev.ClassNameEn,
		&ev.TeacherUserID,
		&ev.TeacherName, &ev.TeacherNameEn,
		&ev.Title, &ev.Description, &ev.EventType,
		&ev.EventDate,
		&ev.StartTime, &ev.EndTime, &ev.SlotDurationMinutes, &ev.SlotCapacity,
		&ev.Location, &ev.MeetingLink, &ev.Status,
		&changeDeadline, &ev.RemindBeforeMinutes, &lastReminded,
		&ev.TotalSlots, &ev.OpenSlots, &ev.TotalCapacity, &ev.BookedCount,
		&ev.CreatedByUserID, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	ev.ChangeDeadlineAt = FormatISOPtr(changeDeadline)
	ev.LastRemindedAt = FormatISOPtr(lastReminded)
	ev.CreatedAt = FormatISO(createdAt)
	ev.UpdatedAt = FormatISO(updatedAt)
	return &ev, nil
}

// CreateEventWithSlots 在同一事务内原子创建家长会活动与全部连续时段分档。
func (r *ParentConferenceRepository) CreateEventWithSlots(
	ctx context.Context,
	ev ParentConferenceEventInsert,
	slots []ParentConferenceSlotInsert,
) (*ParentConferenceEvent, error) {
	err := WithTxInternal(ctx, r.pool, "failed to begin conference event transaction", "failed to commit conference event transaction", func(tx pgx.Tx) error {
		_, err := tx.Exec(
			ctx,
			`INSERT INTO parent_conference_events (
				id, school_id, class_id, teacher_user_id, title, description, event_type,
				event_date, start_time, end_time, slot_duration_minutes, slot_capacity,
				location, meeting_link, status, change_deadline_at, remind_before_minutes,
				created_by_user_id, created_at, updated_at
			) VALUES (
				$1, $2, $3, $4, $5, $6, $7,
				$8::date, $9, $10, $11, $12,
				$13, $14, 'open', $15, $16,
				$17, NOW(), NOW()
			)`,
			ev.ID, ev.SchoolID, ev.ClassID, ev.TeacherUserID, ev.Title, ev.Description, ev.EventType,
			ev.EventDate, ev.StartTime, ev.EndTime, ev.SlotDurationMinutes, ev.SlotCapacity,
			ev.Location, ev.MeetingLink, ev.ChangeDeadlineAt, ev.RemindBeforeMinutes,
			ev.CreatedByUserID,
		)
		if err != nil {
			return err
		}

		for _, s := range slots {
			_, err := tx.Exec(
				ctx,
				`INSERT INTO parent_conference_slots (
					id, school_id, event_id, slot_index, start_at, end_at,
					start_time, end_time, capacity, booked_count, status, created_at, updated_at
				) VALUES (
					$1, $2, $3, $4, $5, $6,
					$7, $8, $9, 0, 'open', NOW(), NOW()
				)`,
				s.ID, ev.SchoolID, ev.ID, s.SlotIndex, s.StartAt, s.EndAt,
				s.StartTime, s.EndTime, s.Capacity,
			)
			if err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return r.GetEventByID(ctx, ev.SchoolID, ev.ID)
}

// GetEventByID 按 school_id + eventID 查询单个家长会活动。
func (r *ParentConferenceRepository) GetEventByID(ctx context.Context, schoolID, eventID string) (*ParentConferenceEvent, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	ev, err := scanConferenceEvent(r.pool.QueryRow(
		ctx,
		selectConferenceEventBase+` WHERE e.school_id = $1 AND e.id = $2`,
		schoolID, eventID,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	return ev, err
}

// ListTeacherEvents 查询教师可管理的家长会活动列表（按租户与班级过滤）。
func (r *ParentConferenceRepository) ListTeacherEvents(
	ctx context.Context,
	schoolID, teacherUserID, classID string,
	isAdmin bool,
) ([]ParentConferenceEvent, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		args []any
		cond []string
	)
	args = append(args, schoolID)
	cond = append(cond, "e.school_id = $1")

	if strings.TrimSpace(classID) != "" {
		args = append(args, classID)
		cond = append(cond, fmt.Sprintf("e.class_id = $%d", len(args)))
	}
	if !isAdmin {
		args = append(args, teacherUserID)
		p := len(args)
		cond = append(cond, fmt.Sprintf(`(
			e.teacher_user_id = $%d
			OR EXISTS (
				SELECT 1 FROM grades_classes gc2
				WHERE gc2.id = e.class_id AND gc2.school_id = $1 AND gc2.homeroom_teacher_id = $%d
			)
			OR EXISTS (
				SELECT 1 FROM class_teachers ct
				WHERE ct.class_id = e.class_id AND ct.teacher_user_id = $%d
			)
		)`, p, p, p))
	}

	query := selectConferenceEventBase +
		" WHERE " + strings.Join(cond, " AND ") +
		" ORDER BY e.event_date DESC, e.created_at DESC LIMIT 100"

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	events := make([]ParentConferenceEvent, 0)
	for rows.Next() {
		ev, err := scanConferenceEvent(rows)
		if err != nil {
			return nil, err
		}
		events = append(events, *ev)
	}
	return events, rows.Err()
}

// UpdateEvent 更新家长会活动说明、地点、链接、状态或截止时间。
func (r *ParentConferenceRepository) UpdateEvent(
	ctx context.Context,
	schoolID, eventID string,
	patch ParentConferenceEventUpdate,
) (*ParentConferenceEvent, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	sets := make([]string, 0, 8)
	args := make([]any, 0, 10)
	args = append(args, schoolID, eventID)

	addSet := func(col string, val any) {
		args = append(args, val)
		sets = append(sets, fmt.Sprintf("%s = $%d", col, len(args)))
	}

	if patch.Title != nil {
		addSet("title", *patch.Title)
	}
	if patch.Description != nil {
		addSet("description", *patch.Description)
	}
	if patch.Location != nil {
		addSet("location", *patch.Location)
	}
	if patch.MeetingLink != nil {
		addSet("meeting_link", *patch.MeetingLink)
	}
	if patch.Status != nil {
		addSet("status", *patch.Status)
	}
	if patch.ChangeDeadlineAt != nil {
		addSet("change_deadline_at", *patch.ChangeDeadlineAt)
	}
	if patch.RemindBeforeMinutes != nil {
		addSet("remind_before_minutes", *patch.RemindBeforeMinutes)
	}
	if len(sets) == 0 {
		return r.GetEventByID(ctx, schoolID, eventID)
	}
	sets = append(sets, "updated_at = NOW()")

	tag, err := r.pool.Exec(
		ctx,
		`UPDATE parent_conference_events SET `+strings.Join(sets, ", ")+` WHERE school_id = $1 AND id = $2`,
		args...,
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, nil
	}
	return r.GetEventByID(ctx, schoolID, eventID)
}

// CancelSlot 事务锁定并取消单个时段，自动取消该时段下的有效预约并返回受影响的家长列表。
func (r *ParentConferenceRepository) CancelSlot(
	ctx context.Context,
	schoolID, eventID, slotID, reason string,
) ([]CancelledSlotBookingRecord, error) {
	affected := make([]CancelledSlotBookingRecord, 0)
	err := WithTxInternal(ctx, r.pool, "failed to begin cancel slot transaction", "failed to commit cancel slot transaction", func(tx pgx.Tx) error {
		var (
			status    string
			startTime string
			endTime   string
		)
		err := tx.QueryRow(
			ctx,
			`SELECT status, start_time, end_time
			 FROM parent_conference_slots
			 WHERE id = $1 AND event_id = $2 AND school_id = $3
			 FOR UPDATE`,
			slotID, eventID, schoolID,
		).Scan(&status, &startTime, &endTime)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound("NOT_FOUND", "Conference slot not found")
		}
		if err != nil {
			return err
		}
		if status == "cancelled" {
			return nil
		}

		rows, err := tx.Query(
			ctx,
			`SELECT b.id, b.parent_user_id, b.student_user_id, COALESCE(stu.display_name, '')
			 FROM parent_conference_bookings b
			 LEFT JOIN users stu ON stu.id = b.student_user_id
			 WHERE b.slot_id = $1 AND b.school_id = $2 AND b.status = 'confirmed'
			 FOR UPDATE OF b`,
			slotID, schoolID,
		)
		if err != nil {
			return err
		}
		for rows.Next() {
			var rec CancelledSlotBookingRecord
			if err := rows.Scan(&rec.BookingID, &rec.ParentUserID, &rec.StudentUserID, &rec.StudentName); err != nil {
				rows.Close()
				return err
			}
			rec.StartTime = startTime
			rec.EndTime = endTime
			affected = append(affected, rec)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}

		if len(affected) > 0 {
			if _, err := tx.Exec(
				ctx,
				`UPDATE parent_conference_bookings
				 SET status = 'cancelled_by_teacher', cancelled_at = NOW(), updated_at = NOW()
				 WHERE slot_id = $1 AND school_id = $2 AND status = 'confirmed'`,
				slotID, schoolID,
			); err != nil {
				return err
			}
		}

		_, err = tx.Exec(
			ctx,
			`UPDATE parent_conference_slots
			 SET status = 'cancelled', cancel_reason = $4, booked_count = 0, updated_at = NOW()
			 WHERE id = $1 AND event_id = $2 AND school_id = $3`,
			slotID, eventID, schoolID, reason,
		)
		return err
	})
	return affected, err
}

// GetEventDetailForTeacher 返回教师端完整的分档、已预约花名册与未预约学生花名册。
func (r *ParentConferenceRepository) GetEventDetailForTeacher(
	ctx context.Context,
	schoolID, eventID string,
) (*TeacherConferenceDetailResponse, error) {
	ev, err := r.GetEventByID(ctx, schoolID, eventID)
	if err != nil || ev == nil {
		return nil, err
	}

	// 1. 加载全部时段
	slotRows, err := r.pool.Query(
		ctx,
		`SELECT id, event_id, slot_index, start_at, end_at, start_time, end_time,
		        capacity, booked_count, status, cancel_reason
		 FROM parent_conference_slots
		 WHERE school_id = $1 AND event_id = $2
		 ORDER BY start_at ASC, slot_index ASC`,
		schoolID, eventID,
	)
	if err != nil {
		return nil, err
	}
	slots := make([]TeacherConferenceSlot, 0)
	slotIdxByID := make(map[string]int)
	for slotRows.Next() {
		var (
			s       TeacherConferenceSlot
			startAt time.Time
			endAt   time.Time
		)
		if err := slotRows.Scan(
			&s.ID, &s.EventID, &s.SlotIndex, &startAt, &endAt, &s.StartTime, &s.EndTime,
			&s.Capacity, &s.BookedCount, &s.Status, &s.CancelReason,
		); err != nil {
			slotRows.Close()
			return nil, err
		}
		s.StartAt = FormatISO(startAt)
		s.EndAt = FormatISO(endAt)
		if s.Status == "open" && s.Capacity > s.BookedCount {
			s.Remaining = s.Capacity - s.BookedCount
		}
		s.Bookings = make([]TeacherConferenceSlotBooking, 0)
		slotIdxByID[s.ID] = len(slots)
		slots = append(slots, s)
	}
	slotRows.Close()
	if err := slotRows.Err(); err != nil {
		return nil, err
	}

	// 2. 加载全部有效预约
	bookingRows, err := r.pool.Query(
		ctx,
		`SELECT b.id, b.slot_id, s.start_time, s.end_time,
		        b.student_user_id, COALESCE(stu.display_name, ''), COALESCE(stu.display_name_en, ''),
		        b.parent_user_id, COALESCE(par.display_name, ''), COALESCE(par.display_name_en, ''),
		        b.note, b.created_at
		 FROM parent_conference_bookings b
		 JOIN parent_conference_slots s ON s.id = b.slot_id
		 LEFT JOIN users stu ON stu.id = b.student_user_id
		 LEFT JOIN users par ON par.id = b.parent_user_id
		 WHERE b.school_id = $1 AND b.event_id = $2 AND b.status = 'confirmed'
		 ORDER BY s.start_at ASC, b.created_at ASC`,
		schoolID, eventID,
	)
	if err != nil {
		return nil, err
	}
	bookedStudents := make([]TeacherConferenceSlotBooking, 0)
	bookedStudentSet := make(map[string]struct{})
	for bookingRows.Next() {
		var (
			b         TeacherConferenceSlotBooking
			createdAt time.Time
		)
		if err := bookingRows.Scan(
			&b.BookingID, &b.SlotID, &b.StartTime, &b.EndTime,
			&b.StudentID, &b.StudentName, &b.StudentNameEn,
			&b.ParentID, &b.ParentName, &b.ParentNameEn,
			&b.Note, &createdAt,
		); err != nil {
			bookingRows.Close()
			return nil, err
		}
		b.BookedAt = FormatISO(createdAt)
		bookedStudents = append(bookedStudents, b)
		bookedStudentSet[b.StudentID] = struct{}{}
		if idx, ok := slotIdxByID[b.SlotID]; ok {
			slots[idx].Bookings = append(slots[idx].Bookings, b)
		}
	}
	bookingRows.Close()
	if err := bookingRows.Err(); err != nil {
		return nil, err
	}

	// 3. 基于班级在籍学生与 parent_student_links 计算未预约名单
	rosterRows, err := r.pool.Query(
		ctx,
		`SELECT ce.student_user_id,
		        COALESCE(stu.display_name, ''), COALESCE(stu.display_name_en, ''),
		        COALESCE(psl.parent_user_id, ''), COALESCE(par.display_name, '')
		 FROM class_enrollments ce
		 JOIN users stu ON stu.id = ce.student_user_id AND stu.school_id = $1
		 LEFT JOIN parent_student_links psl ON psl.student_user_id = ce.student_user_id
		 LEFT JOIN users par ON par.id = psl.parent_user_id AND par.school_id = $1 AND par.status = 'active'
		 WHERE ce.class_id = $2
		 ORDER BY stu.display_name ASC, ce.student_user_id ASC`,
		schoolID, ev.ClassID,
	)
	if err != nil {
		return nil, err
	}
	unbookedOrder := make([]string, 0)
	unbookedMap := make(map[string]*UnbookedConferenceStudent)
	for rosterRows.Next() {
		var stuID, stuName, stuNameEn, parentID, parentName string
		if err := rosterRows.Scan(&stuID, &stuName, &stuNameEn, &parentID, &parentName); err != nil {
			rosterRows.Close()
			return nil, err
		}
		if _, booked := bookedStudentSet[stuID]; booked {
			continue
		}
		item, exists := unbookedMap[stuID]
		if !exists {
			item = &UnbookedConferenceStudent{
				StudentID:     stuID,
				StudentName:   stuName,
				StudentNameEn: stuNameEn,
				ParentIDs:     make([]string, 0),
				ParentNames:   make([]string, 0),
			}
			unbookedMap[stuID] = item
			unbookedOrder = append(unbookedOrder, stuID)
		}
		if parentID != "" && !containsString(item.ParentIDs, parentID) {
			item.ParentIDs = append(item.ParentIDs, parentID)
			if parentName != "" {
				item.ParentNames = append(item.ParentNames, parentName)
			}
		}
	}
	rosterRows.Close()
	if err := rosterRows.Err(); err != nil {
		return nil, err
	}

	unbookedStudents := make([]UnbookedConferenceStudent, 0, len(unbookedOrder))
	for _, stuID := range unbookedOrder {
		unbookedStudents = append(unbookedStudents, *unbookedMap[stuID])
	}

	return &TeacherConferenceDetailResponse{
		Event:            *ev,
		Slots:            slots,
		BookedStudents:   bookedStudents,
		UnbookedStudents: unbookedStudents,
	}, nil
}

// MarkEventLastReminded 更新活动最近一次一键催约时间。
func (r *ParentConferenceRepository) MarkEventLastReminded(ctx context.Context, schoolID, eventID string, now time.Time) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(
		ctx,
		`UPDATE parent_conference_events SET last_reminded_at = $3, updated_at = NOW() WHERE school_id = $1 AND id = $2`,
		schoolID, eventID, now.UTC(),
	)
	return err
}

// ListParentEventsForChild 查询指定孩子所在班级的家长会活动与脱敏时段余量（严禁暴露其他家庭任何信息）。
func (r *ParentConferenceRepository) ListParentEventsForChild(
	ctx context.Context,
	schoolID, parentUserID, studentUserID string,
	now time.Time,
) ([]ParentConferenceEventView, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	// 1. 查询孩子所在班级的活动列表
	evRows, err := r.pool.Query(
		ctx,
		selectConferenceEventBase+`
		WHERE e.school_id = $1
		  AND e.status IN ('open', 'closed')
		  AND EXISTS (
		    SELECT 1 FROM class_enrollments ce
		    WHERE ce.class_id = e.class_id AND ce.student_user_id = $2
		  )
		ORDER BY e.event_date ASC, e.start_time ASC, e.created_at DESC
		LIMIT 50`,
		schoolID, studentUserID,
	)
	if err != nil {
		return nil, err
	}
	events := make([]ParentConferenceEvent, 0)
	eventIDs := make([]string, 0)
	for evRows.Next() {
		ev, err := scanConferenceEvent(evRows)
		if err != nil {
			evRows.Close()
			return nil, err
		}
		events = append(events, *ev)
		eventIDs = append(eventIDs, ev.ID)
	}
	evRows.Close()
	if err := evRows.Err(); err != nil {
		return nil, err
	}
	if len(events) == 0 {
		return make([]ParentConferenceEventView, 0), nil
	}

	// 2. 查询本人针对该学生的有效预约（仅限本人/本学生）
	myBookings := make(map[string]*ParentConferenceMyBooking)
	bRows, err := r.pool.Query(
		ctx,
		`SELECT b.id, b.event_id, b.slot_id, b.student_user_id,
		        s.start_at, s.end_at, s.start_time, s.end_time,
		        b.note, b.status, b.created_at, b.updated_at
		 FROM parent_conference_bookings b
		 JOIN parent_conference_slots s ON s.id = b.slot_id
		 WHERE b.school_id = $1
		   AND b.student_user_id = $2
		   AND b.event_id = ANY($3)
		   AND b.status = 'confirmed'`,
		schoolID, studentUserID, eventIDs,
	)
	if err != nil {
		return nil, err
	}
	for bRows.Next() {
		var (
			mb        ParentConferenceMyBooking
			startAt   time.Time
			endAt     time.Time
			createdAt time.Time
			updatedAt time.Time
		)
		if err := bRows.Scan(
			&mb.ID, &mb.EventID, &mb.SlotID, &mb.StudentID,
			&startAt, &endAt, &mb.StartTime, &mb.EndTime,
			&mb.Note, &mb.Status, &createdAt, &updatedAt,
		); err != nil {
			bRows.Close()
			return nil, err
		}
		mb.StartAt = FormatISO(startAt)
		mb.EndAt = FormatISO(endAt)
		mb.CreatedAt = FormatISO(createdAt)
		mb.UpdatedAt = FormatISO(updatedAt)
		myBookings[mb.EventID] = &mb
	}
	bRows.Close()
	if err := bRows.Err(); err != nil {
		return nil, err
	}

	// 3. 查询所有活动的分档（仅容量/计数/状态，完全不含其他家长姓名/电话/备注）
	sRows, err := r.pool.Query(
		ctx,
		`SELECT id, event_id, slot_index, start_at, end_at, start_time, end_time,
		        capacity, booked_count, status
		 FROM parent_conference_slots
		 WHERE school_id = $1 AND event_id = ANY($2)
		 ORDER BY start_at ASC, slot_index ASC`,
		schoolID, eventIDs,
	)
	if err != nil {
		return nil, err
	}
	slotsByEvent := make(map[string][]ParentConferenceSlotView, len(events))
	for sRows.Next() {
		var (
			sv      ParentConferenceSlotView
			startAt time.Time
			endAt   time.Time
		)
		if err := sRows.Scan(
			&sv.ID, &sv.EventID, &sv.SlotIndex, &startAt, &endAt, &sv.StartTime, &sv.EndTime,
			&sv.Capacity, &sv.BookedCount, &sv.Status,
		); err != nil {
			sRows.Close()
			return nil, err
		}
		sv.StartAt = FormatISO(startAt)
		sv.EndAt = FormatISO(endAt)
		if sv.Status == "open" && sv.Capacity > sv.BookedCount {
			sv.Remaining = sv.Capacity - sv.BookedCount
		}
		if mb := myBookings[sv.EventID]; mb != nil && mb.SlotID == sv.ID {
			sv.IsBookedByMe = true
		}
		switch {
		case sv.Status == "cancelled":
			sv.Availability = "cancelled"
		case sv.IsBookedByMe:
			sv.Availability = "booked_by_me"
		case sv.Remaining <= 0:
			sv.Availability = "full"
		default:
			sv.Availability = "available"
		}
		slotsByEvent[sv.EventID] = append(slotsByEvent[sv.EventID], sv)
	}
	sRows.Close()
	if err := sRows.Err(); err != nil {
		return nil, err
	}

	_ = parentUserID
	result := make([]ParentConferenceEventView, 0, len(events))
	for _, ev := range events {
		mb := myBookings[ev.ID]
		if mb != nil {
			mb.CanModify = canModifyConferenceBooking(ev.Status, ev.ChangeDeadlineAt, now)
		}
		evSlots := slotsByEvent[ev.ID]
		if evSlots == nil {
			evSlots = make([]ParentConferenceSlotView, 0)
		}
		result = append(result, ParentConferenceEventView{
			Event:     ev,
			Slots:     evSlots,
			MyBooking: mb,
		})
	}
	return result, nil
}

func canModifyConferenceBooking(eventStatus string, changeDeadlineISO *string, now time.Time) bool {
	if eventStatus != "open" {
		return false
	}
	if changeDeadlineISO == nil || strings.TrimSpace(*changeDeadlineISO) == "" {
		return true
	}
	dl, err := time.Parse(time.RFC3339Nano, *changeDeadlineISO)
	if err != nil {
		return true
	}
	return !now.UTC().After(dl.UTC())
}

// BookSlotAtomic 在单个 PostgreSQL 事务内对目标时段加行级锁（SELECT ... FOR UPDATE），
// 严格防止并发超卖与同一活动同学生重复预约。
func (r *ParentConferenceRepository) BookSlotAtomic(
	ctx context.Context,
	schoolID, eventID, slotID, studentUserID, parentUserID, note string,
	now time.Time,
) (*ParentConferenceMyBooking, error) {
	bookingID := auth.NewID("pcb", 10)
	var result *ParentConferenceMyBooking

	err := WithTxInternal(ctx, r.pool, "failed to begin booking transaction", "failed to commit booking transaction", func(tx pgx.Tx) error {
		// 1. 校验活动状态与改约/预约截止时间
		var (
			eventStatus    string
			changeDeadline *time.Time
		)
		err := tx.QueryRow(
			ctx,
			`SELECT status, change_deadline_at
			 FROM parent_conference_events
			 WHERE id = $1 AND school_id = $2
			 FOR SHARE`,
			eventID, schoolID,
		).Scan(&eventStatus, &changeDeadline)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound("NOT_FOUND", "Conference event not found")
		}
		if err != nil {
			return err
		}
		if eventStatus != "open" {
			return apierror.New(409, "CONFERENCE_CLOSED", "Conference event is not open for booking")
		}
		if changeDeadline != nil && now.UTC().After(changeDeadline.UTC()) {
			return apierror.New(409, "CONFERENCE_DEADLINE_PASSED", "Booking deadline has passed")
		}

		// 2. 行级锁锁定目标时段（并发抢约的核心序列化点）
		var (
			slotStatus  string
			capacity    int
			bookedCount int
			startAt     time.Time
			endAt       time.Time
			startTime   string
			endTime     string
		)
		err = tx.QueryRow(
			ctx,
			`SELECT status, capacity, booked_count, start_at, end_at, start_time, end_time
			 FROM parent_conference_slots
			 WHERE id = $1 AND event_id = $2 AND school_id = $3
			 FOR UPDATE`,
			slotID, eventID, schoolID,
		).Scan(&slotStatus, &capacity, &bookedCount, &startAt, &endAt, &startTime, &endTime)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound("NOT_FOUND", "Conference slot not found")
		}
		if err != nil {
			return err
		}
		if slotStatus != "open" {
			return apierror.New(409, "CONFERENCE_SLOT_FULL", "Conference slot is cancelled or unavailable")
		}
		if bookedCount >= capacity {
			return apierror.New(409, "CONFERENCE_SLOT_FULL", "Conference slot is already full")
		}

		// 3. 校验同一活动下同一学生是否已有有效预约
		var existingID string
		err = tx.QueryRow(
			ctx,
			`SELECT id FROM parent_conference_bookings
			 WHERE event_id = $1 AND student_user_id = $2 AND status = 'confirmed'`,
			eventID, studentUserID,
		).Scan(&existingID)
		if err == nil && existingID != "" {
			return apierror.New(409, "CONFERENCE_ALREADY_BOOKED", "This student already has a confirmed booking for this event")
		}
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return err
		}

		// 4. 插入预约并原子递增 booked_count
		var createdAt, updatedAt time.Time
		err = tx.QueryRow(
			ctx,
			`INSERT INTO parent_conference_bookings (
				id, school_id, event_id, slot_id, student_user_id, parent_user_id,
				note, status, created_at, updated_at
			) VALUES ($1, $2, $3, $4, $5, $6, $7, 'confirmed', NOW(), NOW())
			RETURNING created_at, updated_at`,
			bookingID, schoolID, eventID, slotID, studentUserID, parentUserID, note,
		).Scan(&createdAt, &updatedAt)
		if err != nil {
			return mapBookingPGError(err)
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE parent_conference_slots
			 SET booked_count = booked_count + 1, updated_at = NOW()
			 WHERE id = $1`,
			slotID,
		); err != nil {
			return mapBookingPGError(err)
		}

		result = &ParentConferenceMyBooking{
			ID:        bookingID,
			EventID:   eventID,
			SlotID:    slotID,
			StudentID: studentUserID,
			StartAt:   FormatISO(startAt),
			EndAt:     FormatISO(endAt),
			StartTime: startTime,
			EndTime:   endTime,
			Note:      note,
			Status:    "confirmed",
			CanModify: canModifyConferenceBooking(eventStatus, FormatISOPtr(changeDeadline), now),
			CreatedAt: FormatISO(createdAt),
			UpdatedAt: FormatISO(updatedAt),
		}
		return nil
	})
	return result, err
}

// RescheduleBookingAtomic 在同一事务内按确定顺序（ORDER BY id ASC FOR UPDATE）锁定新旧两个时段，
// 保证原子改约：目标时段满档时自动回滚，原预约与旧时段计数完全不受影响。
func (r *ParentConferenceRepository) RescheduleBookingAtomic(
	ctx context.Context,
	schoolID, bookingID, newSlotID, parentUserID string,
	note *string,
	now time.Time,
) (*ParentConferenceMyBooking, error) {
	var result *ParentConferenceMyBooking

	err := WithTxInternal(ctx, r.pool, "failed to begin reschedule transaction", "failed to commit reschedule transaction", func(tx pgx.Tx) error {
		var (
			eventID        string
			oldSlotID      string
			studentUserID  string
			ownerParentID  string
			currentNote    string
			bookingStatus  string
			createdAt      time.Time
		)
		err := tx.QueryRow(
			ctx,
			`SELECT event_id, slot_id, student_user_id, parent_user_id, note, status, created_at
			 FROM parent_conference_bookings
			 WHERE id = $1 AND school_id = $2
			 FOR UPDATE`,
			bookingID, schoolID,
		).Scan(&eventID, &oldSlotID, &studentUserID, &ownerParentID, &currentNote, &bookingStatus, &createdAt)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound("NOT_FOUND", "Conference booking not found")
		}
		if err != nil {
			return err
		}
		if ownerParentID != parentUserID {
			// 允许同学生的其他绑定家长改约前，必须校验 parent_student_links
			var linked bool
			if err := tx.QueryRow(
				ctx,
				`SELECT EXISTS(
					SELECT 1
					FROM parent_student_links psl
					JOIN users par ON par.id = psl.parent_user_id AND par.school_id = $1
					JOIN users stu ON stu.id = psl.student_user_id AND stu.school_id = $1
					WHERE psl.parent_user_id = $2 AND psl.student_user_id = $3
				)`,
				schoolID, parentUserID, studentUserID,
			).Scan(&linked); err != nil {
				return err
			}
			if !linked {
				return apierror.Forbidden("FORBIDDEN", "Not authorized to modify this booking")
			}
		}
		if bookingStatus != "confirmed" {
			return apierror.New(409, "CONFERENCE_CLOSED", "Booking is no longer active")
		}

		// 校验活动状态与截止时间
		var (
			eventStatus    string
			changeDeadline *time.Time
		)
		err = tx.QueryRow(
			ctx,
			`SELECT status, change_deadline_at
			 FROM parent_conference_events
			 WHERE id = $1 AND school_id = $2
			 FOR SHARE`,
			eventID, schoolID,
		).Scan(&eventStatus, &changeDeadline)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound("NOT_FOUND", "Conference event not found")
		}
		if err != nil {
			return err
		}
		if eventStatus != "open" {
			return apierror.New(409, "CONFERENCE_CLOSED", "Conference event is closed for changes")
		}
		if changeDeadline != nil && now.UTC().After(changeDeadline.UTC()) {
			return apierror.New(409, "CONFERENCE_DEADLINE_PASSED", "Reschedule deadline has passed")
		}

		nextNote := currentNote
		if note != nil {
			nextNote = *note
		}

		// 若时段不变，仅更新备注
		if newSlotID == "" || newSlotID == oldSlotID {
			var (
				startAt   time.Time
				endAt     time.Time
				startTime string
				endTime   string
				updatedAt time.Time
			)
			if err := tx.QueryRow(
				ctx,
				`SELECT start_at, end_at, start_time, end_time FROM parent_conference_slots WHERE id = $1`,
				oldSlotID,
			).Scan(&startAt, &endAt, &startTime, &endTime); err != nil {
				return err
			}
			if err := tx.QueryRow(
				ctx,
				`UPDATE parent_conference_bookings SET note = $2, updated_at = NOW() WHERE id = $1 RETURNING updated_at`,
				bookingID, nextNote,
			).Scan(&updatedAt); err != nil {
				return err
			}
			result = &ParentConferenceMyBooking{
				ID:        bookingID,
				EventID:   eventID,
				SlotID:    oldSlotID,
				StudentID: studentUserID,
				StartAt:   FormatISO(startAt),
				EndAt:     FormatISO(endAt),
				StartTime: startTime,
				EndTime:   endTime,
				Note:      nextNote,
				Status:    "confirmed",
				CanModify: true,
				CreatedAt: FormatISO(createdAt),
				UpdatedAt: FormatISO(updatedAt),
			}
			return nil
		}

		// 按 ID 升序同时锁定新旧时段，防止并发交叉改约死锁
		lockIDs := []string{oldSlotID, newSlotID}
		sort.Strings(lockIDs)

		type lockedSlot struct {
			id          string
			eventID     string
			status      string
			capacity    int
			bookedCount int
			startAt     time.Time
			endAt       time.Time
			startTime   string
			endTime     string
		}
		locked := make(map[string]lockedSlot, 2)
		sRows, err := tx.Query(
			ctx,
			`SELECT id, event_id, status, capacity, booked_count, start_at, end_at, start_time, end_time
			 FROM parent_conference_slots
			 WHERE school_id = $1 AND id = ANY($2)
			 ORDER BY id ASC
			 FOR UPDATE`,
			schoolID, lockIDs,
		)
		if err != nil {
			return err
		}
		for sRows.Next() {
			var ls lockedSlot
			if err := sRows.Scan(
				&ls.id, &ls.eventID, &ls.status, &ls.capacity, &ls.bookedCount,
				&ls.startAt, &ls.endAt, &ls.startTime, &ls.endTime,
			); err != nil {
				sRows.Close()
				return err
			}
			locked[ls.id] = ls
		}
		sRows.Close()
		if err := sRows.Err(); err != nil {
			return err
		}

		newSlot, ok := locked[newSlotID]
		if !ok || newSlot.eventID != eventID {
			return apierror.NotFound("NOT_FOUND", "Target conference slot not found")
		}
		if newSlot.status != "open" || newSlot.bookedCount >= newSlot.capacity {
			return apierror.New(409, "CONFERENCE_SLOT_FULL", "Target conference slot is already full")
		}

		// 释放旧时段并占用新时段（同一事务，保证原子性）
		if _, err := tx.Exec(
			ctx,
			`UPDATE parent_conference_slots
			 SET booked_count = GREATEST(booked_count - 1, 0), updated_at = NOW()
			 WHERE id = $1`,
			oldSlotID,
		); err != nil {
			return err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE parent_conference_slots
			 SET booked_count = booked_count + 1, updated_at = NOW()
			 WHERE id = $1`,
			newSlotID,
		); err != nil {
			return mapBookingPGError(err)
		}

		var updatedAt time.Time
		if err := tx.QueryRow(
			ctx,
			`UPDATE parent_conference_bookings
			 SET slot_id = $2, note = $3, reminder_sent_at = NULL, updated_at = NOW()
			 WHERE id = $1
			 RETURNING updated_at`,
			bookingID, newSlotID, nextNote,
		).Scan(&updatedAt); err != nil {
			return err
		}

		result = &ParentConferenceMyBooking{
			ID:        bookingID,
			EventID:   eventID,
			SlotID:    newSlotID,
			StudentID: studentUserID,
			StartAt:   FormatISO(newSlot.startAt),
			EndAt:     FormatISO(newSlot.endAt),
			StartTime: newSlot.startTime,
			EndTime:   newSlot.endTime,
			Note:      nextNote,
			Status:    "confirmed",
			CanModify: true,
			CreatedAt: FormatISO(createdAt),
			UpdatedAt: FormatISO(updatedAt),
		}
		return nil
	})
	return result, err
}

// CancelBookingAtomic 家长在截止时间前取消预约并释放时段余量。
func (r *ParentConferenceRepository) CancelBookingAtomic(
	ctx context.Context,
	schoolID, bookingID, parentUserID string,
	now time.Time,
) error {
	return WithTxInternal(ctx, r.pool, "failed to begin cancel booking transaction", "failed to commit cancel booking transaction", func(tx pgx.Tx) error {
		var (
			eventID       string
			slotID        string
			studentUserID string
			ownerParentID string
			bookingStatus string
		)
		err := tx.QueryRow(
			ctx,
			`SELECT event_id, slot_id, student_user_id, parent_user_id, status
			 FROM parent_conference_bookings
			 WHERE id = $1 AND school_id = $2
			 FOR UPDATE`,
			bookingID, schoolID,
		).Scan(&eventID, &slotID, &studentUserID, &ownerParentID, &bookingStatus)
		if errors.Is(err, pgx.ErrNoRows) {
			return apierror.NotFound("NOT_FOUND", "Conference booking not found")
		}
		if err != nil {
			return err
		}
		if ownerParentID != parentUserID {
			var linked bool
			if err := tx.QueryRow(
				ctx,
				`SELECT EXISTS(
					SELECT 1
					FROM parent_student_links psl
					JOIN users par ON par.id = psl.parent_user_id AND par.school_id = $1
					JOIN users stu ON stu.id = psl.student_user_id AND stu.school_id = $1
					WHERE psl.parent_user_id = $2 AND psl.student_user_id = $3
				)`,
				schoolID, parentUserID, studentUserID,
			).Scan(&linked); err != nil {
				return err
			}
			if !linked {
				return apierror.Forbidden("FORBIDDEN", "Not authorized to cancel this booking")
			}
		}
		if bookingStatus != "confirmed" {
			return nil
		}

		var (
			eventStatus    string
			changeDeadline *time.Time
		)
		err = tx.QueryRow(
			ctx,
			`SELECT status, change_deadline_at
			 FROM parent_conference_events
			 WHERE id = $1 AND school_id = $2
			 FOR SHARE`,
			eventID, schoolID,
		).Scan(&eventStatus, &changeDeadline)
		if err != nil {
			return err
		}
		if eventStatus != "open" {
			return apierror.New(409, "CONFERENCE_CLOSED", "Conference event is closed for cancellation")
		}
		if changeDeadline != nil && now.UTC().After(changeDeadline.UTC()) {
			return apierror.New(409, "CONFERENCE_DEADLINE_PASSED", "Cancellation deadline has passed")
		}

		// 锁定并释放旧时段
		if _, err := tx.Exec(
			ctx,
			`UPDATE parent_conference_slots
			 SET booked_count = GREATEST(booked_count - 1, 0), updated_at = NOW()
			 WHERE id = $1 AND school_id = $2`,
			slotID, schoolID,
		); err != nil {
			return err
		}

		_, err = tx.Exec(
			ctx,
			`UPDATE parent_conference_bookings
			 SET status = 'cancelled_by_parent', cancelled_at = NOW(), updated_at = NOW()
			 WHERE id = $1`,
			bookingID,
		)
		return err
	})
}

// ClaimUpcomingReminders 原子扫描并认领进入会前提醒窗口且尚未发送过提醒的有效预约（FOR UPDATE SKIP LOCKED 幂等防重）。
func (r *ParentConferenceRepository) ClaimUpcomingReminders(
	ctx context.Context,
	now time.Time,
	limit int,
) ([]UpcomingConferenceReminder, error) {
	if limit <= 0 {
		limit = 100
	}
	claimed := make([]UpcomingConferenceReminder, 0)
	err := WithTxInternal(ctx, r.pool, "failed to begin conference reminder claim tx", "failed to commit conference reminder claim tx", func(tx pgx.Tx) error {
		rows, err := tx.Query(
			ctx,
			`SELECT b.id, b.school_id, e.id, e.title,
			        TO_CHAR(e.event_date, 'YYYY-MM-DD'),
			        s.start_time, s.end_time, e.location, e.meeting_link,
			        e.teacher_user_id, COALESCE(t.display_name, ''),
			        b.parent_user_id, b.student_user_id, COALESCE(stu.display_name, '')
			 FROM parent_conference_bookings b
			 JOIN parent_conference_slots s ON s.id = b.slot_id
			 JOIN parent_conference_events e ON e.id = b.event_id
			 LEFT JOIN users t ON t.id = e.teacher_user_id
			 LEFT JOIN users stu ON stu.id = b.student_user_id
			 WHERE b.status = 'confirmed'
			   AND b.reminder_sent_at IS NULL
			   AND s.status = 'open'
			   AND e.status = 'open'
			   AND s.start_at > $1
			   AND s.start_at <= $1 + (e.remind_before_minutes * INTERVAL '1 minute')
			 ORDER BY s.start_at ASC
			 FOR UPDATE OF b SKIP LOCKED
			 LIMIT $2`,
			now.UTC(), limit,
		)
		if err != nil {
			return err
		}
		bookingIDs := make([]string, 0)
		for rows.Next() {
			var rec UpcomingConferenceReminder
			if err := rows.Scan(
				&rec.BookingID, &rec.SchoolID, &rec.EventID, &rec.EventTitle,
				&rec.EventDate, &rec.StartTime, &rec.EndTime, &rec.Location, &rec.MeetingLink,
				&rec.TeacherUserID, &rec.TeacherName,
				&rec.ParentUserID, &rec.StudentUserID, &rec.StudentName,
			); err != nil {
				rows.Close()
				return err
			}
			claimed = append(claimed, rec)
			bookingIDs = append(bookingIDs, rec.BookingID)
		}
		rows.Close()
		if err := rows.Err(); err != nil {
			return err
		}
		if len(bookingIDs) == 0 {
			return nil
		}

		_, err = tx.Exec(
			ctx,
			`UPDATE parent_conference_bookings
			 SET reminder_sent_at = $2, updated_at = NOW()
			 WHERE id = ANY($1)`,
			bookingIDs, now.UTC(),
		)
		return err
	})
	return claimed, err
}

func mapBookingPGError(err error) error {
	var pgErr *pgconn.PgError
	if errors.As(err, &pgErr) {
		switch pgErr.Code {
		case "23505":
			return apierror.New(409, "CONFERENCE_ALREADY_BOOKED", "This student already has a confirmed booking for this event")
		case "23514":
			return apierror.New(409, "CONFERENCE_SLOT_FULL", "Conference slot capacity reached")
		}
	}
	return err
}

func containsString(list []string, target string) bool {
	for _, s := range list {
		if s == target {
			return true
		}
	}
	return false
}
