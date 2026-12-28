package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"mime/multipart"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

const (
	VoiceTranscriptStatusNone      = "none"
	VoiceTranscriptStatusPending   = "pending"
	VoiceTranscriptStatusCompleted = "completed"
	VoiceTranscriptStatusFailed    = "failed"
	VoiceTranscriptStatusSkipped   = "skipped"

	maxVoiceTranscriptRunes   = 2000
	maxVoiceTranscriptErrLen  = 300
	maxVoiceAudioReadBytes    = 10 * 1024 * 1024 // 10 MB
	defaultVoiceMaxConcurrent = 4
)

// AudioTranscriber abstracts pluggable speech-to-text providers (e.g. OpenAI Whisper-compatible HTTP endpoint).
type AudioTranscriber interface {
	Transcribe(ctx context.Context, audioBytes []byte, mimeType, filename, language string) (string, error)
}

// HTTPWhisperTranscriber calls an OpenAI-compatible /audio/transcriptions multipart endpoint.
type HTTPWhisperTranscriber struct {
	Endpoint string
	APIKey   string
	Model    string
	Client   *http.Client
}

// Transcribe uploads audio bytes as multipart/form-data and extracts the transcribed text.
func (t *HTTPWhisperTranscriber) Transcribe(ctx context.Context, audioBytes []byte, mimeType, filename, language string) (string, error) {
	if t == nil || strings.TrimSpace(t.Endpoint) == "" || strings.TrimSpace(t.APIKey) == "" {
		return "", errors.New("voice transcription service is not configured")
	}
	if len(audioBytes) == 0 {
		return "", errors.New("empty audio payload")
	}
	if strings.TrimSpace(filename) == "" {
		filename = "voice_feedback" + audioExtensionForMIME(mimeType)
	}
	model := strings.TrimSpace(t.Model)
	if model == "" {
		model = config.DefaultVoiceTranscriptionModel
	}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", filepath.Base(filename))
	if err != nil {
		return "", fmt.Errorf("create multipart file field: %w", err)
	}
	if _, err := part.Write(audioBytes); err != nil {
		return "", fmt.Errorf("write audio bytes: %w", err)
	}
	if err := writer.WriteField("model", model); err != nil {
		return "", fmt.Errorf("write model field: %w", err)
	}
	if strings.TrimSpace(language) != "" {
		_ = writer.WriteField("language", strings.TrimSpace(language))
	}
	if err := writer.Close(); err != nil {
		return "", fmt.Errorf("close multipart writer: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimSpace(t.Endpoint), &body)
	if err != nil {
		return "", fmt.Errorf("create transcription request: %w", err)
	}
	req.Header.Set("Content-Type", writer.FormDataContentType())
	req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(t.APIKey))

	client := t.Client
	if client == nil {
		client = &http.Client{Timeout: config.DefaultVoiceTranscriptionTimeout}
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", fmt.Errorf("transcription request failed: %w", err)
	}
	defer resp.Body.Close()

	respBody, err := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
	if err != nil {
		return "", fmt.Errorf("read transcription response: %w", err)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("transcription upstream returned HTTP %d: %s", resp.StatusCode, textutil.TruncateRunes(strings.TrimSpace(string(respBody)), 160))
	}

	var parsed struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(respBody, &parsed); err != nil {
		return "", fmt.Errorf("decode transcription response: %w", err)
	}
	return strings.TrimSpace(parsed.Text), nil
}

func audioExtensionForMIME(mimeType string) string {
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "audio/mpeg", "audio/mp3":
		return ".mp3"
	case "audio/mp4", "audio/m4a", "audio/x-m4a":
		return ".m4a"
	case "audio/ogg":
		return ".ogg"
	case "audio/wav", "audio/x-wav":
		return ".wav"
	default:
		return ".webm"
	}
}

// VoiceTranscriptionTarget 表示异步转写落库目标（批改提交语音评语或家校语音消息）。
type VoiceTranscriptionTarget struct {
	Kind      string // "submission" | "home_school_message"
	RecordID  string
	SchoolID  string
	ClassID   string
	StudentID string
	AudioKey  string
	MimeType  string
	ActorRole string
	ActorID   string
}

