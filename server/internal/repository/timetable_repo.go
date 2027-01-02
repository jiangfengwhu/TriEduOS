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

func (r *TimetableRepository) Pool() *pgxpool.Pool {
	if r == nil {
		return nil
	}
	return r.pool
}

type TimetableSlot struct {
	ID            string `json:"id"`
	SchoolID      string `json:"schoolId,omitempty"`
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
	Room                  string `json:"room"`
	Note                  string `json:"note"`
	CreatedAt             string `json:"createdAt"`
	UpdatedAt             string `json:"updatedAt"`
	OverrideID            string `json:"overrideId,omitempty"`
	OverrideType          string `json:"overrideType,omitempty"`
	OverrideReason        string `json:"overrideReason,omitempty"`
	OverrideDate          string `json:"overrideDate,omitempty"`
	OverrideTeacherName   string `json:"overrideTeacherName,omitempty"`
	OverrideTeacherNameEn string `json:"overrideTeacherNameEn,omitempty"`
	OriginalRoom          string `json:"originalRoom,omitempty"`
	OriginalSubject       string `json:"originalSubject,omitempty"`
	IsCancelled           bool   `json:"isCancelled,omitempty"`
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

// ListOwnedClassIDs 查询教师具备排课写权限的目标班级 ID 列表
// （包含班主任、class_teachers 中的 homeroom / subject_teacher 及存量 subjects_courses 授课教师）。
func (r *TimetableRepository) ListOwnedClassIDs(
	ctx context.Context,
	teacherUserID string,
	classIDs []string,
) ([]string, error) {
	if len(classIDs) == 0 || teacherUserID == "" {
		return make([]string, 0), nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT gc.id
		 FROM grades_classes gc
		 WHERE gc.id = ANY($2)
		   AND (
		     gc.homeroom_teacher_id = $1
		     OR EXISTS (
		       SELECT 1 FROM class_teachers ct
		       WHERE ct.class_id = gc.id
		         AND ct.teacher_user_id = $1
		         AND ct.role IN ('homeroom', 'subject_teacher')
		     )
		     OR EXISTS (
		       SELECT 1 FROM subjects_courses sc
		       WHERE sc.class_id = gc.id
		         AND sc.school_id = gc.school_id
		         AND sc.teacher_user_id = $1
		     )
		   )`,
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
		`SELECT id, school_id, class_id, teacher_user_id, day_of_week, period_label,
		        start_time, end_time, subject, room, note, created_at, updated_at
		 FROM class_timetable_slots WHERE id = $1 LIMIT 1`,
		slotID,
	).Scan(
		&s.ID, &s.SchoolID, &s.ClassID, &s.TeacherUserID, &s.DayOfWeek, &s.PeriodLabel,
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

	insertedIDs := make([]string, 0, len(slots))
	if err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		if len(replaceClassIDs) > 0 {
			if _, err := tx.Exec(
				ctx,
				`DELETE FROM class_timetable_slots WHERE school_id = $1 AND class_id = ANY($2)`,
				schoolID, replaceClassIDs,
			); err != nil {
				return err
			}
		}

		if len(slots) > 0 {
			ts := now.UTC()
			const batchSize = 500
			for start := 0; start < len(slots); start += batchSize {
				end := min(start+batchSize, len(slots))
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
					return err
				}
			}
		}
		return nil
	}); err != nil {
		return nil, err
	}
	return insertedIDs, nil
}

// CopyClassDaySlotsTx atomically reads school slots, delegates conflict validation to
// validateFn, optionally replaces existing target-day slots for classID, and inserts
// copied slots inside a single database transaction with a school-scoped advisory lock.
func (r *TimetableRepository) CopyClassDaySlotsTx(
	ctx context.Context,
	schoolID, classID, sourceDay string,
	targetDays []string,
	replaceTarget bool,
	now time.Time,
	validateFn func(sourceSlots []TimetableSlot, allSchoolSlots []TimetableSlot) ([]TimetableSlotInsert, error),
) ([]TimetableSlot, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var insertedIDs []string
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "timetable:"+schoolID); err != nil {
			return err
		}

		rows, err := tx.Query(ctx, timetableJoinSelect+` WHERE ts.school_id = $1 ORDER BY ts.start_time ASC`, schoolID)
		if err != nil {
			return err
		}
		allSchoolSlots := make([]TimetableSlot, 0)
		sourceSlots := make([]TimetableSlot, 0)
		for rows.Next() {
			s, scanErr := scanTimetableSlotWithJoins(rows)
			if scanErr != nil {
				rows.Close()
				return scanErr
			}
			allSchoolSlots = append(allSchoolSlots, *s)
			if s.ClassID == classID && s.DayOfWeek == sourceDay {
				sourceSlots = append(sourceSlots, *s)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

		inserts, err := validateFn(sourceSlots, allSchoolSlots)
		if err != nil {
			return err
		}

		if replaceTarget && len(targetDays) > 0 {
			if _, err := tx.Exec(
				ctx,
				`DELETE FROM class_timetable_slots WHERE school_id = $1 AND class_id = $2 AND day_of_week = ANY($3)`,
				schoolID, classID, targetDays,
			); err != nil {
				return err
			}
		}

		ts := now.UTC()
		insertedIDs = make([]string, 0, len(inserts))
		for _, in := range inserts {
			id := in.ID
			if id == "" {
				id = auth.NewID("tt", 10)
			}
			insertedIDs = append(insertedIDs, id)
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO class_timetable_slots (
					id, school_id, class_id, teacher_user_id, day_of_week, period_label,
					start_time, end_time, subject, room, note, created_at, updated_at
				) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
				id, schoolID, in.ClassID, in.TeacherUserID, in.DayOfWeek, in.PeriodLabel,
				in.StartTime, in.EndTime, in.Subject, in.Room, in.Note, ts, ts,
			); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, err
	}
	return r.ListSlotsByIDs(ctx, schoolID, insertedIDs)
}

// SwapTimetableSlotsTx atomically swaps the schedule position (day_of_week, period_label,
// start_time, end_time) of two timetable slots inside a single database transaction after
// validateFn verifies zero 3D conflicts against all remaining school slots.
func (r *TimetableRepository) SwapTimetableSlotsTx(
	ctx context.Context,
	schoolID, slotAID, slotBID string,
	now time.Time,
	validateFn func(slotA, slotB TimetableSlot, otherSlots []TimetableSlot) error,
) (*TimetableSlot, *TimetableSlot, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, nil, err
	}
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "timetable:"+schoolID); err != nil {
			return err
		}

		rows, err := tx.Query(ctx, timetableJoinSelect+` WHERE ts.school_id = $1 ORDER BY ts.start_time ASC`, schoolID)
		if err != nil {
			return err
		}
		var (
			slotA, slotB *TimetableSlot
			otherSlots   = make([]TimetableSlot, 0)
		)
		for rows.Next() {
			s, scanErr := scanTimetableSlotWithJoins(rows)
			if scanErr != nil {
				rows.Close()
				return scanErr
			}
			switch s.ID {
			case slotAID:
				cp := *s
				slotA = &cp
			case slotBID:
				cp := *s
				slotB = &cp
			default:
				otherSlots = append(otherSlots, *s)
			}
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

		if slotA == nil || slotB == nil {
			return pgx.ErrNoRows
		}
		if err := validateFn(*slotA, *slotB, otherSlots); err != nil {
			return err
		}

		ts := now.UTC()
		if _, err := tx.Exec(
			ctx,
			`UPDATE class_timetable_slots
			 SET day_of_week = $1, period_label = $2, start_time = $3, end_time = $4, updated_at = $5
			 WHERE id = $6 AND school_id = $7`,
			slotB.DayOfWeek, slotB.PeriodLabel, slotB.StartTime, slotB.EndTime, ts, slotA.ID, schoolID,
		); err != nil {
			return err
		}
		if _, err := tx.Exec(
			ctx,
			`UPDATE class_timetable_slots
			 SET day_of_week = $1, period_label = $2, start_time = $3, end_time = $4, updated_at = $5
			 WHERE id = $6 AND school_id = $7`,
			slotA.DayOfWeek, slotA.PeriodLabel, slotA.StartTime, slotA.EndTime, ts, slotB.ID, schoolID,
		); err != nil {
			return err
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}

	updated, err := r.ListSlotsByIDs(ctx, schoolID, []string{slotAID, slotBID})
	if err != nil {
		return nil, nil, err
	}
	var outA, outB *TimetableSlot
	for i := range updated {
		if updated[i].ID == slotAID {
			cp := updated[i]
			outA = &cp
		} else if updated[i].ID == slotBID {
			cp := updated[i]
			outB = &cp
		}
	}
	return outA, outB, nil
}

// SchoolTeacherOption represents a teacher/admin selectable for timetable assignment.
type SchoolTeacherOption struct {
	ID            string `json:"id"`
	DisplayName   string `json:"displayName"`
	DisplayNameEn string `json:"displayNameEn"`
	Email         string `json:"email"`
	Role          string `json:"role"`
}

func (r *TimetableRepository) ListSchoolTeachers(ctx context.Context, schoolID string) ([]SchoolTeacherOption, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, display_name, COALESCE(display_name_en, ''), email, role
		 FROM users
		 WHERE school_id = $1 AND role IN ('teacher', 'admin')
		 ORDER BY display_name ASC`,
		schoolID,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]SchoolTeacherOption, 0)
	for rows.Next() {
		var t SchoolTeacherOption
		if err := rows.Scan(&t.ID, &t.DisplayName, &t.DisplayNameEn, &t.Email, &t.Role); err != nil {
			return nil, err
		}
		list = append(list, t)
	}
	return list, rows.Err()
}

