package repository

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// SecurityAuditLog represents a single immutable row in security_audit_logs.
type SecurityAuditLog struct {
	ID             string         `json:"id"`
	SchoolID       string         `json:"schoolId"`
	ActorID        string         `json:"actorId"`
	ActorRole      string         `json:"actorRole"`
	Action         string         `json:"action"`
	ResourceType   string         `json:"resourceType"`
	ResourceID     string         `json:"resourceId"`
	BeforeSnapshot map[string]any `json:"beforeSnapshot"`
	AfterSnapshot  map[string]any `json:"afterSnapshot"`
	IPAddress      string         `json:"ipAddress"`
	UserAgent      string         `json:"userAgent"`
	RequestID      string         `json:"requestId"`
	CreatedAt      string         `json:"createdAt"`
}

// SecurityAuditLogInput is the persistence payload for inserting a security audit record.
type SecurityAuditLogInput struct {
	ID             string
	SchoolID       string
	ActorID        string
	ActorRole      string
	Action         string
	ResourceType   string
	ResourceID     string
	BeforeSnapshot map[string]any
	AfterSnapshot  map[string]any
	IPAddress      string
	UserAgent      string
	RequestID      string
	CreatedAt      time.Time
}

// SecurityAuditLogFilter controls read-only admin queries over security_audit_logs.
type SecurityAuditLogFilter struct {
	SchoolID     string
	Action       string
	ActorID      string
	ResourceType string
	ResourceID   string
	From         *time.Time
	To           *time.Time
	Limit        int
	Offset       int
}

// AuditStore defines persistence operations for security_audit_logs.
type AuditStore interface {
	Insert(ctx context.Context, in SecurityAuditLogInput) error
	InsertTx(ctx context.Context, tx pgx.Tx, in SecurityAuditLogInput) error
	List(ctx context.Context, filter SecurityAuditLogFilter) ([]SecurityAuditLog, int64, error)
}

type auditExecer interface {
	Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error)
}

// AuditRepository implements AuditStore backed by PostgreSQL 16.
type AuditRepository struct {
	pool *pgxpool.Pool
}

func NewAuditRepository(pool *pgxpool.Pool) *AuditRepository {
	return &AuditRepository{pool: pool}
}

func (r *AuditRepository) Insert(ctx context.Context, in SecurityAuditLogInput) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	return r.insertWithExecer(ctx, r.pool, in)
}

func (r *AuditRepository) InsertTx(ctx context.Context, tx pgx.Tx, in SecurityAuditLogInput) error {
	if tx == nil {
		return r.Insert(ctx, in)
	}
	return r.insertWithExecer(ctx, tx, in)
}

func (r *AuditRepository) insertWithExecer(ctx context.Context, execer auditExecer, in SecurityAuditLogInput) error {
	id := strings.TrimSpace(in.ID)
	if id == "" {
		id = auth.NewID("aud", 12)
	}
	createdAt := in.CreatedAt.UTC()
	if createdAt.IsZero() {
		createdAt = time.Now().UTC()
	}

	beforeJSON, err := marshalAuditSnapshot(in.BeforeSnapshot)
	if err != nil {
		return fmt.Errorf("marshal before_snapshot: %w", err)
	}
	afterJSON, err := marshalAuditSnapshot(in.AfterSnapshot)
	if err != nil {
		return fmt.Errorf("marshal after_snapshot: %w", err)
	}

	_, err = execer.Exec(
		ctx,
		`INSERT INTO security_audit_logs (
			id, school_id, actor_id, actor_role, action, resource_type, resource_id,
			before_snapshot, after_snapshot, ip_address, user_agent, request_id, created_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9::jsonb, $10, $11, $12, $13)`,
		id,
		strings.TrimSpace(in.SchoolID),
		strings.TrimSpace(in.ActorID),
		strings.TrimSpace(in.ActorRole),
		strings.TrimSpace(in.Action),
		strings.TrimSpace(in.ResourceType),
		strings.TrimSpace(in.ResourceID),
		beforeJSON,
		afterJSON,
		strings.TrimSpace(in.IPAddress),
		strings.TrimSpace(in.UserAgent),
		strings.TrimSpace(in.RequestID),
		createdAt,
	)
	if err != nil {
		return fmt.Errorf("insert security_audit_logs: %w", err)
	}
	return nil
}

