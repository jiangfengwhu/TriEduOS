package repository

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

const (
	ShareResourceAnnouncement = "announcement"
	ShareResourceAssignment   = "assignment"
	ShareResourceWeeklyReport = "weekly_report"
)

// PublicShareLink represents a row in public_share_links.
type PublicShareLink struct {
	ID           string     `json:"id"`
	Token        string     `json:"token"`
	ResourceType string     `json:"resourceType"`
	ResourceID   string     `json:"resourceId"`
	SchoolID     string     `json:"schoolId"`
	ClassID      *string    `json:"classId,omitempty"`
	CreatedBy    string     `json:"createdBy"`
	PasscodeHash *string    `json:"-"`
	HasPasscode  bool       `json:"hasPasscode"`
	ExpiresAt    time.Time  `json:"expiresAt"`
	RevokedAt    *time.Time `json:"revokedAt,omitempty"`
	CreatedAt    time.Time  `json:"createdAt"`
}

// PublicAnnouncementReceiptItem represents an anonymous WeChat-link receipt for an announcement.
type PublicAnnouncementReceiptItem struct {
	ID          string `json:"id"`
	ShareLinkID string `json:"shareLinkId,omitempty"`
	StudentName string `json:"studentName"`
	SignerNote  string `json:"signerNote,omitempty"`
	Source      string `json:"source"`
	ConfirmedAt string `json:"confirmedAt"`
}

// PublicShareAnnouncementPayload holds strictly minimized announcement data for unauthenticated display.
type PublicShareAnnouncementPayload struct {
	Title       string `json:"title"`
	TitleEn     string `json:"titleEn,omitempty"`
	Body        string `json:"body"`
	BodyEn      string `json:"bodyEn,omitempty"`
	Priority    string `json:"priority"`
	AuthorName  string `json:"authorName,omitempty"`
	PublishedAt string `json:"publishedAt"`
}

// PublicShareAssignmentQuestion holds minimized question data (no answer keys).
type PublicShareAssignmentQuestion struct {
	Index   int      `json:"index"`
	Type    string   `json:"type"`
	Prompt  string   `json:"prompt"`
	Options []string `json:"options,omitempty"`
	Points  int      `json:"points,omitempty"`
}

// PublicShareAssignmentPayload holds strictly minimized assignment data for unauthenticated display.
type PublicShareAssignmentPayload struct {
	Title       string                          `json:"title"`
	TitleEn     string                          `json:"titleEn,omitempty"`
	Subject     string                          `json:"subject,omitempty"`
	Description string                          `json:"description"`
	DueAt       string                          `json:"dueAt"`
	MaxScore    int                             `json:"maxScore"`
	Questions   []PublicShareAssignmentQuestion `json:"questions,omitempty"`
}

// PublicShareWeeklyReportPayload holds strictly minimized weekly report data (no rankings or PII).
type PublicShareWeeklyReportPayload struct {
	StudentName          string   `json:"studentName"`
	Title                string   `json:"title"`
	WeekStart            string   `json:"weekStart"`
	WeekEnd              string   `json:"weekEnd"`
	Summary              string   `json:"summary"`
	Highlights           []string `json:"highlights"`
	ParentTips           []string `json:"parentTips"`
	StudyHabits          []string `json:"studyHabits,omitempty"`
	AttendanceRate       *float64 `json:"attendanceRate,omitempty"`
	CompletedAssignments *int     `json:"completedAssignments,omitempty"`
	TotalAssignments     *int     `json:"totalAssignments,omitempty"`
	CreatedAt            string   `json:"createdAt"`
}

// PublicShareResourceMeta stores ownership metadata used during share-link authorization checks.
type PublicShareResourceMeta struct {
	ResourceType  string
	ResourceID    string
	SchoolID      string
	ClassID       *string
	StudentUserID string
	ParentUserID  string
	Title         string
}

// PublicShareRepository manages PostgreSQL persistence for public_share_links
// and public_announcement_receipts.
type PublicShareRepository struct {
	pool *pgxpool.Pool
}

func NewPublicShareRepository(pool *pgxpool.Pool) *PublicShareRepository {
	return &PublicShareRepository{pool: pool}
}

