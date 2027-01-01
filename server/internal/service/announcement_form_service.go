package service

import (
	"bytes"
	"context"
	"encoding/csv"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

// AnnouncementFormInput configures an optional structured form/poll/signoff attached to an announcement.
type AnnouncementFormInput struct {
	FormType                string                             `json:"formType"` // collection | poll | signoff
	TitleZh                 string                             `json:"titleZh"`
	TitleEn                 string                             `json:"titleEn"`
	Fields                  []repository.AnnouncementFormField `json:"fields"`
	RequireSignature        bool                               `json:"requireSignature"`
	AllowEditBeforeDeadline *bool                              `json:"allowEditBeforeDeadline"`
	DeadlineAt              *string                            `json:"deadlineAt"`
}

// SubmitAnnouncementFormInput is submitted by a parent or student on an announcement's structured form.
type SubmitAnnouncementFormInput struct {
	StudentUserID *string        `json:"studentUserId"`
	Answers       map[string]any `json:"answers"`
	SignatureText string         `json:"signatureText"`
}

func normalizeAnnouncementFormInput(
	annID, schoolID, fallbackTitleZh, fallbackTitleEn string,
	in *AnnouncementFormInput,
) (*repository.UpsertAnnouncementFormInput, error) {
	if in == nil {
		return nil, nil
	}
	formType := strings.TrimSpace(in.FormType)
	if formType == "" {
		formType = "collection"
	}
	if formType != "collection" && formType != "poll" && formType != "signoff" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "formType must be collection, poll, or signoff")
	}
	titleZh := strings.TrimSpace(in.TitleZh)
	if titleZh == "" {
		titleZh = fallbackTitleZh
	}
	titleEn := strings.TrimSpace(in.TitleEn)
	if titleEn == "" {
		titleEn = fallbackTitleEn
		if titleEn == "" {
			titleEn = titleZh
		}
	}

	if len(in.Fields) == 0 && !in.RequireSignature {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "At least one form field or e-signature requirement is needed")
	}
	if len(in.Fields) > 30 {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "A form can have at most 30 fields")
	}

	seenFieldIDs := make(map[string]struct{}, len(in.Fields))
	fields := make([]repository.AnnouncementFormField, 0, len(in.Fields))
	for idx, f := range in.Fields {
		fid := strings.TrimSpace(f.ID)
		if fid == "" {
			fid = fmt.Sprintf("f_%d", idx+1)
		}
		if _, dup := seenFieldIDs[fid]; dup {
			return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Duplicate form field id: %s", fid))
		}
		seenFieldIDs[fid] = struct{}{}

		ftype := strings.TrimSpace(f.Type)
		if ftype != "single_choice" && ftype != "multi_choice" && ftype != "text" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Unsupported field type: %s", ftype))
		}
		labelZh := strings.TrimSpace(f.LabelZh)
		if labelZh == "" {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "Each form field requires a label")
		}
		labelEn := strings.TrimSpace(f.LabelEn)
		if labelEn == "" {
			labelEn = labelZh
		}

		var opts []repository.AnnouncementFormOption
		if ftype == "single_choice" || ftype == "multi_choice" {
			if len(f.Options) < 2 {
				return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Choice field %q requires at least 2 options", labelZh))
			}
			seenOpt := make(map[string]struct{}, len(f.Options))
			opts = make([]repository.AnnouncementFormOption, 0, len(f.Options))
			for oIdx, o := range f.Options {
				oid := strings.TrimSpace(o.ID)
				if oid == "" {
					oid = fmt.Sprintf("%s_opt_%d", fid, oIdx+1)
				}
				if _, dup := seenOpt[oid]; dup {
					return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Duplicate option id %q in field %q", oid, labelZh))
				}
				seenOpt[oid] = struct{}{}
				olZh := strings.TrimSpace(o.LabelZh)
				if olZh == "" {
					return nil, apierror.BadRequest("VALIDATION_ERROR", "Each option requires a label")
				}
				olEn := strings.TrimSpace(o.LabelEn)
				if olEn == "" {
					olEn = olZh
				}
				opts = append(opts, repository.AnnouncementFormOption{
					ID:      oid,
					LabelZh: olZh,
					LabelEn: olEn,
				})
			}
		}

		fields = append(fields, repository.AnnouncementFormField{
			ID:       fid,
			Type:     ftype,
			LabelZh:  labelZh,
			LabelEn:  labelEn,
			Required: f.Required,
			Options:  opts,
		})
	}

	var deadlineAt *time.Time
	if in.DeadlineAt != nil && strings.TrimSpace(*in.DeadlineAt) != "" {
		parsed, err := parseISO8601(strings.TrimSpace(*in.DeadlineAt))
		if err != nil {
			return nil, apierror.BadRequest("VALIDATION_ERROR", "deadlineAt must be a valid ISO-8601 timestamp")
		}
		t := parsed.UTC()
		deadlineAt = &t
	}

	allowEdit := true
	if in.AllowEditBeforeDeadline != nil {
		allowEdit = *in.AllowEditBeforeDeadline
	}

	return &repository.UpsertAnnouncementFormInput{
		AnnouncementID:          annID,
		SchoolID:                schoolID,
		FormType:                formType,
		TitleZh:                 titleZh,
		TitleEn:                 titleEn,
		Fields:                  fields,
		RequireSignature:        in.RequireSignature,
		AllowEditBeforeDeadline: allowEdit,
		DeadlineAt:              deadlineAt,
	}, nil
}