func (r *TimetableRepository) ListValidSchoolTeacherIDs(ctx context.Context, schoolID string, userIDs []string) ([]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	if strings.TrimSpace(schoolID) == "" || len(userIDs) == 0 {
		return make([]string, 0), nil
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id
		 FROM users
		 WHERE school_id = $1 AND role IN ('teacher', 'admin') AND id = ANY($2::text[])`,
		schoolID, userIDs,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	validIDs := make([]string, 0, len(userIDs))
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		validIDs = append(validIDs, id)
	}
	return validIDs, rows.Err()
}

// TimetableDateOverride represents a single-date temporary substitute, reschedule, or cancellation.
type TimetableDateOverride struct {
	ID                  string  `json:"id"`
	SchoolID            string  `json:"schoolId"`
	ClassID             string  `json:"classId"`
	ClassName           string  `json:"className,omitempty"`
	ClassNameEn         string  `json:"classNameEn,omitempty"`
	BaseSlotID          *string `json:"baseSlotId,omitempty"`
	OverrideDate        string  `json:"overrideDate"`
	OverrideType        string  `json:"overrideType"`
	TeacherUserID       string  `json:"teacherUserId"`
	TeacherName         string  `json:"teacherName,omitempty"`
	TeacherNameEn       string  `json:"teacherNameEn,omitempty"`
	PeriodLabel         string  `json:"periodLabel"`
	StartTime           string  `json:"startTime"`
	EndTime             string  `json:"endTime"`
	Subject             string  `json:"subject"`
	Room                string  `json:"room"`
	Reason              string  `json:"reason"`
	LessonPlanID        *string `json:"lessonPlanId,omitempty"`
	HandoverNote        string  `json:"handoverNote,omitempty"`
	HandoverStatus      string  `json:"handoverStatus,omitempty"`
	HandoverRespondedAt *string `json:"handoverRespondedAt,omitempty"`
	PostClassProgress   string  `json:"postClassProgress,omitempty"`
	PostClassHomework   string  `json:"postClassHomework,omitempty"`
	PostClassNotes      string  `json:"postClassNotes,omitempty"`
	FeedbackSubmittedAt *string `json:"feedbackSubmittedAt,omitempty"`
	CreatedBy           string  `json:"createdBy"`
	CreatedAt           string  `json:"createdAt"`
	UpdatedAt           string  `json:"updatedAt"`
}

type TimetableDateOverrideInsert struct {
	ID            string
	SchoolID      string
	ClassID       string
	BaseSlotID    *string
	OverrideDate  string
	OverrideType  string
	TeacherUserID *string
	PeriodLabel   string
	StartTime     string
	EndTime       string
	Subject       string
	Room          string
	Reason        string
	LessonPlanID  *string
	HandoverNote  string
	CreatedBy     string
}

const timetableOverrideJoinSelect = `
SELECT o.id, o.school_id, o.class_id,
       COALESCE(gc.class_name, ''), COALESCE(gc.class_name_en, ''),
       o.base_slot_id, o.override_date, o.override_type,
       COALESCE(o.teacher_user_id, ''), COALESCE(u.display_name, ''), COALESCE(u.display_name_en, ''),
       o.period_label, o.start_time, o.end_time, o.subject, o.room, o.reason,
       o.lesson_plan_id, COALESCE(o.handover_note, ''),
       COALESCE(o.handover_status, 'pending'), o.handover_responded_at,
       COALESCE(o.post_class_progress, ''), COALESCE(o.post_class_homework, ''), COALESCE(o.post_class_notes, ''),
       o.feedback_submitted_at,
       o.created_by, o.created_at, o.updated_at
FROM timetable_date_overrides o
LEFT JOIN grades_classes gc ON gc.id = o.class_id
LEFT JOIN users u ON u.id = o.teacher_user_id`

func scanTimetableDateOverride(row pgx.Row) (*TimetableDateOverride, error) {
	var (
		ov                  TimetableDateOverride
		handoverRespondedAt *time.Time
		feedbackSubmittedAt *time.Time
		createdAt           time.Time
		updatedAt           time.Time
	)
	err := row.Scan(
		&ov.ID, &ov.SchoolID, &ov.ClassID,
		&ov.ClassName, &ov.ClassNameEn,
		&ov.BaseSlotID, &ov.OverrideDate, &ov.OverrideType,
		&ov.TeacherUserID, &ov.TeacherName, &ov.TeacherNameEn,
		&ov.PeriodLabel, &ov.StartTime, &ov.EndTime, &ov.Subject, &ov.Room, &ov.Reason,
		&ov.LessonPlanID, &ov.HandoverNote,
		&ov.HandoverStatus, &handoverRespondedAt,
		&ov.PostClassProgress, &ov.PostClassHomework, &ov.PostClassNotes,
		&feedbackSubmittedAt,
		&ov.CreatedBy, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, err
	}
	ov.HandoverRespondedAt = FormatISOPtr(handoverRespondedAt)
	ov.FeedbackSubmittedAt = FormatISOPtr(feedbackSubmittedAt)
	ov.CreatedAt = FormatISO(createdAt)
	ov.UpdatedAt = FormatISO(updatedAt)
	return &ov, nil
}

func (r *TimetableRepository) ListDateOverridesByRange(
	ctx context.Context,
	schoolID, classID, fromDate, toDate string,
) ([]TimetableDateOverride, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	conditions := []string{"1=1"}
	args := make([]any, 0, 4)
	argIdx := 1

	if schoolID != "" {
		conditions = append(conditions, fmt.Sprintf("o.school_id = $%d", argIdx))
		args = append(args, schoolID)
		argIdx++
	}
	if classID != "" {
		conditions = append(conditions, fmt.Sprintf("o.class_id = $%d", argIdx))
		args = append(args, classID)
		argIdx++
	}
	if fromDate != "" {
		conditions = append(conditions, fmt.Sprintf("o.override_date >= $%d", argIdx))
		args = append(args, fromDate)
		argIdx++
	}
	if toDate != "" {
		conditions = append(conditions, fmt.Sprintf("o.override_date <= $%d", argIdx))
		args = append(args, toDate)
		argIdx++
	}

	sql := timetableOverrideJoinSelect + " WHERE " + strings.Join(conditions, " AND ") + " ORDER BY o.override_date ASC, o.start_time ASC"
	rows, err := r.pool.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]TimetableDateOverride, 0)
	for rows.Next() {
		ov, err := scanTimetableDateOverride(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *ov)
	}
	return list, rows.Err()
}

func buildDateOverridesByClassesQuery(classIDs []string, fromDate, toDate string) (string, []any) {
	from := strings.TrimSpace(fromDate)
	to := strings.TrimSpace(toDate)

	conditions := []string{"o.class_id = ANY($1)"}
	args := make([]any, 0, 3)
	args = append(args, classIDs)
	argIdx := 2

	if from != "" && to != "" && from == to {
		conditions = append(conditions, fmt.Sprintf("o.override_date = $%d", argIdx))
		args = append(args, from)
	} else {
		if from != "" {
			conditions = append(conditions, fmt.Sprintf("o.override_date >= $%d", argIdx))
			args = append(args, from)
			argIdx++
		}
		if to != "" {
			conditions = append(conditions, fmt.Sprintf("o.override_date <= $%d", argIdx))
			args = append(args, to)
		}
	}

	sql := timetableOverrideJoinSelect +
		" WHERE " + strings.Join(conditions, " AND ") +
		" ORDER BY o.override_date ASC, o.start_time ASC, o.created_at ASC"
	return sql, args
}

func (r *TimetableRepository) ListDateOverridesByClasses(
	ctx context.Context,
	classIDs []string,
	fromDate, toDate string,
) ([]TimetableDateOverride, error) {
	if len(classIDs) == 0 {
		return make([]TimetableDateOverride, 0), nil
	}
	if err := RequirePool(r.Pool()); err != nil {
		return nil, err
	}

	sql, args := buildDateOverridesByClassesQuery(classIDs, fromDate, toDate)
	rows, err := r.pool.Query(ctx, sql, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]TimetableDateOverride, 0)
	for rows.Next() {
		ov, err := scanTimetableDateOverride(rows)
		if err != nil {
			return nil, err
		}
		list = append(list, *ov)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return list, nil
}

func (r *TimetableRepository) ListSchoolDateOverrides(ctx context.Context, schoolID, overrideDate string) ([]TimetableDateOverride, error) {
	return r.ListDateOverridesByRange(ctx, schoolID, "", overrideDate, overrideDate)
}

func (r *TimetableRepository) FindDateOverrideByID(ctx context.Context, overrideID string) (*TimetableDateOverride, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	ov, err := scanTimetableDateOverride(r.pool.QueryRow(
		ctx,
		timetableOverrideJoinSelect+` WHERE o.id = $1 LIMIT 1`,
		overrideID,
	))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return ov, nil
}

func (r *TimetableRepository) CreateDateOverride(ctx context.Context, in TimetableDateOverrideInsert, now time.Time) (*TimetableDateOverride, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	_, err := r.pool.Exec(
		ctx,
		`INSERT INTO timetable_date_overrides (
			id, school_id, class_id, base_slot_id, override_date, override_type,
			teacher_user_id, period_label, start_time, end_time, subject, room, reason,
			lesson_plan_id, handover_note, created_by, created_at, updated_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
		in.ID, in.SchoolID, in.ClassID, in.BaseSlotID, in.OverrideDate, in.OverrideType,
		in.TeacherUserID, in.PeriodLabel, in.StartTime, in.EndTime, in.Subject, in.Room, in.Reason,
		in.LessonPlanID, in.HandoverNote, in.CreatedBy, now.UTC(), now.UTC(),
	)
	if err != nil {
		return nil, err
	}
	return r.FindDateOverrideByID(ctx, in.ID)
}

func (r *TimetableRepository) DeleteDateOverride(ctx context.Context, overrideID string) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(ctx, `DELETE FROM timetable_date_overrides WHERE id = $1`, overrideID)
	return err
}

