package service

import (
	"cmp"
	"context"
	"crypto/sha256"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	AnswerReleaseImmediate = "immediate"
	AnswerReleaseAfterDue  = "after_due"
	AnswerReleaseManual    = "manual"

	DefaultTimeLimitGraceSeconds = 30
	MaxTimeLimitGraceSeconds     = 600
)

func NormalizeAnswerReleasePolicy(raw string) string {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case AnswerReleaseAfterDue:
		return AnswerReleaseAfterDue
	case AnswerReleaseManual:
		return AnswerReleaseManual
	default:
		return AnswerReleaseImmediate
	}
}

func validateAndNormalizeAnswerReleasePolicy(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return AnswerReleaseImmediate, nil
	}
	switch trimmed {
	case AnswerReleaseImmediate, AnswerReleaseAfterDue, AnswerReleaseManual:
		return trimmed, nil
	default:
		return "", apierror.BadRequest("VALIDATION_ERROR", "Invalid answerReleasePolicy; must be immediate, after_due, or manual")
	}
}

func validateAndNormalizeMultiSelectScoring(raw string) (string, error) {
	trimmed := strings.ToLower(strings.TrimSpace(raw))
	if trimmed == "" {
		return MultiSelectScoringAllOrNothing, nil
	}
	switch trimmed {
	case MultiSelectScoringAllOrNothing, MultiSelectScoringHalfForPartial, MultiSelectScoringProportional:
		return trimmed, nil
	default:
		return "", apierror.BadRequest("VALIDATION_ERROR", "Invalid multiSelectScoring; must be all_or_nothing, half_for_partial, or proportional")
	}
}

func validateAndNormalizeTimeLimitGraceSeconds(val *int, fallback int) (int, error) {
	if val == nil {
		if fallback < 0 || fallback > MaxTimeLimitGraceSeconds {
			return DefaultTimeLimitGraceSeconds, nil
		}
		return fallback, nil
	}
	if *val < 0 || *val > MaxTimeLimitGraceSeconds {
		return 0, apierror.BadRequest("VALIDATION_ERROR", "timeLimitGraceSeconds must be between 0 and 600")
	}
	return *val, nil
}

// CanRevealAnswersForStudent reports whether a student is allowed to see standard answer keys
// and per-question correctness feedback at the given UTC timestamp.
func CanRevealAnswersForStudent(a repository.AssignmentRecord, submissionStatus string, now time.Time) bool {
	switch NormalizeAnswerReleasePolicy(a.AnswerReleasePolicy) {
	case AnswerReleaseAfterDue:
		return !now.Before(a.DueAt)
	case AnswerReleaseManual:
		return a.AnswersReleasedAt != nil
	default:
		return submissionStatus == "graded"
	}
}

// deterministicSeedFromKey derives a stable 128-bit PCG seed from an arbitrary key string.
func deterministicSeedFromKey(key string) (uint64, uint64) {
	sum := sha256.Sum256([]byte(key))
	s1 := binary.BigEndian.Uint64(sum[0:8])
	s2 := binary.BigEndian.Uint64(sum[8:16])
	return s1, s2
}

// ShuffleQuestionsForStudent applies deterministic question and/or option shuffling for a specific
// (assignmentID, studentID) pair while preserving canonical question IDs and original OptionKeys.
func ShuffleQuestionsForStudent(
	questions []AssignmentQuestion,
	assignmentID string,
	studentID string,
	shuffleQuestions bool,
	shuffleOptions bool,
) []AssignmentQuestion {
	if len(questions) == 0 || (!shuffleQuestions && !shuffleOptions) {
		return questions
	}
	out := make([]AssignmentQuestion, len(questions))
	for i, q := range questions {
		qCopy := q
		if len(q.Options) > 0 {
			qCopy.Options = append([]string(nil), q.Options...)
		}
		if len(q.OptionKeys) > 0 {
			qCopy.OptionKeys = append([]string(nil), q.OptionKeys...)
		}
		out[i] = qCopy
	}

	if shuffleQuestions && len(out) > 1 {
		s1, s2 := deterministicSeedFromKey("q:" + assignmentID + ":" + studentID)
		rng := rand.New(rand.NewPCG(s1, s2))
		rng.Shuffle(len(out), func(i, j int) {
			out[i], out[j] = out[j], out[i]
		})
	}

	if shuffleOptions {
		for idx := range out {
			q := &out[idx]
			if len(q.Options) <= 1 {
				continue
			}
			type optPair struct {
				text string
				key  string
			}
			pairs := make([]optPair, len(q.Options))
			for i, rawOpt := range q.Options {
				key := ""
				if i < len(q.OptionKeys) && strings.TrimSpace(q.OptionKeys[i]) != "" {
					key = strings.TrimSpace(q.OptionKeys[i])
				} else {
					key = extractOptionLetter(rawOpt)
					if key == "" {
						key = string(rune('A' + i))
					}
				}
				displayText := stripOptionPrefix(rawOpt)
				if displayText == "" {
					displayText = strings.TrimSpace(rawOpt)
				}
				pairs[i] = optPair{text: displayText, key: key}
			}

			s1, s2 := deterministicSeedFromKey("opt:" + assignmentID + ":" + studentID + ":" + q.ID)
			rng := rand.New(rand.NewPCG(s1, s2))
			rng.Shuffle(len(pairs), func(i, j int) {
				pairs[i], pairs[j] = pairs[j], pairs[i]
			})

			shuffledOpts := make([]string, len(pairs))
			shuffledKeys := make([]string, len(pairs))
			for i, p := range pairs {
				shuffledOpts[i] = p.text
				shuffledKeys[i] = p.key
			}
			q.Options = shuffledOpts
			q.OptionKeys = shuffledKeys
		}
	}

	return out
}

