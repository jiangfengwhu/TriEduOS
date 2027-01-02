package service

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"math"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	GradeReleasePolicyImmediate = "immediate"
	GradeReleasePolicyManual    = "manual"

	GradeReleaseStatusDraft    = "draft"
	GradeReleaseStatusReleased = "released"
)

// NormalizeGradeReleasePolicy 规范化作业成绩发布策略，空值或未知值向后兼容默认为 immediate。
func NormalizeGradeReleasePolicy(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case GradeReleasePolicyManual:
		return GradeReleasePolicyManual
	default:
		return GradeReleasePolicyImmediate
	}
}

// ValidateAndNormalizeGradeReleasePolicy 校验并规范化成绩发布策略。
func ValidateAndNormalizeGradeReleasePolicy(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return GradeReleasePolicyImmediate, nil
	}
	switch trimmed {
	case GradeReleasePolicyImmediate, GradeReleasePolicyManual:
		return trimmed, nil
	default:
		return "", apierror.BadRequest("VALIDATION_ERROR", "成绩发布策略仅支持 immediate（立即发布）或 manual（手动统一发布）")
	}
}

// NormalizeGradeReleaseStatus 规范化提交级放分状态，默认 released 以保持历史记录兼容。
func NormalizeGradeReleaseStatus(raw string) string {
	if strings.EqualFold(strings.TrimSpace(raw), GradeReleaseStatusDraft) {
		return GradeReleaseStatusDraft
	}
	return GradeReleaseStatusReleased
}

// IsSubmissionGradeReleased 判断提交成绩是否对学生、家长及汇总统计正式可见。
func IsSubmissionGradeReleased(gradeReleaseStatus string) bool {
	return NormalizeGradeReleaseStatus(gradeReleaseStatus) == GradeReleaseStatusReleased
}

// EffectiveStatusForStudentOrParent 当批改处于未放分草稿态时，向学生和家长屏蔽 graded 状态，返回 submitted/late 并附带 gradePendingRelease 标志。
func EffectiveStatusForStudentOrParent(submissionStatus, gradeReleaseStatus string, isLate bool) (effectiveStatus string, pendingRelease bool) {
	if submissionStatus == "graded" && !IsSubmissionGradeReleased(gradeReleaseStatus) {
		if isLate {
			return "late", true
		}
		return "submitted", true
	}
	return submissionStatus, false
}

// GradeReleaseWriteDecision 封装成绩写入时的领域层放分状态与即时通知决策。
type GradeReleaseWriteDecision struct {
	ReleaseStatus string
	ReleasedAt    *time.Time
	ReleasedBy    *string
	AllowNotify   bool
}

// DecideGradeReleaseForWrite 根据作业放分策略与目标提交状态统一决定写入的放分字段及是否允许即时派发成绩通知：
//   - manual 且目标状态为 graded：写入 draft，清空放分时间与操作人，并阻断即时通知；
//   - immediate 且目标状态为 graded：写入 released，记录放分时间与操作人，允许即时通知；
//   - 免评（excused）或清空状态（pending/submitted 等非 graded）：保持 released 兼容约束，清空放分时间与操作人，不发成绩通知。
func DecideGradeReleaseForWrite(policy, targetStatus, actorID string, now time.Time) GradeReleaseWriteDecision {
	normStatus := strings.ToLower(strings.TrimSpace(targetStatus))
	if normStatus != "graded" {
		return GradeReleaseWriteDecision{
			ReleaseStatus: GradeReleaseStatusReleased,
			ReleasedAt:    nil,
			ReleasedBy:    nil,
			AllowNotify:   false,
		}
	}
	if NormalizeGradeReleasePolicy(policy) == GradeReleasePolicyManual {
		return GradeReleaseWriteDecision{
			ReleaseStatus: GradeReleaseStatusDraft,
			ReleasedAt:    nil,
			ReleasedBy:    nil,
			AllowNotify:   false,
		}
	}
	ts := now.UTC()
	var actorPtr *string
	if trimmed := strings.TrimSpace(actorID); trimmed != "" {
		actorPtr = &trimmed
	}
	return GradeReleaseWriteDecision{
		ReleaseStatus: GradeReleaseStatusReleased,
		ReleasedAt:    &ts,
		ReleasedBy:    actorPtr,
		AllowNotify:   true,
	}
}

// NormalizeRubricItems 规范化多档位与旧版扁平量规条目，返回规范化列表与总分。
// 完全向后兼容仅含 criterion、maxPoints、description 的旧扁平量规。
func NormalizeRubricItems(raw []repository.RubricItem) ([]repository.RubricItem, int, error) {
	if len(raw) == 0 {
		return make([]repository.RubricItem, 0), 0, nil
	}
	out := make([]repository.RubricItem, 0, len(raw))
	total := 0.0
	for idx, item := range raw {
		crit := strings.TrimSpace(item.Criterion)
		if crit == "" {
			return nil, 0, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("第 %d 条量规维度名称不能为空", idx+1))
		}
		maxPts := item.MaxPoints
		if math.IsNaN(maxPts) || math.IsInf(maxPts, 0) || maxPts < 0 {
			return nil, 0, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("量规「%s」满分值不合法", crit))
		}

		var normLevels []repository.RubricLevel
		if len(item.Levels) > 0 {
			normLevels = make([]repository.RubricLevel, 0, len(item.Levels))
			highestLevelPts := 0.0
			for lIdx, lvl := range item.Levels {
				label := strings.TrimSpace(lvl.Label)
				if label == "" {
					return nil, 0, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("量规「%s」第 %d 档位名称不能为空", crit, lIdx+1))
				}
				pts := lvl.Points
				if math.IsNaN(pts) || math.IsInf(pts, 0) || pts < 0 {
					return nil, 0, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("量规「%s」档位「%s」分值不合法", crit, label))
				}
				if pts > highestLevelPts {
					highestLevelPts = pts
				}
				normLevels = append(normLevels, repository.RubricLevel{
					Label:       label,
					Points:      round2(pts),
					Description: strings.TrimSpace(lvl.Description),
				})
			}
			if maxPts <= 0 && highestLevelPts > 0 {
				maxPts = highestLevelPts
			} else if highestLevelPts > maxPts {
				maxPts = highestLevelPts
			}
		}

		if maxPts <= 0 {
			return nil, 0, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("量规「%s」满分值必须大于 0", crit))
		}
		maxPts = round2(maxPts)
		total += maxPts
		out = append(out, repository.RubricItem{
			Criterion:   crit,
			MaxPoints:   maxPts,
			Description: strings.TrimSpace(item.Description),
			Levels:      normLevels,
		})
	}
	return out, int(math.Round(total)), nil
}

