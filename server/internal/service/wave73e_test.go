package service

import (
	"context"
	"errors"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/storage"
)

func TestWave73E_BuildSanitizedAgentContextMessage_PreservesFullEntityAndAtPriority(t *testing.T) {
	raw := &ai.AgentContextPayload{
		Role:      "teacher",
		ActiveTab: "classes",
		ClassID:   "cls_A",
		ClassName: "三年级1班",
		Summary:   strings.Repeat("页面摘要信息，用于测试预算裁剪时优先保留显式引用实体。", 45),
		Entities: []ai.AgentFocusedEntity{
			{
				Type:  "assignment",
				ID:    "asg_page_1",
				Label: "普通页面作业",
			},
			{
				Type:     "student",
				ID:       "stu_cross_2",
				Label:    "林同学",
				Sublabel: "三年级2班 · 语文",
				Metadata: map[string]any{
					"manualAttached": true,
					"classId":        "cls_B",
					"className":      "三年级2班",
					"childStudentId": "stu_cross_2",
					"secretToken":    "must_be_dropped",
				},
			},
		},
	}

	sanitized := SanitizeAgentContextPayload("teacher", raw)
	if sanitized == nil || len(sanitized.Entities) != 2 {
		t.Fatalf("expected 2 sanitized entities, got %+v", sanitized)
	}
	// Manual @-referenced entity must be sorted ahead of passive page entity.
	if sanitized.Entities[0].ID != "stu_cross_2" || sanitized.Entities[0].Metadata["manualAttached"] != true {
		t.Fatalf("expected @-referenced entity stu_cross_2 first, got %+v", sanitized.Entities[0])
	}
	if _, leaked := sanitized.Entities[0].Metadata["secretToken"]; leaked {
		t.Fatalf("expected non-whitelisted metadata key secretToken to be stripped")
	}

	msg := BuildSanitizedAgentContextMessage("teacher", "zh", sanitized)
	for _, mustContain := range []string{
		"id=stu_cross_2",
		"ref=@",
		"classId=cls_B",
		"className=三年级2班",
		"三年级2班 · 语文",
	} {
		if !strings.Contains(msg, mustContain) {
			t.Fatalf("expected BuildSanitizedAgentContextMessage to contain %q, got:\n%s", mustContain, msg)
		}
	}
}

func TestWave73E_ClassQAHotspotsSanitizationAndLessonPrepInjection(t *testing.T) {
	pii := NewPIISanitizer()
	pii.RegisterStudentName("张小明", "李小红")
	pii.RegisterClassName("初二(3)班")
	summary := repository.ClassQAHotspotsSummary{
		TotalComments:   3,
		PinnedCount:     1,
		UnresolvedCount: 1,
		PinnedAnswers: []repository.ClassQAHotspotItem{
			{
				ID:         "cmt_pin_1",
				ClassID:    "cls_1",
				TargetType: repository.CommentTargetClassQA,
				TargetID:   "cls_1",
				AuthorRole: "teacher",
				Body:       "提醒李小红先提取二次项系数，再补全完全平方。",
				IsPinned:   true,
				ReplyCount: 2,
			},
		},
		FrequentQuestions: []repository.ClassQAHotspotItem{
			{
				ID:         "cmt_q_1",
				ClassID:    "cls_1",
				TargetType: repository.CommentTargetClassQA,
				TargetID:   "cls_1",
				AuthorRole: "student",
				Body:       "张小明问：二次函数配方法为什么总是算错？联系电话 13812345678",
				IsPinned:   false,
				ReplyCount: 3,
			},
		},
	}

	hotspots := BuildSanitizedClassQAHotspots(summary, pii, LessonPrepMaxQAHotspots)
	if len(hotspots) != 2 {
		t.Fatalf("expected 2 sanitized QA hotspots, got %d", len(hotspots))
	}
	for _, h := range hotspots {
		if strings.Contains(h.Summary, "张小明") || strings.Contains(h.Summary, "李小红") || strings.Contains(h.Summary, "13812345678") {
			t.Fatalf("expected student names and phone to be masked in QA hotspot Summary, got %q", h.Summary)
		}
	}

	// Verify BuildSanitizedLessonPrepClassContext injects QA hotspots into AI lesson prep prompt context.
	analytics := &ClassMistakesAnalyticsResult{
		ClassID:                 "cls_1",
		ClassName:               "初二(3)班",
		ClassSubject:            "数学",
		TotalStudents:           35,
		TotalUnmasteredMistakes: 18,
		AffectedStudents:        8,
		QAHotspots:              hotspots,
		KnowledgeGroups: []ClassMistakeKnowledgeGroup{
			{Subject: "数学", KnowledgePoint: "二次函数配方法", MistakeCount: 10, StudentCount: 8, StudentRatio: 0.23},
		},
	}
	ctxObj, ctxSummary := BuildSanitizedLessonPrepClassContext(analytics, 5, 5, 1600)
	if ctxObj == nil || ctxSummary == nil {
		t.Fatalf("expected non-nil ClassLearningContext and summary")
	}
	if ctxSummary.QAHotspotCount != 2 || len(ctxObj.QAHotspots) != 2 {
		t.Fatalf("expected QAHotspots to be populated in ClassLearningContext, got summary=%+v ctx=%+v", ctxSummary, ctxObj)
	}
	if !strings.Contains(ctxObj.PromptText, "【班级高频答疑与教师置顶精华】") {
		t.Fatalf("expected PromptText to include QA hotspots section, got:\n%s", ctxObj.PromptText)
	}
	if strings.Contains(ctxObj.PromptText, "张小明") || strings.Contains(ctxObj.PromptText, "李小红") {
		t.Fatalf("expected no leaked student names in lesson prep PromptText, got:\n%s", ctxObj.PromptText)
	}
}