// TimeLimitEvaluation describes the server-side UTC time-limit check outcome.
type TimeLimitEvaluation struct {
	TimedOut        bool
	ExceededSeconds int
	TimeoutReason   string
}

func normalizeTimeLimitGraceSeconds(graceSec int) int {
	if graceSec < 0 {
		return DefaultTimeLimitGraceSeconds
	}
	return graceSec
}

func timedQuizGraceDeadline(startedAt time.Time, timeLimitMinutes int, graceSeconds int) time.Time {
	graceSec := normalizeTimeLimitGraceSeconds(graceSeconds)
	limitDuration := time.Duration(timeLimitMinutes)*time.Minute + time.Duration(graceSec)*time.Second
	return startedAt.UTC().Add(limitDuration)
}

func normalizeTimedQuizLatePolicy(raw string) string {
	policy := strings.ToLower(strings.TrimSpace(raw))
	if policy == "" {
		return "allow"
	}
	return policy
}

// TimedQuizLockPolicyInput carries the authoritative assignment and attempt fields needed
// to determine whether a student's unsubmitted timed quiz still holds an active AI lock.
type TimedQuizLockPolicyInput struct {
	StartedAt             time.Time
	TimeLimitMinutes      int
	TimeLimitGraceSeconds int
	LatePolicy            string
	LateWindowMinutes     int
	DueAt                 time.Time
}

// TimedQuizLockDeadline computes the authoritative UTC cutoff until which an unsubmitted
// timed quiz keeps student AI access locked, aligned with EvaluateTimeLimitPolicy:
//   - Always locked until grace deadline (started_at + time_limit_minutes + time_limit_grace_seconds).
//   - late_policy == "block": unlocks immediately after grace deadline.
//   - late_policy == "window": extends through grace deadline + late_window_minutes.
//   - late_policy == "allow" / "deduct": extends through max(due_at, grace deadline) so normal
//     late submissions remain covered while abandoned attempts cannot lock students forever.
func TimedQuizLockDeadline(in TimedQuizLockPolicyInput) (time.Time, bool) {
	if in.TimeLimitMinutes <= 0 || in.StartedAt.IsZero() {
		return time.Time{}, false
	}
	graceDeadline := timedQuizGraceDeadline(in.StartedAt, in.TimeLimitMinutes, in.TimeLimitGraceSeconds)
	switch normalizeTimedQuizLatePolicy(in.LatePolicy) {
	case "block":
		return graceDeadline, true
	case "window":
		if in.LateWindowMinutes > 0 {
			return graceDeadline.Add(time.Duration(in.LateWindowMinutes) * time.Minute), true
		}
		return graceDeadline, true
	default:
		if !in.DueAt.IsZero() && in.DueAt.UTC().After(graceDeadline) {
			return in.DueAt.UTC(), true
		}
		return graceDeadline, true
	}
}

// IsTimedQuizLockActive reports whether an unsubmitted timed quiz attempt is still within
// its authoritative AI-lock window at the given UTC timestamp.
func IsTimedQuizLockActive(in TimedQuizLockPolicyInput, now time.Time) bool {
	deadline, ok := TimedQuizLockDeadline(in)
	if !ok {
		return false
	}
	return !now.UTC().After(deadline)
}