// VoiceTranscriptionStore 抽象语音转写状态与结果持久化，便于单元测试注入内存替身。
type VoiceTranscriptionStore interface {
	UpdateSubmissionVoiceTranscript(ctx context.Context, submissionID, status string, transcript, errMsg *string, transcribedAt *time.Time) error
	UpdateMessageAudioTranscript(ctx context.Context, messageID, status string, transcript, errMsg *string, transcribedAt *time.Time) error
	LookupStudentAndClassNames(ctx context.Context, schoolID, studentID, classID string) (studentNames []string, classNames []string)
}

type pgVoiceTranscriptionStore struct {
	pool *pgxpool.Pool
}

func (s *pgVoiceTranscriptionStore) UpdateSubmissionVoiceTranscript(
	ctx context.Context,
	submissionID, status string,
	transcript, errMsg *string,
	transcribedAt *time.Time,
) error {
	if s == nil || s.pool == nil {
		return nil
	}
	_, err := s.pool.Exec(
		ctx,
		`UPDATE submissions
		 SET voice_feedback_transcript_status = $1,
		     voice_feedback_transcript = COALESCE($2, voice_feedback_transcript),
		     voice_feedback_transcript_error = $3,
		     voice_feedback_transcribed_at = COALESCE($4, voice_feedback_transcribed_at)
		 WHERE id = $5`,
		status, transcript, errMsg, transcribedAt, submissionID,
	)
	return err
}

func (s *pgVoiceTranscriptionStore) UpdateMessageAudioTranscript(
	ctx context.Context,
	messageID, status string,
	transcript, errMsg *string,
	transcribedAt *time.Time,
) error {
	if s == nil || s.pool == nil {
		return nil
	}
	_, err := s.pool.Exec(
		ctx,
		`UPDATE home_school_messages
		 SET audio_transcript_status = $1,
		     audio_transcript = COALESCE($2, audio_transcript),
		     audio_transcript_error = $3,
		     audio_transcribed_at = COALESCE($4, audio_transcribed_at)
		 WHERE id = $5`,
		status, transcript, errMsg, transcribedAt, messageID,
	)
	return err
}

func (s *pgVoiceTranscriptionStore) LookupStudentAndClassNames(
	ctx context.Context,
	schoolID, studentID, classID string,
) ([]string, []string) {
	if s == nil || s.pool == nil {
		return nil, nil
	}
	var studentNames, classNames []string
	if strings.TrimSpace(studentID) != "" {
		var zh, en string
		if err := s.pool.QueryRow(
			ctx,
			`SELECT COALESCE(display_name, ''), COALESCE(display_name_en, '')
			 FROM users
			 WHERE id = $1 AND ($2 = '' OR school_id = $2)
			 LIMIT 1`,
			strings.TrimSpace(studentID), strings.TrimSpace(schoolID),
		).Scan(&zh, &en); err == nil {
			if t := strings.TrimSpace(zh); t != "" {
				studentNames = append(studentNames, t)
			}
			if t := strings.TrimSpace(en); t != "" {
				studentNames = append(studentNames, t)
			}
		}
	}
	if strings.TrimSpace(classID) != "" {
		var zh, en string
		if err := s.pool.QueryRow(
			ctx,
			`SELECT COALESCE(class_name, ''), COALESCE(class_name_en, '')
			 FROM grades_classes
			 WHERE id = $1 AND ($2 = '' OR school_id = $2)
			 LIMIT 1`,
			strings.TrimSpace(classID), strings.TrimSpace(schoolID),
		).Scan(&zh, &en); err == nil {
			if t := strings.TrimSpace(zh); t != "" {
				classNames = append(classNames, t)
			}
			if t := strings.TrimSpace(en); t != "" {
				classNames = append(classNames, t)
			}
		}
	}
	return studentNames, classNames
}