func (s *CommunicationService) ensureCanReadAnnouncement(ctx context.Context, user *auth.AuthUser, annID string) (*repository.AnnouncementRecord, error) {
	rec, err := s.repo.GetAnnouncementByID(ctx, annID)
	if err != nil {
		return nil, err
	}
	if rec.SchoolID != user.SchoolID {
		return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this announcement")
	}
	// Strict scheduled publish isolation: unreached scheduled announcements are invisible to students and parents.
	if rec.ScheduledPublishAt != nil && rec.ScheduledPublishAt.After(time.Now().UTC()) {
		if user.Role != "teacher" && user.Role != "admin" {
			return nil, apierror.NotFound("NOT_FOUND", "Announcement not found")
		}
	}
	if rec.ClassID != nil && *rec.ClassID != "" {
		ok, err := s.classRepo.CanReadClass(ctx, user, *rec.ClassID)
		if err != nil || !ok {
			return nil, apierror.Forbidden("FORBIDDEN", "You do not have access to this class announcement")
		}
	} else {
		if user.Role == "parent" && rec.Audience != "all" && rec.Audience != "parents" {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this announcement")
		}
		if user.Role == "student" && rec.Audience != "all" && rec.Audience != "students" {
			return nil, apierror.Forbidden("FORBIDDEN", "Not authorized to access this announcement")
		}
	}
	return rec, nil
}

func (s *CommunicationService) GetAnnouncementForm(ctx context.Context, user *auth.AuthUser, annID string) (*repository.AnnouncementFormItem, error) {
	if _, err := s.ensureCanReadAnnouncement(ctx, user, annID); err != nil {
		return nil, err
	}
	form, err := s.repo.GetAnnouncementFormByAnnouncementID(ctx, annID, user.ID)
	if err != nil {
		return nil, err
	}
	if form == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Announcement does not have a structured form")
	}
	return form, nil
}