func (r *AuditRepository) List(ctx context.Context, filter SecurityAuditLogFilter) ([]SecurityAuditLog, int64, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, 0, err
	}

	schoolID := strings.TrimSpace(filter.SchoolID)
	if schoolID == "" {
		return nil, 0, errors.New("school_id is required for security audit log query")
	}

	limit := filter.Limit
	if limit <= 0 {
		limit = 20
	} else if limit > 100 {
		limit = 100
	}
	offset := filter.Offset
	if offset < 0 {
		offset = 0
	}

	whereParts := []string{"school_id = $1"}
	args := []any{schoolID}
	argIdx := 2

	if v := strings.TrimSpace(filter.Action); v != "" {
		whereParts = append(whereParts, fmt.Sprintf("action = $%d", argIdx))
		args = append(args, v)
		argIdx++
	}
	if v := strings.TrimSpace(filter.ActorID); v != "" {
		whereParts = append(whereParts, fmt.Sprintf("actor_id = $%d", argIdx))
		args = append(args, v)
		argIdx++
	}
	if v := strings.TrimSpace(filter.ResourceType); v != "" {
		whereParts = append(whereParts, fmt.Sprintf("resource_type = $%d", argIdx))
		args = append(args, v)
		argIdx++
	}
	if v := strings.TrimSpace(filter.ResourceID); v != "" {
		whereParts = append(whereParts, fmt.Sprintf("resource_id = $%d", argIdx))
		args = append(args, v)
		argIdx++
	}
	if filter.From != nil && !filter.From.IsZero() {
		whereParts = append(whereParts, fmt.Sprintf("created_at >= $%d", argIdx))
		args = append(args, filter.From.UTC())
		argIdx++
	}
	if filter.To != nil && !filter.To.IsZero() {
		whereParts = append(whereParts, fmt.Sprintf("created_at <= $%d", argIdx))
		args = append(args, filter.To.UTC())
		argIdx++
	}

	whereSQL := "WHERE " + strings.Join(whereParts, " AND ")

	var total int64
	countSQL := `SELECT COUNT(*) FROM security_audit_logs ` + whereSQL
	if err := r.pool.QueryRow(ctx, countSQL, args...).Scan(&total); err != nil {
		return nil, 0, fmt.Errorf("count security_audit_logs: %w", err)
	}

	querySQL := fmt.Sprintf(
		`SELECT id, school_id, actor_id, actor_role, action, resource_type, resource_id,
		        before_snapshot, after_snapshot, ip_address, user_agent, request_id, created_at
		 FROM security_audit_logs
		 %s
		 ORDER BY created_at DESC, id DESC
		 LIMIT $%d OFFSET $%d`,
		whereSQL, argIdx, argIdx+1,
	)
	listArgs := append(append([]any{}, args...), limit, offset)

	rows, err := r.pool.Query(ctx, querySQL, listArgs...)
	if err != nil {
		return nil, 0, fmt.Errorf("list security_audit_logs: %w", err)
	}
	defer rows.Close()

	items := make([]SecurityAuditLog, 0)
	for rows.Next() {
		var (
			item      SecurityAuditLog
			beforeRaw []byte
			afterRaw  []byte
			createdAt time.Time
		)
		if err := rows.Scan(
			&item.ID,
			&item.SchoolID,
			&item.ActorID,
			&item.ActorRole,
			&item.Action,
			&item.ResourceType,
			&item.ResourceID,
			&beforeRaw,
			&afterRaw,
			&item.IPAddress,
			&item.UserAgent,
			&item.RequestID,
			&createdAt,
		); err != nil {
			return nil, 0, fmt.Errorf("scan security_audit_logs: %w", err)
		}
		item.BeforeSnapshot = unmarshalAuditSnapshot(beforeRaw)
		item.AfterSnapshot = unmarshalAuditSnapshot(afterRaw)
		item.CreatedAt = FormatISO(createdAt)
		items = append(items, item)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, fmt.Errorf("iterate security_audit_logs: %w", err)
	}

	return items, total, nil
}

// LoadAnnouncementSnapshot fetches non-sensitive metadata for an announcement prior to deletion.
func (r *AuditRepository) LoadAnnouncementSnapshot(ctx context.Context, annID string) (map[string]any, error) {
	if r == nil || r.pool == nil || strings.TrimSpace(annID) == "" {
		return nil, nil
	}
	var (
		id, schoolID, authorID, audience, titleZh, titleEn, priority string
		classID                                                      *string
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_id, author_user_id, audience, title_zh, title_en, priority
		 FROM announcements WHERE id = $1 LIMIT 1`,
		annID,
	).Scan(&id, &schoolID, &classID, &authorID, &audience, &titleZh, &titleEn, &priority)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	snap := map[string]any{
		"id":           id,
		"schoolId":     schoolID,
		"authorUserId": authorID,
		"audience":     audience,
		"titleZh":      titleZh,
		"titleEn":      titleEn,
		"priority":     priority,
	}
	if classID != nil {
		snap["classId"] = *classID
	}
	return snap, nil
}

// LoadMessageSnapshot fetches non-sensitive metadata for a home-school message prior to recall.
func (r *AuditRepository) LoadMessageSnapshot(ctx context.Context, messageID string) (map[string]any, error) {
	if r == nil || r.pool == nil || strings.TrimSpace(messageID) == "" {
		return nil, nil
	}
	var (
		id, schoolID, senderID, recipientID, subject string
		classID, studentID                           *string
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, class_id, sender_user_id, recipient_user_id, student_user_id, subject
		 FROM home_school_messages WHERE id = $1 LIMIT 1`,
		messageID,
	).Scan(&id, &schoolID, &classID, &senderID, &recipientID, &studentID, &subject)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	snap := map[string]any{
		"id":              id,
		"schoolId":        schoolID,
		"senderUserId":    senderID,
		"recipientUserId": recipientID,
		"subject":         subject,
	}
	if classID != nil {
		snap["classId"] = *classID
	}
	if studentID != nil {
		snap["studentUserId"] = *studentID
	}
	return snap, nil
}

