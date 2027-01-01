package service

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math"
	"mime/multipart"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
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

	voiceSTTCircuitBreakerKey           ai.ProviderID = "voice_stt"
	defaultVoiceResponseFormat                        = "verbose_json"
	voiceAudioEquivalentTokensPerSecond               = 25
	voiceEndpointSubmission                           = "voice.transcribe.submission"
	voiceEndpointMessage                              = "voice.transcribe.message"
)

// TranscriptionResult captures structured speech-to-text output and billing metadata.
type TranscriptionResult struct {
	Text            string
	DurationSeconds float64
	Model           string
	Provider        ai.ProviderID
	DurationGuessed bool
}

// AudioTranscriber abstracts pluggable speech-to-text providers (e.g. OpenAI Whisper-compatible HTTP endpoint).
type AudioTranscriber interface {
	Transcribe(ctx context.Context, audioBytes []byte, mimeType, filename, language string) (TranscriptionResult, error)
}

// HTTPWhisperTranscriber calls an OpenAI-compatible /audio/transcriptions multipart endpoint
// with unified retry/backoff (Retry-After + Full Jitter) and circuit-breaker protection.
type HTTPWhisperTranscriber struct {
	Endpoint       string
	APIKey         string
	Model          string
	Provider       ai.ProviderID
	ResponseFormat string
	Client         *http.Client
	RetryPolicy    *ai.RetryPolicy
	Breakers       *ai.CircuitBreakerManager
	BreakerKey     ai.ProviderID
}

func (t *HTTPWhisperTranscriber) resolveProvider() ai.ProviderID {
	if t != nil && t.Provider != "" {
		return t.Provider
	}
	if t != nil && strings.Contains(strings.ToLower(strings.TrimSpace(t.Endpoint)), "openai.com") {
		return ai.ProviderOpenAI
	}
	return ai.ProviderCustom
}

func (t *HTTPWhisperTranscriber) resolveBreakerKey() ai.ProviderID {
	if t != nil && t.BreakerKey != "" {
		return t.BreakerKey
	}
	return voiceSTTCircuitBreakerKey
}

func (t *HTTPWhisperTranscriber) resolveResponseFormat() string {
	if t != nil {
		if rf := strings.TrimSpace(t.ResponseFormat); rf != "" {
			return rf
		}
	}
	return defaultVoiceResponseFormat
}