func (s *CommunicationService) SubmitAnnouncementForm(
	ctx context.Context,
	user *auth.AuthUser,
	annID string,
	in SubmitAnnouncementFormInput,
) (*repository.AnnouncementFormSubmissionItem, error) {
	rec, err := s.ensureCanReadAnnouncement(ctx, user, annID)
	if err != nil {
		return nil, err
	}
	form, err := s.repo.GetAnnouncementFormByAnnouncementID(ctx, annID, user.ID)
	if err != nil {
		return nil, err
	}
	if form == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Announcement does not have a structured form")
	}

	now := time.Now().UTC()
	if form.DeadlineAt != nil {
		if dl, parseErr := parseISO8601(*form.DeadlineAt); parseErr == nil && now.After(dl.UTC()) {
			return nil, apierror.BadRequest("FORM_DEADLINE_PASSED", "This form is past its deadline and can no longer be submitted or edited")
		}
	}
	if form.MySubmission != nil && !form.AllowEditBeforeDeadline {
		return nil, apierror.BadRequest("FORM_ALREADY_SUBMITTED", "This form does not allow editing after submission")
	}

	answers := in.Answers
	if answers == nil {
		answers = make(map[string]any)
	}
	normalized := make(map[string]any, len(form.Fields))
	for _, field := range form.Fields {
		rawVal, exists := answers[field.ID]
		switch field.Type {
		case "single_choice":
			strVal, _ := rawVal.(string)
			strVal = strings.TrimSpace(strVal)
			if strVal == "" {
				if field.Required {
					return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Field %q is required", field.LabelZh))
				}
				continue
			}
			validOpt := false
			for _, o := range field.Options {
				if o.ID == strVal {
					validOpt = true
					break
				}
			}
			if !validOpt {
				return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Invalid option %q for field %q", strVal, field.LabelZh))
			}
			normalized[field.ID] = strVal

		case "multi_choice":
			selected := make([]string, 0)
			if exists && rawVal != nil {
				switch typed := rawVal.(type) {
				case []any:
					for _, item := range typed {
						if sVal, ok := item.(string); ok && strings.TrimSpace(sVal) != "" {
							selected = append(selected, strings.TrimSpace(sVal))
						}
					}
				case []string:
					for _, sVal := range typed {
						if strings.TrimSpace(sVal) != "" {
							selected = append(selected, strings.TrimSpace(sVal))
						}
					}
				}
			}
			if len(selected) == 0 {
				if field.Required {
					return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Field %q is required", field.LabelZh))
				}
				continue
			}
			optSet := make(map[string]struct{}, len(field.Options))
			for _, o := range field.Options {
				optSet[o.ID] = struct{}{}
			}
			dedup := make([]string, 0, len(selected))
			seen := make(map[string]struct{}, len(selected))
			for _, oid := range selected {
				if _, ok := optSet[oid]; !ok {
					return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Invalid option %q for field %q", oid, field.LabelZh))
				}
				if _, dup := seen[oid]; !dup {
					seen[oid] = struct{}{}
					dedup = append(dedup, oid)
				}
			}
			normalized[field.ID] = dedup

		case "text":
			strVal, _ := rawVal.(string)
			strVal = strings.TrimSpace(strVal)
			if strVal == "" {
				if field.Required {
					return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Field %q is required", field.LabelZh))
				}
				continue
			}
			if len([]rune(strVal)) > 1000 {
				return nil, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Field %q exceeds 1000 characters", field.LabelZh))
			}
			normalized[field.ID] = strVal
		}
	}

	sigText := strings.TrimSpace(in.SignatureText)
	if form.RequireSignature && sigText == "" {
		return nil, apierror.BadRequest("SIGNATURE_REQUIRED", "Electronic signature is required to submit this form")
	}

	var studentID *string
	if in.StudentUserID != nil && strings.TrimSpace(*in.StudentUserID) != "" {
		sid := strings.TrimSpace(*in.StudentUserID)
		if user.Role == "parent" {
			linked, err := s.authRepo.IsParentLinkedToStudent(ctx, user.ID, sid)
			if err != nil || !linked {
				return nil, apierror.Forbidden("FORBIDDEN", "You are not linked to the specified student")
			}
		}
		studentID = &sid
	} else if user.Role == "student" {
		sid := user.ID
		studentID = &sid
	}

	sub, err := s.repo.UpsertFormSubmission(
		ctx, form.ID, rec.ID, rec.SchoolID, user.ID, user.Role,
		studentID, normalized, sigText, now,
	)
	if err != nil {
		return nil, err
	}

	// Automatically acknowledge the announcement when a parent/student submits the attached form.
	_, _ = s.repo.AcknowledgeAnnouncement(ctx, rec.ID, user.ID)
	return sub, nil
}