// RespondDateOverrideHandover updates substitute acceptance status (accepted/declined) and timestamp.
func (r *TimetableRepository) RespondDateOverrideHandover(
	ctx context.Context,
	schoolID, overrideID, status string,
	now time.Time,
) (*TimetableDateOverride, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	ts := now.UTC()
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE timetable_date_overrides
		 SET handover_status = $1,
		     handover_responded_at = $2,
		     updated_at = $2
		 WHERE id = $3 AND school_id = $4 AND override_type = 'substitute'`,
		status, ts, strings.TrimSpace(overrideID), strings.TrimSpace(schoolID),
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, nil
	}
	return r.FindDateOverrideByID(ctx, overrideID)
}

// SubmitDateOverrideFeedback persists post-class progress, homework, and classroom notes from the substitute teacher.
func (r *TimetableRepository) SubmitDateOverrideFeedback(
	ctx context.Context,
	schoolID, overrideID, progress, homework, notes string,
	now time.Time,
) (*TimetableDateOverride, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	ts := now.UTC()
	tag, err := r.pool.Exec(
		ctx,
		`UPDATE timetable_date_overrides
		 SET post_class_progress = $1,
		     post_class_homework = $2,
		     post_class_notes = $3,
		     feedback_submitted_at = $4,
		     updated_at = $4
		 WHERE id = $5 AND school_id = $6 AND override_type = 'substitute'`,
		progress, homework, notes, ts, strings.TrimSpace(overrideID), strings.TrimSpace(schoolID),
	)
	if err != nil {
		return nil, err
	}
	if tag.RowsAffected() == 0 {
		return nil, nil
	}
	return r.FindDateOverrideByID(ctx, overrideID)
}

// ListSchoolAdminUserIDs returns active admin user IDs for a school so declined substitute requests can be reassigned.
func (r *TimetableRepository) ListSchoolAdminUserIDs(ctx context.Context, schoolID string) ([]string, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id FROM users WHERE school_id = $1 AND role = 'admin' AND status = 'active'`,
		strings.TrimSpace(schoolID),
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

// SwapDateOverridesTx atomically locks the school timetable, loads the effective schedules for dateA and dateB,
// validates 3D conflicts via buildFn, replaces any superseded overrides, and inserts a paired set of reschedule overrides.
func (r *TimetableRepository) SwapDateOverridesTx(
	ctx context.Context,
	schoolID, dateA, dateB, dayOfWeekA, dayOfWeekB string,
	now time.Time,
	buildFn func(
		baseA, baseB []TimetableSlot,
		overridesA, overridesB []TimetableDateOverride,
	) (TimetableDateOverrideInsert, TimetableDateOverrideInsert, []string, error),
) (*TimetableDateOverride, *TimetableDateOverride, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, nil, err
	}

	var insertA, insertB TimetableDateOverrideInsert
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtext($1))`, "timetable:"+schoolID); err != nil {
			return err
		}

		loadDaySlots := func(dayOfWeek string) ([]TimetableSlot, error) {
			rows, qErr := tx.Query(
				ctx,
				timetableJoinSelect+` WHERE ts.school_id = $1 AND ts.day_of_week = $2 ORDER BY ts.start_time ASC`,
				schoolID, dayOfWeek,
			)
			if qErr != nil {
				return nil, qErr
			}
			defer rows.Close()
			list := make([]TimetableSlot, 0)
			for rows.Next() {
				s, sErr := scanTimetableSlotWithJoins(rows)
				if sErr != nil {
					return nil, sErr
				}
				list = append(list, *s)
			}
			return list, rows.Err()
		}

		loadDateOverrides := func(ovDate string) ([]TimetableDateOverride, error) {
			rows, qErr := tx.Query(
				ctx,
				timetableOverrideJoinSelect+` WHERE o.school_id = $1 AND o.override_date = $2 ORDER BY o.start_time ASC, o.created_at ASC`,
				schoolID, ovDate,
			)
			if qErr != nil {
				return nil, qErr
			}
			defer rows.Close()
			list := make([]TimetableDateOverride, 0)
			for rows.Next() {
				ov, sErr := scanTimetableDateOverride(rows)
				if sErr != nil {
					return nil, sErr
				}
				list = append(list, *ov)
			}
			return list, rows.Err()
		}

		baseA, err := loadDaySlots(dayOfWeekA)
		if err != nil {
			return err
		}
		var baseB []TimetableSlot
		if dayOfWeekB == dayOfWeekA {
			baseB = baseA
		} else {
			baseB, err = loadDaySlots(dayOfWeekB)
			if err != nil {
				return err
			}
		}

		overridesA, err := loadDateOverrides(dateA)
		if err != nil {
			return err
		}
		var overridesB []TimetableDateOverride
		if dateB == dateA {
			overridesB = overridesA
		} else {
			overridesB, err = loadDateOverrides(dateB)
			if err != nil {
				return err
			}
		}

		var replaceIDs []string
		insertA, insertB, replaceIDs, err = buildFn(baseA, baseB, overridesA, overridesB)
		if err != nil {
			return err
		}

		if len(replaceIDs) > 0 {
			if _, err := tx.Exec(
				ctx,
				`DELETE FROM timetable_date_overrides WHERE school_id = $1 AND id = ANY($2::text[])`,
				schoolID, replaceIDs,
			); err != nil {
				return err
			}
		}

		ts := now.UTC()
		for _, in := range []TimetableDateOverrideInsert{insertA, insertB} {
			if _, err := tx.Exec(
				ctx,
				`INSERT INTO timetable_date_overrides (
					id, school_id, class_id, base_slot_id, override_date, override_type,
					teacher_user_id, period_label, start_time, end_time, subject, room, reason,
					lesson_plan_id, handover_note, created_by, created_at, updated_at
				) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
				in.ID, in.SchoolID, in.ClassID, in.BaseSlotID, in.OverrideDate, in.OverrideType,
				in.TeacherUserID, in.PeriodLabel, in.StartTime, in.EndTime, in.Subject, in.Room, in.Reason,
				in.LessonPlanID, in.HandoverNote, in.CreatedBy, ts, ts,
			); err != nil {
				return err
			}
		}
		return nil
	})
	if err != nil {
		return nil, nil, err
	}

	outA, err := r.FindDateOverrideByID(ctx, insertA.ID)
	if err != nil {
		return nil, nil, err
	}
	outB, err := r.FindDateOverrideByID(ctx, insertB.ID)
	if err != nil {
		return nil, nil, err
	}
	return outA, outB, nil
}