func (r *PublicShareRepository) Pool() *pgxpool.Pool {
	if r == nil {
		return nil
	}
	return r.pool
}

func (r *PublicShareRepository) CreateShareLink(ctx context.Context, link PublicShareLink) (*PublicShareLink, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var created time.Time
	err := r.pool.QueryRow(
		ctx,
		`INSERT INTO public_share_links (
			id, token, resource_type, resource_id, school_id, class_id, created_by, passcode_hash, expires_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
		RETURNING created_at`,
		link.ID,
		link.Token,
		link.ResourceType,
		link.ResourceID,
		link.SchoolID,
		link.ClassID,
		link.CreatedBy,
		link.PasscodeHash,
		link.ExpiresAt,
	).Scan(&created)
	if err != nil {
		return nil, apierror.Internal("Failed to create public share link")
	}
	link.CreatedAt = created.UTC()
	link.HasPasscode = link.PasscodeHash != nil && strings.TrimSpace(*link.PasscodeHash) != ""
	return &link, nil
}

func (r *PublicShareRepository) FindByToken(ctx context.Context, token string) (*PublicShareLink, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var l PublicShareLink
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, token, resource_type, resource_id, school_id, class_id, created_by,
		        passcode_hash, expires_at, revoked_at, created_at
		 FROM public_share_links
		 WHERE token = $1`,
		token,
	).Scan(
		&l.ID, &l.Token, &l.ResourceType, &l.ResourceID, &l.SchoolID, &l.ClassID,
		&l.CreatedBy, &l.PasscodeHash, &l.ExpiresAt, &l.RevokedAt, &l.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("Failed to load public share link")
	}
	l.HasPasscode = l.PasscodeHash != nil && strings.TrimSpace(*l.PasscodeHash) != ""
	return &l, nil
}

func (r *PublicShareRepository) FindByID(ctx context.Context, id string) (*PublicShareLink, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var l PublicShareLink
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, token, resource_type, resource_id, school_id, class_id, created_by,
		        passcode_hash, expires_at, revoked_at, created_at
		 FROM public_share_links
		 WHERE id = $1`,
		id,
	).Scan(
		&l.ID, &l.Token, &l.ResourceType, &l.ResourceID, &l.SchoolID, &l.ClassID,
		&l.CreatedBy, &l.PasscodeHash, &l.ExpiresAt, &l.RevokedAt, &l.CreatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("Failed to load public share link")
	}
	l.HasPasscode = l.PasscodeHash != nil && strings.TrimSpace(*l.PasscodeHash) != ""
	return &l, nil
}

func (r *PublicShareRepository) ListShareLinks(
	ctx context.Context,
	schoolID, resourceType, resourceID, creatorID string,
	includeRevoked bool,
) ([]PublicShareLink, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	query := `
		SELECT id, token, resource_type, resource_id, school_id, class_id, created_by,
		       passcode_hash, expires_at, revoked_at, created_at
		FROM public_share_links
		WHERE school_id = $1`
	args := []any{schoolID}
	idx := 2
	if resourceType != "" {
		query += ` AND resource_type = $` + intToStr(idx)
		args = append(args, resourceType)
		idx++
	}
	if resourceID != "" {
		query += ` AND resource_id = $` + intToStr(idx)
		args = append(args, resourceID)
		idx++
	}
	if creatorID != "" {
		query += ` AND created_by = $` + intToStr(idx)
		args = append(args, creatorID)
		idx++
	}
	if !includeRevoked {
		query += ` AND revoked_at IS NULL`
	}
	query += ` ORDER BY created_at DESC LIMIT 50`

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, apierror.Internal("Failed to list public share links")
	}
	defer rows.Close()

	out := make([]PublicShareLink, 0)
	for rows.Next() {
		var l PublicShareLink
		if scanErr := rows.Scan(
			&l.ID, &l.Token, &l.ResourceType, &l.ResourceID, &l.SchoolID, &l.ClassID,
			&l.CreatedBy, &l.PasscodeHash, &l.ExpiresAt, &l.RevokedAt, &l.CreatedAt,
		); scanErr != nil {
			continue
		}
		l.HasPasscode = l.PasscodeHash != nil && strings.TrimSpace(*l.PasscodeHash) != ""
		out = append(out, l)
	}
	return out, nil
}