// EvaluateTimeLimitPolicy enforces server-side UTC time limits on timed quiz submissions and drafts.
func EvaluateTimeLimitPolicy(rec repository.AssignmentRecord, startedAt *time.Time, now time.Time) (TimeLimitEvaluation, error) {
	if rec.TimeLimitMinutes == nil || *rec.TimeLimitMinutes <= 0 {
		return TimeLimitEvaluation{}, nil
	}
	if startedAt == nil {
		return TimeLimitEvaluation{}, apierror.BadRequest("QUIZ_NOT_STARTED", "Please start the timed quiz before saving drafts or submitting")
	}
	graceSec := normalizeTimeLimitGraceSeconds(rec.TimeLimitGraceSeconds)
	hardDeadline := timedQuizGraceDeadline(*startedAt, *rec.TimeLimitMinutes, graceSec)
	nowUTC := now.UTC()
	if !nowUTC.After(hardDeadline) {
		return TimeLimitEvaluation{}, nil
	}

	exceededSec := max(int(math.Ceil(nowUTC.Sub(hardDeadline).Seconds())), 1)
	reason := fmt.Sprintf("超过限时 %d 分钟（含宽限 %d 秒），超时 %d 秒", *rec.TimeLimitMinutes, graceSec, exceededSec)
	eval := TimeLimitEvaluation{
		TimedOut:        true,
		ExceededSeconds: exceededSec,
		TimeoutReason:   reason,
	}

	switch normalizeTimedQuizLatePolicy(rec.LatePolicy) {
	case "block":
		return eval, apierror.BadRequest("TIME_LIMIT_EXCEEDED", "Timed quiz time limit has expired and late submissions are blocked")
	case "window":
		if rec.LateWindowMinutes <= 0 || exceededSec > rec.LateWindowMinutes*60 {
			return eval, apierror.BadRequest("TIME_LIMIT_EXCEEDED", "Timed quiz submission exceeded both the time limit and grace window")
		}
		return eval, nil
	default:
		// allow / deduct: accept submission but mark timed_out & late
		return eval, nil
	}
}

// ReleaseAssignmentAnswers manually releases standard answers for an assignment and writes an audit record.
func (s *AssignmentService) ReleaseAssignmentAnswers(ctx context.Context, teacher *auth.AuthUser, assignmentID string) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, rec.ClassID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
	}

	now := time.Now().UTC()
	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for releasing assignment answers",
		"Failed to commit assignment answer release",
		func(tx pgx.Tx) error {
			if _, err := tx.Exec(
				ctx,
				`UPDATE assignments SET answers_released_at = COALESCE(answers_released_at, $1) WHERE id = $2`,
				now, assignmentID,
			); err != nil {
				return apierror.Internal("Failed to release assignment answers")
			}

			if s.auditSvc != nil {
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     teacher.SchoolID,
					ActorID:      teacher.ID,
					ActorRole:    teacher.Role,
					Action:       "assignment.release_answers",
					ResourceType: "assignment",
					ResourceID:   assignmentID,
					BeforeSnapshot: map[string]any{
						"answerReleasePolicy": NormalizeAnswerReleasePolicy(rec.AnswerReleasePolicy),
						"answersReleasedAt":   repository.FormatISOPtr(rec.AnswersReleasedAt),
					},
					AfterSnapshot: map[string]any{
						"answerReleasePolicy": NormalizeAnswerReleasePolicy(rec.AnswerReleasePolicy),
						"answersReleasedAt":   repository.FormatISO(now),
					},
				}); err != nil {
					return err
				}
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	updated, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	return s.formatAssignmentForUser(*updated, teacher, ""), nil
}

// ==================== Bulk Objective Regrade (Preview + Execute) ====================

type RegradeSubmissionRow struct {
	SubmissionID       string
	StudentID          string
	StudentName        string
	StudentNameEn      string
	Status             string
	IsLate             bool
	AnswersJSON        string
	OldScore           *float64
	OldAutoObjScore    *float64
	OldFeedback        *string
	OldQuestionScores  *string
	OldAutoSummaryJSON *string
}

type RegradePreviewItem struct {
	SubmissionID      string   `json:"submissionId"`
	StudentID         string   `json:"studentId"`
	StudentName       string   `json:"studentName"`
	StudentNameEn     string   `json:"studentNameEn"`
	Status            string   `json:"status"`
	OldScore          *float64 `json:"oldScore"`
	NewScore          *float64 `json:"newScore"`
	Delta             float64  `json:"delta"`
	OldObjectiveScore *float64 `json:"oldObjectiveScore"`
	NewObjectiveScore *float64 `json:"newObjectiveScore"`
	Changed           bool     `json:"changed"`
}

