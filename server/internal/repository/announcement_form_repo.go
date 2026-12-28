package repository

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

// AnnouncementFormOption defines one selectable option for single_choice or multi_choice fields.
type AnnouncementFormOption struct {
	ID      string `json:"id"`
	LabelZh string `json:"labelZh"`
	LabelEn string `json:"labelEn"`
}

// AnnouncementFormField defines one question/field in an announcement collection form or poll.
type AnnouncementFormField struct {
	ID       string                   `json:"id"`
	Type     string                   `json:"type"` // single_choice | multi_choice | text
	LabelZh  string                   `json:"labelZh"`
	LabelEn  string                   `json:"labelEn"`
	Required bool                     `json:"required"`
	Options  []AnnouncementFormOption `json:"options,omitempty"`
}

// AnnouncementFormSubmissionItem represents a single respondent's submission on a form.
type AnnouncementFormSubmissionItem struct {
	ID               string         `json:"id"`
	FormID           string         `json:"formId"`
	AnnouncementID   string         `json:"announcementId"`
	RespondentUserID string         `json:"respondentUserId"`
	RespondentRole   string         `json:"respondentRole"`
	RespondentName   string         `json:"respondentName"`
	RespondentNameEn string         `json:"respondentNameEn"`
	StudentUserID    *string        `json:"studentUserId,omitempty"`
	StudentNames     []string       `json:"studentNames,omitempty"`
	Answers          map[string]any `json:"answers"`
	SignatureText    string         `json:"signatureText,omitempty"`
	SignedAt         *string        `json:"signedAt,omitempty"`
	SubmittedAt      string         `json:"submittedAt"`
	UpdatedAt        string         `json:"updatedAt"`
}

// AnnouncementFormItem holds the structured form configuration plus optional current-user submission and count.
type AnnouncementFormItem struct {
	ID                      string                          `json:"id"`
	AnnouncementID          string                          `json:"announcementId"`
	FormType                string                          `json:"formType"` // collection | poll | signoff
	TitleZh                 string                          `json:"titleZh"`
	TitleEn                 string                          `json:"titleEn"`
	Fields                  []AnnouncementFormField         `json:"fields"`
	RequireSignature        bool                            `json:"requireSignature"`
	AllowEditBeforeDeadline bool                            `json:"allowEditBeforeDeadline"`
	DeadlineAt              *string                         `json:"deadlineAt,omitempty"`
	IsClosed                bool                            `json:"isClosed"`
	SubmissionCount         int                             `json:"submissionCount"`
	MySubmission            *AnnouncementFormSubmissionItem `json:"mySubmission,omitempty"`
	CreatedAt               string                          `json:"createdAt"`
	UpdatedAt               string                          `json:"updatedAt"`
}

// AnnouncementFormOptionTally aggregates counts for one choice option.
type AnnouncementFormOptionTally struct {
	OptionID string `json:"optionId"`
	LabelZh  string `json:"labelZh"`
	LabelEn  string `json:"labelEn"`
	Count    int    `json:"count"`
}

// AnnouncementFormFieldSummary aggregates responses for one form field.
type AnnouncementFormFieldSummary struct {
	FieldID     string                        `json:"fieldId"`
	Type        string                        `json:"type"`
	LabelZh     string                        `json:"labelZh"`
	LabelEn     string                        `json:"labelEn"`
	AnswerCount int                           `json:"answerCount"`
	Options     []AnnouncementFormOptionTally `json:"options,omitempty"`
	TextAnswers []string                      `json:"textAnswers,omitempty"`
}

// AnnouncementFormUnsubmittedParent identifies a target parent who has not yet submitted the form.
type AnnouncementFormUnsubmittedParent struct {
	ParentID     string   `json:"parentId"`
	ParentName   string   `json:"parentName"`
	ParentNameEn string   `json:"parentNameEn"`
	StudentNames []string `json:"studentNames"`
}

// AnnouncementFormSummaryResponse is returned to teachers/admins for form analytics, CSV export, and reminders.
type AnnouncementFormSummaryResponse struct {
	AnnouncementID     string                              `json:"announcementId"`
	Form               AnnouncementFormItem                `json:"form"`
	TotalTargetParents int                                 `json:"totalTargetParents"`
	SubmittedCount     int                                 `json:"submittedCount"`
	UnsubmittedCount   int                                 `json:"unsubmittedCount"`
	FieldSummaries     []AnnouncementFormFieldSummary      `json:"fieldSummaries"`
	Submissions        []AnnouncementFormSubmissionItem    `json:"submissions"`
	UnsubmittedParents []AnnouncementFormUnsubmittedParent `json:"unsubmittedParents"`
}