func (r *PublicShareRepository) RevokeShareLink(ctx context.Context, id string, now time.Time) error {
	if err := RequirePool(r.pool); err != nil {
		return err
	}
	_, err := r.pool.Exec(
		ctx,
		`UPDATE public_share_links SET revoked_at = COALESCE(revoked_at, $2) WHERE id = $1`,
		id, now.UTC(),
	)
	if err != nil {
		return apierror.Internal("Failed to revoke public share link")
	}
	return nil
}

func (r *PublicShareRepository) LoadResourceMeta(ctx context.Context, resourceType, resourceID string) (*PublicShareResourceMeta, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	switch resourceType {
	case ShareResourceAnnouncement:
		var (
			meta PublicShareResourceMeta
		)
		meta.ResourceType = resourceType
		meta.ResourceID = resourceID
		err := r.pool.QueryRow(
			ctx,
			`SELECT school_id, class_id, title_zh
			 FROM announcements
			 WHERE id = $1 AND deleted_at IS NULL`,
			resourceID,
		).Scan(&meta.SchoolID, &meta.ClassID, &meta.Title)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, apierror.Internal("Failed to load announcement metadata")
		}
		return &meta, nil

	case ShareResourceAssignment:
		var (
			meta    PublicShareResourceMeta
			classID string
		)
		meta.ResourceType = resourceType
		meta.ResourceID = resourceID
		err := r.pool.QueryRow(
			ctx,
			`SELECT gc.school_id, a.class_id, a.title_zh
			 FROM assignments a
			 JOIN grades_classes gc ON gc.id = a.class_id
			 WHERE a.id = $1 AND a.deleted_at IS NULL`,
			resourceID,
		).Scan(&meta.SchoolID, &classID, &meta.Title)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, apierror.Internal("Failed to load assignment metadata")
		}
		meta.ClassID = &classID
		return &meta, nil

	case ShareResourceWeeklyReport:
		var meta PublicShareResourceMeta
		meta.ResourceType = resourceType
		meta.ResourceID = resourceID
		err := r.pool.QueryRow(
			ctx,
			`SELECT school_id, student_user_id, parent_user_id, title
			 FROM parent_weekly_reports
			 WHERE id = $1`,
			resourceID,
		).Scan(&meta.SchoolID, &meta.StudentUserID, &meta.ParentUserID, &meta.Title)
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		if err != nil {
			return nil, apierror.Internal("Failed to load weekly report metadata")
		}
		return &meta, nil

	default:
		return nil, nil
	}
}

func (r *PublicShareRepository) LoadSchoolAndClassNames(ctx context.Context, schoolID string, classID *string) (schoolName string, className string, err error) {
	if err := RequirePool(r.pool); err != nil {
		return "", "", err
	}
	_ = r.pool.QueryRow(ctx, `SELECT COALESCE(name, '') FROM schools WHERE id = $1`, schoolID).Scan(&schoolName)
	if classID != nil && strings.TrimSpace(*classID) != "" {
		_ = r.pool.QueryRow(ctx, `SELECT COALESCE(class_name, '') FROM grades_classes WHERE id = $1`, *classID).Scan(&className)
	}
	return schoolName, className, nil
}