func (s *CommunicationService) GetAnnouncementFormSummary(
	ctx context.Context,
	user *auth.AuthUser,
	annID string,
) (*repository.AnnouncementFormSummaryResponse, error) {
	rec, err := s.ensureCanManageAnnouncement(ctx, user, annID)
	if err != nil {
		return nil, err
	}
	form, err := s.repo.GetAnnouncementFormByAnnouncementID(ctx, annID, user.ID)
	if err != nil {
		return nil, err
	}
	if form == nil {
		return nil, apierror.NotFound("NOT_FOUND", "Announcement does not have a structured form")
	}
	submissions, err := s.repo.ListFormSubmissions(ctx, form.ID)
	if err != nil {
		return nil, err
	}
	receipts, err := s.repo.GetAnnouncementReceipts(ctx, rec)
	if err != nil {
		return nil, err
	}

	// Build parent -> studentNames lookup from receipts target roster
	parentStudents := make(map[string][]string)
	allTargetParents := make([]repository.AnnouncementReceiptItem, 0, len(receipts.Acknowledged)+len(receipts.Unacknowledged))
	allTargetParents = append(allTargetParents, receipts.Acknowledged...)
	allTargetParents = append(allTargetParents, receipts.Unacknowledged...)
	for _, p := range allTargetParents {
		parentStudents[p.ParentID] = p.StudentNames
	}

	submittedByUser := make(map[string]struct{}, len(submissions))
	for i := range submissions {
		submittedByUser[submissions[i].RespondentUserID] = struct{}{}
		if names, ok := parentStudents[submissions[i].RespondentUserID]; ok {
			submissions[i].StudentNames = names
		}
	}

	unsubmitted := make([]repository.AnnouncementFormUnsubmittedParent, 0)
	for _, p := range allTargetParents {
		if _, ok := submittedByUser[p.ParentID]; !ok {
			unsubmitted = append(unsubmitted, repository.AnnouncementFormUnsubmittedParent{
				ParentID:     p.ParentID,
				ParentName:   p.ParentName,
				ParentNameEn: p.ParentNameEn,
				StudentNames: p.StudentNames,
			})
		}
	}

	// Aggregate field-level statistics
	fieldSummaries := make([]repository.AnnouncementFormFieldSummary, 0, len(form.Fields))
	for _, field := range form.Fields {
		fs := repository.AnnouncementFormFieldSummary{
			FieldID: field.ID,
			Type:    field.Type,
			LabelZh: field.LabelZh,
			LabelEn: field.LabelEn,
		}
		if field.Type == "single_choice" || field.Type == "multi_choice" {
			tallies := make([]repository.AnnouncementFormOptionTally, len(field.Options))
			optIdx := make(map[string]int, len(field.Options))
			for i, o := range field.Options {
				tallies[i] = repository.AnnouncementFormOptionTally{
					OptionID: o.ID,
					LabelZh:  o.LabelZh,
					LabelEn:  o.LabelEn,
				}
				optIdx[o.ID] = i
			}
			for _, sub := range submissions {
				rawVal, ok := sub.Answers[field.ID]
				if !ok || rawVal == nil {
					continue
				}
				if field.Type == "single_choice" {
					if sv, ok := rawVal.(string); ok {
						if idx, found := optIdx[sv]; found {
							tallies[idx].Count++
							fs.AnswerCount++
						}
					}
				} else {
					matchedAny := false
					if arr, ok := rawVal.([]any); ok {
						for _, item := range arr {
							if sv, ok := item.(string); ok {
								if idx, found := optIdx[sv]; found {
									tallies[idx].Count++
									matchedAny = true
								}
							}
						}
					}
					if matchedAny {
						fs.AnswerCount++
					}
				}
			}
			fs.Options = tallies
		} else {
			texts := make([]string, 0)
			for _, sub := range submissions {
				if rawVal, ok := sub.Answers[field.ID]; ok {
					if sv, ok := rawVal.(string); ok && strings.TrimSpace(sv) != "" {
						texts = append(texts, strings.TrimSpace(sv))
						fs.AnswerCount++
					}
				}
			}
			fs.TextAnswers = texts
		}
		fieldSummaries = append(fieldSummaries, fs)
	}

	return &repository.AnnouncementFormSummaryResponse{
		AnnouncementID:     annID,
		Form:               *form,
		TotalTargetParents: len(allTargetParents),
		SubmittedCount:     len(submissions),
		UnsubmittedCount:   len(unsubmitted),
		FieldSummaries:     fieldSummaries,
		Submissions:        submissions,
		UnsubmittedParents: unsubmitted,
	}, nil
}

func neutralizeCSVCell(val string) string {
	trimmed := strings.TrimLeft(val, " \t")
	if len(trimmed) > 0 {
		switch trimmed[0] {
		case '=', '+', '-', '@', '\t', '\r':
			return "'" + val
		}
	}
	return val
}