// SubmissionVersionItem 表示不可变提交版本历史记录或当前版本视图。
type SubmissionVersionItem struct {
	ID                 string   `json:"id"`
	SubmissionID       string   `json:"submissionId"`
	AssignmentID       string   `json:"assignmentId"`
	StudentUserID      string   `json:"studentUserId"`
	VersionNumber      int      `json:"versionNumber"`
	TriggerEvent       string   `json:"triggerEvent"`
	SubmissionStatus   string   `json:"submissionStatus"`
	Content            string   `json:"content"`
	AttachmentKey      *string  `json:"attachmentKey"`
	AttachmentKeys     []string `json:"attachmentKeys,omitempty"`
	Answers            any      `json:"answers"`
	Score              *float64 `json:"score"`
	Feedback           *string  `json:"feedback"`
	RubricScores       any      `json:"rubricScores,omitempty"`
	QuestionScores     any      `json:"questionScores,omitempty"`
	GradeReleaseStatus string   `json:"gradeReleaseStatus"`
	ReturnReason       *string  `json:"returnReason,omitempty"`
	RevisionCount      int      `json:"revisionCount"`
	SubmittedAt        *string  `json:"submittedAt"`
	GradedAt           *string  `json:"gradedAt"`
	ReturnedAt         *string  `json:"returnedAt"`
	CreatedBy          *string  `json:"createdBy,omitempty"`
	CreatedAt          string   `json:"createdAt"`
	IsCurrent          bool     `json:"isCurrent"`
}

// MaskSubmissionVersionForStudent 对学生隐藏未放分版本的草稿分、草稿评语与量规明细。
func MaskSubmissionVersionForStudent(v SubmissionVersionItem) SubmissionVersionItem {
	if !IsSubmissionGradeReleased(v.GradeReleaseStatus) {
		v.Score = nil
		v.Feedback = nil
		v.RubricScores = nil
		v.QuestionScores = nil
		v.GradedAt = nil
		if v.SubmissionStatus == "graded" {
			v.SubmissionStatus = "submitted"
		}
	}
	return v
}

