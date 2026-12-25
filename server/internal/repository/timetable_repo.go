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

// TimetableRepository handles PostgreSQL persistence for class_timetable_slots.
type TimetableRepository struct {
	pool *pgxpool.Pool
}

func NewTimetableRepository(pool *pgxpool.Pool) *TimetableRepository {
	return &TimetableRepository{pool: pool}
}

type TimetableSlot struct {
	ID            string `json:"id"`
	ClassID       string `json:"classId"`
	ClassName     string `json:"className,omitempty"`
	ClassNameEn   string `json:"classNameEn,omitempty"`
	TeacherUserID string `json:"teacherUserId"`
	TeacherName   string `json:"teacherName,omitempty"`
	TeacherNameEn string `json:"teacherNameEn,omitempty"`
	DayOfWeek     string `json:"dayOfWeek"`
	PeriodLabel   string `json:"periodLabel"`
	StartTime     string `json:"startTime"`
	EndTime       string `json:"endTime"`
	Subject       string `json:"subject"`
	Room          string `json:"room"`
	Note          string `json:"note"`
	CreatedAt     string `json:"createdAt"`
	UpdatedAt     string `json:"updatedAt"`
}

type TimetableSlotInsert struct {
	ID            string
	SchoolID      string
	ClassID       string
	TeacherUserID string
	DayOfWeek     string
	PeriodLabel   string
	StartTime     string
	EndTime       string
	Subject       string
	Room          string
	Note          string
}

func scanTimetableSlotWithJoins(row pgx.Row) (*TimetableSlot, error) {
	var (
		s         TimetableSlot
		createdAt time.Time
		updatedAt time.Time
	)
	err := row.Scan(
		&s.ID, &s.ClassID, &s.TeacherUserID, &s.DayOfWeek, &s.PeriodLabel,
		&s.StartTime, &s.EndTime, &s.Subject, &s.Room, &s.Note, &createdAt, &updatedAt,
		&s.ClassName, &s.ClassNameEn, &s.TeacherName, &s.TeacherNameEn,
	)
	if err != nil {
		return nil, err
	}
	s.CreatedAt = FormatISO(createdAt)
	s.UpdatedAt = FormatISO(updatedAt)
	return &s, nil
}

const timetableJoinSelect = `
SELECT ts.id, ts.class_id, ts.teacher_user_id, ts.day_of_week, ts.period_label,
       ts.start_time, ts.end_time, ts.subject, ts.room, ts.note, ts.created_at, ts.updated_at,
       COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, ''),
       COALESCE(u.display_name, ''), COALESCE(u.display_name_en, '')
FROM class_timetable_slots ts
LEFT JOIN grades_classes gc ON gc.id = ts.class_id
LEFT JOIN users u ON u.id = ts.teacher_user_id`