type computedRegradePlanItem struct {
	Preview            RegradePreviewItem
	NextScore          *float64
	NextFeedback       *string
	NextLatePenalty    float64
	NextAutoObjScore   *float64
	NextAutoSummary    *string
	NextQuestionScores *string
}

type RegradeSummaryResult struct {
	AssignmentID     string               `json:"assignmentId"`
	TotalSubmissions int                  `json:"totalSubmissions"`
	AffectedCount    int                  `json:"affectedCount"`
	AverageDelta     float64              `json:"averageDelta"`
	Executed         bool                 `json:"executed"`
	Items            []RegradePreviewItem `json:"items"`
}

// ComputeRegradePlan computes deterministic per-submission regrade outcomes without mutating state.
// Subjective manual scores & comments are strictly preserved in mixed assignments.
func ComputeRegradePlan(
	rec repository.AssignmentRecord,
	questions []AssignmentQuestion,
	rows []RegradeSubmissionRow,
) ([]computedRegradePlanItem, RegradeSummaryResult) {
	plan := make([]computedRegradePlanItem, 0, len(rows))
	affectedCount := 0
	deltaSum := 0.0
	deltaCount := 0

	objQuestionIDs := make(map[string]struct{}, len(questions))
	for _, q := range questions {
		if IsObjectiveAssignmentQuestion(q) {
			objQuestionIDs[q.ID] = struct{}{}
		}
	}

	for _, row := range rows {
		var rawAnswers []map[string]any
		if !isTrivialJSONArray(row.AnswersJSON) {
			_ = json.Unmarshal([]byte(row.AnswersJSON), &rawAnswers)
		}
		_, ansByQID, _ := ResolveSubmissionAnswers(rawAnswers, nil)
		evalRes := EvaluateObjectiveQuestionsWithPolicy(questions, ansByQID, rec.MaxScore, rec.MultiSelectScoring)

		// Preserve previous BKT recorded flag if present.
		if evalRes.AutoSummary != nil && row.OldAutoSummaryJSON != nil && strings.TrimSpace(*row.OldAutoSummaryJSON) != "" {
			var prevSummary AutoObjectiveSummary
			if err := json.Unmarshal([]byte(*row.OldAutoSummaryJSON), &prevSummary); err == nil {
				evalRes.AutoSummary.BKTRecorded = prevSummary.BKTRecorded
			}
		}

		// Parse existing question_scores_json to preserve subjective scores & all comments.
		var prevQScores []QuestionScoreItem
		if !isTrivialJSONArrayPtr(row.OldQuestionScores) {
			_ = json.Unmarshal([]byte(*row.OldQuestionScores), &prevQScores)
		}
		prevByQID := make(map[string]QuestionScoreItem, len(prevQScores))
		for _, item := range prevQScores {
			if qid := strings.TrimSpace(item.QuestionID); qid != "" {
				prevByQID[qid] = item
			}
		}

		newObjByQID := make(map[string]QuestionScoreItem, len(evalRes.QuestionScores))
		for _, item := range evalRes.QuestionScores {
			if prev, ok := prevByQID[item.QuestionID]; ok && strings.TrimSpace(prev.Comment) != "" {
				item.Comment = prev.Comment
			}
			newObjByQID[item.QuestionID] = item
		}

		// Merge question scores: fresh auto-graded scores for objective questions,
		// strictly preserved manual scores & comments for subjective questions.
		mergedQScores := make([]QuestionScoreItem, 0, len(questions))
		seenQIDs := make(map[string]struct{}, len(questions))
		subjectiveSum := 0.0
		hasSubjectiveScore := false
		for _, q := range questions {
			seenQIDs[q.ID] = struct{}{}
			if _, isObj := objQuestionIDs[q.ID]; isObj {
				if objItem, ok := newObjByQID[q.ID]; ok {
					mergedQScores = append(mergedQScores, objItem)
				}
			} else if prevSubj, ok := prevByQID[q.ID]; ok {
				mergedQScores = append(mergedQScores, prevSubj)
				subjectiveSum += prevSubj.Score
				hasSubjectiveScore = true
			}
		}
		// Keep any extra legacy subjective items not present in questions list.
		for _, prev := range prevQScores {
			qid := strings.TrimSpace(prev.QuestionID)
			if qid == "" {
				continue
			}
			if _, seen := seenQIDs[qid]; seen {
				continue
			}
			if _, isObj := objQuestionIDs[qid]; !isObj {
				mergedQScores = append(mergedQScores, prev)
				subjectiveSum += prev.Score
				hasSubjectiveScore = true
			}
		}

		nextScore := row.OldScore
		nextFeedback := row.OldFeedback
		nextLatePenalty := 0.0

		if evalRes.AllObjective && evalRes.FinalAutoScore != nil {
			adjusted, penalty := computeLatePenalty(*evalRes.FinalAutoScore, rec, row.IsLate)
			nextScore = &adjusted
			nextLatePenalty = penalty
			nextFeedback = evalRes.FinalAutoFeedback
		} else if !evalRes.AllObjective && row.Status == "graded" && evalRes.AutoObjectiveScore != nil {
			var rawTotal float64
			if hasSubjectiveScore {
				rawTotal = *evalRes.AutoObjectiveScore + subjectiveSum
			} else if row.OldScore != nil {
				oldObj := 0.0
				if row.OldAutoObjScore != nil {
					oldObj = *row.OldAutoObjScore
				}
				rawTotal = *row.OldScore - oldObj + *evalRes.AutoObjectiveScore
			} else {
				rawTotal = *evalRes.AutoObjectiveScore
			}
			if rawTotal < 0 {
				rawTotal = 0
			}
			if rec.MaxScore > 0 && rawTotal > float64(rec.MaxScore) {
				rawTotal = float64(rec.MaxScore)
			}
			rawTotal = math.Round(rawTotal*100) / 100
			adjusted, penalty := computeLatePenalty(rawTotal, rec, row.IsLate)
			nextScore = &adjusted
			nextLatePenalty = penalty
		}

		var autoSummaryJSON *string
		if evalRes.AutoSummary != nil {
			if b, err := json.Marshal(evalRes.AutoSummary); err == nil {
				s := string(b)
				autoSummaryJSON = &s
			}
		}
		var qScoresJSON *string
		if len(mergedQScores) > 0 {
			if b, err := json.Marshal(mergedQScores); err == nil {
				s := string(b)
				qScoresJSON = &s
			}
		}

		delta := 0.0
		scoreChanged := false
		if row.OldScore != nil && nextScore != nil {
			delta = math.Round((*nextScore-*row.OldScore)*100) / 100
			if math.Abs(delta) >= 0.005 {
				scoreChanged = true
			}
		} else if (row.OldScore == nil) != (nextScore == nil) {
			scoreChanged = true
			if nextScore != nil {
				delta = math.Round(*nextScore*100) / 100
			}
		}

		objChanged := false
		if row.OldAutoObjScore != nil && evalRes.AutoObjectiveScore != nil {
			if math.Abs(*evalRes.AutoObjectiveScore-*row.OldAutoObjScore) >= 0.005 {
				objChanged = true
			}
		} else if (row.OldAutoObjScore == nil) != (evalRes.AutoObjectiveScore == nil) {
			objChanged = true
		}

		changed := scoreChanged || objChanged
		if changed {
			affectedCount++
		}
		if row.OldScore != nil && nextScore != nil {
			deltaSum += delta
			deltaCount++
		}

		preview := RegradePreviewItem{
			SubmissionID:      row.SubmissionID,
			StudentID:         row.StudentID,
			StudentName:       row.StudentName,
			StudentNameEn:     row.StudentNameEn,
			Status:            row.Status,
			OldScore:          row.OldScore,
			NewScore:          nextScore,
			Delta:             delta,
			OldObjectiveScore: row.OldAutoObjScore,
			NewObjectiveScore: evalRes.AutoObjectiveScore,
			Changed:           changed,
		}
		plan = append(plan, computedRegradePlanItem{
			Preview:            preview,
			NextScore:          nextScore,
			NextFeedback:       nextFeedback,
			NextLatePenalty:    nextLatePenalty,
			NextAutoObjScore:   evalRes.AutoObjectiveScore,
			NextAutoSummary:    autoSummaryJSON,
			NextQuestionScores: qScoresJSON,
		})
	}

	avgDelta := 0.0
	if deltaCount > 0 {
		avgDelta = math.Round((deltaSum/float64(deltaCount))*100) / 100
	}
	previewItems := make([]RegradePreviewItem, 0, len(plan))
	for _, p := range plan {
		previewItems = append(previewItems, p.Preview)
	}
	return plan, RegradeSummaryResult{
		AssignmentID:     rec.ID,
		TotalSubmissions: len(rows),
		AffectedCount:    affectedCount,
		AverageDelta:     avgDelta,
		Executed:         false,
		Items:            previewItems,
	}
}