// archiveSubmissionVersionTx 在覆写或退回当前提交前，在事务内将当前提交完整状态写入 submission_versions 不可变快照表。
func archiveSubmissionVersionTx(
	ctx context.Context,
	tx pgx.Tx,
	submissionID string,
	triggerEvent string,
	actorID string,
	overrideReturnReason *string,
	overrideReturnedAt *time.Time,
) (int, error) {
	var (
		assignmentID, studentID, status, content, attachmentKeysJSON, answersJSON, gradeReleaseStatus string
		attachmentKey, feedback, rubricJSON, qScoresJSON, returnReason                                *string
		score                                                                                         *float64
		revisionCount                                                                                 int
		submittedAt, gradedAt, returnedAt                                                             *time.Time
	)
	err := tx.QueryRow(
		ctx,
		`SELECT assignment_id, student_user_id, status, COALESCE(content, ''),
		        attachment_key, COALESCE(attachment_keys_json, '[]'), COALESCE(answers_json, '[]'),
		        score, feedback, rubric_scores_json, question_scores_json,
		        COALESCE(grade_release_status, 'released'),
		        return_reason, COALESCE(revision_count, 0),
		        submitted_at, graded_at, returned_at
		 FROM submissions
		 WHERE id = $1
		 FOR UPDATE`,
		submissionID,
	).Scan(
		&assignmentID, &studentID, &status, &content,
		&attachmentKey, &attachmentKeysJSON, &answersJSON,
		&score, &feedback, &rubricJSON, &qScoresJSON,
		&gradeReleaseStatus,
		&returnReason, &revisionCount,
		&submittedAt, &gradedAt, &returnedAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return 0, nil
		}
		return 0, err
	}

	if overrideReturnReason != nil {
		returnReason = overrideReturnReason
	}
	if overrideReturnedAt != nil {
		returnedAt = overrideReturnedAt
	}

	var nextVer int
	if err := tx.QueryRow(
		ctx,
		`SELECT COALESCE(MAX(version_number), 0) + 1 FROM submission_versions WHERE submission_id = $1`,
		submissionID,
	).Scan(&nextVer); err != nil {
		return 0, err
	}

	var createdByPtr *string
	if strings.TrimSpace(actorID) != "" {
		uid := strings.TrimSpace(actorID)
		createdByPtr = &uid
	}

	_, err = tx.Exec(
		ctx,
		`INSERT INTO submission_versions (
		   id, submission_id, assignment_id, student_user_id, version_number,
		   trigger_event, submission_status, content, attachment_key, attachment_keys_json, answers_json,
		   score, feedback, rubric_scores_json, question_scores_json,
		   grade_release_status, return_reason, revision_count,
		   submitted_at, graded_at, returned_at, created_by
		 ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
		auth.NewID("sver", 10), submissionID, assignmentID, studentID, nextVer,
		triggerEvent, status, content, attachmentKey, attachmentKeysJSON, answersJSON,
		score, feedback, rubricJSON, qScoresJSON,
		NormalizeGradeReleaseStatus(gradeReleaseStatus), returnReason, revisionCount,
		submittedAt, gradedAt, returnedAt, createdByPtr,
	)
	if err != nil {
		return 0, err
	}
	return nextVer, nil
}

type releasedSubmissionSideEffect struct {
	SubmissionID             string
	AssignmentID             string
	StudentID                string
	StudentSchoolID          string
	ClassID                  string
	CourseID                 string
	TitleZh                  string
	CourseSubject            string
	QuestionsJSON            string
	KnowledgePtsJSON         string
	TextbookID               *string
	ChapterID                *string
	MaxScore                 int
	RevisionCount            int
	SubContent               string
	SubAnswersJSON           string
	Score                    float64
	Feedback                 string
	AIFeedbackJSON           *string
	QuestionScoresJSON       *string
	EventKind                string
	SubmissionSource         string
	ExplicitWrongQuestionIDs []string
	SkipNotifications        bool
}

// releasedGradeAssignmentMetaCache 按作业 ID 缓存作业级 JSON 反序列化结果，
// 消除全班放分循环中对同一份作业重复解析 QuestionsJSON 与 KnowledgePtsJSON 的开销。
type releasedGradeAssignmentMetaCache struct {
	kpsByAssignment       map[string][]string
	questionsByAssignment map[string][]AssignmentQuestion
}

func newReleasedGradeAssignmentMetaCache(capacity int) *releasedGradeAssignmentMetaCache {
	if capacity < 1 {
		capacity = 1
	}
	return &releasedGradeAssignmentMetaCache{
		kpsByAssignment:       make(map[string][]string, capacity),
		questionsByAssignment: make(map[string][]AssignmentQuestion, capacity),
	}
}

func (c *releasedGradeAssignmentMetaCache) knowledgePoints(assignmentID, rawJSON string) []string {
	if c == nil || assignmentID == "" {
		return ExtractKnowledgePointsFromJSON(rawJSON)
	}
	if cached, ok := c.kpsByAssignment[assignmentID]; ok {
		return cached
	}
	parsed := ExtractKnowledgePointsFromJSON(rawJSON)
	c.kpsByAssignment[assignmentID] = parsed
	return parsed
}

func (c *releasedGradeAssignmentMetaCache) primaryKnowledgePoint(assignmentID, rawJSON, fallbackTitle string) string {
	for _, kp := range c.knowledgePoints(assignmentID, rawJSON) {
		if trimmed := strings.TrimSpace(kp); trimmed != "" {
			return trimmed
		}
	}
	if title := strings.TrimSpace(fallbackTitle); title != "" {
		return title
	}
	return "综合"
}

func (c *releasedGradeAssignmentMetaCache) questions(assignmentID, rawJSON string) []AssignmentQuestion {
	if c == nil || assignmentID == "" {
		var qs []AssignmentQuestion
		_ = json.Unmarshal([]byte(rawJSON), &qs)
		return qs
	}
	if cached, ok := c.questionsByAssignment[assignmentID]; ok {
		return cached
	}
	var qs []AssignmentQuestion
	_ = json.Unmarshal([]byte(rawJSON), &qs)
	c.questionsByAssignment[assignmentID] = qs
	return qs
}

func buildReleasedGradeBKTObservations(
	teacher *auth.AuthUser,
	items []releasedSubmissionSideEffect,
) []KnowledgeObservationInput {
	return buildReleasedGradeBKTObservationsWithCache(teacher, items, newReleasedGradeAssignmentMetaCache(1))
}

func buildReleasedGradeBKTObservationsWithCache(
	teacher *auth.AuthUser,
	items []releasedSubmissionSideEffect,
	metaCache *releasedGradeAssignmentMetaCache,
) []KnowledgeObservationInput {
	allObs := make([]KnowledgeObservationInput, 0, len(items)*2)
	for _, it := range items {
		if it.MaxScore <= 0 || it.StudentID == "" {
			continue
		}
		targetSchoolID := it.StudentSchoolID
		if targetSchoolID == "" && teacher != nil {
			targetSchoolID = teacher.SchoolID
		}
		passed := (it.Score / float64(it.MaxScore)) >= 0.7
		kps := metaCache.knowledgePoints(it.AssignmentID, it.KnowledgePtsJSON)
		if len(kps) == 0 && strings.TrimSpace(it.TitleZh) != "" {
			kps = []string{strings.TrimSpace(it.TitleZh)}
		}
		idempBase := fmt.Sprintf("teacher_grade:%s:rev%d", it.SubmissionID, it.RevisionCount)
		addedForItem := 0
		for _, kp := range kps {
			allObs = append(allObs, KnowledgeObservationInput{
				StudentID:          it.StudentID,
				SchoolID:           targetSchoolID,
				KnowledgePointName: kp,
				Subject:            it.CourseSubject,
				TextbookID:         derefStr(it.TextbookID),
				ChapterID:          derefStr(it.ChapterID),
				IdempotencyKey:     idempBase,
				Source:             "teacher_grade",
				IsCorrect:          passed,
			})
			addedForItem++
		}
		if addedForItem == 0 && it.ChapterID != nil && strings.TrimSpace(*it.ChapterID) != "" {
			allObs = append(allObs, KnowledgeObservationInput{
				StudentID:      it.StudentID,
				SchoolID:       targetSchoolID,
				Subject:        it.CourseSubject,
				TextbookID:     derefStr(it.TextbookID),
				ChapterID:      derefStr(it.ChapterID),
				IdempotencyKey: idempBase,
				Source:         "teacher_grade",
				IsCorrect:      passed,
			})
		}
	}
	return allObs
}

// afterSubmissionGradedAndReleased 统一批改放分后置飞轮管线：
// 在数据库主事务提交后以 best-effort 方式执行元数据缓存、幂等 BKT 观测写回、
// 批量错题候选筛选与入库、家长绑定批量预加载及学生/家长低焦虑通知分发。
func (s *AssignmentService) afterSubmissionGradedAndReleased(
	ctx context.Context,
	teacher *auth.AuthUser,
	items []releasedSubmissionSideEffect,
) (int, int) {
	if len(items) == 0 {
		return 0, 0
	}

	var pool *pgxpool.Pool
	if s.repo != nil {
		pool = s.repo.Pool()
	}

	metaCache := newReleasedGradeAssignmentMetaCache(1)
	studentNotifCount := 0
	parentNotifCount := 0
	allNotifs := make([]repository.NotificationInput, 0, len(items)*2)
	allMistakeInputs := make([]AutoIngestMistakesInput, 0, len(items))

	// 1. 聚合全班幂等 BKT 知识点掌握度观测并统一批量写回（仅在正式放分时触发）
	if pool != nil {
		if allBKTObs := buildReleasedGradeBKTObservationsWithCache(teacher, items, metaCache); len(allBKTObs) > 0 {
			RecordKnowledgeObservationsBestEffort(ctx, pool, allBKTObs, "teacher_grade")
		}
	}

	// 2. 单次批量预加载需要通知的学生的关联家长 ID 映射（失败时记录告警并降级为空映射，不阻断学生通知）
	var parentsByStudent map[string][]string
	if pool != nil {
		studentIDs := make([]string, 0, len(items))
		for _, it := range items {
			if it.StudentID != "" && !it.SkipNotifications {
				studentIDs = append(studentIDs, it.StudentID)
			}
		}
		if len(studentIDs) > 0 {
			linked, err := repository.ListLinkedParentIDsByStudents(ctx, pool, studentIDs)
			if err != nil {
				slog.WarnContext(
					ctx,
					"best-effort grade release parent link batch lookup failed",
					"studentCount", len(studentIDs),
					"error", err,
				)
			} else {
				parentsByStudent = linked
			}
		}
	}

	// 3. 复用作业级缓存组装全班候选错题与学生/家长通知列表
	ingestSource := "release_grade"
	hasGradedEvent := false
	hasReleasedEvent := false
	for _, it := range items {
		eventKind := strings.TrimSpace(it.EventKind)
		if eventKind == "" {
			eventKind = "released"
		}
		if eventKind == "graded" {
			hasGradedEvent = true
		} else {
			hasReleasedEvent = true
		}

		if s.mistakeIngestor != nil && it.StudentID != "" {
			questions := metaCache.questions(it.AssignmentID, it.QuestionsJSON)
			var effectiveQScores []QuestionScoreItem
			if it.QuestionScoresJSON != nil && strings.TrimSpace(*it.QuestionScoresJSON) != "" {
				_ = json.Unmarshal([]byte(*it.QuestionScoresJSON), &effectiveQScores)
			}
			skipFullScoreNoBreakdown := it.MaxScore > 0 && it.Score >= float64(it.MaxScore) && len(effectiveQScores) == 0 && len(it.ExplicitWrongQuestionIDs) == 0
			if !skipFullScoreNoBreakdown {
				var answers []map[string]any
				_ = json.Unmarshal([]byte(it.SubAnswersJSON), &answers)
				ansByQ := make(map[string]string, len(answers))
				for _, a := range answers {
					if qid, ok := a["questionId"].(string); ok {
						ans, _ := a["answer"].(string)
						ansByQ[qid] = ans
					}
				}
				commentByQID := make(map[string]string, len(effectiveQScores))
				for _, item := range effectiveQScores {
					if qid := strings.TrimSpace(item.QuestionID); qid != "" && strings.TrimSpace(item.Comment) != "" {
						commentByQID[qid] = strings.TrimSpace(item.Comment)
					}
				}
				cands, _ := SelectMistakeImportCandidatesWithOptions(
					questions,
					ansByQ,
					"",
					it.TitleZh,
					it.SubContent,
					effectiveQScores,
					MistakeImportSelectOptions{
						SubmissionSource:         it.SubmissionSource,
						ExplicitWrongQuestionIDs: it.ExplicitWrongQuestionIDs,
					},
				)
				if len(cands) > 0 {
					targetSchoolID := it.StudentSchoolID
					if targetSchoolID == "" && teacher != nil {
						targetSchoolID = teacher.SchoolID
					}
					kp := metaCache.primaryKnowledgePoint(it.AssignmentID, it.KnowledgePtsJSON, it.TitleZh)
					cid := it.ClassID
					crsID := it.CourseID
					asgID := it.AssignmentID
					subIDCopy := it.SubmissionID
					mItems := make([]AutoIngestMistakeItem, 0, len(cands))
					for _, c := range cands {
						errReason := resolveSubmissionMistakeErrorReason("", commentByQID[c.QuestionID], it.Feedback, it.AIFeedbackJSON)
						mItems = append(mItems, AutoIngestMistakeItem{
							ClassID:        &cid,
							CourseID:       &crsID,
							AssignmentID:   &asgID,
							SubmissionID:   &subIDCopy,
							TextbookID:     it.TextbookID,
							ChapterID:      it.ChapterID,
							SourceType:     "submission",
							Subject:        it.CourseSubject,
							KnowledgePoint: kp,
							QuestionText:   c.QuestionText,
							StudentAnswer:  c.StudentAnswer,
							CorrectAnswer:  c.CorrectAnswer,
							ErrorReason:    errReason,
							Difficulty:     "medium",
						})
					}
					allMistakeInputs = append(allMistakeInputs, AutoIngestMistakesInput{
						StudentUserID: it.StudentID,
						SchoolID:      targetSchoolID,
						Items:         mItems,
					})
				}
			}
		}

		if it.SkipNotifications {
			continue
		}

		schoolID := it.StudentSchoolID
		if teacher != nil && teacher.SchoolID != "" {
			schoolID = teacher.SchoolID
		}
		normalizedScore := repository.ComputeNormalizedScorePercent(it.Score, it.MaxScore)
		subID := it.SubmissionID
		sid := it.StudentID

		stuTitleZh := fmt.Sprintf("作业成绩已发布：%s（%.0f/%d 分）", it.TitleZh, it.Score, it.MaxScore)
		stuTitleEn := fmt.Sprintf("Grade Released: %s (%.0f/%d)", it.TitleZh, it.Score, it.MaxScore)
		if eventKind == "graded" {
			stuTitleZh = fmt.Sprintf("作业已批改：%s（%.0f/%d 分）", it.TitleZh, it.Score, it.MaxScore)
			stuTitleEn = fmt.Sprintf("Assignment Graded: %s (%.0f/%d)", it.TitleZh, it.Score, it.MaxScore)
		}

		allNotifs = append(allNotifs, repository.NotificationInput{
			SchoolID: schoolID, UserID: it.StudentID, Role: "student",
			Category: "grade", Severity: "info",
			Title:           stuTitleZh,
			TitleEn:         stuTitleEn,
			Body:            it.Feedback,
			BodyEn:          it.Feedback,
			TargetView:      "assignments",
			TargetEntityID:  &subID,
			NormalizedScore: normalizedScore,
		})
		studentNotifCount++

		if linkedParents := parentsByStudent[it.StudentID]; len(linkedParents) > 0 {
			parentCopy := BuildParentLowAnxietyGradeNotification(ParentGradeNotificationInput{
				EventKind:       eventKind,
				TitleZh:         it.TitleZh,
				TitleEn:         it.TitleZh,
				Score:           it.Score,
				MaxScore:        it.MaxScore,
				Feedback:        it.Feedback,
				KnowledgePoints: metaCache.knowledgePoints(it.AssignmentID, it.KnowledgePtsJSON),
				Subject:         it.CourseSubject,
			})
			for _, pid := range linkedParents {
				allNotifs = append(allNotifs, repository.NotificationInput{
					SchoolID: schoolID, UserID: pid, Role: "parent",
					Category: "grade", Severity: "info",
					Title:           parentCopy.TitleZh,
					TitleEn:         parentCopy.TitleEn,
					Body:            parentCopy.BodyZh,
					BodyEn:          parentCopy.BodyEn,
					TargetView:      "overview",
					TargetEntityID:  &subID,
					ChildStudentID:  &sid,
					NormalizedScore: normalizedScore,
				})
				parentNotifCount++
			}
		}
	}

	if hasGradedEvent && !hasReleasedEvent {
		ingestSource = "grade_submission"
	}

	// 4. 批量执行全班错题幂等查重与入库（兼容仅实现原 MistakeIngestor 的注入对象）
	if len(allMistakeInputs) > 0 {
		AutoIngestMistakesBatchBestEffort(ctx, s.mistakeIngestor, allMistakeInputs, ingestSource)
	}

	// 5. 批量分发学生与家长通知
	if pool != nil && len(allNotifs) > 0 {
		repository.DispatchNotifications(ctx, pool, allNotifs)
	}
	return studentNotifCount, parentNotifCount
}

// dispatchReleasedGradeSideEffects 保留为 afterSubmissionGradedAndReleased 的兼容委托入口。
func (s *AssignmentService) dispatchReleasedGradeSideEffects(
	ctx context.Context,
	teacher *auth.AuthUser,
	items []releasedSubmissionSideEffect,
) (int, int) {
	return s.afterSubmissionGradedAndReleased(ctx, teacher, items)
}

// ReleaseAssignmentGrades 按作业批量统一放分（事务内幂等更新状态、记录审计日志，仅对本次由 draft 转为 released 的记录发送通知与写回 BKT）。
func (s *AssignmentService) ReleaseAssignmentGrades(ctx context.Context, teacher *auth.AuthUser, assignmentID string) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, rec.ClassID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "您无权管理该班级作业的成绩发布")
	}

	var courseSubject string
	if strings.TrimSpace(rec.CourseID) != "" {
		_ = s.repo.Pool().QueryRow(
			ctx,
			`SELECT COALESCE(NULLIF(name_zh, ''), name_en, '') FROM subjects_courses WHERE id = $1 LIMIT 1`,
			rec.CourseID,
		).Scan(&courseSubject)
	}

	now := time.Now().UTC()
	newlyReleased := make([]releasedSubmissionSideEffect, 0)
	releasedIDs := make([]string, 0)
	totalGradedCount := 0

	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"开启批量放分事务失败",
		"提交批量放分事务失败",
		func(tx pgx.Tx) error {
			rows, err := tx.Query(
				ctx,
				`SELECT s.id, s.student_user_id, u.school_id,
				        COALESCE(s.content, ''), COALESCE(s.answers_json, '[]'),
				        s.score, COALESCE(s.feedback, ''), s.ai_feedback_json, s.question_scores_json,
				        COALESCE(s.revision_count, 0)
				 FROM submissions s
				 JOIN users u ON u.id = s.student_user_id
				 WHERE s.assignment_id = $1
				   AND s.status = 'graded'
				   AND s.score IS NOT NULL
				   AND COALESCE(s.grade_release_status, 'released') = 'draft'
				 FOR UPDATE OF s`,
				assignmentID,
			)
			if err != nil {
				return apierror.Internal("查询待发布草稿成绩失败")
			}
			for rows.Next() {
				var (
					subID, stuID, stuSchoolID, subContent, subAnsJSON, fb string
					score                                                 float64
					aiFBJSON, qScoresJSON                                 *string
					revCount                                              int
				)
				if rows.Scan(&subID, &stuID, &stuSchoolID, &subContent, &subAnsJSON, &score, &fb, &aiFBJSON, &qScoresJSON, &revCount) == nil {
					releasedIDs = append(releasedIDs, subID)
					newlyReleased = append(newlyReleased, releasedSubmissionSideEffect{
						SubmissionID:       subID,
						AssignmentID:       assignmentID,
						StudentID:          stuID,
						StudentSchoolID:    stuSchoolID,
						ClassID:            rec.ClassID,
						CourseID:           rec.CourseID,
						TitleZh:            rec.TitleZh,
						CourseSubject:      courseSubject,
						QuestionsJSON:      rec.QuestionsJSON,
						KnowledgePtsJSON:   rec.KnowledgePtsJSON,
						TextbookID:         rec.TextbookID,
						ChapterID:          rec.ChapterID,
						MaxScore:           rec.MaxScore,
						RevisionCount:      revCount,
						SubContent:         subContent,
						SubAnswersJSON:     subAnsJSON,
						Score:              score,
						Feedback:           strings.TrimSpace(fb),
						AIFeedbackJSON:     aiFBJSON,
						QuestionScoresJSON: qScoresJSON,
						EventKind:          "released",
					})
				}
			}
			rows.Close()

			if len(releasedIDs) > 0 {
				if _, err := tx.Exec(
					ctx,
					`UPDATE submissions
					 SET grade_release_status = 'released',
					     grade_released_at = $1,
					     grade_released_by = $2
					 WHERE id = ANY($3)
					   AND COALESCE(grade_release_status, 'released') = 'draft'`,
					now, teacher.ID, releasedIDs,
				); err != nil {
					return apierror.Internal("批量更新成绩发布状态失败")
				}

				if _, err := tx.Exec(
					ctx,
					`UPDATE assignments SET grades_released_at = $1 WHERE id = $2`,
					now, assignmentID,
				); err != nil {
					return apierror.Internal("更新作业批量放分时间失败")
				}

				if s.auditSvc != nil {
					if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
						SchoolID:     teacher.SchoolID,
						ActorID:      teacher.ID,
						ActorRole:    teacher.Role,
						Action:       "assignment.release_grades_batch",
						ResourceType: "assignment",
						ResourceID:   assignmentID,
						BeforeSnapshot: map[string]any{
							"assignmentId":     assignmentID,
							"classId":          rec.ClassID,
							"draftCount":       len(releasedIDs),
							"gradesReleasedAt": repository.FormatISOPtr(rec.GradesReleasedAt),
						},
						AfterSnapshot: map[string]any{
							"assignmentId":          assignmentID,
							"classId":               rec.ClassID,
							"releasedCount":         len(releasedIDs),
							"releasedSubmissionIds": releasedIDs,
							"gradesReleasedAt":      repository.FormatISO(now),
						},
					}); err != nil {
						return err
					}
				}
			}

			if err := tx.QueryRow(
				ctx,
				`SELECT COUNT(*)
				 FROM submissions
				 WHERE assignment_id = $1
				   AND status = 'graded'
				   AND score IS NOT NULL`,
				assignmentID,
			).Scan(&totalGradedCount); err != nil {
				return apierror.Internal("统计已批改成绩总数失败")
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	alreadyReleasedCount := max(totalGradedCount-len(releasedIDs), 0)
	gradesReleasedAtOut := repository.FormatISO(now)
	if len(releasedIDs) == 0 && rec.GradesReleasedAt != nil {
		gradesReleasedAtOut = repository.FormatISO(*rec.GradesReleasedAt)
	}

	studentNotifs, parentNotifs := s.afterSubmissionGradedAndReleased(ctx, teacher, newlyReleased)
	return map[string]any{
		"assignmentId":          assignmentID,
		"releasedCount":         len(releasedIDs),
		"alreadyReleasedCount":  alreadyReleasedCount,
		"totalGradedCount":      totalGradedCount,
		"releasedSubmissionIds": releasedIDs,
		"notifiedStudents":      studentNotifs,
		"notifiedParents":       parentNotifs,
		"gradesReleasedAt":      gradesReleasedAtOut,
		"idempotentNoop":        len(releasedIDs) == 0,
	}, nil
}

// SetSubmissionGradeRelease 对单份已批改作业执行单独提前放分（release=true）或重新隐藏（release=false）。
func (s *AssignmentService) SetSubmissionGradeRelease(ctx context.Context, teacher *auth.AuthUser, submissionID string, release bool) (map[string]any, error) {
	var (
		assignmentID, studentID, studentSchoolID, classID, courseID, titleZh, questionsJSON, knowledgePtsJSON string
		courseSubject, subContent, subAnswersJSON, status, prevReleaseStatus                                  string
		maxScore, revisionCount                                                                               int
		textbookID, chapterID                                                                                 *string
		score                                                                                                 *float64
		feedback, aiFeedbackJSON, qScoresJSON                                                                 *string
	)
	err := s.repo.Pool().QueryRow(
		ctx,
		`SELECT s.assignment_id, s.student_user_id, u.school_id, a.class_id, a.course_id, a.title_zh, a.max_score,
		        a.questions_json, COALESCE(a.knowledge_points_json, '[]'), a.textbook_id, a.chapter_id,
		        COALESCE(NULLIF(sc.name_zh, ''), sc.name_en, ''),
		        COALESCE(s.content, ''), COALESCE(s.answers_json, '[]'),
		        s.status, COALESCE(s.grade_release_status, 'released'),
		        COALESCE(s.revision_count, 0), s.score, s.feedback, s.ai_feedback_json, s.question_scores_json
		 FROM submissions s
		 JOIN assignments a ON a.id = s.assignment_id
		 JOIN users u ON u.id = s.student_user_id
		 LEFT JOIN subjects_courses sc ON sc.id = a.course_id
		 WHERE s.id = $1 AND a.deleted_at IS NULL LIMIT 1`,
		submissionID,
	).Scan(
		&assignmentID, &studentID, &studentSchoolID, &classID, &courseID, &titleZh, &maxScore,
		&questionsJSON, &knowledgePtsJSON, &textbookID, &chapterID,
		&courseSubject, &subContent, &subAnswersJSON, &status, &prevReleaseStatus,
		&revisionCount, &score, &feedback, &aiFeedbackJSON, &qScoresJSON,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "提交记录不存在")
		}
		return nil, apierror.Internal("加载提交记录失败")
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, classID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "您无权操作该班级的成绩可见性")
	}
	if status != "graded" || score == nil {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "仅已批改的作业支持放分或隐藏操作")
	}

	targetStatus := GradeReleaseStatusDraft
	if release {
		targetStatus = GradeReleaseStatusReleased
	}
	prevNorm := NormalizeGradeReleaseStatus(prevReleaseStatus)
	now := time.Now().UTC()
	transitionedToReleased := prevNorm == GradeReleaseStatusDraft && targetStatus == GradeReleaseStatusReleased

	if prevNorm != targetStatus {
		if err := repository.WithTxInternal(
			ctx,
			s.repo.Pool(),
			"开启单份放分状态更新事务失败",
			"提交单份放分状态更新事务失败",
			func(tx pgx.Tx) error {
				if release {
					_, err = tx.Exec(
						ctx,
						`UPDATE submissions
						 SET grade_release_status = 'released', grade_released_at = $1, grade_released_by = $2
						 WHERE id = $3`,
						now, teacher.ID, submissionID,
					)
				} else {
					_, err = tx.Exec(
						ctx,
						`UPDATE submissions
						 SET grade_release_status = 'draft', grade_released_at = NULL, grade_released_by = NULL
						 WHERE id = $1`,
						submissionID,
					)
				}
				if err != nil {
					return apierror.Internal("更新单份成绩放分状态失败")
				}
				if s.auditSvc != nil {
					action := "submission.hide_grade"
					if release {
						action = "submission.release_grade"
					}
					return s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
						SchoolID:     teacher.SchoolID,
						ActorID:      teacher.ID,
						ActorRole:    teacher.Role,
						Action:       action,
						ResourceType: "submission",
						ResourceID:   submissionID,
						BeforeSnapshot: map[string]any{
							"assignmentId":       assignmentID,
							"studentUserId":      studentID,
							"gradeReleaseStatus": prevNorm,
						},
						AfterSnapshot: map[string]any{
							"assignmentId":       assignmentID,
							"studentUserId":      studentID,
							"gradeReleaseStatus": targetStatus,
						},
					})
				}
				return nil
			},
		); err != nil {
			return nil, err
		}
	}

	if transitionedToReleased {
		fbText := ""
		if feedback != nil {
			fbText = strings.TrimSpace(*feedback)
		}
		s.afterSubmissionGradedAndReleased(ctx, teacher, []releasedSubmissionSideEffect{{
			SubmissionID:       submissionID,
			AssignmentID:       assignmentID,
			StudentID:          studentID,
			StudentSchoolID:    studentSchoolID,
			ClassID:            classID,
			CourseID:           courseID,
			TitleZh:            titleZh,
			CourseSubject:      courseSubject,
			QuestionsJSON:      questionsJSON,
			KnowledgePtsJSON:   knowledgePtsJSON,
			TextbookID:         textbookID,
			ChapterID:          chapterID,
			MaxScore:           maxScore,
			RevisionCount:      revisionCount,
			SubContent:         subContent,
			SubAnswersJSON:     subAnswersJSON,
			Score:              *score,
			Feedback:           fbText,
			AIFeedbackJSON:     aiFeedbackJSON,
			QuestionScoresJSON: qScoresJSON,
			EventKind:          "released",
		}})
	}

	var releasedAtOut *string
	if release {
		ts := repository.FormatISO(now)
		releasedAtOut = &ts
	}
	return map[string]any{
		"id":                 submissionID,
		"assignmentId":       assignmentID,
		"studentId":          studentID,
		"gradeReleaseStatus": targetStatus,
		"gradeReleasedAt":    releasedAtOut,
		"notified":           transitionedToReleased,
	}, nil
}

// ListSubmissionVersions 返回某份提交的不可变历史版本列表及当前最新版本。
// 严格权限校验：
// - 教师/管理员必须管理该作业所属班级（非本班教师返回 403）
// - 学生仅可查看本人提交，且对未放分版本的草稿分与评语做严格脱敏
func (s *AssignmentService) ListSubmissionVersions(ctx context.Context, user *auth.AuthUser, submissionID string) (map[string]any, error) {
	var (
		assignmentID, studentID, classID, status, content, attachmentKeysJSON, answersJSON, gradeReleaseStatus string
		attachmentKey, feedback, rubricJSON, qScoresJSON, returnReason                                         *string
		score                                                                                                  *float64
		revisionCount                                                                                          int
		submittedAt, gradedAt, returnedAt                                                                      *time.Time
		createdAt                                                                                              time.Time
	)
	err := s.repo.Pool().QueryRow(
		ctx,
		`SELECT s.assignment_id, s.student_user_id, a.class_id, s.status,
		        COALESCE(s.content, ''), s.attachment_key, COALESCE(s.attachment_keys_json, '[]'), COALESCE(s.answers_json, '[]'),
		        s.score, s.feedback, s.rubric_scores_json, s.question_scores_json,
		        COALESCE(s.grade_release_status, 'released'),
		        s.return_reason, COALESCE(s.revision_count, 0),
		        s.submitted_at, s.graded_at, s.returned_at, COALESCE(s.submitted_at, s.graded_at, NOW())
		 FROM submissions s
		 JOIN assignments a ON a.id = s.assignment_id
		 WHERE s.id = $1 AND a.deleted_at IS NULL LIMIT 1`,
		submissionID,
	).Scan(
		&assignmentID, &studentID, &classID, &status,
		&content, &attachmentKey, &attachmentKeysJSON, &answersJSON,
		&score, &feedback, &rubricJSON, &qScoresJSON,
		&gradeReleaseStatus,
		&returnReason, &revisionCount,
		&submittedAt, &gradedAt, &returnedAt, &createdAt,
	)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, apierror.NotFound("NOT_FOUND", "提交记录不存在")
		}
		return nil, apierror.Internal("加载提交记录失败")
	}

	isStudentView := false
	switch user.Role {
	case "teacher", "admin":
		owns, err := s.classRepo.IsTeacherOfClass(ctx, user, classID)
		if err != nil || !owns {
			return nil, apierror.Forbidden("FORBIDDEN", "您无权查看非本班学生的提交版本历史")
		}
	case "student":
		if user.ID != studentID {
			return nil, apierror.Forbidden("FORBIDDEN", "您只能查看本人的提交版本历史")
		}
		isStudentView = true
	default:
		return nil, apierror.Forbidden("FORBIDDEN", "当前角色无权查看提交版本历史")
	}

	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT id, submission_id, assignment_id, student_user_id, version_number,
		        trigger_event, submission_status, content, attachment_key, COALESCE(attachment_keys_json, '[]'), answers_json,
		        score, feedback, rubric_scores_json, question_scores_json,
		        COALESCE(grade_release_status, 'released'), return_reason, revision_count,
		        submitted_at, graded_at, returned_at, created_by, created_at
		 FROM submission_versions
		 WHERE submission_id = $1
		 ORDER BY version_number ASC`,
		submissionID,
	)
	if err != nil {
		return nil, apierror.Internal("查询提交版本历史失败")
	}
	defer rows.Close()

	versions := make([]SubmissionVersionItem, 0)
	maxVer := 0
	for rows.Next() {
		var (
			v                    SubmissionVersionItem
			verAttachKeysJSON    string
			ansJSON              string
			rubJSON, qsJSON      *string
			subAt, gradAt, retAt *time.Time
			ca                   time.Time
		)
		if rows.Scan(
			&v.ID, &v.SubmissionID, &v.AssignmentID, &v.StudentUserID, &v.VersionNumber,
			&v.TriggerEvent, &v.SubmissionStatus, &v.Content, &v.AttachmentKey, &verAttachKeysJSON, &ansJSON,
			&v.Score, &v.Feedback, &rubJSON, &qsJSON,
			&v.GradeReleaseStatus, &v.ReturnReason, &v.RevisionCount,
			&subAt, &gradAt, &retAt, &v.CreatedBy, &ca,
		) != nil {
			continue
		}
		if v.VersionNumber > maxVer {
			maxVer = v.VersionNumber
		}
		v.AttachmentKeys = resolveSubmissionAttachmentKeys(v.AttachmentKey, &verAttachKeysJSON)
		v.Answers = parseJSONArrayOrEmpty(ansJSON)
		v.RubricScores = parseJSONAnyPtr(rubJSON)
		v.QuestionScores = parseJSONAnyPtr(qsJSON)
		v.SubmittedAt = repository.FormatISOPtr(subAt)
		v.GradedAt = repository.FormatISOPtr(gradAt)
		v.ReturnedAt = repository.FormatISOPtr(retAt)
		v.CreatedAt = repository.FormatISO(ca)
		v.IsCurrent = false
		if isStudentView {
			v = MaskSubmissionVersionForStudent(v)
		}
		versions = append(versions, v)
	}

	// 追加当前最新提交状态作为最新一版（供前端直接与任意历史版本对照）
	currentItem := SubmissionVersionItem{
		ID:                 "current_" + submissionID,
		SubmissionID:       submissionID,
		AssignmentID:       assignmentID,
		StudentUserID:      studentID,
		VersionNumber:      maxVer + 1,
		TriggerEvent:       "current",
		SubmissionStatus:   status,
		Content:            content,
		AttachmentKey:      attachmentKey,
		AttachmentKeys:     resolveSubmissionAttachmentKeys(attachmentKey, &attachmentKeysJSON),
		Answers:            parseJSONArrayOrEmpty(answersJSON),
		Score:              score,
		Feedback:           feedback,
		RubricScores:       parseJSONAnyPtr(rubricJSON),
		QuestionScores:     parseJSONAnyPtr(qScoresJSON),
		GradeReleaseStatus: NormalizeGradeReleaseStatus(gradeReleaseStatus),
		ReturnReason:       returnReason,
		RevisionCount:      revisionCount,
		SubmittedAt:        repository.FormatISOPtr(submittedAt),
		GradedAt:           repository.FormatISOPtr(gradedAt),
		ReturnedAt:         repository.FormatISOPtr(returnedAt),
		CreatedAt:          repository.FormatISO(createdAt),
		IsCurrent:          true,
	}
	if isStudentView {
		currentItem = MaskSubmissionVersionForStudent(currentItem)
	}
	versions = append(versions, currentItem)

	return map[string]any{
		"submissionId":  submissionID,
		"assignmentId":  assignmentID,
		"studentUserId": studentID,
		"versionCount":  len(versions),
		"versions":      versions,
	}, nil
}

func parseJSONArrayOrEmpty(raw string) []map[string]any {
	out := make([]map[string]any, 0)
	if strings.TrimSpace(raw) == "" || strings.TrimSpace(raw) == "[]" {
		return out
	}
	_ = json.Unmarshal([]byte(raw), &out)
	if out == nil {
		return make([]map[string]any, 0)
	}
	return out
}

func parseJSONAnyPtr(raw *string) any {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return nil
	}
	var out any
	if err := json.Unmarshal([]byte(*raw), &out); err != nil {
		return nil
	}
	return out
}