func (r *TimetableRepository) ListClassTimetable(ctx context.Context, classID string) ([]TimetableSlot, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, class_id, teacher_user_id, day_of_week, period_label,
		        start_time, end_time, subject, room, note, created_at, updated_at
		 FROM class_timetable_slots
		 WHERE class_id = $1
		 ORDER BY start_time ASC`,
		classID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	slots := make([]TimetableSlot, 0)
	for rows.Next() {
		var (
			s         TimetableSlot
			createdAt time.Time
			updatedAt time.Time
		)
		if err := rows.Scan(
			&s.ID, &s.ClassID, &s.TeacherUserID, &s.DayOfWeek, &s.PeriodLabel,
			&s.StartTime, &s.EndTime, &s.Subject, &s.Room, &s.Note, &createdAt, &updatedAt,
		); err != nil {
			return nil, err
		}
		s.CreatedAt = FormatISO(createdAt)
		s.UpdatedAt = FormatISO(updatedAt)
		slots = append(slots, s)
	}
	return slots, rows.Err()
}

func (r *TimetableRepository) ListSchoolTimetable(
	ctx context.Context,
	schoolID, classID, teacherUserID, teacherName, room string,
) ([]TimetableSlot, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	conditions := []string{"ts.school_id = $1"}
	args := []any{schoolID}
	argIdx := 2

	if classID != "" {
		conditions = append(conditions, fmt.Sprintf("ts.class_id = $%d", argIdx))
		args = append(args, classID)
		argIdx++
	}
	if teacherUserID != "" {
		conditions = append(conditions, fmt.Sprintf("ts.teacher_user_id = $%d", argIdx))
		args = append(args, teacherUserID)
		argIdx++
	}
	if teacherName != "" {
		conditions = append(conditions, fmt.Sprintf(
			"(LOWER(COALESCE(u.display_name, '')) = LOWER($%d) OR LOWER(COALESCE(u.display_name_en, '')) = LOWER($%d) OR LOWER(ts.teacher_user_id) = LOWER($%d))",
			argIdx, argIdx, argIdx,
		))
		args = append(args, teacherName)
		argIdx++
	}
	if room != "" {
		conditions = append(conditions, fmt.Sprintf("LOWER(ts.room) = LOWER($%d)", argIdx))
		args = append(args, room)
		argIdx++
	}

	sql := timetableJoinSelect + " WHERE " + strings.Join(conditions, " AND ") + " ORDER BY ts.start_time ASC"
	rows, err := r.pool.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	slots := make([]TimetableSlot, 0)
	for rows.Next() {
		s, err := scanTimetableSlotWithJoins(rows)
		if err != nil {
			return nil, err
		}
		slots = append(slots, *s)
	}
	return slots, rows.Err()
}

func (r *TimetableRepository) ListOwnedClassIDs(
	ctx context.Context,
	teacherUserID string,
	classIDs []string,
) ([]string, error) {
	if len(classIDs) == 0 {
		return make([]string, 0), nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id FROM grades_classes WHERE homeroom_teacher_id = $1 AND id = ANY($2)`,
		teacherUserID, classIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	owned := make([]string, 0, len(classIDs))
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		owned = append(owned, id)
	}
	return owned, rows.Err()
}

func (r *TimetableRepository) ListSchoolClassIDs(
	ctx context.Context,
	schoolID string,
	classIDs []string,
) ([]string, error) {
	if len(classIDs) == 0 || schoolID == "" {
		return make([]string, 0), nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id FROM grades_classes WHERE school_id = $1 AND id = ANY($2)`,
		schoolID, classIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	matched := make([]string, 0, len(classIDs))
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		matched = append(matched, id)
	}
	return matched, rows.Err()
}

func (r *TimetableRepository) ListSlotsByIDs(
	ctx context.Context,
	schoolID string,
	ids []string,
) ([]TimetableSlot, error) {
	if len(ids) == 0 {
		return make([]TimetableSlot, 0), nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		timetableJoinSelect+` WHERE ts.school_id = $1 AND ts.id = ANY($2) ORDER BY ts.start_time ASC`,
		schoolID, ids,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	slots := make([]TimetableSlot, 0, len(ids))
	for rows.Next() {
		s, err := scanTimetableSlotWithJoins(rows)
		if err != nil {
			return nil, err
		}
		slots = append(slots, *s)
	}
	return slots, rows.Err()
}

func (r *TimetableRepository) ListSchoolDaySlots(ctx context.Context, schoolID, dayOfWeek string) ([]TimetableSlot, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		timetableJoinSelect+` WHERE ts.school_id = $1 AND ts.day_of_week = $2`,
		schoolID, dayOfWeek,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	slots := make([]TimetableSlot, 0)
	for rows.Next() {
		s, err := scanTimetableSlotWithJoins(rows)
		if err != nil {
			return nil, err
		}
		slots = append(slots, *s)
	}
	return slots, rows.Err()
}

func (r *TimetableRepository) FindSlotByID(ctx context.Context, slotID string) (*TimetableSlot, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		s         TimetableSlot
		createdAt time.Time
		updatedAt time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, class_id, teacher_user_id, day_of_week, period_label,
		        start_time, end_time, subject, room, note, created_at, updated_at
		 FROM class_timetable_slots WHERE id = $1 LIMIT 1`,
		slotID,
	).Scan(
		&s.ID, &s.ClassID, &s.TeacherUserID, &s.DayOfWeek, &s.PeriodLabel,
		&s.StartTime, &s.EndTime, &s.Subject, &s.Room, &s.Note, &createdAt, &updatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	s.CreatedAt = FormatISO(createdAt)
	s.UpdatedAt = FormatISO(updatedAt)
	return &s, nil
}

func (r *TimetableRepository) CreateSlot(ctx context.Context, in TimetableSlotInsert, now time.Time) (*TimetableSlot, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO class_timetable_slots (
			id, school_id, class_id, teacher_user_id, day_of_week, period_label,
			start_time, end_time, subject, room, note, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
		in.ID, in.SchoolID, in.ClassID, in.TeacherUserID, in.DayOfWeek, in.PeriodLabel,
		in.StartTime, in.EndTime, in.Subject, in.Room, in.Note, now.UTC(), now.UTC(),
	)
	if err != nil {
		return nil, err
	}
	return r.FindSlotByID(ctx, in.ID)
}

func (r *TimetableRepository) UpdateSlot(
	ctx context.Context,
	slotID, teacherUserID, dayOfWeek, periodLabel, startTime, endTime, subject, room, note string,
	now time.Time,
) (*TimetableSlot, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	_, err := r.pool.Exec(
		ctx,
		`UPDATE class_timetable_slots SET
			teacher_user_id = $1, day_of_week = $2, period_label = $3,
			start_time = $4, end_time = $5, subject = $6, room = $7, note = $8, updated_at = $9
		 WHERE id = $10`,
		teacherUserID, dayOfWeek, periodLabel, startTime, endTime, subject, room, note, now.UTC(), slotID,
	)
	if err != nil {
		return nil, err
	}
	return r.FindSlotByID(ctx, slotID)
}

func (r *TimetableRepository) DeleteSlot(ctx context.Context, slotID string) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `DELETE FROM class_timetable_slots WHERE id = $1`, slotID)
	return err
}