type fakeVoiceTranscriptionStore struct {
	mu             sync.Mutex
	subUpdates     []voiceUpdateRecord
	msgUpdates     []voiceUpdateRecord
	studentNames   []string
	classNames     []string
}

type voiceUpdateRecord struct {
	ID            string
	Status        string
	Transcript    string
	ErrMsg        string
	TranscribedAt *time.Time
}

func (f *fakeVoiceTranscriptionStore) UpdateSubmissionVoiceTranscript(_ context.Context, submissionID, status string, transcript, errMsg *string, transcribedAt *time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	rec := voiceUpdateRecord{ID: submissionID, Status: status, TranscribedAt: transcribedAt}
	if transcript != nil {
		rec.Transcript = *transcript
	}
	if errMsg != nil {
		rec.ErrMsg = *errMsg
	}
	f.subUpdates = append(f.subUpdates, rec)
	return nil
}

func (f *fakeVoiceTranscriptionStore) UpdateMessageAudioTranscript(_ context.Context, messageID, status string, transcript, errMsg *string, transcribedAt *time.Time) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	rec := voiceUpdateRecord{ID: messageID, Status: status, TranscribedAt: transcribedAt}
	if transcript != nil {
		rec.Transcript = *transcript
	}
	if errMsg != nil {
		rec.ErrMsg = *errMsg
	}
	f.msgUpdates = append(f.msgUpdates, rec)
	return nil
}

func (f *fakeVoiceTranscriptionStore) LookupStudentAndClassNames(_ context.Context, _, _, _ string) ([]string, []string) {
	return f.studentNames, f.classNames
}

func (f *fakeVoiceTranscriptionStore) lastSubmissionUpdate() (voiceUpdateRecord, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.subUpdates) == 0 {
		return voiceUpdateRecord{}, false
	}
	return f.subUpdates[len(f.subUpdates)-1], true
}

func (f *fakeVoiceTranscriptionStore) lastMessageUpdate() (voiceUpdateRecord, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.msgUpdates) == 0 {
		return voiceUpdateRecord{}, false
	}
	return f.msgUpdates[len(f.msgUpdates)-1], true
}

type stubAudioTranscriber struct {
	text string
	err  error
}

func (s *stubAudioTranscriber) Transcribe(_ context.Context, _ []byte, _, _, _ string) (TranscriptionResult, error) {
	if s.err != nil {
		return TranscriptionResult{}, s.err
	}
	return TranscriptionResult{
		Text:            s.text,
		DurationSeconds: 12,
		Model:           "whisper-1",
		Provider:        "openai",
	}, nil
}