func (s *AssignmentService) loadRegradeCandidates(ctx context.Context, assignmentID string) ([]RegradeSubmissionRow, error) {
	rows, err := s.repo.Pool().Query(
		ctx,
		`SELECT s.id, s.student_user_id, u.display_name, u.display_name_en,
		        s.status, COALESCE(s.is_late, FALSE), COALESCE(s.answers_json, '[]'),
		        s.score, s.auto_objective_score, s.feedback,
		        s.question_scores_json, s.auto_objective_summary_json
		 FROM submissions s
		 JOIN users u ON u.id = s.student_user_id
		 WHERE s.assignment_id = $1
		   AND s.status IN ('submitted', 'graded', 'late')
		 ORDER BY u.display_name ASC, s.id ASC`,
		assignmentID,
	)
	if err != nil {
		return nil, apierror.Internal("Failed to load submissions for regrade")
	}
	defer rows.Close()

	out := make([]RegradeSubmissionRow, 0)
	for rows.Next() {
		var r RegradeSubmissionRow
		if err := rows.Scan(
			&r.SubmissionID, &r.StudentID, &r.StudentName, &r.StudentNameEn,
			&r.Status, &r.IsLate, &r.AnswersJSON,
			&r.OldScore, &r.OldAutoObjScore, &r.OldFeedback,
			&r.OldQuestionScores, &r.OldAutoSummaryJSON,
		); err != nil {
			return nil, apierror.Internal("Failed to scan submission for regrade")
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

func (s *AssignmentService) PreviewRegradeAssignment(ctx context.Context, teacher *auth.AuthUser, assignmentID string) (*RegradeSummaryResult, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, rec.ClassID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
	}

	var questions []AssignmentQuestion
	if !isTrivialJSONArray(rec.QuestionsJSON) {
		_ = json.Unmarshal([]byte(rec.QuestionsJSON), &questions)
	}
	candidates, err := s.loadRegradeCandidates(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	_, summary := ComputeRegradePlan(*rec, questions, candidates)
	return &summary, nil
}

const regradeBulkBatchSize = 1000

func execRegradeSubmissionBatchUpdates(
	ctx context.Context,
	tx pgx.Tx,
	plan []computedRegradePlanItem,
) error {
	if len(plan) == 0 {
		return nil
	}

	// Sort a local copy by SubmissionID ascending to reduce concurrent row-lock deadlock risk
	// without altering the caller's plan or summary.Items order.
	ordered := make([]computedRegradePlanItem, len(plan))
	copy(ordered, plan)
	slices.SortFunc(ordered, func(a, b computedRegradePlanItem) int {
		return cmp.Compare(a.Preview.SubmissionID, b.Preview.SubmissionID)
	})

	for start := 0; start < len(ordered); start += regradeBulkBatchSize {
		end := min(start+regradeBulkBatchSize, len(ordered))
		chunk := ordered[start:end]

		ids := make([]string, len(chunk))
		scores := make([]*float64, len(chunk))
		feedbacks := make([]*string, len(chunk))
		autoObjScores := make([]*float64, len(chunk))
		autoSummaries := make([]*string, len(chunk))
		questionScores := make([]*string, len(chunk))
		latePenalties := make([]float64, len(chunk))

		for i, item := range chunk {
			ids[i] = item.Preview.SubmissionID
			scores[i] = item.NextScore
			feedbacks[i] = item.NextFeedback
			autoObjScores[i] = item.NextAutoObjScore
			autoSummaries[i] = item.NextAutoSummary
			questionScores[i] = item.NextQuestionScores
			latePenalties[i] = item.NextLatePenalty
		}

		if _, err := tx.Exec(
			ctx,
			`UPDATE submissions AS s
			 SET score = v.score,
			     feedback = COALESCE(v.feedback, s.feedback),
			     auto_objective_score = v.auto_objective_score,
			     auto_objective_summary_json = v.auto_objective_summary_json,
			     question_scores_json = COALESCE(v.question_scores_json, s.question_scores_json),
			     late_penalty_applied = CASE WHEN v.score IS NOT NULL THEN v.late_penalty_applied ELSE s.late_penalty_applied END
			 FROM UNNEST(
			     $1::text[],
			     $2::double precision[],
			     $3::text[],
			     $4::double precision[],
			     $5::text[],
			     $6::text[],
			     $7::double precision[]
			 ) AS v(
			     id,
			     score,
			     feedback,
			     auto_objective_score,
			     auto_objective_summary_json,
			     question_scores_json,
			     late_penalty_applied
			 )
			 WHERE s.id = v.id`,
			ids,
			scores,
			feedbacks,
			autoObjScores,
			autoSummaries,
			questionScores,
			latePenalties,
		); err != nil {
			return err
		}
	}

	return nil
}

func (s *AssignmentService) ExecuteRegradeAssignment(ctx context.Context, teacher *auth.AuthUser, assignmentID string) (*RegradeSummaryResult, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	owns, err := s.classRepo.IsTeacherOfClass(ctx, teacher, rec.ClassID)
	if err != nil || !owns {
		return nil, apierror.Forbidden("FORBIDDEN", "You do not manage this assignment")
	}

	var questions []AssignmentQuestion
	if !isTrivialJSONArray(rec.QuestionsJSON) {
		_ = json.Unmarshal([]byte(rec.QuestionsJSON), &questions)
	}
	candidates, err := s.loadRegradeCandidates(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	plan, summary := ComputeRegradePlan(*rec, questions, candidates)

	if err := repository.WithTxInternal(
		ctx,
		s.repo.Pool(),
		"Failed to start transaction for bulk regrade",
		"Failed to commit bulk regrade",
		func(tx pgx.Tx) error {
			if err := execRegradeSubmissionBatchUpdates(ctx, tx, plan); err != nil {
				return apierror.Internal("Failed to update submission during regrade")
			}

			if s.auditSvc != nil {
				if err := s.auditSvc.RecordTx(ctx, tx, AuditRecordInput{
					SchoolID:     teacher.SchoolID,
					ActorID:      teacher.ID,
					ActorRole:    teacher.Role,
					Action:       "assignment.regrade",
					ResourceType: "assignment",
					ResourceID:   assignmentID,
					BeforeSnapshot: map[string]any{
						"totalSubmissions":   summary.TotalSubmissions,
						"multiSelectScoring": NormalizeMultiSelectScoring(rec.MultiSelectScoring),
					},
					AfterSnapshot: map[string]any{
						"totalSubmissions": summary.TotalSubmissions,
						"affectedCount":    summary.AffectedCount,
						"averageDelta":     summary.AverageDelta,
					},
				}); err != nil {
					return err
				}
			}
			return nil
		},
	); err != nil {
		return nil, err
	}

	summary.Executed = true
	return &summary, nil
}

// ==================== Cloud Draft Sync ====================

type CloudDraftInput struct {
	AnswerText         string            `json:"answerText"`
	QuizAnswers        map[string]string `json:"quizAnswers"`
	AttachmentKey      *string           `json:"attachmentKey"`
	AttachmentKeys     []string          `json:"attachmentKeys"`
	FlaggedQuestionIDs []string          `json:"flaggedQuestionIds"`
}

type CloudDraftPayload struct {
	AnswerText         string            `json:"answerText"`
	QuizAnswers        map[string]string `json:"quizAnswers"`
	AttachmentKey      *string           `json:"attachmentKey"`
	AttachmentKeys     []string          `json:"attachmentKeys"`
	FlaggedQuestionIDs []string          `json:"flaggedQuestionIds"`
	SavedAt            string            `json:"savedAt"`
}

func parseCloudDraftJSON(raw *string, updatedAt *time.Time) *CloudDraftPayload {
	if raw == nil || strings.TrimSpace(*raw) == "" {
		return nil
	}
	var parsed CloudDraftPayload
	if err := json.Unmarshal([]byte(*raw), &parsed); err != nil {
		return nil
	}
	if parsed.QuizAnswers == nil {
		parsed.QuizAnswers = map[string]string{}
	}
	if parsed.FlaggedQuestionIDs == nil {
		parsed.FlaggedQuestionIDs = []string{}
	}
	if len(parsed.AttachmentKeys) > 0 {
		seen := make(map[string]struct{}, len(parsed.AttachmentKeys))
		cleaned := make([]string, 0, len(parsed.AttachmentKeys))
		for _, k := range parsed.AttachmentKeys {
			trimmed := strings.TrimSpace(k)
			if trimmed == "" {
				continue
			}
			if _, dup := seen[trimmed]; dup {
				continue
			}
			seen[trimmed] = struct{}{}
			cleaned = append(cleaned, trimmed)
		}
		parsed.AttachmentKeys = cleaned
	} else {
		parsed.AttachmentKeys = []string{}
	}
	if len(parsed.AttachmentKeys) == 0 && parsed.AttachmentKey != nil && strings.TrimSpace(*parsed.AttachmentKey) != "" {
		trimmed := strings.TrimSpace(*parsed.AttachmentKey)
		parsed.AttachmentKey = &trimmed
		parsed.AttachmentKeys = []string{trimmed}
	} else if len(parsed.AttachmentKeys) > 0 {
		first := parsed.AttachmentKeys[0]
		parsed.AttachmentKey = &first
	}
	if parsed.SavedAt == "" && updatedAt != nil {
		parsed.SavedAt = repository.FormatISO(*updatedAt)
	}
	return &parsed
}

// SaveSubmissionDraft persists a lightweight cloud draft on the student's submission record
// without changing the submission status or triggering grading.
func (s *AssignmentService) SaveSubmissionDraft(ctx context.Context, student *auth.AuthUser, assignmentID string, in CloudDraftInput) (map[string]any, error) {
	rec, err := s.repo.GetAssignmentByID(ctx, assignmentID)
	if err != nil {
		return nil, err
	}
	ok, err := s.classRepo.CanReadClass(ctx, student, rec.ClassID)
	if err != nil || !ok {
		return nil, apierror.Forbidden("FORBIDDEN", "You are not enrolled in this class")
	}
	if rec.Status == "closed" {
		return nil, apierror.BadRequest("ASSIGNMENT_CLOSED", "This assignment is closed")
	}
	if rec.Status == "draft" || (rec.PublishAt != nil && rec.PublishAt.After(time.Now().UTC())) {
		return nil, apierror.Forbidden("FORBIDDEN", "This assignment is not yet published")
	}
	if !isAssignmentVisibleToStudent(rec.TargetStudentIDsJSON, student.ID) {
		return nil, apierror.Forbidden("FORBIDDEN", "This assignment is not assigned to you")
	}

	var (
		existingSubID     string
		existingStatus    string
		existingStartedAt *time.Time
	)
	_ = s.repo.Pool().QueryRow(
		ctx,
		`SELECT id, status, started_at FROM submissions WHERE assignment_id = $1 AND student_user_id = $2 LIMIT 1`,
		assignmentID, student.ID,
	).Scan(&existingSubID, &existingStatus, &existingStartedAt)
	if existingStatus == "graded" {
		return nil, apierror.Conflict("ALREADY_GRADED", "Graded submissions cannot save drafts")
	}

	now := time.Now().UTC()
	effDue := s.resolveStudentEffectiveDueDate(ctx, *rec, student.ID)
	if _, lateErr := evaluateLateSubmissionPolicyForStudent(*rec, effDue, now); lateErr != nil {
		return nil, lateErr
	}
	if _, timeLimitErr := EvaluateTimeLimitPolicy(*rec, existingStartedAt, now); timeLimitErr != nil {
		return nil, timeLimitErr
	}

	validatedAttachmentKeys, validatedAttachmentKey, err := s.validateSubmissionAttachmentKeys(
		ctx,
		student,
		existingSubID,
		in.AttachmentKey,
		in.AttachmentKeys,
	)
	if err != nil {
		return nil, err
	}

	quizAns := in.QuizAnswers
	if quizAns == nil {
		quizAns = map[string]string{}
	}
	flagged := in.FlaggedQuestionIDs
	if flagged == nil {
		flagged = []string{}
	}
	payload := CloudDraftPayload{
		AnswerText:         in.AnswerText,
		QuizAnswers:        quizAns,
		AttachmentKey:      validatedAttachmentKey,
		AttachmentKeys:     validatedAttachmentKeys,
		FlaggedQuestionIDs: flagged,
		SavedAt:            repository.FormatISO(now),
	}
	rawJSON, err := json.Marshal(payload)
	if err != nil {
		return nil, apierror.Internal("Failed to serialize draft payload")
	}

	var subID string
	err = s.repo.Pool().QueryRow(
		ctx,
		`INSERT INTO submissions (
		   id, assignment_id, student_user_id, content, status, draft_answers_json, draft_updated_at
		 ) VALUES ($1, $2, $3, '', 'pending', $4, $5)
		 ON CONFLICT (assignment_id, student_user_id) DO UPDATE SET
		   draft_answers_json = EXCLUDED.draft_answers_json,
		   draft_updated_at = EXCLUDED.draft_updated_at
		 RETURNING id`,
		auth.NewID("sub", 10), assignmentID, student.ID, string(rawJSON), now,
	).Scan(&subID)
	if err != nil {
		return nil, apierror.Internal("Failed to save submission draft")
	}

	return map[string]any{
		"submissionId":   subID,
		"assignmentId":   assignmentID,
		"cloudDraft":     payload,
		"draftUpdatedAt": repository.FormatISO(now),
	}, nil
}