func (r *TimetableRepository) BulkReplaceAndInsert(
	ctx context.Context,
	schoolID string,
	replaceClassIDs []string,
	slots []TimetableSlotInsert,
	now time.Time,
) ([]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if len(replaceClassIDs) == 0 && len(slots) == 0 {
		return make([]string, 0), nil
	}

	tx, err := r.pool.Begin(ctx)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback(ctx) }()

	if len(replaceClassIDs) > 0 {
		if _, err := tx.Exec(
			ctx,
			`DELETE FROM class_timetable_slots WHERE school_id = $1 AND class_id = ANY($2)`,
			schoolID, replaceClassIDs,
		); err != nil {
			return nil, err
		}
	}

	insertedIDs := make([]string, 0, len(slots))
	if len(slots) > 0 {
		ts := now.UTC()
		const batchSize = 500
		for start := 0; start < len(slots); start += batchSize {
			end := start + batchSize
			if end > len(slots) {
				end = len(slots)
			}
			chunk := slots[start:end]
			n := len(chunk)

			ids := make([]string, n)
			classIDs := make([]string, n)
			teacherIDs := make([]string, n)
			days := make([]string, n)
			periods := make([]string, n)
			starts := make([]string, n)
			ends := make([]string, n)
			subjects := make([]string, n)
			rooms := make([]string, n)
			notes := make([]string, n)

			for i, s := range chunk {
				id := s.ID
				if id == "" {
					id = auth.NewID("tt", 10)
				}
				ids[i] = id
				insertedIDs = append(insertedIDs, id)
				classIDs[i] = s.ClassID
				teacherIDs[i] = s.TeacherUserID
				days[i] = s.DayOfWeek
				periods[i] = s.PeriodLabel
				starts[i] = s.StartTime
				ends[i] = s.EndTime
				subjects[i] = s.Subject
				rooms[i] = s.Room
				notes[i] = s.Note
			}

			if _, err := tx.Exec(
				ctx,
				`INSERT INTO class_timetable_slots (
					id, school_id, class_id, teacher_user_id, day_of_week, period_label,
					start_time, end_time, subject, room, note, created_at, updated_at
				)
				SELECT id, $1, class_id, teacher_user_id, day_of_week, period_label,
				       start_time, end_time, subject, room, note, $2, $2
				FROM UNNEST(
					$3::text[], $4::text[], $5::text[], $6::text[], $7::text[],
					$8::text[], $9::text[], $10::text[], $11::text[], $12::text[]
				) AS t(id, class_id, teacher_user_id, day_of_week, period_label, start_time, end_time, subject, room, note)`,
				schoolID, ts,
				ids, classIDs, teacherIDs, days, periods,
				starts, ends, subjects, rooms, notes,
			); err != nil {
				return nil, err
			}
		}
	}

	if err := tx.Commit(ctx); err != nil {
		return nil, err
	}
	return insertedIDs, nil
}