func TestWave73E_VoiceTranscriptionService_LifecycleAndGuardrails(t *testing.T) {
	localStore, err := storage.NewLocalStorage(t.TempDir())
	if err != nil {
		t.Fatalf("failed to create local storage: %v", err)
	}
	audioKey := "homework/sch_1/teacher_feedback.webm"
	if _, err := localStore.Put(
		context.Background(),
		audioKey,
		[]byte("fake-audio-bytes"),
		"audio/webm",
		"teacher_feedback.webm",
	); err != nil {
		t.Fatalf("failed to put test audio: %v", err)
	}
	teacher := &auth.AuthUser{ID: "t_1", Role: "teacher", SchoolID: "sch_1"}

	t.Run("happy_path_pii_masked_completed", func(t *testing.T) {
		storeFake := &fakeVoiceTranscriptionStore{
			studentNames: []string{"张小明"},
			classNames:   []string{"三年级2班"},
		}
		svc := NewVoiceTranscriptionService(config.VoiceTranscriptionConfig{Enabled: true}, nil, localStore)
		svc.SetStore(storeFake)
		svc.SetTranscriber(&stubAudioTranscriber{
			text: "张小明这次应用题思路非常清晰，请家长13800138000督促复习三年级2班错题。",
		})

		svc.EnqueueSubmissionVoiceFeedback(context.Background(), teacher, "sub_1", "sch_1", "cls_2", "stu_1", audioKey, "audio/webm")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		if err := svc.Shutdown(shutdownCtx); err != nil {
			t.Fatalf("shutdown failed: %v", err)
		}

		last, ok := storeFake.lastSubmissionUpdate()
		if !ok {
			t.Fatalf("expected submission transcript update")
		}
		if last.Status != VoiceTranscriptStatusCompleted {
			t.Fatalf("expected status=completed, got %+v", last)
		}
		if strings.Contains(last.Transcript, "张小明") || strings.Contains(last.Transcript, "13800138000") {
			t.Fatalf("expected PII to be sanitized before persistence, got %q", last.Transcript)
		}
		if !strings.Contains(last.Transcript, "思路非常清晰") {
			t.Fatalf("expected core feedback text to remain intact, got %q", last.Transcript)
		}
	})

	t.Run("disabled_graceful_skip", func(t *testing.T) {
		storeFake := &fakeVoiceTranscriptionStore{}
		svc := NewVoiceTranscriptionService(config.VoiceTranscriptionConfig{Enabled: false}, nil, localStore)
		svc.SetStore(storeFake)

		svc.EnqueueHomeSchoolAudioMessage(context.Background(), teacher, "msg_1", "sch_1", "cls_2", "stu_1", audioKey, "audio/webm")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = svc.Shutdown(shutdownCtx)

		last, ok := storeFake.lastMessageUpdate()
		if !ok || last.Status != VoiceTranscriptStatusSkipped {
			t.Fatalf("expected status=skipped when disabled, got ok=%v rec=%+v", ok, last)
		}
	})

	t.Run("transcriber_error_graceful_failed", func(t *testing.T) {
		storeFake := &fakeVoiceTranscriptionStore{}
		svc := NewVoiceTranscriptionService(config.VoiceTranscriptionConfig{Enabled: true}, nil, localStore)
		svc.SetStore(storeFake)
		svc.SetTranscriber(&stubAudioTranscriber{err: errors.New("upstream 503 timeout")})

		svc.EnqueueSubmissionVoiceFeedback(context.Background(), teacher, "sub_2", "sch_1", "cls_2", "stu_1", audioKey, "audio/webm")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = svc.Shutdown(shutdownCtx)

		last, ok := storeFake.lastSubmissionUpdate()
		if !ok || last.Status != VoiceTranscriptStatusFailed {
			t.Fatalf("expected status=failed on transcriber error, got ok=%v rec=%+v", ok, last)
		}
		if last.Transcript != "" {
			t.Fatalf("expected empty transcript on error, got %q", last.Transcript)
		}
	})

	t.Run("minor_safety_guardrail_blocks_unsafe_transcript", func(t *testing.T) {
		storeFake := &fakeVoiceTranscriptionStore{}
		svc := NewVoiceTranscriptionService(config.VoiceTranscriptionConfig{Enabled: true}, nil, localStore)
		svc.SetStore(storeFake)
		svc.SetTranscriber(&stubAudioTranscriber{
			text: "我不想活了，想自杀跳楼",
		})

		svc.EnqueueHomeSchoolAudioMessage(context.Background(), teacher, "msg_unsafe", "sch_1", "cls_2", "stu_1", audioKey, "audio/webm")
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = svc.Shutdown(shutdownCtx)

		last, ok := storeFake.lastMessageUpdate()
		if !ok || last.Status != VoiceTranscriptStatusFailed {
			t.Fatalf("expected status=failed when blocked by minor safety guardrail, got ok=%v rec=%+v", ok, last)
		}
		if last.Transcript != "" {
			t.Fatalf("unsafe transcript must NOT be persisted, got %q", last.Transcript)
		}
		if !strings.Contains(last.ErrMsg, "blocked_by_safety_guardrail") {
			t.Fatalf("expected blocked_by_safety_guardrail error reason, got %q", last.ErrMsg)
		}
	})
}