// UpsertAnnouncementFormInput carries normalized form data for persistence.
type UpsertAnnouncementFormInput struct {
	AnnouncementID          string
	SchoolID                string
	FormType                string
	TitleZh                 string
	TitleEn                 string
	Fields                  []AnnouncementFormField
	RequireSignature        bool
	AllowEditBeforeDeadline bool
	DeadlineAt              *time.Time
}

func (r *CommunicationRepository) UpsertAnnouncementForm(ctx context.Context, in UpsertAnnouncementFormInput) (*AnnouncementFormItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	fieldsBytes, err := json.Marshal(in.Fields)
	if err != nil {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Invalid form fields JSON")
	}
	now := time.Now().UTC()
	id := auth.NewID("afm", 10)

	var (
		outID, formType, titleZh, titleEn string
		rawFields                         []byte
		reqSig, allowEdit                 bool
		deadlineAt                        *time.Time
		createdAt, updatedAt              time.Time
	)
	err = r.pool.QueryRow(
		ctx,
		`INSERT INTO announcement_forms (
		   id, announcement_id, school_id, form_type, title_zh, title_en,
		   fields_json, require_signature, allow_edit_before_deadline, deadline_at, created_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10, $11, $11)
		 ON CONFLICT (announcement_id) DO UPDATE SET
		   form_type = EXCLUDED.form_type,
		   title_zh = EXCLUDED.title_zh,
		   title_en = EXCLUDED.title_en,
		   fields_json = EXCLUDED.fields_json,
		   require_signature = EXCLUDED.require_signature,
		   allow_edit_before_deadline = EXCLUDED.allow_edit_before_deadline,
		   deadline_at = EXCLUDED.deadline_at,
		   updated_at = EXCLUDED.updated_at
		 RETURNING id, form_type, title_zh, title_en, fields_json, require_signature,
		           allow_edit_before_deadline, deadline_at, created_at, updated_at`,
		id, in.AnnouncementID, in.SchoolID, in.FormType, in.TitleZh, in.TitleEn,
		string(fieldsBytes), in.RequireSignature, in.AllowEditBeforeDeadline, in.DeadlineAt, now,
	).Scan(
		&outID, &formType, &titleZh, &titleEn, &rawFields, &reqSig,
		&allowEdit, &deadlineAt, &createdAt, &updatedAt,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to save announcement form")
	}

	fields := make([]AnnouncementFormField, 0)
	_ = json.Unmarshal(rawFields, &fields)
	isClosed := deadlineAt != nil && now.After(*deadlineAt)

	return &AnnouncementFormItem{
		ID:                      outID,
		AnnouncementID:          in.AnnouncementID,
		FormType:                formType,
		TitleZh:                 titleZh,
		TitleEn:                 titleEn,
		Fields:                  fields,
		RequireSignature:        reqSig,
		AllowEditBeforeDeadline: allowEdit,
		DeadlineAt:              FormatISOPtr(deadlineAt),
		IsClosed:                isClosed,
		CreatedAt:               FormatISO(createdAt),
		UpdatedAt:               FormatISO(updatedAt),
	}, nil
}