func (s *CommunicationService) ExportAnnouncementFormCSV(
	ctx context.Context,
	user *auth.AuthUser,
	annID string,
) (string, []byte, error) {
	summary, err := s.GetAnnouncementFormSummary(ctx, user, annID)
	if err != nil {
		return "", nil, err
	}

	var buf bytes.Buffer
	// UTF-8 BOM for Excel compatibility
	buf.Write([]byte{0xEF, 0xBB, 0xBF})
	w := csv.NewWriter(&buf)

	headers := []string{"提交人", "角色", "关联学生", "提交时间"}
	optLabelByField := make(map[string]map[string]string, len(summary.Form.Fields))
	for _, f := range summary.Form.Fields {
		headers = append(headers, f.LabelZh)
		if len(f.Options) > 0 {
			m := make(map[string]string, len(f.Options))
			for _, o := range f.Options {
				m[o.ID] = o.LabelZh
			}
			optLabelByField[f.ID] = m
		}
	}
	if summary.Form.RequireSignature {
		headers = append(headers, "电子签名", "签署时间")
	}
	if err := w.Write(headers); err != nil {
		return "", nil, apierror.Internal("Failed to write CSV header")
	}

	for _, sub := range summary.Submissions {
		row := []string{
			neutralizeCSVCell(sub.RespondentName),
			sub.RespondentRole,
			neutralizeCSVCell(strings.Join(sub.StudentNames, " / ")),
			sub.SubmittedAt,
		}
		for _, f := range summary.Form.Fields {
			rawVal, ok := sub.Answers[f.ID]
			cell := ""
			if ok && rawVal != nil {
				switch typed := rawVal.(type) {
				case string:
					if label, found := optLabelByField[f.ID][typed]; found {
						cell = label
					} else {
						cell = typed
					}
				case []any:
					parts := make([]string, 0, len(typed))
					for _, item := range typed {
						if sv, ok := item.(string); ok {
							if label, found := optLabelByField[f.ID][sv]; found {
								parts = append(parts, label)
							} else {
								parts = append(parts, sv)
							}
						}
					}
					cell = strings.Join(parts, "; ")
				}
			}
			row = append(row, neutralizeCSVCell(cell))
		}
		if summary.Form.RequireSignature {
			signedAt := ""
			if sub.SignedAt != nil {
				signedAt = *sub.SignedAt
			}
			row = append(row, neutralizeCSVCell(sub.SignatureText), signedAt)
		}
		if err := w.Write(row); err != nil {
			return "", nil, apierror.Internal("Failed to write CSV row")
		}
	}
	w.Flush()
	if err := w.Error(); err != nil {
		return "", nil, apierror.Internal("Failed to finalize CSV")
	}

	filename := fmt.Sprintf("announcement-form-%s.csv", annID)
	return filename, buf.Bytes(), nil
}

func (s *CommunicationService) RemindUnsubmittedFormParents(
	ctx context.Context,
	user *auth.AuthUser,
	annID string,
	parentIDs []string,
	explicitTargets bool,
) (map[string]any, error) {
	rec, err := s.ensureCanManageAnnouncement(ctx, user, annID)
	if err != nil {
		return nil, err
	}
	summary, err := s.GetAnnouncementFormSummary(ctx, user, annID)
	if err != nil {
		return nil, err
	}

	unsubmittedMap := make(map[string]struct{}, len(summary.UnsubmittedParents))
	for _, p := range summary.UnsubmittedParents {
		unsubmittedMap[p.ParentID] = struct{}{}
	}

	targetIDs := make([]string, 0)
	if explicitTargets {
		seen := make(map[string]struct{}, len(parentIDs))
		for _, raw := range parentIDs {
			pid := strings.TrimSpace(raw)
			if pid == "" {
				continue
			}
			if _, dup := seen[pid]; dup {
				continue
			}
			if _, ok := unsubmittedMap[pid]; ok {
				seen[pid] = struct{}{}
				targetIDs = append(targetIDs, pid)
			}
		}
	} else {
		for _, p := range summary.UnsubmittedParents {
			targetIDs = append(targetIDs, p.ParentID)
		}
	}

	if len(targetIDs) == 0 {
		return map[string]any{
			"announcementId":    annID,
			"remindedCount":     0,
			"remindedParentIds": make([]string, 0),
		}, nil
	}

	titleEn := rec.TitleEn
	if strings.TrimSpace(titleEn) == "" {
		titleEn = rec.TitleZh
	}
	subject := fmt.Sprintf("[收集表催填] %s", rec.TitleZh)
	body := fmt.Sprintf("您好，请尽快填写并提交公告《%s》附带的收集表。 / Reminder to complete the form in announcement \"%s\".", rec.TitleZh, titleEn)

	remindedAt, err := s.repo.InsertRemindMessages(ctx, user.SchoolID, rec.ClassID, user.ID, annID, targetIDs, subject, body, false)
	if err != nil {
		return nil, err
	}

	notifs := make([]repository.NotificationInput, 0, len(targetIDs))
	annIDCopy := annID
	for _, pid := range targetIDs {
		notifs = append(notifs, repository.NotificationInput{
			SchoolID:       user.SchoolID,
			UserID:         pid,
			Role:           "parent",
			Category:       "announcement",
			Severity:       "info",
			Title:          "收集表催填提醒：" + rec.TitleZh,
			TitleEn:        "Form Reminder: " + titleEn,
			Body:           fmt.Sprintf("请尽快填写并提交《%s》附带的收集表。", rec.TitleZh),
			BodyEn:         fmt.Sprintf("Please complete and submit the form attached to \"%s\".", titleEn),
			TargetView:     "attendance",
			TargetEntityID: &annIDCopy,
		})
	}
	repository.DispatchNotifications(ctx, s.repo.Pool(), notifs)

	return map[string]any{
		"announcementId":    annID,
		"remindedCount":     len(targetIDs),
		"remindedParentIds": targetIDs,
		"remindedAt":        remindedAt,
	}, nil
}