func (r *PublicShareRepository) LoadPublicAnnouncement(ctx context.Context, announcementID string) (*PublicShareAnnouncementPayload, int, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, 0, err
	}
	var (
		p           PublicShareAnnouncementPayload
		publishedAt time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT a.title_zh, COALESCE(a.title_en, ''), a.body_zh, COALESCE(a.body_en, ''),
		        a.priority, COALESCE(u.display_name, ''), a.published_at
		 FROM announcements a
		 LEFT JOIN users u ON u.id = a.author_user_id
		 WHERE a.id = $1 AND a.deleted_at IS NULL
		   AND (a.scheduled_publish_at IS NULL OR a.scheduled_publish_at <= NOW())`,
		announcementID,
	).Scan(&p.Title, &p.TitleEn, &p.Body, &p.BodyEn, &p.Priority, &p.AuthorName, &publishedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, 0, nil
	}
	if err != nil {
		return nil, 0, apierror.Internal("Failed to load shared announcement")
	}
	p.PublishedAt = FormatISO(publishedAt)

	var confirmedCount int
	_ = r.pool.QueryRow(
		ctx,
		`SELECT COUNT(*) FROM public_announcement_receipts WHERE announcement_id = $1`,
		announcementID,
	).Scan(&confirmedCount)

	return &p, confirmedCount, nil
}

func (r *PublicShareRepository) LoadPublicAssignment(ctx context.Context, assignmentID string) (*PublicShareAssignmentPayload, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		p            PublicShareAssignmentPayload
		dueAt        time.Time
		questionsRaw *string
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT a.title_zh, COALESCE(a.title_en, ''), COALESCE(sc.name_zh, gc.subject, ''),
		        COALESCE(a.description_zh, ''), a.due_at, a.max_score, a.questions_json
		 FROM assignments a
		 LEFT JOIN subjects_courses sc ON sc.id = a.course_id
		 LEFT JOIN grades_classes gc ON gc.id = a.class_id
		 WHERE a.id = $1 AND a.deleted_at IS NULL`,
		assignmentID,
	).Scan(&p.Title, &p.TitleEn, &p.Subject, &p.Description, &dueAt, &p.MaxScore, &questionsRaw)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("Failed to load shared assignment")
	}
	p.DueAt = FormatISO(dueAt)

	// Parse questions while strictly stripping any answer keys or grading rubrics.
	if questionsRaw != nil && strings.TrimSpace(*questionsRaw) != "" {
		var rawQuestions []struct {
			Type    string   `json:"type"`
			Prompt  string   `json:"prompt"`
			Text    string   `json:"text"`
			Options []string `json:"options"`
			Points  int      `json:"points"`
		}
		if json.Unmarshal([]byte(*questionsRaw), &rawQuestions) == nil {
			p.Questions = make([]PublicShareAssignmentQuestion, 0, len(rawQuestions))
			for i, q := range rawQuestions {
				prompt := strings.TrimSpace(q.Prompt)
				if prompt == "" {
					prompt = strings.TrimSpace(q.Text)
				}
				if prompt == "" {
					continue
				}
				p.Questions = append(p.Questions, PublicShareAssignmentQuestion{
					Index:   i + 1,
					Type:    strings.TrimSpace(q.Type),
					Prompt:  prompt,
					Options: q.Options,
					Points:  q.Points,
				})
			}
		}
	}

	return &p, nil
}