// LessonPlanOverrideValidationInput 封装排课覆盖绑定教案时的归属与班级校验参数。
type LessonPlanOverrideValidationInput struct {
	SchoolID          string
	ClassID           string
	LessonPlanID      string
	ActorUserID       string
	ActorRole         string
	BaseSlotTeacherID string
}

func buildValidateSchoolLessonPlanQuery(in LessonPlanOverrideValidationInput) (string, []any, bool) {
	schoolID := strings.TrimSpace(in.SchoolID)
	classID := strings.TrimSpace(in.ClassID)
	lessonPlanID := strings.TrimSpace(in.LessonPlanID)
	actorUserID := strings.TrimSpace(in.ActorUserID)
	actorRole := strings.TrimSpace(in.ActorRole)
	baseSlotTeacherID := strings.TrimSpace(in.BaseSlotTeacherID)

	if schoolID == "" || classID == "" || lessonPlanID == "" || actorUserID == "" || actorRole == "" {
		return "", nil, false
	}

	if actorRole == "admin" {
		sql := `SELECT EXISTS(
			SELECT 1 FROM lesson_plans
			WHERE id = $1
			  AND school_id = $2
			  AND deleted_at IS NULL
			  AND BTRIM(COALESCE(teacher_user_id, '')) <> ''
			  AND (class_id IS NULL OR BTRIM(class_id) = '' OR class_id = $3)
			  AND (
			    class_id = $3
			    OR teacher_user_id = $4
			    OR ($5 <> '' AND teacher_user_id = $5)
			  )
		)`
		return sql, []any{lessonPlanID, schoolID, classID, actorUserID, baseSlotTeacherID}, true
	}

	sql := `SELECT EXISTS(
		SELECT 1 FROM lesson_plans
		WHERE id = $1
		  AND school_id = $2
		  AND deleted_at IS NULL
		  AND BTRIM(COALESCE(teacher_user_id, '')) <> ''
		  AND teacher_user_id = $4
		  AND (class_id IS NULL OR BTRIM(class_id) = '' OR class_id = $3)
	)`
	return sql, []any{lessonPlanID, schoolID, classID, actorUserID}, true
}