// VoiceTranscriptionService 管理语音评语与家校语音消息的异步转写、安全护栏与 PII 脱敏落库。
// 未配置或停用时自动平滑降级为 skipped，绝不阻塞批改与发信主流程。
type VoiceTranscriptionService struct {
	cfg           config.VoiceTranscriptionConfig
	store         VoiceTranscriptionStore
	blobStore     storage.Store
	transcriber   AudioTranscriber
	errorRecorder observability.ErrorRecorder

	sem         chan struct{}
	lifecycleMu sync.Mutex
	closed      bool
	bgCtx       context.Context
	bgCancel    context.CancelFunc
	wg          sync.WaitGroup
}

// NewVoiceTranscriptionService 构造异步语音转写服务。
func NewVoiceTranscriptionService(
	cfg config.VoiceTranscriptionConfig,
	pool *pgxpool.Pool,
	blobStore storage.Store,
) *VoiceTranscriptionService {
	bgCtx, bgCancel := context.WithCancel(context.Background())
	var transcriber AudioTranscriber
	if cfg.IsConfigured() {
		timeout := cfg.Timeout
		if timeout <= 0 {
			timeout = config.DefaultVoiceTranscriptionTimeout
		}
		transcriber = &HTTPWhisperTranscriber{
			Endpoint: cfg.Endpoint,
			APIKey:   cfg.APIKey,
			Model:    cfg.Model,
			Client:   &http.Client{Timeout: timeout},
		}
	}
	var txStore VoiceTranscriptionStore
	if pool != nil {
		txStore = &pgVoiceTranscriptionStore{pool: pool}
	}
	return &VoiceTranscriptionService{
		cfg:         cfg,
		store:       txStore,
		blobStore:   blobStore,
		transcriber: transcriber,
		sem:         make(chan struct{}, defaultVoiceMaxConcurrent),
		bgCtx:       bgCtx,
		bgCancel:    bgCancel,
	}
}

// SetErrorRecorder 注册后台协程异常观测记录器。
func (s *VoiceTranscriptionService) SetErrorRecorder(r observability.ErrorRecorder) {
	if s != nil {
		s.errorRecorder = r
	}
}

// SetTranscriber 允许测试或调用方注入自定义语音转写适配器。
func (s *VoiceTranscriptionService) SetTranscriber(t AudioTranscriber) {
	if s != nil {
		s.transcriber = t
	}
}

// SetStore 允许测试注入自定义持久化替身。
func (s *VoiceTranscriptionService) SetStore(st VoiceTranscriptionStore) {
	if s != nil {
		s.store = st
	}
}

// IsEnabledAndReady 返回服务是否已开启且具备可用的转写器与对象存储。
func (s *VoiceTranscriptionService) IsEnabledAndReady() bool {
	if s == nil {
		return false
	}
	return s.cfg.Enabled && s.transcriber != nil && s.blobStore != nil
}