// LoadSchoolQuestionSnapshot fetches non-sensitive metadata for a question bank item prior to deletion.
func (r *AuditRepository) LoadSchoolQuestionSnapshot(ctx context.Context, questionID string) (map[string]any, error) {
	if r == nil || r.pool == nil || strings.TrimSpace(questionID) == "" {
		return nil, nil
	}
	var (
		id, schoolID, creatorID, subjectCode, questionType, difficulty, prompt string
		gradeLevel                                                             *int
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, creator_user_id, subject_code, grade_level, question_type, difficulty, prompt
		 FROM school_questions WHERE id = $1 LIMIT 1`,
		questionID,
	).Scan(&id, &schoolID, &creatorID, &subjectCode, &gradeLevel, &questionType, &difficulty, &prompt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	snap := map[string]any{
		"id":            id,
		"schoolId":      schoolID,
		"creatorUserId": creatorID,
		"subjectCode":   subjectCode,
		"questionType":  questionType,
		"difficulty":    difficulty,
		"prompt":        prompt,
	}
	if gradeLevel != nil {
		snap["gradeLevel"] = *gradeLevel
	}
	return snap, nil
}

// LoadCommentTemplateSnapshot fetches non-sensitive metadata for a teacher comment template prior to deletion.
func (r *AuditRepository) LoadCommentTemplateSnapshot(ctx context.Context, templateID string) (map[string]any, error) {
	if r == nil || r.pool == nil || strings.TrimSpace(templateID) == "" {
		return nil, nil
	}
	var id, schoolID, teacherID, category, content string
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, teacher_user_id, category, content
		 FROM teacher_comment_templates WHERE id = $1 LIMIT 1`,
		templateID,
	).Scan(&id, &schoolID, &teacherID, &category, &content)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return map[string]any{
		"id":            id,
		"schoolId":      schoolID,
		"teacherUserId": teacherID,
		"category":      category,
		"content":       content,
	}, nil
}

// LoadDocumentSnapshot fetches non-sensitive metadata for a textbook document prior to deletion.
func (r *AuditRepository) LoadDocumentSnapshot(ctx context.Context, docID string) (map[string]any, error) {
	if r == nil || r.pool == nil || strings.TrimSpace(docID) == "" {
		return nil, nil
	}
	var (
		id, schoolID, uploaderID, filename, mimeType, sourceType string
		classID                                                  *string
		fileSize                                                 int
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, school_id, uploader_user_id, class_id, filename, mime_type, file_size, source_type
		 FROM textbook_documents WHERE id = $1 LIMIT 1`,
		docID,
	).Scan(&id, &schoolID, &uploaderID, &classID, &filename, &mimeType, &fileSize, &sourceType)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	snap := map[string]any{
		"id":             id,
		"schoolId":       schoolID,
		"uploaderUserId": uploaderID,
		"filename":       filename,
		"mimeType":       mimeType,
		"fileSize":       fileSize,
		"sourceType":     sourceType,
	}
	if classID != nil {
		snap["classId"] = *classID
	}
	return snap, nil
}

func marshalAuditSnapshot(snapshot map[string]any) (string, error) {
	if len(snapshot) == 0 {
		return "{}", nil
	}
	raw, err := json.Marshal(snapshot)
	if err != nil {
		return "", err
	}
	if string(raw) == "null" {
		return "{}", nil
	}
	return string(raw), nil
}

func unmarshalAuditSnapshot(raw []byte) map[string]any {
	if len(raw) == 0 {
		return map[string]any{}
	}
	var out map[string]any
	if err := json.Unmarshal(raw, &out); err != nil || out == nil {
		return map[string]any{}
	}
	return out
}