// ValidateSchoolLessonPlan 校验指定教案是否属于当前学校、未软删除，且符合调用方的归属与班级范围约束。
func (r *TimetableRepository) ValidateSchoolLessonPlan(ctx context.Context, in LessonPlanOverrideValidationInput) (bool, error) {
	sql, args, ok := buildValidateSchoolLessonPlanQuery(in)
	if !ok {
		return false, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	var exists bool
	err := r.pool.QueryRow(ctx, sql, args...).Scan(&exists)
	if err != nil {
		return false, err
	}
	return exists, nil
}

const listSchoolTeacherSubjectsQuery = `SELECT DISTINCT teacher_id, subject_label FROM (
			SELECT ts.teacher_user_id AS teacher_id, TRIM(ts.subject) AS subject_label
			FROM class_timetable_slots ts
			WHERE ts.school_id = $1 AND TRIM(COALESCE(ts.subject, '')) <> ''
			UNION
			SELECT sc.teacher_user_id AS teacher_id,
			       COALESCE(NULLIF(TRIM(sc.name_zh), ''), TRIM(COALESCE(sc.name_en, ''))) AS subject_label
			FROM subjects_courses sc
			WHERE sc.school_id = $1
			  AND COALESCE(NULLIF(TRIM(sc.name_zh), ''), TRIM(COALESCE(sc.name_en, ''))) <> ''
			UNION
			SELECT ct.teacher_user_id AS teacher_id, TRIM(ct.subject_label) AS subject_label
			FROM class_teachers ct
			JOIN grades_classes gc ON gc.id = ct.class_id
			WHERE gc.school_id = $1 AND TRIM(COALESCE(ct.subject_label, '')) <> ''
		) t
		WHERE teacher_id IS NOT NULL AND teacher_id <> '' AND subject_label <> ''
		ORDER BY teacher_id ASC, subject_label ASC`

// ListSchoolTeacherSubjects 汇总全校每位教师执教过的学科标签（来自周课表、课程表与班级协作者标签）。
func (r *TimetableRepository) ListSchoolTeacherSubjects(ctx context.Context, schoolID string) (map[string][]string, error) {
	out := make(map[string][]string)
	if strings.TrimSpace(schoolID) == "" {
		return out, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, listSchoolTeacherSubjectsQuery, schoolID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var tid, subj string
		if err := rows.Scan(&tid, &subj); err != nil {
			return nil, err
		}
		out[tid] = append(out[tid], subj)
	}
	return out, rows.Err()
}

// HandoverLessonPlanQuery 封装交接包加载教案所需的学校、班级、学科、原节次与覆盖创建者上下文。
type HandoverLessonPlanQuery struct {
	SchoolID             string
	ClassID              string
	Subject              string
	ExplicitLessonPlanID *string
	BaseSlotID           *string
	CreatedBy            string
}

const handoverLessonPlanSelect = `
		SELECT lp.id, lp.school_id, lp.class_id, lp.teacher_user_id, lp.stage, lp.grade_level, lp.subject, lp.topic,
		       lp.duration_minutes, lp.objectives_json, lp.key_points_json, lp.difficult_points_json,
		       lp.teaching_flow_json, lp.differentiated_exercises_json, lp.layered_plan_json, lp.attachment_keys_json,
		       lp.notes, lp.textbook_id, lp.chapter_id, lp.ai_provider, lp.ai_model, lp.created_at, lp.updated_at
		FROM lesson_plans lp
		LEFT JOIN class_timetable_slots bs
		  ON ($4 <> '' AND bs.id = $4 AND bs.school_id = $2 AND bs.class_id = $3)
		LEFT JOIN users creator
		  ON (creator.id = $5 AND creator.school_id = $2)`

func buildHandoverExplicitLessonPlanQuery(q HandoverLessonPlanQuery) (string, []any, bool) {
	schoolID := strings.TrimSpace(q.SchoolID)
	classID := strings.TrimSpace(q.ClassID)
	createdBy := strings.TrimSpace(q.CreatedBy)
	if schoolID == "" || classID == "" || createdBy == "" || q.ExplicitLessonPlanID == nil {
		return "", nil, false
	}
	explicitID := strings.TrimSpace(*q.ExplicitLessonPlanID)
	if explicitID == "" {
		return "", nil, false
	}
	baseSlotID := ""
	if q.BaseSlotID != nil {
		baseSlotID = strings.TrimSpace(*q.BaseSlotID)
	}
	sql := handoverLessonPlanSelect + `
		WHERE lp.id = $1
		  AND lp.school_id = $2
		  AND lp.deleted_at IS NULL
		  AND BTRIM(COALESCE(lp.teacher_user_id, '')) <> ''
		  AND (lp.class_id IS NULL OR BTRIM(lp.class_id) = '' OR lp.class_id = $3)
		  AND (
		    lp.teacher_user_id = $5
		    OR (
		      creator.role = 'admin'
		      AND (
		        lp.class_id = $3
		        OR (bs.teacher_user_id IS NOT NULL AND BTRIM(bs.teacher_user_id) <> '' AND lp.teacher_user_id = bs.teacher_user_id)
		      )
		    )
		  )
		LIMIT 1`
	return sql, []any{explicitID, schoolID, classID, baseSlotID, createdBy}, true
}

func buildHandoverFallbackLessonPlanQuery(q HandoverLessonPlanQuery, includeSubject bool) (string, []any, bool) {
	schoolID := strings.TrimSpace(q.SchoolID)
	classID := strings.TrimSpace(q.ClassID)
	createdBy := strings.TrimSpace(q.CreatedBy)
	if schoolID == "" || classID == "" || createdBy == "" {
		return "", nil, false
	}
	baseSlotID := ""
	if q.BaseSlotID != nil {
		baseSlotID = strings.TrimSpace(*q.BaseSlotID)
	}
	subject := strings.TrimSpace(q.Subject)
	if includeSubject && subject == "" {
		return "", nil, false
	}

	subjectClause := ""
	args := []any{subject, schoolID, classID, baseSlotID, createdBy}
	if includeSubject {
		subjectClause = " AND LOWER(TRIM(lp.subject)) = LOWER($1)"
	}

	sql := handoverLessonPlanSelect + `
		WHERE lp.school_id = $2
		  AND lp.class_id = $3
		  AND lp.deleted_at IS NULL
		  AND BTRIM(COALESCE(lp.teacher_user_id, '')) <> ''` + subjectClause + `
		  AND (
		    lp.teacher_user_id = $5
		    OR (
		      creator.role = 'admin'
		      AND bs.teacher_user_id IS NOT NULL
		      AND BTRIM(bs.teacher_user_id) <> ''
		      AND lp.teacher_user_id = bs.teacher_user_id
		    )
		  )
		ORDER BY lp.updated_at DESC
		LIMIT 1`
	return sql, args, true
}

// FindLessonPlanForHandover 按优先顺序加载交接包教案：显式关联教案 > 同班同学科最新教案 > 同班最新教案，
// 并严格校验学校、班级一致性与覆盖创建者/原任课教师归属关系，防止越权访问他人私有教案。
// 返回值第二个 bool 表示是否为自动回退匹配（isFallback）。
func (r *TimetableRepository) FindLessonPlanForHandover(
	ctx context.Context,
	q HandoverLessonPlanQuery,
) (*LessonPlanItem, bool, error) {
	if strings.TrimSpace(q.SchoolID) == "" || strings.TrimSpace(q.ClassID) == "" || strings.TrimSpace(q.CreatedBy) == "" {
		return nil, false, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, false, err
	}

	if q.ExplicitLessonPlanID != nil && strings.TrimSpace(*q.ExplicitLessonPlanID) != "" {
		sql, args, ok := buildHandoverExplicitLessonPlanQuery(q)
		if !ok {
			return nil, false, nil
		}
		lp, err := scanLessonPlan(r.pool.QueryRow(ctx, sql, args...))
		if err == nil && lp != nil {
			return lp, false, nil
		}
		if errors.Is(err, pgx.ErrNoRows) {
			// 显式关联的教案不存在或归属校验不通过时，禁止静默回退暴露其他教案。
			return nil, false, nil
		}
		return nil, false, err
	}

	if sql, args, ok := buildHandoverFallbackLessonPlanQuery(q, true); ok {
		lp, err := scanLessonPlan(r.pool.QueryRow(ctx, sql, args...))
		if err == nil && lp != nil {
			return lp, true, nil
		}
		if err != nil && !errors.Is(err, pgx.ErrNoRows) {
			return nil, false, err
		}
	}

	sql, args, ok := buildHandoverFallbackLessonPlanQuery(q, false)
	if !ok {
		return nil, false, nil
	}
	lp, err := scanLessonPlan(r.pool.QueryRow(ctx, sql, args...))
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, false, nil
	}
	if err != nil {
		return nil, false, err
	}
	return lp, true, nil
}