// Shutdown 优雅等待在途语音转写任务退出。
func (s *VoiceTranscriptionService) Shutdown(ctx context.Context) error {
	if s == nil {
		return nil
	}
	s.lifecycleMu.Lock()
	s.closed = true
	cancel := s.bgCancel
	s.lifecycleMu.Unlock()

	if cancel != nil {
		cancel()
	}
	done := make(chan struct{})
	go func() {
		s.wg.Wait()
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// EnqueueSubmissionVoiceFeedback 在批改提交保存语音评语后异步触发转写。
func (s *VoiceTranscriptionService) EnqueueSubmissionVoiceFeedback(
	reqCtx context.Context,
	actor *auth.AuthUser,
	submissionID, schoolID, classID, studentID, audioKey, mimeType string,
) {
	if s == nil || strings.TrimSpace(submissionID) == "" || strings.TrimSpace(audioKey) == "" {
		return
	}
	actorID, actorRole := "", "teacher"
	if actor != nil {
		actorID = actor.ID
		if strings.TrimSpace(actor.Role) != "" {
			actorRole = actor.Role
		}
	}
	s.enqueue(reqCtx, VoiceTranscriptionTarget{
		Kind:      "submission",
		RecordID:  strings.TrimSpace(submissionID),
		SchoolID:  strings.TrimSpace(schoolID),
		ClassID:   strings.TrimSpace(classID),
		StudentID: strings.TrimSpace(studentID),
		AudioKey:  strings.TrimSpace(audioKey),
		MimeType:  strings.TrimSpace(mimeType),
		ActorID:   actorID,
		ActorRole: actorRole,
	})
}

// EnqueueHomeSchoolAudioMessage 在家校语音消息发送后异步触发转写。
func (s *VoiceTranscriptionService) EnqueueHomeSchoolAudioMessage(
	reqCtx context.Context,
	actor *auth.AuthUser,
	messageID, schoolID, classID, studentID, audioKey, mimeType string,
) {
	if s == nil || strings.TrimSpace(messageID) == "" || strings.TrimSpace(audioKey) == "" {
		return
	}
	actorID, actorRole := "", "teacher"
	if actor != nil {
		actorID = actor.ID
		if strings.TrimSpace(actor.Role) != "" {
			actorRole = actor.Role
		}
	}
	s.enqueue(reqCtx, VoiceTranscriptionTarget{
		Kind:      "home_school_message",
		RecordID:  strings.TrimSpace(messageID),
		SchoolID:  strings.TrimSpace(schoolID),
		ClassID:   strings.TrimSpace(classID),
		StudentID: strings.TrimSpace(studentID),
		AudioKey:  strings.TrimSpace(audioKey),
		MimeType:  strings.TrimSpace(mimeType),
		ActorID:   actorID,
		ActorRole: actorRole,
	})
}

func (s *VoiceTranscriptionService) enqueue(reqCtx context.Context, target VoiceTranscriptionTarget) {
	if !s.IsEnabledAndReady() {
		s.persistStatus(context.Background(), target, VoiceTranscriptStatusSkipped, nil, nil, nil)
		return
	}

	// Non-blocking concurrency admission: if saturated, degrade gracefully to skipped without blocking main flow.
	select {
	case s.sem <- struct{}{}:
	default:
		reason := "transcription_queue_saturated"
		s.persistStatus(context.Background(), target, VoiceTranscriptStatusSkipped, nil, &reason, nil)
		return
	}
	released := false
	releaseSlot := func() {
		if !released {
			released = true
			<-s.sem
		}
	}

	s.lifecycleMu.Lock()
	if s.closed {
		s.lifecycleMu.Unlock()
		releaseSlot()
		return
	}
	parentCtx := s.bgCtx
	if parentCtx == nil {
		parentCtx = context.Background()
	}
	s.wg.Add(1)
	s.lifecycleMu.Unlock()

	s.persistStatus(parentCtx, target, VoiceTranscriptStatusPending, nil, nil, nil)

	workerCtx := observability.WithRequestID(parentCtx, observability.RequestIDFromContext(reqCtx))
	observability.SafeGo(workerCtx, "voice_feedback_async_transcription", s.errorRecorder, func() {
		defer s.wg.Done()
		defer releaseSlot()
		s.processTarget(workerCtx, target)
	})
}

func (s *VoiceTranscriptionService) processTarget(parentCtx context.Context, target VoiceTranscriptionTarget) {
	timeout := s.cfg.Timeout
	if timeout <= 0 {
		timeout = config.DefaultVoiceTranscriptionTimeout
	}
	jobCtx, cancel := context.WithTimeout(parentCtx, timeout)
	defer cancel()

	// 1. Read audio bytes from storage (bounded).
	obj, err := s.blobStore.Get(jobCtx, target.AudioKey)
	if err != nil || obj == nil || len(obj.Body) == 0 {
		errText := "audio_object_unavailable"
		if err != nil {
			errText = textutil.TruncateRunes("audio_read_failed: "+err.Error(), maxVoiceTranscriptErrLen)
		}
		s.persistStatus(context.Background(), target, VoiceTranscriptStatusFailed, nil, &errText, nil)
		return
	}
	audioBytes := obj.Body
	if int64(len(audioBytes)) > maxVoiceAudioReadBytes {
		errText := "audio_exceeds_max_size"
		s.persistStatus(context.Background(), target, VoiceTranscriptStatusFailed, nil, &errText, nil)
		return
	}
	mimeType := target.MimeType
	if mimeType == "" {
		mimeType = obj.ContentType
	}
	filename := obj.Filename
	if strings.TrimSpace(filename) == "" {
		filename = filepath.Base(target.AudioKey)
	}

	// 2. Call pluggable speech-to-text transcriber.
	rawText, err := s.transcriber.Transcribe(jobCtx, audioBytes, mimeType, filename, "zh")
	if err != nil {
		slog.WarnContext(jobCtx, "voice_transcription_failed",
			slog.String("kind", target.Kind),
			slog.String("record_id", target.RecordID),
			slog.String("error", err.Error()),
		)
		errText := textutil.TruncateRunes(observability.RedactString(err.Error(), maxVoiceTranscriptErrLen), maxVoiceTranscriptErrLen)
		s.persistStatus(context.Background(), target, VoiceTranscriptStatusFailed, nil, &errText, nil)
		return
	}

	// 3. Apply minor safety guardrail + PII sanitization + untrusted delimiter neutralization.
	sanitized, blockedReason := s.sanitizeTranscript(jobCtx, target, rawText)
	if blockedReason != "" {
		s.persistStatus(context.Background(), target, VoiceTranscriptStatusFailed, nil, &blockedReason, nil)
		return
	}
	if sanitized == "" {
		reason := "empty_transcript"
		s.persistStatus(context.Background(), target, VoiceTranscriptStatusSkipped, nil, &reason, nil)
		return
	}

	now := time.Now().UTC()
	s.persistStatus(context.Background(), target, VoiceTranscriptStatusCompleted, &sanitized, nil, &now)
}

func (s *VoiceTranscriptionService) sanitizeTranscript(
	ctx context.Context,
	target VoiceTranscriptionTarget,
	rawText string,
) (string, string) {
	cleaned := strings.TrimSpace(textutil.SanitizeControlChars(rawText))
	if cleaned == "" {
		return "", ""
	}
	safety := EvaluateMinorSafetyInput(cleaned, target.ActorRole, "zh-CN")
	if safety.Blocked {
		logGuardrailAudit(ctx, target.ActorID, target.ActorRole, safety.Category, "block_voice_transcript_minor_safety", safety.RuleName)
		return "", "blocked_by_safety_guardrail"
	}

	pii := NewPIISanitizer()
	if s.store != nil {
		studentNames, classNames := s.store.LookupStudentAndClassNames(ctx, target.SchoolID, target.StudentID, target.ClassID)
		if len(studentNames) > 0 {
			pii.RegisterStudentName(studentNames...)
		}
		if len(classNames) > 0 {
			pii.RegisterClassName(classNames...)
		}
	}
	masked := sanitizeClassPromptTextWithPII(cleaned, pii)
	masked = textutil.EscapeUntrustedDelimiterTags(textutil.NeutralizePredictablePrefixes(masked))
	masked = textutil.TruncateRunesWithEllipsis(strings.TrimSpace(masked), maxVoiceTranscriptRunes)
	return masked, ""
}

func (s *VoiceTranscriptionService) persistStatus(
	ctx context.Context,
	target VoiceTranscriptionTarget,
	status string,
	transcript, errMsg *string,
	transcribedAt *time.Time,
) {
	if s == nil || s.store == nil {
		return
	}
	writeCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	var err error
	switch target.Kind {
	case "submission":
		err = s.store.UpdateSubmissionVoiceTranscript(writeCtx, target.RecordID, status, transcript, errMsg, transcribedAt)
	case "home_school_message":
		err = s.store.UpdateMessageAudioTranscript(writeCtx, target.RecordID, status, transcript, errMsg, transcribedAt)
	}
	if err != nil {
		slog.WarnContext(writeCtx, "voice_transcript_persist_failed",
			slog.String("kind", target.Kind),
			slog.String("record_id", target.RecordID),
			slog.String("status", status),
			slog.String("error", err.Error()),
		)
	}
}