// Transcribe uploads audio bytes as multipart/form-data and extracts structured transcript and duration metadata.
func (t *HTTPWhisperTranscriber) Transcribe(ctx context.Context, audioBytes []byte, mimeType, filename, language string) (TranscriptionResult, error) {
	if t == nil || strings.TrimSpace(t.Endpoint) == "" || strings.TrimSpace(t.APIKey) == "" {
		return TranscriptionResult{}, errors.New("voice transcription service is not configured")
	}
	if len(audioBytes) == 0 {
		return TranscriptionResult{}, errors.New("empty audio payload")
	}
	if strings.TrimSpace(filename) == "" {
		filename = "voice_feedback" + audioExtensionForMIME(mimeType)
	}
	model := strings.TrimSpace(t.Model)
	if model == "" {
		model = config.DefaultVoiceTranscriptionModel
	}
	provider := t.resolveProvider()
	endpoint := strings.TrimSpace(t.Endpoint)
	apiKey := strings.TrimSpace(t.APIKey)
	responseFormat := t.resolveResponseFormat()
	breakerKey := t.resolveBreakerKey()

	baseRes := TranscriptionResult{
		Model:    model,
		Provider: provider,
	}

	var isProbe bool
	if t.Breakers != nil {
		allowed, probe := t.Breakers.Allow(breakerKey)
		if !allowed {
			return baseRes, fmt.Errorf("voice_stt circuit breaker open for %s", breakerKey)
		}
		isProbe = probe
	}

	var body bytes.Buffer
	writer := multipart.NewWriter(&body)
	part, err := writer.CreateFormFile("file", filepath.Base(filename))
	if err != nil {
		if isProbe && t.Breakers != nil {
			t.Breakers.CancelProbe(breakerKey)
		}
		return baseRes, fmt.Errorf("create multipart file field: %w", err)
	}
	if _, err := part.Write(audioBytes); err != nil {
		if isProbe && t.Breakers != nil {
			t.Breakers.CancelProbe(breakerKey)
		}
		return baseRes, fmt.Errorf("write audio bytes: %w", err)
	}
	if err := writer.WriteField("model", model); err != nil {
		if isProbe && t.Breakers != nil {
			t.Breakers.CancelProbe(breakerKey)
		}
		return baseRes, fmt.Errorf("write model field: %w", err)
	}
	if err := writer.WriteField("response_format", responseFormat); err != nil {
		if isProbe && t.Breakers != nil {
			t.Breakers.CancelProbe(breakerKey)
		}
		return baseRes, fmt.Errorf("write response_format field: %w", err)
	}
	if strings.TrimSpace(language) != "" {
		_ = writer.WriteField("language", strings.TrimSpace(language))
	}
	if err := writer.Close(); err != nil {
		if isProbe && t.Breakers != nil {
			t.Breakers.CancelProbe(breakerKey)
		}
		return baseRes, fmt.Errorf("close multipart writer: %w", err)
	}
	payloadBytes := body.Bytes()
	contentType := writer.FormDataContentType()

	client := t.Client
	if client == nil {
		client = &http.Client{Timeout: config.DefaultVoiceTranscriptionTimeout}
	}
	policy := ai.NormalizeRetryPolicy(t.RetryPolicy)

	cancelProbeIfNeeded := func() {
		if isProbe && t.Breakers != nil {
			t.Breakers.CancelProbe(breakerKey)
		}
	}

	for attempt := 0; attempt <= policy.MaxRetries; attempt++ {
		if ctx != nil && ctx.Err() != nil {
			cancelProbeIfNeeded()
			return baseRes, ctx.Err()
		}

		req, err := http.NewRequestWithContext(ctx, http.MethodPost, endpoint, bytes.NewReader(payloadBytes))
		if err != nil {
			cancelProbeIfNeeded()
			return baseRes, fmt.Errorf("create transcription request: %s", ai.SanitizeSecret(err.Error(), apiKey))
		}
		req.Header.Set("Content-Type", contentType)
		req.Header.Set("Authorization", "Bearer "+apiKey)

		resp, sendErr := client.Do(req)
		if sendErr != nil {
			retryable := ai.IsRetryableError(sendErr)
			if attempt < policy.MaxRetries && (ctx == nil || ctx.Err() == nil) && retryable {
				delay := ai.ComputeRetryDelay(attempt, policy, 0, false)
				if waitErr := ai.SleepWithContext(ctx, delay); waitErr != nil {
					cancelProbeIfNeeded()
					return baseRes, waitErr
				}
				continue
			}
			sanitizedErr := ai.SanitizeSecret(sendErr.Error(), apiKey)
			if t.Breakers != nil {
				if retryable {
					t.Breakers.RecordFailure(breakerKey, sanitizedErr)
				} else if isProbe {
					t.Breakers.CancelProbe(breakerKey)
				}
			}
			if ctx != nil && ctx.Err() != nil {
				return baseRes, ctx.Err()
			}
			return baseRes, fmt.Errorf("transcription request failed: %s", sanitizedErr)
		}

		respBody, readErr := io.ReadAll(io.LimitReader(resp.Body, 256*1024))
		_ = resp.Body.Close()
		if readErr != nil {
			retryable := ai.IsRetryableError(readErr)
			if attempt < policy.MaxRetries && (ctx == nil || ctx.Err() == nil) && retryable {
				delay := ai.ComputeRetryDelay(attempt, policy, 0, false)
				if waitErr := ai.SleepWithContext(ctx, delay); waitErr != nil {
					cancelProbeIfNeeded()
					return baseRes, waitErr
				}
				continue
			}
			sanitizedErr := ai.SanitizeSecret(readErr.Error(), apiKey)
			if t.Breakers != nil {
				if retryable {
					t.Breakers.RecordFailure(breakerKey, sanitizedErr)
				} else if isProbe {
					t.Breakers.CancelProbe(breakerKey)
				}
			}
			if ctx != nil && ctx.Err() != nil {
				return baseRes, ctx.Err()
			}
			return baseRes, fmt.Errorf("read transcription response: %s", sanitizedErr)
		}

		if resp.StatusCode < 200 || resp.StatusCode >= 300 {
			retryAfter, hasRetryAfter := ai.ParseRetryAfter(resp.Header.Get("Retry-After"), time.Now())
			httpErr := &ai.UpstreamHTTPError{
				Label:         "voice_stt",
				StatusCode:    resp.StatusCode,
				BodySnippet:   textutil.TruncateRunes(strings.TrimSpace(ai.SanitizeSecret(string(respBody), apiKey)), 160),
				RetryAfter:    retryAfter,
				HasRetryAfter: hasRetryAfter,
			}
			if attempt < policy.MaxRetries && (ctx == nil || ctx.Err() == nil) && ai.IsRetryableError(httpErr) {
				delay := ai.ComputeRetryDelay(attempt, policy, httpErr.RetryAfter, httpErr.HasRetryAfter)
				if waitErr := ai.SleepWithContext(ctx, delay); waitErr != nil {
					cancelProbeIfNeeded()
					return baseRes, waitErr
				}
				continue
			}
			if t.Breakers != nil {
				if httpErr.IsRetryable() {
					t.Breakers.RecordFailure(breakerKey, httpErr.Error())
				} else if isProbe {
					t.Breakers.CancelProbe(breakerKey)
				}
			}
			return baseRes, httpErr
		}

		var parsed struct {
			Text     string  `json:"text"`
			Duration float64 `json:"duration"`
		}
		if err := json.Unmarshal(respBody, &parsed); err != nil {
			cancelProbeIfNeeded()
			return baseRes, fmt.Errorf("decode transcription response: %w", err)
		}
		if t.Breakers != nil {
			t.Breakers.RecordSuccess(breakerKey)
		}

		duration := parsed.Duration
		durationGuessed := false
		if math.IsNaN(duration) || math.IsInf(duration, 0) || duration <= 0 {
			duration = estimateAudioDurationSeconds(len(audioBytes), mimeType)
			durationGuessed = true
		}

		return TranscriptionResult{
			Text:            strings.TrimSpace(parsed.Text),
			DurationSeconds: duration,
			Model:           model,
			Provider:        provider,
			DurationGuessed: durationGuessed,
		}, nil
	}

	cancelProbeIfNeeded()
	return baseRes, errors.New("transcription request failed after retries")
}