// HandoverStudentLeaveInfo 记录学生在代课当日的请假摘要（脱敏无隐私字段）。
type HandoverStudentLeaveInfo struct {
	Status       string
	LeaveType    string
	DurationSlot string
	Reason       string
}

// ListClassDateLeavesForHandover 查询目标班级在指定日期内已批准或待审批的请假记录映射（studentID -> leaveInfo）。
func (r *TimetableRepository) ListClassDateLeavesForHandover(
	ctx context.Context,
	classID, dateStr string,
) (map[string]HandoverStudentLeaveInfo, error) {
	out := make(map[string]HandoverStudentLeaveInfo)
	if strings.TrimSpace(classID) == "" || strings.TrimSpace(dateStr) == "" {
		return out, nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT student_id, status, leave_type, COALESCE(duration_slot, 'full_day'), COALESCE(reason, '')
		 FROM leave_requests
		 WHERE class_id = $1
		   AND start_date <= $2
		   AND end_date >= $2
		   AND status IN ('approved', 'pending')
		 ORDER BY CASE WHEN status = 'approved' THEN 0 ELSE 1 END ASC, created_at DESC`,
		classID, dateStr,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		var (
			sid  string
			info HandoverStudentLeaveInfo
		)
		if err := rows.Scan(&sid, &info.Status, &info.LeaveType, &info.DurationSlot, &info.Reason); err != nil {
			return nil, err
		}
		if _, exists := out[sid]; !exists {
			out[sid] = info
		}
	}
	return out, rows.Err()
}

// HandoverAssignmentRow 表示交接包中展示的近期作业与未交统计行。
type HandoverAssignmentRow struct {
	ID               string `json:"id"`
	TitleZh          string `json:"titleZh"`
	TitleEn          string `json:"titleEn"`
	DueAt            string `json:"dueAt"`
	Status           string `json:"status"`
	SubmittedCount   int    `json:"submittedCount"`
	UnsubmittedCount int    `json:"unsubmittedCount"`
	TotalStudents    int    `json:"totalStudents"`
}

// ListClassRecentAssignmentsForHandover 查询班级近期已发布作业及提交/未交统计。
func (r *TimetableRepository) ListClassRecentAssignmentsForHandover(
	ctx context.Context,
	schoolID, classID string,
	totalStudents, limit int,
) ([]HandoverAssignmentRow, error) {
	if strings.TrimSpace(classID) == "" {
		return make([]HandoverAssignmentRow, 0), nil
	}
	if limit <= 0 {
		limit = 5
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT a.id, a.title_zh, COALESCE(a.title_en, ''), a.due_at, a.status,
		        COALESCE((
		          SELECT COUNT(DISTINCT sub.student_user_id)::int
		          FROM submissions sub
		          WHERE sub.assignment_id = a.id
		            AND sub.status IN ('submitted', 'graded', 'returned')
		        ), 0) AS submitted_count
		 FROM assignments a
		 JOIN subjects_courses sc ON sc.id = a.course_id
		 WHERE a.class_id = $1
		   AND sc.school_id = $2
		   AND a.deleted_at IS NULL
		   AND a.status IN ('published', 'active')
		 ORDER BY a.due_at DESC
		 LIMIT $3`,
		classID, schoolID, limit,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	list := make([]HandoverAssignmentRow, 0)
	for rows.Next() {
		var (
			item  HandoverAssignmentRow
			dueAt time.Time
		)
		if err := rows.Scan(&item.ID, &item.TitleZh, &item.TitleEn, &dueAt, &item.Status, &item.SubmittedCount); err != nil {
			return nil, err
		}
		item.DueAt = FormatISO(dueAt)
		item.TotalStudents = totalStudents
		item.UnsubmittedCount = max(0, totalStudents-item.SubmittedCount)
		list = append(list, item)
	}
	return list, rows.Err()
}