func (r *CommunicationRepository) GetAnnouncementFormByAnnouncementID(
	ctx context.Context,
	announcementID string,
	viewerUserID string,
) (*AnnouncementFormItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		it                   AnnouncementFormItem
		rawFields            []byte
		deadlineAt           *time.Time
		createdAt, updatedAt time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT id, announcement_id, form_type, title_zh, title_en, fields_json,
		        require_signature, allow_edit_before_deadline, deadline_at, created_at, updated_at
		 FROM announcement_forms
		 WHERE announcement_id = $1
		 LIMIT 1`,
		announcementID,
	).Scan(
		&it.ID, &it.AnnouncementID, &it.FormType, &it.TitleZh, &it.TitleEn, &rawFields,
		&it.RequireSignature, &it.AllowEditBeforeDeadline, &deadlineAt, &createdAt, &updatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, apierror.Internal("Failed to fetch announcement form")
	}
	it.Fields = make([]AnnouncementFormField, 0)
	_ = json.Unmarshal(rawFields, &it.Fields)
	it.DeadlineAt = FormatISOPtr(deadlineAt)
	it.IsClosed = deadlineAt != nil && time.Now().UTC().After(*deadlineAt)
	it.CreatedAt = FormatISO(createdAt)
	it.UpdatedAt = FormatISO(updatedAt)

	_ = r.pool.QueryRow(
		ctx,
		`SELECT COUNT(*) FROM announcement_form_submissions WHERE form_id = $1`,
		it.ID,
	).Scan(&it.SubmissionCount)

	if strings.TrimSpace(viewerUserID) != "" {
		sub, subErr := r.GetFormSubmissionForUser(ctx, it.ID, viewerUserID)
		if subErr == nil && sub != nil {
			it.MySubmission = sub
		}
	}
	return &it, nil
}

func (r *CommunicationRepository) GetFormSubmissionForUser(
	ctx context.Context,
	formID, userID string,
) (*AnnouncementFormSubmissionItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	var (
		sub                     AnnouncementFormSubmissionItem
		rawAnswers              []byte
		signedAt                *time.Time
		submittedAt, updatedAt  time.Time
	)
	err := r.pool.QueryRow(
		ctx,
		`SELECT s.id, s.form_id, s.announcement_id, s.respondent_user_id, s.respondent_role,
		        COALESCE(u.display_name, ''), COALESCE(u.display_name_en, ''),
		        s.student_user_id, s.answers_json, s.signature_text, s.signed_at, s.submitted_at, s.updated_at
		 FROM announcement_form_submissions s
		 JOIN users u ON u.id = s.respondent_user_id
		 WHERE s.form_id = $1 AND s.respondent_user_id = $2
		 LIMIT 1`,
		formID, userID,
	).Scan(
		&sub.ID, &sub.FormID, &sub.AnnouncementID, &sub.RespondentUserID, &sub.RespondentRole,
		&sub.RespondentName, &sub.RespondentNameEn,
		&sub.StudentUserID, &rawAnswers, &sub.SignatureText, &signedAt, &submittedAt, &updatedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, nil
		}
		return nil, apierror.Internal("Failed to fetch form submission")
	}
	sub.Answers = make(map[string]any)
	_ = json.Unmarshal(rawAnswers, &sub.Answers)
	sub.SignedAt = FormatISOPtr(signedAt)
	sub.SubmittedAt = FormatISO(submittedAt)
	sub.UpdatedAt = FormatISO(updatedAt)
	return &sub, nil
}

func (r *CommunicationRepository) UpsertFormSubmission(
	ctx context.Context,
	formID, announcementID, schoolID, respondentUserID, respondentRole string,
	studentUserID *string,
	answers map[string]any,
	signatureText string,
	now time.Time,
) (*AnnouncementFormSubmissionItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	answersBytes, err := json.Marshal(answers)
	if err != nil {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "Invalid answers payload")
	}
	var signedAt *time.Time
	if strings.TrimSpace(signatureText) != "" {
		t := now.UTC()
		signedAt = &t
	}
	id := auth.NewID("afs", 10)
	ts := now.UTC()
	_, err = r.pool.Exec(
		ctx,
		`INSERT INTO announcement_form_submissions (
		   id, form_id, announcement_id, school_id, respondent_user_id, respondent_role,
		   student_user_id, answers_json, signature_text, signed_at, submitted_at, updated_at
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $10, $11, $11)
		 ON CONFLICT (form_id, respondent_user_id) DO UPDATE SET
		   student_user_id = COALESCE(EXCLUDED.student_user_id, announcement_form_submissions.student_user_id),
		   answers_json = EXCLUDED.answers_json,
		   signature_text = EXCLUDED.signature_text,
		   signed_at = COALESCE(EXCLUDED.signed_at, announcement_form_submissions.signed_at),
		   updated_at = EXCLUDED.updated_at`,
		id, formID, announcementID, schoolID, respondentUserID, respondentRole,
		studentUserID, string(answersBytes), strings.TrimSpace(signatureText), signedAt, ts,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to save form submission")
	}
	return r.GetFormSubmissionForUser(ctx, formID, respondentUserID)
}

func (r *CommunicationRepository) ListFormSubmissions(ctx context.Context, formID string) ([]AnnouncementFormSubmissionItem, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT s.id, s.form_id, s.announcement_id, s.respondent_user_id, s.respondent_role,
		        COALESCE(u.display_name, ''), COALESCE(u.display_name_en, ''),
		        s.student_user_id, s.answers_json, s.signature_text, s.signed_at, s.submitted_at, s.updated_at
		 FROM announcement_form_submissions s
		 JOIN users u ON u.id = s.respondent_user_id
		 WHERE s.form_id = $1
		 ORDER BY s.submitted_at DESC`,
		formID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to list form submissions")
	}
	defer rows.Close()

	items := make([]AnnouncementFormSubmissionItem, 0)
	for rows.Next() {
		var (
			sub                    AnnouncementFormSubmissionItem
			rawAnswers             []byte
			signedAt               *time.Time
			submittedAt, updatedAt time.Time
		)
		if err := rows.Scan(
			&sub.ID, &sub.FormID, &sub.AnnouncementID, &sub.RespondentUserID, &sub.RespondentRole,
			&sub.RespondentName, &sub.RespondentNameEn,
			&sub.StudentUserID, &rawAnswers, &sub.SignatureText, &signedAt, &submittedAt, &updatedAt,
		); err != nil {
			continue
		}
		sub.Answers = make(map[string]any)
		_ = json.Unmarshal(rawAnswers, &sub.Answers)
		sub.SignedAt = FormatISOPtr(signedAt)
		sub.SubmittedAt = FormatISO(submittedAt)
		sub.UpdatedAt = FormatISO(updatedAt)
		items = append(items, sub)
	}
	return items, rows.Err()
}