// PublishDueScheduledAnnouncementsOnce claims any due scheduled announcements and dispatches notifications.
func (s *CommunicationService) PublishDueScheduledAnnouncementsOnce(ctx context.Context) (int, error) {
	if s == nil || s.repo == nil || s.repo.Pool() == nil {
		return 0, nil
	}
	claimed, err := s.repo.ClaimDueScheduledAnnouncements(ctx, time.Now().UTC())
	if err != nil {
		return 0, err
	}
	for _, rec := range claimed {
		author := &auth.AuthUser{
			ID:       rec.AuthorUserID,
			SchoolID: rec.SchoolID,
		}
		item := repository.AnnouncementItem{
			ID:       rec.ID,
			ClassID:  rec.ClassID,
			TitleZh:  rec.TitleZh,
			TitleEn:  rec.TitleEn,
			BodyZh:   rec.BodyZh,
			BodyEn:   rec.BodyEn,
			Audience: rec.Audience,
			Priority: rec.Priority,
		}
		s.dispatchAnnouncementNotifications(ctx, author, item, rec.ClassID, rec.Audience, rec.Priority)
	}
	return len(claimed), nil
}

// StartScheduledAnnouncementPublishLoop runs a background loop to dispatch notifications for due scheduled announcements.
func (s *CommunicationService) StartScheduledAnnouncementPublishLoop(ctx context.Context, interval time.Duration) {
	if s == nil {
		return
	}
	sweepFn := s.scheduledAnnSweepFn
	if sweepFn == nil {
		if s.repo == nil || s.repo.Pool() == nil {
			return
		}
		sweepFn = s.PublishDueScheduledAnnouncementsOnce
	}
	if ctx == nil {
		ctx = context.Background()
	}
	if interval <= 0 {
		interval = time.Minute
	}

	s.loopMu.Lock()
	if s.annCancel != nil {
		s.loopMu.Unlock()
		return
	}
	loopCtx, cancel := context.WithCancel(ctx)
	done := make(chan struct{})
	s.annCancel = cancel
	s.annDone = done
	s.loopMu.Unlock()

	observability.SafeGo(loopCtx, "communication_scheduled_announcement_publish_loop", observability.ErrorRecorderFunc(func(errCtx context.Context, rec observability.ServerErrorRecord) {
		if r := s.getErrorRecorder(); r != nil {
			r.RecordBackendError(errCtx, rec)
		}
	}), func() {
		defer close(done)
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		for {
			select {
			case <-loopCtx.Done():
				return
			case <-ticker.C:
				if _, err := sweepFn(loopCtx); err != nil {
					slog.WarnContext(loopCtx, "scheduled announcement publish sweep failed", slog.String("error", err.Error()))
				}
			}
		}
	})
}