func estimateAudioDurationSeconds(byteLen int, mimeType string) float64 {
	if byteLen <= 0 {
		return 1
	}
	var bytesPerSecond float64
	switch strings.ToLower(strings.TrimSpace(mimeType)) {
	case "audio/wav", "audio/x-wav":
		bytesPerSecond = 32_000 // ~256 kbps (16kHz 16-bit mono PCM)
	case "audio/mpeg", "audio/mp3":
		bytesPerSecond = 16_000 // ~128 kbps
	case "audio/mp4", "audio/m4a", "audio/x-m4a":
		bytesPerSecond = 12_000 // ~96 kbps AAC
	default:
		bytesPerSecond = 8_000 // ~64 kbps Opus/WebM/OGG voice
	}
	secs := float64(byteLen) / bytesPerSecond
	if secs < 1 {
		return 1
	}
	return secs
}

func audioDurationToEquivalentTokens(durationSeconds float64) int {
	billedSeconds := 1
	if !math.IsNaN(durationSeconds) && !math.IsInf(durationSeconds, 0) && durationSeconds > 0 {
		if ceiled := int(math.Ceil(durationSeconds)); ceiled > billedSeconds {
			billedSeconds = ceiled
		}
	}
	return billedSeconds * voiceAudioEquivalentTokensPerSecond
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
	IsDemo    bool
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

// VoiceTranscriptionService 管理语音评语与家校语音消息的异步转写、后台治理准入、安全护栏、用量计量与 PII 脱敏落库。
// 未配置、停用或配额受限时自动平滑降级为 skipped，绝不阻塞批改与发信主流程。
type VoiceTranscriptionService struct {
	cfg                 config.VoiceTranscriptionConfig
	store               VoiceTranscriptionStore
	blobStore           storage.Store
	transcriber         AudioTranscriber
	errorRecorder       observability.ErrorRecorder
	admissionController func(ctx context.Context, schoolID, userID, role string, isDemo bool) (release func(), forceMock bool, err error)
	usageHook           ai.UsageHook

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
		retryPolicy := ai.DefaultRetryPolicyFromEnv()
		transcriber = &HTTPWhisperTranscriber{
			Endpoint:       cfg.Endpoint,
			APIKey:         cfg.APIKey,
			Model:          cfg.Model,
			ResponseFormat: cfg.ResponseFormat,
			Client:         &http.Client{Timeout: timeout},
			RetryPolicy:    &retryPolicy,
			Breakers:       ai.NewCircuitBreakerManager(ai.DefaultCircuitBreakerConfigFromEnv()),
			BreakerKey:     voiceSTTCircuitBreakerKey,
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

// SetAdmissionController 注册统一 AI 后台治理准入控制器（如 AIGovernor.AcquireBackgroundAdmission）。
func (s *VoiceTranscriptionService) SetAdmissionController(
	fn func(ctx context.Context, schoolID, userID, role string, isDemo bool) (release func(), forceMock bool, err error),
) {
	if s != nil {
		s.admissionController = fn
	}
}

// SetUsageHook 注册统一 AI 用量计量钩子（如 AIMeteringService.UsageHook()）。
func (s *VoiceTranscriptionService) SetUsageHook(hook ai.UsageHook) {
	if s != nil {
		s.usageHook = hook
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
		IsDemo:    actor != nil && actor.IsDemo,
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
		IsDemo:    actor != nil && actor.IsDemo,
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

func voiceTranscriptionEndpoint(kind string) string {
	if kind == "submission" {
		return voiceEndpointSubmission
	}
	return voiceEndpointMessage
}

func demoMockTranscriptText(kind string) string {
	if kind == "submission" {
		return "【演示转写】这道题的解题思路比较清晰，建议继续巩固关键步骤并注意规范作答。"
	}
	return "【演示转写】家长您好，孩子近期课堂参与积极，建议在家每天坚持巩固基础练习。"
}

func (s *VoiceTranscriptionService) emitUsageEvent(ctx context.Context, ev ai.UsageEvent) {
	if s == nil || s.usageHook == nil {
		return
	}
	s.usageHook(ctx, ev)
}

func (s *VoiceTranscriptionService) processTarget(parentCtx context.Context, target VoiceTranscriptionTarget) {
	timeout := s.cfg.Timeout
	if timeout <= 0 {
		timeout = config.DefaultVoiceTranscriptionTimeout
	}
	jobCtx, cancel := context.WithTimeout(parentCtx, timeout)
	defer cancel()

	endpoint := voiceTranscriptionEndpoint(target.Kind)

	// 0. Unified background governance admission (school daily quota, concurrency, RPM/TPM & demo isolation).
	var forceMock bool
	if s.admissionController != nil {
		release, mockMode, admErr := s.admissionController(jobCtx, target.SchoolID, target.ActorID, target.ActorRole, target.IsDemo)
		if admErr != nil {
			slog.WarnContext(jobCtx, "voice_transcription_admission_denied",
				slog.String("kind", target.Kind),
				slog.String("record_id", target.RecordID),
				slog.String("school_id", target.SchoolID),
				slog.String("user_id", target.ActorID),
				slog.String("error", admErr.Error()),
			)
			reason := "quota_or_rate_limited"
			s.persistStatus(context.Background(), target, VoiceTranscriptStatusSkipped, nil, &reason, nil)
			return
		}
		if release != nil {
			defer release()
		}
		forceMock = mockMode
	}

	if forceMock {
		startedAt := time.Now()
		sanitized, blockedReason := s.sanitizeTranscript(jobCtx, target, demoMockTranscriptText(target.Kind))
		latencyMs := max(time.Since(startedAt).Milliseconds(), 1)
		s.emitUsageEvent(jobCtx, ai.UsageEvent{
			SchoolID:            target.SchoolID,
			UserID:              target.ActorID,
			Role:                target.ActorRole,
			Endpoint:            endpoint,
			Provider:            ai.ProviderMock,
			RequestedProvider:   ai.ProviderMock,
			Model:               "mock-voice-stt",
			Locale:              "zh-CN",
			KeySource:           ai.KeySourceMock,
			EstimatedCostMicros: 0,
			LatencyMs:           latencyMs,
			Status:              "success",
			LLMCallsCount:       1,
			CreatedAt:           time.Now().UTC(),
		})
		if blockedReason != "" {
			s.persistStatus(context.Background(), target, VoiceTranscriptStatusFailed, nil, &blockedReason, nil)
			return
		}
		now := time.Now().UTC()
		s.persistStatus(context.Background(), target, VoiceTranscriptStatusCompleted, &sanitized, nil, &now)
		return
	}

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
	startedAt := time.Now()
	res, err := s.transcriber.Transcribe(jobCtx, audioBytes, mimeType, filename, "zh")
	latencyMs := max(time.Since(startedAt).Milliseconds(), 1)

	model := strings.TrimSpace(res.Model)
	if model == "" {
		model = strings.TrimSpace(s.cfg.Model)
	}
	if model == "" {
		model = config.DefaultVoiceTranscriptionModel
	}
	provider := res.Provider
	if provider == "" {
		provider = ai.ProviderOpenAI
	}

	if err != nil {
		errText := textutil.TruncateRunes(observability.RedactString(err.Error(), maxVoiceTranscriptErrLen), maxVoiceTranscriptErrLen)
		s.emitUsageEvent(jobCtx, ai.UsageEvent{
			SchoolID:          target.SchoolID,
			UserID:            target.ActorID,
			Role:              target.ActorRole,
			Endpoint:          endpoint,
			Provider:          provider,
			RequestedProvider: provider,
			Model:             model,
			Locale:            "zh-CN",
			KeySource:         ai.KeySourcePlatform,
			LatencyMs:         latencyMs,
			Status:            "error",
			ErrorCode:         ai.ClassifyErrorCode(jobCtx, err),
			ErrorMessage:      errText,
			LLMCallsCount:     1,
			CreatedAt:         time.Now().UTC(),
		})
		slog.WarnContext(jobCtx, "voice_transcription_failed",
			slog.String("kind", target.Kind),
			slog.String("record_id", target.RecordID),
			slog.String("error", err.Error()),
		)
		s.persistStatus(context.Background(), target, VoiceTranscriptStatusFailed, nil, &errText, nil)
		return
	}

	costMicros, _ := ai.DefaultPricingCatalog().EstimateAudioCostMicrosContext(jobCtx, provider, model, res.DurationSeconds)
	eqTokens := audioDurationToEquivalentTokens(res.DurationSeconds)
	s.emitUsageEvent(jobCtx, ai.UsageEvent{
		SchoolID:            target.SchoolID,
		UserID:              target.ActorID,
		Role:                target.ActorRole,
		Endpoint:            endpoint,
		Provider:            provider,
		RequestedProvider:   provider,
		Model:               model,
		Locale:              "zh-CN",
		KeySource:           ai.KeySourcePlatform,
		PromptTokens:        eqTokens,
		TotalTokens:         eqTokens,
		EstimatedCostMicros: costMicros,
		LatencyMs:           latencyMs,
		IsEstimated:         res.DurationGuessed,
		Status:              "success",
		LLMCallsCount:       1,
		CreatedAt:           time.Now().UTC(),
	})

	// 3. Apply minor safety guardrail + PII sanitization + untrusted delimiter neutralization.
	sanitized, blockedReason := s.sanitizeTranscript(jobCtx, target, res.Text)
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