// EnrichAnnouncementsWithForms batch-loads attached forms, submission counts, and the viewer's submission.
func (r *CommunicationRepository) EnrichAnnouncementsWithForms(
	ctx context.Context,
	items []AnnouncementItem,
	viewerUserID string,
) {
	if r == nil || r.pool == nil || len(items) == 0 {
		return
	}
	ids := make([]string, len(items))
	for i, it := range items {
		ids[i] = it.ID
	}
	rows, err := r.pool.Query(
		ctx,
		`SELECT id, announcement_id, form_type, title_zh, title_en, fields_json,
		        require_signature, allow_edit_before_deadline, deadline_at, created_at, updated_at
		 FROM announcement_forms
		 WHERE announcement_id = ANY($1)`,
		ids,
	)
	if err != nil {
		return
	}
	formsByAnn := make(map[string]*AnnouncementFormItem)
	formIDs := make([]string, 0)
	now := time.Now().UTC()
	for rows.Next() {
		var (
			f                    AnnouncementFormItem
			rawFields            []byte
			deadlineAt           *time.Time
			createdAt, updatedAt time.Time
		)
		if rows.Scan(
			&f.ID, &f.AnnouncementID, &f.FormType, &f.TitleZh, &f.TitleEn, &rawFields,
			&f.RequireSignature, &f.AllowEditBeforeDeadline, &deadlineAt, &createdAt, &updatedAt,
		) == nil {
			f.Fields = make([]AnnouncementFormField, 0)
			_ = json.Unmarshal(rawFields, &f.Fields)
			f.DeadlineAt = FormatISOPtr(deadlineAt)
			f.IsClosed = deadlineAt != nil && now.After(*deadlineAt)
			f.CreatedAt = FormatISO(createdAt)
			f.UpdatedAt = FormatISO(updatedAt)
			cp := f
			formsByAnn[f.AnnouncementID] = &cp
			formIDs = append(formIDs, f.ID)
		}
	}
	rows.Close()
	if len(formIDs) == 0 {
		return
	}

	cntRows, err := r.pool.Query(
		ctx,
		`SELECT form_id, COUNT(*) FROM announcement_form_submissions WHERE form_id = ANY($1) GROUP BY form_id`,
		formIDs,
	)
	if err == nil {
		counts := make(map[string]int, len(formIDs))
		for cntRows.Next() {
			var fid string
			var cnt int
			if cntRows.Scan(&fid, &cnt) == nil {
				counts[fid] = cnt
			}
		}
		cntRows.Close()
		for _, f := range formsByAnn {
			f.SubmissionCount = counts[f.ID]
		}
	}

	if strings.TrimSpace(viewerUserID) != "" {
		subRows, err := r.pool.Query(
			ctx,
			`SELECT s.id, s.form_id, s.announcement_id, s.respondent_user_id, s.respondent_role,
			        COALESCE(u.display_name, ''), COALESCE(u.display_name_en, ''),
			        s.student_user_id, s.answers_json, s.signature_text, s.signed_at, s.submitted_at, s.updated_at
			 FROM announcement_form_submissions s
			 JOIN users u ON u.id = s.respondent_user_id
			 WHERE s.form_id = ANY($1) AND s.respondent_user_id = $2`,
			formIDs, viewerUserID,
		)
		if err == nil {
			for subRows.Next() {
				var (
					sub                    AnnouncementFormSubmissionItem
					rawAnswers             []byte
					signedAt               *time.Time
					submittedAt, updatedAt time.Time
				)
				if subRows.Scan(
					&sub.ID, &sub.FormID, &sub.AnnouncementID, &sub.RespondentUserID, &sub.RespondentRole,
					&sub.RespondentName, &sub.RespondentNameEn,
					&sub.StudentUserID, &rawAnswers, &sub.SignatureText, &signedAt, &submittedAt, &updatedAt,
				) == nil {
					sub.Answers = make(map[string]any)
					_ = json.Unmarshal(rawAnswers, &sub.Answers)
					sub.SignedAt = FormatISOPtr(signedAt)
					sub.SubmittedAt = FormatISO(submittedAt)
					sub.UpdatedAt = FormatISO(updatedAt)
					if f, ok := formsByAnn[sub.AnnouncementID]; ok {
						cp := sub
						f.MySubmission = &cp
					}
				}
			}
			subRows.Close()
		}
	}

	for i := range items {
		if f, ok := formsByAnn[items[i].ID]; ok {
			items[i].Form = f
		}
	}
}

