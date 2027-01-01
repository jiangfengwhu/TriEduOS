package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestHTTPWhisperTranscriber_VerboseJSONAndDurationFallback(t *testing.T) {
	t.Run("verbose_json_exact_duration", func(t *testing.T) {
		var gotResponseFormat, gotModel, gotLang string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			if err := r.ParseMultipartForm(1 << 20); err != nil {
				t.Errorf("parse multipart failed: %v", err)
			}
			gotResponseFormat = r.FormValue("response_format")
			gotModel = r.FormValue("model")
			gotLang = r.FormValue("language")
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"text":"这道题的解题思路很清晰","duration":28.4}`))
		}))
		defer srv.Close()

		tr := &HTTPWhisperTranscriber{
			Endpoint: srv.URL,
			APIKey:   "sk-test-secret",
			Model:    "whisper-1",
			Provider: ai.ProviderOpenAI,
			Client:   srv.Client(),
		}
		res, err := tr.Transcribe(context.Background(), []byte("fake-audio-payload"), "audio/webm", "voice.webm", "zh")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if gotResponseFormat != "verbose_json" {
			t.Fatalf("expected response_format=verbose_json, got %q", gotResponseFormat)
		}
		if gotModel != "whisper-1" || gotLang != "zh" {
			t.Fatalf("unexpected multipart fields model=%q lang=%q", gotModel, gotLang)
		}
		if res.Text != "这道题的解题思路很清晰" {
			t.Fatalf("unexpected text: %q", res.Text)
		}
		if res.DurationSeconds != 28.4 || res.DurationGuessed {
			t.Fatalf("expected exact duration 28.4 (guessed=false), got %+v", res)
		}
		if res.Provider != ai.ProviderOpenAI || res.Model != "whisper-1" {
			t.Fatalf("unexpected provider/model: %+v", res)
		}
	})

	t.Run("missing_duration_falls_back_to_byte_estimate", func(t *testing.T) {
		var gotResponseFormat string
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			_ = r.ParseMultipartForm(1 << 20)
			gotResponseFormat = r.FormValue("response_format")
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"text":"兼容网关未返回时长"}`))
		}))
		defer srv.Close()

		tr := &HTTPWhisperTranscriber{
			Endpoint:       srv.URL,
			APIKey:         "sk-test-secret",
			Model:          "whisper-1",
			ResponseFormat: "json",
			Client:         srv.Client(),
		}
		// 32,000 bytes of audio/mpeg at ~16,000 B/s => ~2 seconds estimated
		audio := make([]byte, 32_000)
		res, err := tr.Transcribe(context.Background(), audio, "audio/mpeg", "voice.mp3", "zh")
		if err != nil {
			t.Fatalf("unexpected error: %v", err)
		}
		if gotResponseFormat != "json" {
			t.Fatalf("expected response_format=json, got %q", gotResponseFormat)
		}
		if !res.DurationGuessed {
			t.Fatalf("expected DurationGuessed=true when upstream omits duration, got %+v", res)
		}
		if res.DurationSeconds != 2.0 {
			t.Fatalf("expected estimated duration 2.0s for 32KB mp3, got %v", res.DurationSeconds)
		}
	})
}