func (r *PublicShareRepository) LoadPublicWeeklyReport(ctx context.Context, reportID string) (*PublicShareWeeklyReportPayload, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		p              PublicShareWeeklyReportPayload
		highlightsRaw  string
		parentTipsRaw  string
		studyHabitsRaw string
		metricsRaw     string
		createdAt      time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT COALESCE(u.display_name, '同学'), r.title, r.week_start, r.week_end,
		        r.summary, r.highlights_json, r.parent_tips_json, r.study_habits_json,
		        r.metrics_snapshot_json, r.created_at
		 FROM parent_weekly_reports r
		 LEFT JOIN users u ON u.id = r.student_user_id
		 WHERE r.id = $1`,
		reportID,
	).Scan(
		&p.StudentName, &p.Title, &p.WeekStart, &p.WeekEnd,
		&p.Summary, &highlightsRaw, &parentTipsRaw, &studyHabitsRaw,
		&metricsRaw, &createdAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, apierror.Internal("Failed to load shared weekly report")
	}
	p.CreatedAt = FormatISO(createdAt)
	p.Highlights = parseStringSliceJSON(highlightsRaw)
	p.ParentTips = parseStringSliceJSON(parentTipsRaw)
	p.StudyHabits = parseStringSliceJSON(studyHabitsRaw)

	// Extract only safe summary metrics (attendanceRate, completedAssignments, totalAssignments).
	var snap struct {
		AttendanceRate       *float64 `json:"attendanceRate"`
		CompletedAssignments *int     `json:"completedAssignments"`
		TotalAssignments     *int     `json:"totalAssignments"`
	}
	if strings.TrimSpace(metricsRaw) != "" && json.Unmarshal([]byte(metricsRaw), &snap) == nil {
		p.AttendanceRate = snap.AttendanceRate
		p.CompletedAssignments = snap.CompletedAssignments
		p.TotalAssignments = snap.TotalAssignments
	}
	return &p, nil
}

func (r *PublicShareRepository) UpsertPublicAnnouncementReceipt(
	ctx context.Context,
	id, shareLinkID, announcementID, schoolID, studentName, signerNote, ipHash string,
	now time.Time,
) (confirmedAt string, alreadyConfirmed bool, err error) {
	if err := RequirePool(r.pool); err != nil {
		return "", false, err
	}
	// Check if already exists for this (announcement_id, normalized student_name).
	var existingAt time.Time
	findErr := r.pool.QueryRow(
		ctx,
		`SELECT confirmed_at
		 FROM public_announcement_receipts
		 WHERE announcement_id = $1 AND LOWER(TRIM(student_name)) = LOWER(TRIM($2))`,
		announcementID, studentName,
	).Scan(&existingAt)
	if findErr == nil {
		// Update signer note if provided, keeping idempotency.
		if strings.TrimSpace(signerNote) != "" {
			_, _ = r.pool.Exec(
				ctx,
				`UPDATE public_announcement_receipts
				 SET signer_note = $3
				 WHERE announcement_id = $1 AND LOWER(TRIM(student_name)) = LOWER(TRIM($2))`,
				announcementID, studentName, signerNote,
			)
		}
		return FormatISO(existingAt), true, nil
	}
	if !errors.Is(findErr, pgx.ErrNoRows) {
		return "", false, apierror.Internal("Failed to check existing receipt")
	}

	var insertedAt time.Time
	err = r.pool.QueryRow(
		ctx,
		`INSERT INTO public_announcement_receipts (
			id, share_link_id, announcement_id, school_id, student_name, signer_note, ip_hash, confirmed_at
		) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
		ON CONFLICT (announcement_id, LOWER(TRIM(student_name)))
		DO UPDATE SET signer_note = CASE
			WHEN EXCLUDED.signer_note <> '' THEN EXCLUDED.signer_note
			ELSE public_announcement_receipts.signer_note
		END
		RETURNING confirmed_at`,
		id, shareLinkID, announcementID, schoolID, studentName, signerNote, ipHash, now.UTC(),
	).Scan(&insertedAt)
	if err != nil {
		return "", false, apierror.Internal("Failed to record public announcement receipt")
	}
	return FormatISO(insertedAt), false, nil
}

func (r *PublicShareRepository) ListPublicAnnouncementReceipts(ctx context.Context, announcementID string) ([]PublicAnnouncementReceiptItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, share_link_id, student_name, signer_note, confirmed_at
		 FROM public_announcement_receipts
		 WHERE announcement_id = $1
		 ORDER BY confirmed_at DESC`,
		announcementID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load public announcement receipts")
	}
	defer rows.Close()

	out := make([]PublicAnnouncementReceiptItem, 0)
	for rows.Next() {
		var (
			it          PublicAnnouncementReceiptItem
			confirmedAt time.Time
		)
		if scanErr := rows.Scan(&it.ID, &it.ShareLinkID, &it.StudentName, &it.SignerNote, &confirmedAt); scanErr != nil {
			continue
		}
		it.Source = "wechat_share"
		it.ConfirmedAt = FormatISO(confirmedAt)
		out = append(out, it)
	}
	return out, nil
}

func parseStringSliceJSON(raw string) []string {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || trimmed == "[]" {
		return []string{}
	}
	var out []string
	if err := json.Unmarshal([]byte(trimmed), &out); err != nil {
		return []string{}
	}
	if out == nil {
		return []string{}
	}
	return out
}

func intToStr(n int) string {
	const digits = "0123456789"
	if n < 10 {
		return string(digits[n])
	}
	return string([]byte{digits[n/10], digits[n%10]})
}