// ClaimDueScheduledAnnouncements atomically claims due scheduled announcements using
// FOR UPDATE SKIP LOCKED, marks scheduled_notified_at = NOW(), and returns them for notification dispatch.
func (r *CommunicationRepository) ClaimDueScheduledAnnouncements(ctx context.Context, now time.Time) ([]AnnouncementRecord, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	claimed := make([]AnnouncementRecord, 0)
	err := WithTx(ctx, r.pool, func(tx pgx.Tx) error {
		rows, err := tx.Query(
			ctx,
			`SELECT id, school_id, class_id, author_user_id, title_zh, title_en, body_zh, body_en,
			        audience, priority, is_pinned, COALESCE(allow_comments, TRUE), attachment_key, attachment_name, attachment_mime,
			        published_at, updated_at, last_reminded_at, scheduled_publish_at, scheduled_notified_at
			 FROM announcements
			 WHERE deleted_at IS NULL
			   AND scheduled_publish_at IS NOT NULL
			   AND scheduled_publish_at <= $1
			   AND scheduled_notified_at IS NULL
			 ORDER BY scheduled_publish_at ASC
			 LIMIT 50
			 FOR UPDATE SKIP LOCKED`,
			now.UTC(),
		)
		if err != nil {
			return err
		}
		ids := make([]string, 0)
		for rows.Next() {
			var rec AnnouncementRecord
			if scanErr := rows.Scan(
				&rec.ID, &rec.SchoolID, &rec.ClassID, &rec.AuthorUserID,
				&rec.TitleZh, &rec.TitleEn, &rec.BodyZh, &rec.BodyEn,
				&rec.Audience, &rec.Priority, &rec.IsPinned, &rec.AllowComments,
				&rec.AttachmentKey, &rec.AttachmentName, &rec.AttachmentMime,
				&rec.PublishedAt, &rec.UpdatedAt, &rec.LastRemindedAt,
				&rec.ScheduledPublishAt, &rec.ScheduledNotifiedAt,
			); scanErr != nil {
				rows.Close()
				return scanErr
			}
			claimed = append(claimed, rec)
			ids = append(ids, rec.ID)
		}
		if err := rows.Err(); err != nil {
			rows.Close()
			return err
		}
		rows.Close()

		if len(ids) == 0 {
			return nil
		}
		_, err = tx.Exec(
			ctx,
			`UPDATE announcements
			 SET scheduled_notified_at = $1,
			     published_at = COALESCE(scheduled_publish_at, published_at)
			 WHERE id = ANY($2)`,
			now.UTC(), ids,
		)
		return err
	})
	if err != nil {
		return nil, err
	}
	return claimed, nil
}