func TestHTTPWhisperTranscriber_Retry429And503WithRetryAfter(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := attempts.Add(1)
		switch n {
		case 1:
			w.Header().Set("Retry-After", "0.01")
			w.WriteHeader(http.StatusTooManyRequests)
			_, _ = w.Write([]byte(`{"error":"rate limited"}`))
		case 2:
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":"upstream overloaded"}`))
		default:
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"text":"重试后成功转写","duration":15.2}`))
		}
	}))
	defer srv.Close()

	policy := ai.RetryPolicy{
		MaxRetries:  2,
		BaseBackoff: 5 * time.Millisecond,
		MaxBackoff:  25 * time.Millisecond,
	}
	breakers := ai.NewCircuitBreakerManager(ai.CircuitBreakerConfig{
		FailureThreshold: 3,
		Cooldown:         time.Minute,
	})
	tr := &HTTPWhisperTranscriber{
		Endpoint:    srv.URL,
		APIKey:      "sk-test-retry",
		Model:       "whisper-1",
		Provider:    ai.ProviderOpenAI,
		Client:      srv.Client(),
		RetryPolicy: &policy,
		Breakers:    breakers,
	}

	res, err := tr.Transcribe(context.Background(), []byte("audio-bytes"), "audio/webm", "voice.webm", "zh")
	if err != nil {
		t.Fatalf("expected retry to succeed, got error: %v", err)
	}
	if attempts.Load() != 3 {
		t.Fatalf("expected 3 HTTP attempts (429 -> 503 -> 200), got %d", attempts.Load())
	}
	if res.Text != "重试后成功转写" || res.DurationSeconds != 15.2 {
		t.Fatalf("unexpected transcription result: %+v", res)
	}
	if snap := breakers.Snapshot(voiceSTTCircuitBreakerKey); snap.State != ai.CircuitClosed || snap.ConsecutiveFailures != 0 {
		t.Fatalf("expected circuit breaker closed with 0 failures after recovery, got %+v", snap)
	}
}

func TestHTTPWhisperTranscriber_CircuitBreakerOpensOnConsecutive500s(t *testing.T) {
	var attempts atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attempts.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
		_, _ = w.Write([]byte(`{"error":"internal failure"}`))
	}))
	defer srv.Close()

	policy := ai.RetryPolicy{
		MaxRetries:  0,
		BaseBackoff: 1 * time.Millisecond,
		MaxBackoff:  5 * time.Millisecond,
	}
	breakers := ai.NewCircuitBreakerManager(ai.CircuitBreakerConfig{
		FailureThreshold: 2,
		Cooldown:         30 * time.Second,
	})
	tr := &HTTPWhisperTranscriber{
		Endpoint:    srv.URL,
		APIKey:      "sk-test-cb",
		Model:       "whisper-1",
		Client:      srv.Client(),
		RetryPolicy: &policy,
		Breakers:    breakers,
	}

	for i := range 2 {
		_, err := tr.Transcribe(context.Background(), []byte("audio-bytes"), "audio/webm", "voice.webm", "zh")
		if err == nil {
			t.Fatalf("call %d: expected HTTP 500 error", i+1)
		}
		var httpErr *ai.UpstreamHTTPError
		if !errors.As(err, &httpErr) || httpErr.StatusCode != http.StatusInternalServerError {
			t.Fatalf("call %d: expected *ai.UpstreamHTTPError(500), got %T %v", i+1, err, err)
		}
	}
	if attempts.Load() != 2 {
		t.Fatalf("expected 2 upstream calls before breaker opens, got %d", attempts.Load())
	}
	if snap := breakers.Snapshot(voiceSTTCircuitBreakerKey); snap.State != ai.CircuitOpen {
		t.Fatalf("expected circuit breaker state=open, got %+v", snap)
	}

	// 3rd call must fast-fail without hitting upstream HTTP server.
	_, err := tr.Transcribe(context.Background(), []byte("audio-bytes"), "audio/webm", "voice.webm", "zh")
	if err == nil || !strings.Contains(strings.ToLower(err.Error()), "circuit breaker") {
		t.Fatalf("expected circuit breaker open error, got %v", err)
	}
	if attempts.Load() != 2 {
		t.Fatalf("expected zero upstream calls while breaker is open, got %d", attempts.Load())
	}
	if code := ai.ClassifyErrorCode(context.Background(), err); code != "CIRCUIT_BREAKER_OPEN" {
		t.Fatalf("expected CIRCUIT_BREAKER_OPEN error code, got %q", code)
	}
}

func TestVoiceTranscriptionService_DemoForceMockZeroExternalRequests(t *testing.T) {
	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("failed to create local storage: %v", err)
	}
	audioKey := "homework/sch_demo/demo_voice.webm"
	if _, err := localStore.Put(context.Background(), audioKey, []byte("demo-audio"), "audio/webm", "demo_voice.webm"); err != nil {
		t.Fatalf("failed to put audio: %v", err)
	}

	var externalCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		externalCalls.Add(1)
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer srv.Close()

	storeFake := &fakeVoiceTranscriptionStore{}
	svc := NewVoiceTranscriptionService(config.VoiceTranscriptionConfig{
		Enabled:  true,
		Endpoint: srv.URL,
		APIKey:   "sk-demo-never-called",
		Model:    "whisper-1",
	}, nil, localStore)
	svc.SetStore(storeFake)

	var admissionSawDemo atomic.Bool
	var releasedCount atomic.Int32
	svc.SetAdmissionController(func(_ context.Context, _, _, _ string, isDemo bool) (func(), bool, error) {
		admissionSawDemo.Store(isDemo)
		return func() { releasedCount.Add(1) }, isDemo, nil
	})

	var eventsMu sync.Mutex
	var events []ai.UsageEvent
	svc.SetUsageHook(func(_ context.Context, ev ai.UsageEvent) {
		eventsMu.Lock()
		events = append(events, ev)
		eventsMu.Unlock()
	})

	demoParent := &auth.AuthUser{ID: "demo_p1", Role: "parent", SchoolID: "sch_demo", IsDemo: true}
	svc.EnqueueHomeSchoolAudioMessage(context.Background(), demoParent, "msg_demo_1", "sch_demo", "cls_1", "stu_1", audioKey, "audio/webm")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("shutdown failed: %v", err)
	}

	if externalCalls.Load() != 0 {
		t.Fatalf("expected 0 external HTTP requests for demo forceMock, got %d", externalCalls.Load())
	}
	if !admissionSawDemo.Load() {
		t.Fatalf("expected admission controller to receive isDemo=true")
	}
	if releasedCount.Load() != 1 {
		t.Fatalf("expected admission release to be called once, got %d", releasedCount.Load())
	}

	last, ok := storeFake.lastMessageUpdate()
	if !ok || last.Status != VoiceTranscriptStatusCompleted || !strings.Contains(last.Transcript, "演示转写") {
		t.Fatalf("expected completed mock transcript, got ok=%v rec=%+v", ok, last)
	}

	eventsMu.Lock()
	defer eventsMu.Unlock()
	if len(events) != 1 {
		t.Fatalf("expected 1 UsageEvent for demo mock transcription, got %d", len(events))
	}
	ev := events[0]
	if ev.KeySource != ai.KeySourceMock || ev.Provider != ai.ProviderMock || ev.EstimatedCostMicros != 0 {
		t.Fatalf("expected KeySourceMock & zero cost, got %+v", ev)
	}
	if ev.Endpoint != voiceEndpointMessage || ev.Status != "success" {
		t.Fatalf("unexpected endpoint/status: %+v", ev)
	}
}

func TestVoiceTranscriptionService_AdmissionDeniedSkipsWithReason(t *testing.T) {
	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("failed to create local storage: %v", err)
	}
	audioKey := "homework/sch_quota/voice.webm"
	if _, err := localStore.Put(context.Background(), audioKey, []byte("audio-bytes"), "audio/webm", "voice.webm"); err != nil {
		t.Fatalf("failed to put audio: %v", err)
	}

	var externalCalls atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		externalCalls.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer srv.Close()

	storeFake := &fakeVoiceTranscriptionStore{}
	svc := NewVoiceTranscriptionService(config.VoiceTranscriptionConfig{
		Enabled:  true,
		Endpoint: srv.URL,
		APIKey:   "sk-quota-test",
		Model:    "whisper-1",
	}, nil, localStore)
	svc.SetStore(storeFake)
	svc.SetAdmissionController(func(_ context.Context, _, _, _ string, _ bool) (func(), bool, error) {
		return nil, false, apierror.TooManyRequests("AI_DAILY_QUOTA_EXCEEDED", "daily quota exceeded")
	})

	var usageCount atomic.Int32
	svc.SetUsageHook(func(_ context.Context, _ ai.UsageEvent) {
		usageCount.Add(1)
	})

	teacher := &auth.AuthUser{ID: "t_quota", Role: "teacher", SchoolID: "sch_quota"}
	svc.EnqueueSubmissionVoiceFeedback(context.Background(), teacher, "sub_quota_1", "sch_quota", "cls_1", "stu_1", audioKey, "audio/webm")

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
	defer cancel()
	if err := svc.Shutdown(shutdownCtx); err != nil {
		t.Fatalf("shutdown failed: %v", err)
	}

	if externalCalls.Load() != 0 {
		t.Fatalf("expected 0 external calls when admission denied, got %d", externalCalls.Load())
	}
	if usageCount.Load() != 0 {
		t.Fatalf("expected 0 usage events when admission denied, got %d", usageCount.Load())
	}
	last, ok := storeFake.lastSubmissionUpdate()
	if !ok || last.Status != VoiceTranscriptStatusSkipped || last.ErrMsg != "quota_or_rate_limited" {
		t.Fatalf("expected status=skipped reason=quota_or_rate_limited, got ok=%v rec=%+v", ok, last)
	}
}

type recordingAIMeteringStore struct {
	*memAIMeteringStore
	evMu   sync.Mutex
	events []ai.UsageEvent
}

func (r *recordingAIMeteringStore) RecordUsageEvent(ctx context.Context, ev ai.UsageEvent) error {
	r.evMu.Lock()
	r.events = append(r.events, ev)
	r.evMu.Unlock()
	return r.memAIMeteringStore.RecordUsageEvent(ctx, ev)
}

func TestVoiceTranscriptionService_UsageMeteringSuccessAndFailure(t *testing.T) {
	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("failed to create local storage: %v", err)
	}
	audioKey := "homework/sch_meter/voice.webm"
	if _, err := localStore.Put(context.Background(), audioKey, []byte("audio-bytes-payload"), "audio/webm", "voice.webm"); err != nil {
		t.Fatalf("failed to put audio: %v", err)
	}

	t.Run("success_reports_audio_cost_and_aggregates_in_metering_service", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"text":     "作业完成很认真，计算步骤非常规范。",
				"duration": 30.0,
			})
		}))
		defer srv.Close()

		memStore := &recordingAIMeteringStore{memAIMeteringStore: newMemAIMeteringStore()}
		meteringSvc := NewAIMeteringService(memStore)
		defer func() {
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			_ = meteringSvc.Shutdown(ctx)
		}()

		storeFake := &fakeVoiceTranscriptionStore{}
		svc := NewVoiceTranscriptionService(config.VoiceTranscriptionConfig{
			Enabled:  true,
			Endpoint: srv.URL,
			APIKey:   "sk-meter-ok",
			Model:    "whisper-1",
		}, nil, localStore)
		svc.SetStore(storeFake)
		var released atomic.Int32
		doneCh := make(chan struct{}, 1)
		svc.SetAdmissionController(func(_ context.Context, _, _, _ string, _ bool) (func(), bool, error) {
			return func() {
				released.Add(1)
				select {
				case doneCh <- struct{}{}:
				default:
				}
			}, false, nil
		})
		svc.SetUsageHook(meteringSvc.UsageHook())

		teacher := &auth.AuthUser{ID: "t_meter", Role: "teacher", SchoolID: "sch_meter"}
		svc.EnqueueSubmissionVoiceFeedback(context.Background(), teacher, "sub_meter_1", "sch_meter", "cls_1", "stu_1", audioKey, "audio/webm")

		select {
		case <-doneCh:
		case <-time.After(3 * time.Second):
			t.Fatalf("timed out waiting for transcription job to finish")
		}

		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := svc.Shutdown(shutdownCtx); err != nil {
			t.Fatalf("voice svc shutdown failed: %v", err)
		}
		if err := meteringSvc.Flush(shutdownCtx); err != nil {
			t.Fatalf("metering flush failed: %v", err)
		}

		if released.Load() != 1 {
			t.Fatalf("expected admission release called once, got %d", released.Load())
		}
		last, ok := storeFake.lastSubmissionUpdate()
		if !ok || last.Status != VoiceTranscriptStatusCompleted {
			t.Fatalf("expected completed transcript, got ok=%v rec=%+v", ok, last)
		}

		memStore.evMu.Lock()
		recorded := append([]ai.UsageEvent(nil), memStore.events...)
		memStore.evMu.Unlock()
		if len(recorded) != 1 {
			t.Fatalf("expected 1 persisted UsageEvent, got %d", len(recorded))
		}
		ev := recorded[0]
		if ev.Endpoint != voiceEndpointSubmission {
			t.Fatalf("expected endpoint=%q, got %q", voiceEndpointSubmission, ev.Endpoint)
		}
		if ev.KeySource != ai.KeySourcePlatform || ev.Status != "success" {
			t.Fatalf("expected platform success event, got %+v", ev)
		}
		if ev.EstimatedCostMicros != 3_000 {
			t.Fatalf("expected EstimatedCostMicros=3000 for 30s whisper-1, got %d", ev.EstimatedCostMicros)
		}
		if ev.TotalTokens != 750 {
			t.Fatalf("expected TotalTokens=750 (30s * 25 tokens/s), got %d", ev.TotalTokens)
		}
		if ev.IsEstimated {
			t.Fatalf("expected IsEstimated=false when verbose_json returned exact duration")
		}
		memStore.mu.Lock()
		daily := memStore.dailyTokens["sch_meter|*"]
		memStore.mu.Unlock()
		if daily != 750 {
			t.Fatalf("expected school daily platform tokens=750, got %d", daily)
		}
	})

	t.Run("failure_reports_error_code_and_releases_admission", func(t *testing.T) {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			w.WriteHeader(http.StatusServiceUnavailable)
			_, _ = w.Write([]byte(`{"error":"service unavailable"}`))
		}))
		defer srv.Close()

		storeFake := &fakeVoiceTranscriptionStore{}
		svc := NewVoiceTranscriptionService(config.VoiceTranscriptionConfig{
			Enabled: true,
		}, nil, localStore)
		svc.SetStore(storeFake)
		zeroRetry := ai.RetryPolicy{MaxRetries: 0, BaseBackoff: time.Millisecond, MaxBackoff: time.Millisecond}
		svc.SetTranscriber(&HTTPWhisperTranscriber{
			Endpoint:    srv.URL,
			APIKey:      "sk-meter-fail",
			Model:       "whisper-1",
			Provider:    ai.ProviderOpenAI,
			Client:      srv.Client(),
			RetryPolicy: &zeroRetry,
		})

		var released atomic.Int32
		doneCh := make(chan struct{}, 1)
		svc.SetAdmissionController(func(_ context.Context, _, _, _ string, _ bool) (func(), bool, error) {
			return func() {
				released.Add(1)
				select {
				case doneCh <- struct{}{}:
				default:
				}
			}, false, nil
		})
		var eventsMu sync.Mutex
		var events []ai.UsageEvent
		svc.SetUsageHook(func(_ context.Context, ev ai.UsageEvent) {
			eventsMu.Lock()
			events = append(events, ev)
			eventsMu.Unlock()
		})

		parent := &auth.AuthUser{ID: "p_fail", Role: "parent", SchoolID: "sch_meter"}
		svc.EnqueueHomeSchoolAudioMessage(context.Background(), parent, "msg_fail_1", "sch_meter", "cls_1", "stu_1", audioKey, "audio/webm")

		select {
		case <-doneCh:
		case <-time.After(3 * time.Second):
			t.Fatalf("timed out waiting for failed transcription job to finish")
		}

		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := svc.Shutdown(shutdownCtx); err != nil {
			t.Fatalf("voice svc shutdown failed: %v", err)
		}

		if released.Load() != 1 {
			t.Fatalf("expected admission release called once on failure, got %d", released.Load())
		}
		last, ok := storeFake.lastMessageUpdate()
		if !ok || last.Status != VoiceTranscriptStatusFailed {
			t.Fatalf("expected failed status, got ok=%v rec=%+v", ok, last)
		}

		eventsMu.Lock()
		defer eventsMu.Unlock()
		if len(events) != 1 {
			t.Fatalf("expected 1 error UsageEvent, got %d", len(events))
		}
		ev := events[0]
		if ev.Endpoint != voiceEndpointMessage || ev.Status != "error" || ev.ErrorCode != "UPSTREAM_5XX" {
			t.Fatalf("expected UPSTREAM_5XX error event on %s, got %+v", voiceEndpointMessage, ev)
		}
		if ev.KeySource != ai.KeySourcePlatform || ev.EstimatedCostMicros != 0 {
			t.Fatalf("unexpected keySource/cost on failure event: %+v", ev)
		}
	})
}
