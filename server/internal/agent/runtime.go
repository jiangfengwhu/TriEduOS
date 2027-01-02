package agent

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"maps"
	"net/http"
	"reflect"
	"runtime/debug"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/observability"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

const (
	DefaultMaxConcurrentRuns         = 8
	DefaultMaxUserConcurrentRuns     = 2
	DefaultMaxBackgroundWorkflowRuns = 2
	runContextTimeoutBuffer          = 30 * time.Second
	runTimeoutLookupTimeout          = 3 * time.Second
	minScheduledRunTimeout           = 2 * time.Second
)

type activeRunCancel struct {
	token  uint64
	cancel context.CancelFunc
}

type sessionMutexEntry struct {
	mu   sync.Mutex
	refs int
}

// RuntimeService manages persistent Agent sessions, Go-native background goroutine runs,
// HITL pending actions, audit logs, and graceful shutdown.
type RuntimeService struct {
	repo          *runtimeRepo
	aiRegistry    *ai.Registry
	toolRegistry  *ToolRegistry
	services      *ServiceBundle
	errorRecorder observability.ErrorRecorder

	baseCtx    context.Context
	cancelBase context.CancelFunc
	wg         sync.WaitGroup

	mu                   sync.Mutex
	nextCancelToken      uint64
	runCancels           map[string]activeRunCancel
	cancelledRuns        map[string]struct{}
	ephemeralOpts        map[string]RunExecutionOptions
	runPIISanitizers     map[string]*service.PIISanitizer
	subscribers          map[string]map[chan struct{}]struct{}
	eventBus             *runEventBus
	runSem               chan struct{}
	maxGlobalRuns        int
	maxUserRuns          int
	maxBackgroundRuns    int
	activeGlobalRuns     int
	activeBackgroundRuns int
	activeUserRuns       map[string]int
	sessionCreateLocks   map[string]*sessionMutexEntry
	runSteerBuffers           map[string][]pendingSteerMessage
	terminalRunStatuses       map[string]string
	sessionQueues             map[string][]*sessionQueueEntry
	sessionDispatchedRuns     map[string]*SessionQueueDispatchedRun
	sessionQueueDispatching   map[string]bool
	sessionQueueWakeupCancels map[string]context.CancelFunc
	sessionQueueRetryCounts   map[string]int
	sessionQueueErrors        map[string]*SessionQueueDispatchError
	sessionQueueItemTTL       time.Duration
	sessionQueueRetryBase     time.Duration
	sessionQueueRetryMax      time.Duration
	sessionQueueMaxRetries    int
	queueAdmissionController  WorkflowAdmissionController

	// 仅用于无 PostgreSQL 依赖的单测覆盖考中锁定校验与家长亲子绑定校验。
	examLockChecker        func(ctx context.Context, user *auth.AuthUser) error
	parentChildLinkChecker func(ctx context.Context, execCtx *ToolExecutionContext, studentID string) error
	// 仅用于无 PostgreSQL 依赖的单测覆盖后台调度超时读取与执行钩子。
	runTimeoutLoader       func(ctx context.Context, runID string) (time.Time, error)
	executeRunHook         func(ctx context.Context, runID string, user *auth.AuthUser, opts RunExecutionOptions) (RunItem, error)
	completionTxBeginner   agentTxBeginner
	createRunTxBeginner    agentTxBeginner
	sessionOwnershipLoader func(ctx context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error)
	runOwnershipLoader     func(ctx context.Context, user *auth.AuthUser, runID string) (*runRow, error)
	queueDispatchHook      func(ctx context.Context, entry *sessionQueueEntry, releaseSlot func())
	guardrailEventSinkHook service.GuardrailEventSink

	// Built-in Cron workflow scheduler state, quota/admission control & governance limits.
	workflowQuotaChecker            WorkflowQuotaChecker
	workflowAdmissionController     WorkflowAdmissionController
	workflowSchedulerRunning        bool
	workflowConstraintsReady        bool
	workflowSlotFreedCh             chan struct{}
	workflowHasBacklog              atomic.Bool
	workflowSlotWakeupDelay         time.Duration
	maxWorkflowsPerUser             int
	maxWorkflowsPerSchool           int
	minWorkflowInterval             time.Duration
	workflowCircuitBreakerThreshold int
}

func NewRuntimeService(
	aiRegistry *ai.Registry,
	toolRegistry *ToolRegistry,
	services *ServiceBundle,
) *RuntimeService {
	if toolRegistry == nil {
		toolRegistry = NewDefaultToolRegistry()
	}
	baseCtx, cancelBase := context.WithCancel(context.Background())
	var repo *runtimeRepo
	if services != nil && services.Pool != nil {
		repo = newRuntimeRepo(services.Pool)
	}
	return &RuntimeService{
		repo:                            repo,
		aiRegistry:                      aiRegistry,
		toolRegistry:                    toolRegistry,
		services:                        services,
		baseCtx:                         baseCtx,
		cancelBase:                      cancelBase,
		runCancels:                      make(map[string]activeRunCancel),
		cancelledRuns:                   make(map[string]struct{}),
		ephemeralOpts:                   make(map[string]RunExecutionOptions),
		runPIISanitizers:                make(map[string]*service.PIISanitizer),
		subscribers:                     make(map[string]map[chan struct{}]struct{}),
		eventBus:                        newRunEventBus(),
		runSem:                          make(chan struct{}, DefaultMaxConcurrentRuns),
		maxGlobalRuns:                   DefaultMaxConcurrentRuns,
		maxUserRuns:                     DefaultMaxUserConcurrentRuns,
		maxBackgroundRuns:               DefaultMaxBackgroundWorkflowRuns,
		activeUserRuns:                  make(map[string]int),
		sessionCreateLocks:              make(map[string]*sessionMutexEntry),
		runSteerBuffers:                 make(map[string][]pendingSteerMessage),
		terminalRunStatuses:             make(map[string]string),
		sessionQueues:                   make(map[string][]*sessionQueueEntry),
		sessionDispatchedRuns:           make(map[string]*SessionQueueDispatchedRun),
		sessionQueueDispatching:         make(map[string]bool),
		sessionQueueWakeupCancels:       make(map[string]context.CancelFunc),
		sessionQueueRetryCounts:         make(map[string]int),
		sessionQueueErrors:              make(map[string]*SessionQueueDispatchError),
		sessionQueueItemTTL:             DefaultSessionQueueItemTTL,
		sessionQueueRetryBase:           DefaultSessionQueueRetryBaseDelay,
		sessionQueueRetryMax:            DefaultSessionQueueRetryMaxDelay,
		sessionQueueMaxRetries:          DefaultSessionQueueMaxRetries,
		maxWorkflowsPerUser:             DefaultMaxWorkflowsPerUser,
		maxWorkflowsPerSchool:           DefaultMaxWorkflowsPerSchool,
		minWorkflowInterval:             DefaultMinWorkflowInterval,
		workflowCircuitBreakerThreshold: DefaultWorkflowCircuitBreakerThreshold,
		workflowSlotFreedCh:             make(chan struct{}, 1),
		workflowSlotWakeupDelay:         defaultWorkflowSlotWakeupDelay,
	}
}

// SetErrorRecorder attaches an optional observability.ErrorRecorder for persisting
// background Agent run panics and execution failures into the error aggregation store.
func (s *RuntimeService) SetErrorRecorder(recorder observability.ErrorRecorder) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.errorRecorder = recorder
	s.mu.Unlock()
}

func (s *RuntimeService) getErrorRecorder() observability.ErrorRecorder {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	rec := s.errorRecorder
	s.mu.Unlock()
	return rec
}

// SetMaxConcurrentRuns configures the bounded global concurrency limit for background ScheduleRun workers.
func (s *RuntimeService) SetMaxConcurrentRuns(limit int) {
	if limit <= 0 {
		limit = DefaultMaxConcurrentRuns
	}
	s.mu.Lock()
	s.maxGlobalRuns = limit
	s.runSem = make(chan struct{}, limit)
	s.mu.Unlock()
}

// SetMaxUserConcurrentRuns configures the per-user concurrency limit for background Agent runs.
func (s *RuntimeService) SetMaxUserConcurrentRuns(limit int) {
	if limit <= 0 {
		limit = DefaultMaxUserConcurrentRuns
	}
	s.mu.Lock()
	s.maxUserRuns = limit
	s.mu.Unlock()
}

// SetMaxBackgroundWorkflowRuns configures the dedicated concurrency sub-budget reserved for
// scheduled background workflows so interactive foreground chats always retain reserved slots.
func (s *RuntimeService) SetMaxBackgroundWorkflowRuns(limit int) {
	if limit <= 0 {
		limit = DefaultMaxBackgroundWorkflowRuns
	}
	s.mu.Lock()
	s.maxBackgroundRuns = limit
	s.mu.Unlock()
}

// AvailableBackgroundWorkflowSlots returns the current non-blocking count of available
// background workflow concurrency slots, bounded by both (maxBackgroundRuns - activeBackgroundRuns)
// and (maxGlobalRuns - activeGlobalRuns).
func (s *RuntimeService) AvailableBackgroundWorkflowSlots() int {
	if s == nil {
		return 0
	}
	s.mu.Lock()
	maxGlobal := s.maxGlobalRuns
	if maxGlobal <= 0 {
		maxGlobal = DefaultMaxConcurrentRuns
	}
	maxBg := s.maxBackgroundRuns
	if maxBg <= 0 {
		maxBg = DefaultMaxBackgroundWorkflowRuns
	}
	if maxGlobal > 1 && maxBg >= maxGlobal {
		maxBg = maxGlobal - 1
	}
	bgAvail := maxBg - s.activeBackgroundRuns
	globalAvail := maxGlobal - s.activeGlobalRuns
	s.mu.Unlock()

	avail := min(bgAvail, globalAvail)
	if avail < 0 {
		return 0
	}
	return avail
}

func (s *RuntimeService) getWorkflowSlotFreedCh() chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.workflowSlotFreedCh == nil {
		s.workflowSlotFreedCh = make(chan struct{}, 1)
	}
	return s.workflowSlotFreedCh
}

func (s *RuntimeService) getWorkflowSlotWakeupDelay() time.Duration {
	if s == nil {
		return defaultWorkflowSlotWakeupDelay
	}
	s.mu.Lock()
	d := s.workflowSlotWakeupDelay
	s.mu.Unlock()
	if d <= 0 {
		return defaultWorkflowSlotWakeupDelay
	}
	return d
}

func (s *RuntimeService) notifyWorkflowSlotFreed() {
	if s == nil || !s.workflowHasBacklog.Load() {
		return
	}
	ch := s.getWorkflowSlotFreedCh()
	select {
	case ch <- struct{}{}:
	default:
	}
}

// TryReserveBackgroundWorkflowSlot atomically checks the dedicated background workflow sub-budget,
// global concurrency cap, and per-user concurrency cap, reserving a slot without starving interactive
// Agent conversations.
func (s *RuntimeService) TryReserveBackgroundWorkflowSlot(userID string) (func(), error) {
	uid := strings.TrimSpace(userID)
	s.mu.Lock()
	if s.maxGlobalRuns <= 0 {
		s.maxGlobalRuns = DefaultMaxConcurrentRuns
	}
	if s.maxUserRuns <= 0 {
		s.maxUserRuns = DefaultMaxUserConcurrentRuns
	}
	maxBg := s.maxBackgroundRuns
	if maxBg <= 0 {
		maxBg = DefaultMaxBackgroundWorkflowRuns
	}
	if s.maxGlobalRuns > 1 && maxBg >= s.maxGlobalRuns {
		maxBg = s.maxGlobalRuns - 1
	}
	if s.activeUserRuns == nil {
		s.activeUserRuns = make(map[string]int)
	}
	if s.activeBackgroundRuns >= maxBg {
		s.mu.Unlock()
		return nil, apierror.TooManyRequests("AGENT_BACKGROUND_CONCURRENCY_LIMITED", "当前后台定时工作流并发槽位已满，本次定时工作流已顺延至下一周期。")
	}
	if s.activeGlobalRuns >= s.maxGlobalRuns {
		s.mu.Unlock()
		return nil, apierror.TooManyRequests("AGENT_CONCURRENCY_LIMITED", "后台 AI 助手全局并发已满，本次定时工作流已顺延至下一周期。")
	}
	if uid != "" && s.activeUserRuns[uid] >= s.maxUserRuns {
		s.mu.Unlock()
		return nil, apierror.TooManyRequests("AGENT_USER_CONCURRENCY_LIMITED", "当前用户同时执行的 AI 助手任务过多，本次定时工作流已顺延至下一周期。")
	}
	s.activeGlobalRuns++
	s.activeBackgroundRuns++
	if uid != "" {
		s.activeUserRuns[uid]++
	}
	s.mu.Unlock()

	var once sync.Once
	release := func() {
		once.Do(func() {
			s.mu.Lock()
			if s.activeGlobalRuns > 0 {
				s.activeGlobalRuns--
			}
			if s.activeBackgroundRuns > 0 {
				s.activeBackgroundRuns--
			}
			if uid != "" {
				if s.activeUserRuns[uid] <= 1 {
					delete(s.activeUserRuns, uid)
				} else {
					s.activeUserRuns[uid]--
				}
			}
			s.mu.Unlock()
			s.notifyWorkflowSlotFreed()
		})
	}
	return release, nil
}

// TryReserveRunSlot atomically checks global and per-user concurrency caps and reserves a worker slot.
// If either limit is reached, it returns an HTTP 429 apierror without spawning a goroutine.
func (s *RuntimeService) TryReserveRunSlot(userID string) (func(), error) {
	uid := strings.TrimSpace(userID)
	s.mu.Lock()
	if s.maxGlobalRuns <= 0 {
		s.maxGlobalRuns = DefaultMaxConcurrentRuns
	}
	if s.maxUserRuns <= 0 {
		s.maxUserRuns = DefaultMaxUserConcurrentRuns
	}
	if s.activeUserRuns == nil {
		s.activeUserRuns = make(map[string]int)
	}
	if s.activeGlobalRuns >= s.maxGlobalRuns {
		s.mu.Unlock()
		return nil, apierror.TooManyRequests("AGENT_CONCURRENCY_LIMITED", "后台 AI 助手全局并发已满，请稍后再试。")
	}
	if uid != "" && s.activeUserRuns[uid] >= s.maxUserRuns {
		s.mu.Unlock()
		return nil, apierror.TooManyRequests("AGENT_USER_CONCURRENCY_LIMITED", "您当前同时执行的 AI 助手任务过多，请等待完成后再试。")
	}
	s.activeGlobalRuns++
	if uid != "" {
		s.activeUserRuns[uid]++
	}
	s.mu.Unlock()

	var once sync.Once
	release := func() {
		once.Do(func() {
			s.mu.Lock()
			if s.activeGlobalRuns > 0 {
				s.activeGlobalRuns--
			}
			if uid != "" {
				if s.activeUserRuns[uid] <= 1 {
					delete(s.activeUserRuns, uid)
				} else {
					s.activeUserRuns[uid]--
				}
			}
			s.mu.Unlock()
			s.notifyWorkflowSlotFreed()
		})
	}
	return release, nil
}

func (s *RuntimeService) getEventBus() *runEventBus {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.eventBus == nil {
		s.eventBus = newRunEventBus()
	}
	return s.eventBus
}

func (s *RuntimeService) getRunSem() chan struct{} {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.runSem == nil {
		s.runSem = make(chan struct{}, DefaultMaxConcurrentRuns)
	}
	return s.runSem
}

func (s *RuntimeService) markRunCancelledInMemory(runID string) {
	s.mu.Lock()
	if s.cancelledRuns == nil {
		s.cancelledRuns = make(map[string]struct{})
	}
	s.cancelledRuns[runID] = struct{}{}
	s.mu.Unlock()
}

func (s *RuntimeService) isRunCancelledInMemory(runID string) bool {
	s.mu.Lock()
	_, ok := s.cancelledRuns[runID]
	s.mu.Unlock()
	return ok
}

// Shutdown cancels all background Agent goroutines and waits for them to finish until ctx expires.
func (s *RuntimeService) Shutdown(ctx context.Context) error {
	if s.cancelBase != nil {
		s.cancelBase()
	}
	s.purgeAllSessionQueues()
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

// SubscribeRun returns a notification channel that is signaled whenever the run appends a step or changes state.
func (s *RuntimeService) SubscribeRun(runID string) (<-chan struct{}, func()) {
	return s.getEventBus().subscribeRun(runID)
}

func (s *RuntimeService) notifyRun(runID string) {
	s.getEventBus().notifyRun(runID)
}

// SubscribeRunDeltaStream returns a sequenced, backpressure-aware delta channel for SSE streaming.
func (s *RuntimeService) SubscribeRunDeltaStream(runID string) (<-chan RunDeltaStreamEvent, func()) {
	return s.getEventBus().subscribeDeltaStream(runID)
}

func (s *RuntimeService) publishRunDelta(runID string, ev RunDeltaEvent) {
	s.getEventBus().publishDelta(runID, ev)
}

func (s *RuntimeService) publishRunCardPreview(runID string, preview CardPreviewEvent) uint64 {
	if strings.TrimSpace(preview.PreviewID) == "" {
		if strings.TrimSpace(preview.ToolCallID) != "" {
			preview.PreviewID = "preview_" + strings.TrimSpace(preview.ToolCallID)
		} else {
			preview.PreviewID = CreateCardID()
		}
	}
	if preview.UIPayload != nil {
		preview.UIPayload = SanitizeUIPayload(preview.UIPayload)
	}
	return s.getEventBus().publishEvent(runID, RunDeltaStreamEvent{
		RunID:       runID,
		EventType:   StreamEventTypeCardPreview,
		ToolCallID:  preview.ToolCallID,
		ToolName:    preview.ToolName,
		CardPreview: &preview,
	})
}

func (s *RuntimeService) publishRunCitationDelta(runID string, toolCallID, toolName string, citations []CitationItem) uint64 {
	if len(citations) == 0 {
		return 0
	}
	stamped := make([]CitationItem, 0, len(citations))
	for _, c := range citations {
		if strings.TrimSpace(c.ToolName) == "" {
			c.ToolName = toolName
		}
		stamped = append(stamped, c)
	}
	normalized := dedupeAndCapCitations(DefaultMaxRunCitations, stamped)
	if len(normalized) == 0 {
		return 0
	}
	return s.getEventBus().publishEvent(runID, RunDeltaStreamEvent{
		RunID:      runID,
		EventType:  StreamEventTypeCitationDelta,
		ToolCallID: toolCallID,
		ToolName:   toolName,
		Citations:  normalized,
	})
}

// ReplayRunStreamEvents returns buffered ephemeral real-time events after afterSeq from the per-run ring buffer.
func (s *RuntimeService) ReplayRunStreamEvents(runID string, afterSeq uint64) []RunDeltaStreamEvent {
	return s.getEventBus().replayEventsAfter(runID, afterSeq)
}

// ReplayRunStreamEventsWithStatus returns buffered ephemeral real-time events after afterSeq
// along with eviction/oversize miss metadata so SSE handlers can emit a sync fallback when needed.
func (s *RuntimeService) ReplayRunStreamEventsWithStatus(runID string, afterSeq uint64) ReplayEventsResult {
	return s.getEventBus().replayEventsAfterWithStatus(runID, afterSeq)
}

// lockSessionCreate acquires a reference-counted in-memory mutex for a session so concurrent
// CreateRun calls on the same session serialize cleanly before touching DB row locks.
func (s *RuntimeService) lockSessionCreate(sessionID string) func() {
	sid := strings.TrimSpace(sessionID)
	if sid == "" {
		return func() {}
	}
	s.mu.Lock()
	if s.sessionCreateLocks == nil {
		s.sessionCreateLocks = make(map[string]*sessionMutexEntry)
	}
	entry := s.sessionCreateLocks[sid]
	if entry == nil {
		entry = &sessionMutexEntry{}
		s.sessionCreateLocks[sid] = entry
	}
	entry.refs++
	s.mu.Unlock()

	entry.mu.Lock()
	var once sync.Once
	return func() {
		once.Do(func() {
			entry.mu.Unlock()
			s.mu.Lock()
			entry.refs--
			if entry.refs <= 0 {
				delete(s.sessionCreateLocks, sid)
			}
			s.mu.Unlock()
		})
	}
}

func newSessionBusyError(sessionID, activeRunID, activeStatus string) error {
	return apierror.WithDetails(
		http.StatusConflict,
		"AGENT_SESSION_BUSY",
		"当前会话已有正在执行或待确认的任务，请等待完成后再发送新消息。",
		map[string]any{
			"sessionId":    sessionID,
			"activeRunId":  activeRunID,
			"activeStatus": activeStatus,
		},
	)
}

// ScheduleRun executes an Agent run in a Go-native background goroutine decoupled from the HTTP request lifecycle.
func (s *RuntimeService) ScheduleRun(runID string, user *auth.AuthUser, opts RunExecutionOptions) {
	s.ScheduleRunWithSlot(runID, user, opts, nil)
}

// ScheduleRunWithSlot executes an Agent run in a background goroutine, releasing a pre-reserved
// concurrency slot (if provided) upon completion.
func (s *RuntimeService) ScheduleRunWithSlot(runID string, user *auth.AuthUser, opts RunExecutionOptions, releaseSlot func()) {
	// Store ephemeral provider credentials & structured AgentContext in memory for HITL resumption
	incomingReqID := strings.TrimSpace(opts.RequestID)
	s.mu.Lock()
	if opts.APIKey != "" || opts.BaseURL != "" || opts.Provider != "" || opts.Model != "" || opts.MaxSteps > 0 || opts.AgentContext != nil || incomingReqID != "" || opts.RequireBYOK || strings.TrimSpace(opts.Endpoint) != "" {
		if saved, ok := s.ephemeralOpts[runID]; ok {
			if opts.APIKey == "" {
				opts.APIKey = saved.APIKey
			}
			if opts.BaseURL == "" {
				opts.BaseURL = saved.BaseURL
			}
			if opts.Provider == "" {
				opts.Provider = saved.Provider
			}
			if opts.Model == "" {
				opts.Model = saved.Model
			}
			if opts.MaxSteps <= 0 {
				opts.MaxSteps = saved.MaxSteps
			}
			if opts.AgentContext == nil {
				opts.AgentContext = saved.AgentContext
			}
			if opts.RequestID == "" {
				opts.RequestID = saved.RequestID
			}
			if strings.TrimSpace(opts.Endpoint) == "" {
				opts.Endpoint = saved.Endpoint
			}
			opts.RequireBYOK = opts.RequireBYOK || saved.RequireBYOK
		}
		s.ephemeralOpts[runID] = opts
	} else if saved, ok := s.ephemeralOpts[runID]; ok {
		opts = saved
	}
	s.mu.Unlock()

	if incomingReqID != "" {
		opts.RequestID = incomingReqID
	}

	// Copy user value to avoid any shared pointer mutation across goroutines
	userCopy := *user

	s.wg.Go(func() {
		var completedSessionToDrain string
		defer func() {
			if completedSessionToDrain != "" {
				s.dispatchNextSessionQueueItem(completedSessionToDrain)
			}
		}()
		if releaseSlot != nil {
			defer releaseSlot()
		}

		baseCtx := s.baseCtx
		if baseCtx == nil {
			baseCtx = context.Background()
		}
		panicCtx := baseCtx
		if opts.RequestID != "" {
			panicCtx = observability.WithRequestID(panicCtx, opts.RequestID)
		}

		defer func() {
			if r := recover(); r != nil {
				redactedPanic := observability.RedactString(fmt.Sprintf("%v", r), observability.DefaultMaxMsgBytes)
				redactedStack := observability.RedactStack(debug.Stack(), observability.DefaultMaxStackByte)
				slog.Default().LogAttrs(panicCtx, slog.LevelError, "agent_background_run_panic",
					slog.String("request_id", opts.RequestID),
					slog.String("trace_id", opts.RequestID),
					slog.String("run_id", runID),
					slog.String("user_role", userCopy.Role),
					slog.String("school_id", userCopy.SchoolID),
					slog.String("provider", string(opts.Provider)),
					slog.String("panic", redactedPanic),
					slog.String("stack", redactedStack),
				)
				if recorder := s.getErrorRecorder(); recorder != nil {
					recorder.RecordBackendError(panicCtx, observability.ServerErrorRecord{
						SchoolID:       userCopy.SchoolID,
						RequestID:      opts.RequestID,
						ErrorType:      "AgentBackgroundPanic",
						Message:        redactedPanic,
						Stack:          redactedStack,
						Route:          "/api/agent/runs",
						Role:           userCopy.Role,
						ReleaseVersion: observability.CurrentReleaseVersion(),
						Metadata: map[string]any{
							"run_id":    runID,
							"school_id": userCopy.SchoolID,
							"provider":  string(opts.Provider),
						},
					})
				}
				s.failRunAfterPanic(runID, &userCopy, fmt.Sprintf("后台任务发生内部异常：%s", redactedPanic))
			}
		}()

		sem := s.getRunSem()
		select {
		case sem <- struct{}{}:
		default:
			select {
			case sem <- struct{}{}:
			case <-baseCtx.Done():
				return
			}
		}
		defer func() { <-sem }()

		// Track active run counts when ScheduleRun was invoked directly without TryReserveRunSlot.
		if releaseSlot == nil {
			uid := strings.TrimSpace(userCopy.ID)
			s.mu.Lock()
			if s.activeUserRuns == nil {
				s.activeUserRuns = make(map[string]int)
			}
			s.activeGlobalRuns++
			if uid != "" {
				s.activeUserRuns[uid]++
			}
			s.mu.Unlock()
			defer func() {
				s.mu.Lock()
				if s.activeGlobalRuns > 0 {
					s.activeGlobalRuns--
				}
				if uid != "" {
					if s.activeUserRuns[uid] <= 1 {
						delete(s.activeUserRuns, uid)
					} else {
						s.activeUserRuns[uid]--
					}
				}
				s.mu.Unlock()
			}()
		}

		runTimeout := s.resolveScheduledRunTimeout(baseCtx, runID)
		runCtx, cancel := context.WithTimeout(baseCtx, runTimeout)
		if opts.RequestID != "" {
			runCtx = observability.WithRequestID(runCtx, opts.RequestID)
		}
		if opts.RequireBYOK {
			runCtx = ai.WithRequireBYOK(runCtx)
		}
		if opts.ForceMock || s.isRunForceMockPersisted(runCtx, runID) {
			runCtx = ai.WithForceMock(runCtx)
		}
		panicCtx = runCtx

		s.mu.Lock()
		if prev, exists := s.runCancels[runID]; exists {
			prev.cancel()
		}
		s.nextCancelToken++
		myToken := s.nextCancelToken
		s.runCancels[runID] = activeRunCancel{token: myToken, cancel: cancel}
		s.mu.Unlock()

		defer func() {
			cancel()
			s.mu.Lock()
			if cur, exists := s.runCancels[runID]; exists && cur.token == myToken {
				delete(s.runCancels, runID)
			}
			s.mu.Unlock()
		}()

		execRun := s.ExecuteRun
		if s.executeRunHook != nil {
			execRun = s.executeRunHook
		}
		item, err := execRun(runCtx, runID, &userCopy, opts)
		if err != nil {
			redactedErr := observability.RedactString(err.Error(), observability.DefaultMaxMsgBytes)
			slog.Default().LogAttrs(runCtx, slog.LevelError, "agent_background_run_failed",
				slog.String("request_id", opts.RequestID),
				slog.String("trace_id", opts.RequestID),
				slog.String("run_id", runID),
				slog.String("user_role", userCopy.Role),
				slog.String("school_id", userCopy.SchoolID),
				slog.String("provider", string(opts.Provider)),
				slog.String("error", redactedErr),
			)
			if recorder := s.getErrorRecorder(); recorder != nil {
				recorder.RecordBackendError(runCtx, observability.ServerErrorRecord{
					SchoolID:       userCopy.SchoolID,
					RequestID:      opts.RequestID,
					ErrorType:      "AgentBackgroundRunFailed",
					Message:        redactedErr,
					Route:          "/api/agent/runs",
					Role:           userCopy.Role,
					ReleaseVersion: observability.CurrentReleaseVersion(),
					Metadata: map[string]any{
						"run_id":    runID,
						"school_id": userCopy.SchoolID,
						"provider":  string(opts.Provider),
					},
				})
			}
			errText := redactedErr
			s.markRunTerminal(runID, "failed")
			s.syncWorkflowRunStatus(baseCtx, runID, "failed", &errText)
		} else if strings.TrimSpace(item.Status) != "" {
			if isRunStatusTerminalOrPaused(item.Status) {
				s.markRunTerminal(runID, item.Status)
			}
			if item.Status == "completed" && strings.TrimSpace(item.SessionID) != "" {
				completedSessionToDrain = strings.TrimSpace(item.SessionID)
			}
			s.syncWorkflowRunStatus(baseCtx, runID, item.Status, item.ErrorMessage)
		}
	})
}

func resultCardStableKey(card map[string]any, fallbackIdx int) string {
	if id, _ := card["cardId"].(string); strings.TrimSpace(id) != "" {
		return "id:" + strings.TrimSpace(id)
	}
	if aid, _ := card["auditId"].(string); strings.TrimSpace(aid) != "" {
		return "audit:" + strings.TrimSpace(aid)
	}
	kind, _ := card["uiComponent"].(string)
	if strings.TrimSpace(kind) == "" {
		kind, _ = card["cardType"].(string)
	}
	title, _ := card["title"].(string)
	summary, _ := card["summary"].(string)
	if strings.TrimSpace(title) != "" || strings.TrimSpace(summary) != "" {
		return fmt.Sprintf("sig:%s::%s::%s", strings.TrimSpace(kind), strings.TrimSpace(title), strings.TrimSpace(summary))
	}
	return fmt.Sprintf("idx:%d", fallbackIdx)
}

func collectResultCardsFromStepsTx(ctx context.Context, tx pgx.Tx, runID string, existingJSON string) string {
	existing := safeJSONUnmarshal(existingJSON, []map[string]any{})
	merged := make([]map[string]any, 0, len(existing))
	indexByKey := make(map[string]int, len(existing))

	addCard := func(card map[string]any) {
		if len(card) == 0 {
			return
		}
		if ct, _ := card["cardType"].(string); strings.TrimSpace(ct) == "confirmation" {
			return
		}
		key := resultCardStableKey(card, len(merged))
		if idx, exists := indexByKey[key]; exists {
			merged[idx] = card
			return
		}
		indexByKey[key] = len(merged)
		merged = append(merged, card)
	}

	for _, c := range existing {
		addCard(c)
	}

	rows, err := tx.Query(ctx, `
		SELECT payload_json FROM agent_run_steps
		WHERE run_id = $1 AND step_type = 'result_card'
		ORDER BY seq ASC`, runID)
	if err == nil {
		defer rows.Close()
		for rows.Next() {
			var payloadJSON string
			if scanErr := rows.Scan(&payloadJSON); scanErr != nil {
				continue
			}
			payload := safeJSONUnmarshal(payloadJSON, map[string]any{})
			if rawCard, ok := payload["card"].(map[string]any); ok {
				addCard(rawCard)
			}
		}
	}

	b, err := json.Marshal(merged)
	if err != nil {
		return "[]"
	}
	return string(b)
}

func computeScheduledRunTimeout(timeoutAt time.Time, now time.Time) time.Duration {
	fallback := time.Duration(DefaultRunTimeoutSeconds)*time.Second + runContextTimeoutBuffer
	if timeoutAt.IsZero() {
		return fallback
	}
	remaining := timeoutAt.Sub(now)
	if remaining <= 0 {
		return minScheduledRunTimeout
	}
	return remaining + runContextTimeoutBuffer
}

func (s *RuntimeService) resolveScheduledRunTimeout(baseCtx context.Context, runID string) time.Duration {
	fallback := time.Duration(DefaultRunTimeoutSeconds)*time.Second + runContextTimeoutBuffer
	lookupCtx, lookupCancel := context.WithTimeout(baseCtx, runTimeoutLookupTimeout)
	defer lookupCancel()

	if s.runTimeoutLoader != nil {
		timeoutAt, err := s.runTimeoutLoader(lookupCtx, runID)
		if err != nil || timeoutAt.IsZero() {
			return fallback
		}
		return computeScheduledRunTimeout(timeoutAt, time.Now().UTC())
	}

	if s.repo == nil || s.repo.pool == nil {
		return fallback
	}
	row, err := s.repo.getRunByID(lookupCtx, runID)
	if err != nil || row == nil || row.TimeoutAt.IsZero() {
		return fallback
	}
	return computeScheduledRunTimeout(row.TimeoutAt, time.Now().UTC())
}

func classifyRunExecutionError(ctxErr error, chatErr error, timeoutAt time.Time, now time.Time) (status string, errCode string) {
	if errors.Is(ctxErr, context.DeadlineExceeded) ||
		errors.Is(chatErr, context.DeadlineExceeded) ||
		(!timeoutAt.IsZero() && now.After(timeoutAt)) {
		return "timed_out", "RUN_TIMEOUT"
	}
	return "failed", "RUN_EXECUTION_FAILED"
}

// resolveRunToolOptions 根据当前运行阶段显式控制工具选项：
// 当显式禁用工具、无可用工具、或历史消息中已完成工具轮次已达到步数上限（进入最终总结轮）时，
// 显式清空工具列表并传入 ToolChoice: "none"，从契约层杜绝总结轮进入工具调用循环。
func resolveRunToolOptions(
	aiTools []ai.ToolDefinition,
	workingMessages []ai.Message,
	maxSteps int,
	opts RunExecutionOptions,
) (tools []ai.ToolDefinition, toolChoice any, remainingSteps int) {
	if maxSteps <= 0 {
		maxSteps = 6
	}
	if opts.DisableTools || len(aiTools) == 0 {
		return nil, "none", 1
	}
	completedToolTurns := 0
	for _, msg := range workingMessages {
		if msg.Role == "assistant" && len(msg.ToolCalls) > 0 {
			completedToolTurns++
		}
	}
	if completedToolTurns >= maxSteps {
		return nil, "none", 1
	}
	remaining := max(maxSteps-completedToolTurns, 1)
	return aiTools, "auto", remaining
}

func extractAssistantDeltaText(payloads []string) string {
	var buf strings.Builder
	for _, payloadJSON := range payloads {
		payload := safeJSONUnmarshal(payloadJSON, map[string]any{})
		if delta, ok := payload["delta"].(string); ok && delta != "" {
			buf.WriteString(delta)
		}
	}
	return strings.TrimSpace(buf.String())
}

func resolvePartialFinalOutput(existingFinalOutput string, collectedDelta string) (finalOutput string, partialSaved bool) {
	if strings.TrimSpace(existingFinalOutput) != "" {
		return existingFinalOutput, false
	}
	trimmedDelta := strings.TrimSpace(collectedDelta)
	if trimmedDelta == "" {
		return existingFinalOutput, false
	}
	return trimmedDelta, true
}

func collectAssistantDeltaFromStepsTx(ctx context.Context, tx pgx.Tx, runID string) string {
	rows, err := tx.Query(ctx, `
		SELECT payload_json FROM agent_run_steps
		WHERE run_id = $1 AND step_type = 'assistant_delta'
		ORDER BY seq ASC`, runID)
	if err != nil {
		return ""
	}
	defer rows.Close()

	var payloads []string
	for rows.Next() {
		var payloadJSON string
		if scanErr := rows.Scan(&payloadJSON); scanErr != nil {
			continue
		}
		payloads = append(payloads, payloadJSON)
	}
	return extractAssistantDeltaText(payloads)
}

func (s *RuntimeService) markRunFailed(ctx context.Context, runID string, user *auth.AuthUser, studentID *string, errCode, errMsg string) bool {
	return s.markRunTerminalError(ctx, runID, user, studentID, "failed", errCode, errMsg)
}

func (s *RuntimeService) markRunTerminalError(ctx context.Context, runID string, user *auth.AuthUser, studentID *string, targetStatus, errCode, errMsg string) bool {
	if s.repo == nil || s.repo.pool == nil {
		return false
	}
	if targetStatus != "timed_out" {
		targetStatus = "failed"
	}
	committed, err := runTx(ctx, s.repo.pool, func(tx pgx.Tx) error {
		var curStatus string
		var curSeq int
		var curFinalOutput string
		var curCardsJSON string
		if err := tx.QueryRow(ctx, `SELECT status, last_seq, final_output, result_cards_json FROM agent_runs WHERE id = $1 FOR UPDATE`, runID).Scan(&curStatus, &curSeq, &curFinalOutput, &curCardsJSON); err != nil {
			return err
		}
		switch curStatus {
		case "cancelled", "completed", "failed", "timed_out":
			return errTxAbort
		}

		collectedDelta := ""
		if strings.TrimSpace(curFinalOutput) == "" {
			collectedDelta = collectAssistantDeltaFromStepsTx(ctx, tx, runID)
		}
		nextFinalOutput, partialSaved := resolvePartialFinalOutput(curFinalOutput, collectedDelta)

		now := time.Now().UTC()
		stepTitle := "执行失败"
		notifTitle := "AI 助手任务执行失败"
		if targetStatus == "timed_out" {
			stepTitle = "任务执行超时"
			notifTitle = "AI 助手任务已超时"
		}
		if _, err := s.repo.appendStepTx(ctx, tx, runID, &curSeq, "error", stepTitle, map[string]any{
			"code":         errCode,
			"message":      errMsg,
			"partialSaved": partialSaved,
		}, now); err != nil {
			return err
		}
		if targetStatus == "timed_out" {
			if _, err := s.repo.appendStepTx(ctx, tx, runID, &curSeq, "status_change", "任务已超时", map[string]any{
				"status": "timed_out",
			}, now); err != nil {
				return err
			}
		}
		if err := s.repo.dispatchAgentNotificationWith(
			ctx, tx, user.SchoolID, user.ID, user.Role, studentID,
			"warning", notifTitle, textutil.TruncateRunes(errMsg, 140), runID,
		); err != nil {
			return err
		}
		mergedCardsJSON := collectResultCardsFromStepsTx(ctx, tx, runID, curCardsJSON)
		_, err := tx.Exec(ctx, `
			UPDATE agent_runs
			SET status = $1, error_code = $2, error_message = $3, final_output = $4,
			    result_cards_json = $5, last_seq = $6, completed_at = $7, heartbeat_at = $7, updated_at = $7
			WHERE id = $8`,
			targetStatus, errCode, errMsg, nextFinalOutput, mergedCardsJSON, curSeq, now, runID,
		)
		return err
	})
	if err != nil || !committed {
		return false
	}
	s.cleanupEphemeralOpts(runID)
	s.notifyRun(runID)
	return true
}

func (s *RuntimeService) failRunAfterPanic(runID string, user *auth.AuthUser, msg string) {
	defer s.cleanupEphemeralOpts(runID)
	if s.repo == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s.markRunFailed(ctx, runID, user, nil, "INTERNAL_PANIC", msg)
}

func (s *RuntimeService) requireRepo() (*runtimeRepo, error) {
	if s.repo == nil || s.repo.pool == nil {
		return nil, apierror.New(http.StatusServiceUnavailable, "DB_UNAVAILABLE", "Database is not configured")
	}
	return s.repo, nil
}

func (s *RuntimeService) verifyParentChildAccess(ctx context.Context, user *auth.AuthUser, studentID *string) (*string, error) {
	if studentID == nil || strings.TrimSpace(*studentID) == "" {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*studentID)
	if user.Role != "parent" {
		return &trimmed, nil
	}
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	var linked bool
	err = repo.pool.QueryRow(ctx, `
		SELECT EXISTS(
			SELECT 1 FROM parent_student_links psl
			JOIN users u ON u.id = psl.student_user_id
			WHERE psl.parent_user_id = $1 AND psl.student_user_id = $2 AND u.school_id = $3
		)`, user.ID, trimmed, user.SchoolID).Scan(&linked)
	if err != nil || !linked {
		return nil, apierror.Forbidden("FORBIDDEN", "无权访问未绑定的学生会话数据。")
	}
	return &trimmed, nil
}

func (s *RuntimeService) assertSessionOwnership(ctx context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	row, err := repo.getSessionByID(ctx, sessionID)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, apierror.NotFound("SESSION_NOT_FOUND", "未找到对应的 Agent 会话。")
	}
	if row.SchoolID != user.SchoolID || row.UserID != user.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "无权访问其他用户的 Agent 会话。")
	}
	return row, nil
}

func (s *RuntimeService) assertRunOwnership(ctx context.Context, user *auth.AuthUser, runID string) (*runRow, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	row, err := repo.getRunByID(ctx, runID)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, apierror.NotFound("RUN_NOT_FOUND", "未找到对应的 Agent 运行记录。")
	}
	if row.SchoolID != user.SchoolID || row.UserID != user.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "无权访问其他用户的 Agent 运行记录。")
	}
	return row, nil
}

func (s *RuntimeService) assertActionOwnership(ctx context.Context, user *auth.AuthUser, actionID string) (*pendingActionRow, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	row, err := repo.getActionByID(ctx, actionID)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, apierror.NotFound("ACTION_NOT_FOUND", "未找到对应的待确认动作。")
	}
	if row.SchoolID != user.SchoolID || row.ActorUserID != user.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "仅动作发起人本人可查看或处理该待确认动作。")
	}
	return row, nil
}

// -------------------- Session Management --------------------

func (s *RuntimeService) CreateSession(ctx context.Context, user *auth.AuthUser, in CreateSessionRequest) (SessionItem, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return SessionItem{}, err
	}
	verifiedStudentID, err := s.verifyParentChildAccess(ctx, user, in.StudentID)
	if err != nil {
		return SessionItem{}, err
	}
	id := "agses_" + ai.RandomHex(6)
	now := time.Now().UTC()
	title := textutil.TruncateRunes(strings.TrimSpace(in.Title), 120)
	if title == "" {
		title = "新对话"
	}
	_, err = repo.pool.Exec(ctx, `
		INSERT INTO agent_sessions (id, school_id, user_id, role, student_id, title, status, last_run_id, created_at, updated_at)
		VALUES ($1,$2,$3,$4,$5,$6,'active',NULL,$7,$7)`,
		id, user.SchoolID, user.ID, user.Role, verifiedStudentID, title, now,
	)
	if err != nil {
		return SessionItem{}, err
	}
	row, err := repo.getSessionByID(ctx, id)
	if err != nil || row == nil {
		return SessionItem{}, fmt.Errorf("failed to load created session: %w", err)
	}
	return mapSessionRow(*row), nil
}

func escapeLikePattern(q string) string {
	replacer := strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)
	return replacer.Replace(q)
}

func (s *RuntimeService) ListSessions(ctx context.Context, user *auth.AuthUser, studentID *string, query string, limit int) ([]SessionItem, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 20
	}
	if limit > 50 {
		limit = 50
	}
	verifiedStudentID, err := s.verifyParentChildAccess(ctx, user, studentID)
	if err != nil {
		return nil, err
	}

	conds := []string{"school_id = $1", "user_id = $2", "status = 'active'"}
	args := []any{user.SchoolID, user.ID}
	idx := 3

	if verifiedStudentID != nil {
		conds = append(conds, fmt.Sprintf("student_id = $%d", idx))
		args = append(args, *verifiedStudentID)
		idx++
	}
	if trimmedQ := strings.TrimSpace(query); trimmedQ != "" {
		conds = append(conds, fmt.Sprintf(`title ILIKE $%d ESCAPE '\'`, idx))
		args = append(args, "%"+escapeLikePattern(trimmedQ)+"%")
		idx++
	}
	args = append(args, limit)
	sqlQuery := fmt.Sprintf(`
		SELECT `+sessionSelectCols+` FROM agent_sessions
		WHERE %s
		ORDER BY updated_at DESC LIMIT $%d`, strings.Join(conds, " AND "), idx)

	rows, err := repo.pool.Query(ctx, sqlQuery, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]SessionItem, 0)
	for rows.Next() {
		sr, sErr := scanSession(rows)
		if sErr != nil {
			return nil, sErr
		}
		out = append(out, mapSessionRow(sr))
	}
	return out, rows.Err()
}

func (s *RuntimeService) RenameSession(ctx context.Context, user *auth.AuthUser, sessionID, rawTitle string) (SessionItem, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return SessionItem{}, err
	}
	trimmed := strings.TrimSpace(rawTitle)
	if trimmed == "" {
		return SessionItem{}, apierror.BadRequest("VALIDATION_ERROR", "会话标题不能为空。")
	}
	title := textutil.TruncateRunes(trimmed, 120)
	if _, err := s.assertSessionOwnership(ctx, user, sessionID); err != nil {
		return SessionItem{}, err
	}
	now := time.Now().UTC()
	if _, err := repo.pool.Exec(ctx, `
		UPDATE agent_sessions SET title = $1, updated_at = $2
		WHERE id = $3 AND user_id = $4 AND school_id = $5`,
		title, now, sessionID, user.ID, user.SchoolID,
	); err != nil {
		return SessionItem{}, err
	}
	row, err := repo.getSessionByID(ctx, sessionID)
	if err != nil || row == nil {
		return SessionItem{}, fmt.Errorf("failed to reload renamed session: %w", err)
	}
	return mapSessionRow(*row), nil
}

func (s *RuntimeService) GetSessionDetail(ctx context.Context, user *auth.AuthUser, sessionID string) (SessionDetailResponse, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return SessionDetailResponse{}, err
	}
	sessRow, err := s.assertSessionOwnership(ctx, user, sessionID)
	if err != nil {
		return SessionDetailResponse{}, err
	}

	_, _ = s.ExpireStaleActionsForUser(ctx, user.ID, user.SchoolID)

	rRows, err := repo.pool.Query(ctx, `
		SELECT `+runMetaSelectCols+` FROM agent_runs
		WHERE session_id = $1 AND user_id = $2 AND school_id = $3
		ORDER BY created_at DESC, id DESC LIMIT 20`,
		sessionID, user.ID, user.SchoolID,
	)
	if err != nil {
		return SessionDetailResponse{}, err
	}
	var rawRuns []runRow
	for rRows.Next() {
		rr, sErr := scanRunMeta(rRows)
		if sErr != nil {
			rRows.Close()
			return SessionDetailResponse{}, sErr
		}
		rawRuns = append(rawRuns, rr)
	}
	rRows.Close()

	// Reverse the latest 20 runs into chronological ascending order (created_at ASC)
	for i, j := 0, len(rawRuns)-1; i < j; i, j = i+1, j-1 {
		rawRuns[i], rawRuns[j] = rawRuns[j], rawRuns[i]
	}

	runs := make([]RunItem, 0, len(rawRuns))
	runIDStrings := make([]string, 0, len(rawRuns))
	for _, rr := range rawRuns {
		updated := s.reconcileRunTimeout(ctx, rr)
		runs = append(runs, mapRunRow(updated))
		runIDStrings = append(runIDStrings, updated.ID)
	}

	steps := make([]RunStepItem, 0)
	if len(runIDStrings) > 0 {
		sRows, sErr := repo.pool.Query(ctx, `
			SELECT `+stepSelectCols+`
			FROM agent_run_steps
			WHERE run_id = ANY($1) AND step_type <> 'assistant_delta'
			ORDER BY run_id ASC, seq ASC`,
			runIDStrings,
		)
		if sErr == nil {
			rawSteps := make([]stepRow, 0)
			for sRows.Next() {
				if st, scErr := scanStep(sRows); scErr == nil {
					rawSteps = append(rawSteps, st)
				}
			}
			sRows.Close()
			var fbMeta map[string]runFallbackMeta
			var citationsMap map[string][]CitationItem
			steps, fbMeta, citationsMap = extractRunStepMetaAndSortSteps(rawSteps)
			for i := range runs {
				applyFallbackMetaToRun(&runs[i], fbMeta)
				applyCitationsToRun(&runs[i], citationsMap)
			}
		}
	}

	aRows, err := repo.pool.Query(ctx, `
		SELECT `+actionSelectCols+` FROM agent_pending_actions
		WHERE session_id = $1 AND actor_user_id = $2 AND school_id = $3
		ORDER BY created_at DESC LIMIT 20`,
		sessionID, user.ID, user.SchoolID,
	)
	if err != nil {
		return SessionDetailResponse{}, err
	}
	defer aRows.Close()
	actions := make([]PendingActionItem, 0)
	for aRows.Next() {
		ar, sErr := scanPendingAction(aRows)
		if sErr != nil {
			return SessionDetailResponse{}, sErr
		}
		actions = append(actions, mapPendingActionRow(ar))
	}

	return SessionDetailResponse{
		Session:        mapSessionRow(*sessRow),
		Runs:           runs,
		Steps:          steps,
		PendingActions: actions,
	}, nil
}

func (s *RuntimeService) ArchiveSession(ctx context.Context, user *auth.AuthUser, sessionID string) (SessionItem, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return SessionItem{}, err
	}
	if _, err := s.assertSessionOwnership(ctx, user, sessionID); err != nil {
		return SessionItem{}, err
	}
	now := time.Now().UTC()
	if _, err := repo.pool.Exec(ctx, `
		UPDATE agent_sessions SET status = 'archived', updated_at = $1
		WHERE id = $2 AND user_id = $3 AND school_id = $4`,
		now, sessionID, user.ID, user.SchoolID,
	); err != nil {
		return SessionItem{}, err
	}
	s.purgeSessionQueue(sessionID)
	row, err := repo.getSessionByID(ctx, sessionID)
	if err != nil || row == nil {
		return SessionItem{}, fmt.Errorf("failed to reload archived session: %w", err)
	}
	return mapSessionRow(*row), nil
}

// -------------------- Run Creation & Execution --------------------

// CheckExamAILock 校验学生是否处于已开考且仍在倒计时内的限时测验；命中时返回 403 EXAM_IN_PROGRESS_AI_LOCKED。
func (s *RuntimeService) CheckExamAILock(ctx context.Context, user *auth.AuthUser) error {
	if s == nil {
		return nil
	}
	if s.examLockChecker != nil {
		return s.examLockChecker(ctx, user)
	}
	var pool *pgxpool.Pool
	if s.repo != nil && s.repo.pool != nil {
		pool = s.repo.pool
	} else if s.services != nil {
		pool = s.services.Pool
	}
	return service.CheckStudentActiveTimedQuizLock(ctx, pool, user)
}

func derefTrimmedString(p *string) string {
	if p == nil {
		return ""
	}
	return strings.TrimSpace(*p)
}

// prepareSanitizedAgentContext 统一执行服务端角色覆写、上下文消毒、家长会话学生作用域校验与学生班级/作业访问权限过滤。
func (s *RuntimeService) prepareSanitizedAgentContext(
	ctx context.Context,
	user *auth.AuthUser,
	raw *ai.AgentContextPayload,
	boundSessionStudentID ...string,
) (string, *ai.AgentContextPayload) {
	requestedRole := ""
	if raw != nil {
		requestedRole = raw.Role
	}
	authRole, spoofed := service.ResolveAuthoritativeChatRole(user, requestedRole)
	if spoofed {
		uid := ""
		if user != nil {
			uid = user.ID
		}
		service.LogGuardrailAudit(ctx, uid, authRole, service.SafetyCategoryRoleSpoof, "override_agent_context_role", "client_role_ignored")
	}
	if raw == nil {
		return authRole, nil
	}
	var pool *pgxpool.Pool
	var classRepo *repository.ClassRepository
	if s != nil {
		if s.repo != nil && s.repo.pool != nil {
			pool = s.repo.pool
		} else if s.services != nil {
			pool = s.services.Pool
		}
		if s.services != nil {
			classRepo = s.services.ClassRepo
		}
		if classRepo == nil && pool != nil {
			classRepo = repository.NewClassRepository(pool)
		}
	}
	boundSID := ""
	if len(boundSessionStudentID) > 0 {
		boundSID = strings.TrimSpace(boundSessionStudentID[0])
	}
	safeCtx := service.PrepareSanitizedAgentContextWithSessionStudent(ctx, pool, classRepo, user, authRole, raw, boundSID)
	return authRole, safeCtx
}

// initRunPIISanitizer 初始化请求级 PII 脱敏器，注册已验证的用户姓名、邮箱、电话及工作台上下文实体。
func initRunPIISanitizer(user *auth.AuthUser, safeAgentCtx *ai.AgentContextPayload) *service.PIISanitizer {
	pii := service.NewPIISanitizer()
	if user != nil {
		switch user.Role {
		case "parent":
			pii.RegisterParentName(user.DisplayName, user.DisplayNameEn)
		case "student":
			pii.RegisterStudentName(user.DisplayName, user.DisplayNameEn)
		}
		pii.RegisterEmail(user.Email)
		pii.RegisterPhone(user.Phone)
	}
	if safeAgentCtx != nil {
		pii.RegisterStudentName(safeAgentCtx.StudentName)
		pii.RegisterClassName(safeAgentCtx.ClassName)
	}
	return pii
}

func nonEmptyStrings(vals ...string) []string {
	var out []string
	for _, v := range vals {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			out = append(out, trimmed)
		}
	}
	return out
}

func appendNonEmpty(dst []string, vals ...string) []string {
	for _, v := range vals {
		if trimmed := strings.TrimSpace(v); trimmed != "" {
			dst = append(dst, trimmed)
		}
	}
	return dst
}

// getOrInitRunPIISanitizer 获取或初始化指定 run 的请求级 PIISanitizer，并从已落库的结果卡片中重建历史词表。
func (s *RuntimeService) getOrInitRunPIISanitizer(
	runID string,
	user *auth.AuthUser,
	safeAgentCtx *ai.AgentContextPayload,
	cards []map[string]any,
) *service.PIISanitizer {
	var pii *service.PIISanitizer
	if s != nil && runID != "" {
		s.mu.Lock()
		if s.runPIISanitizers == nil {
			s.runPIISanitizers = make(map[string]*service.PIISanitizer)
		}
		pii = s.runPIISanitizers[runID]
		if pii == nil {
			pii = initRunPIISanitizer(user, safeAgentCtx)
			s.runPIISanitizers[runID] = pii
		}
		s.mu.Unlock()
	} else {
		pii = initRunPIISanitizer(user, safeAgentCtx)
	}
	registerPIIFromResultCards(pii, cards)
	return pii
}

const maxToolOutputSummaryRunes = 4000

// maskToolExecutionSummary 先将工具返回的显式 PII 声明与兜底提取实体注册到 PIISanitizer，
// 再对即将进入外部大模型上下文的 LLMSummary 先执行确定性假名化，再统一施加不可信数据定界封装、
// 控制字符清洗、保留前缀中和及闭合标签转义，确保自动工具循环与人工确认续跑全路径隔离且不污染前端卡片。
func maskToolExecutionSummary(pii *service.PIISanitizer, res ToolExecutionResult) string {
	registerToolResultPII(pii, res)
	masked := res.LLMSummary
	if pii != nil {
		masked = pii.Mask(masked)
	}
	return textutil.WrapUntrustedData("tool_output", masked, maxToolOutputSummaryRunes)
}

// registerToolResultPII 将工具显式声明的 PIIEntities 与从 Data 中兜底提取的人名/班级名注册到 PIISanitizer。
func registerToolResultPII(pii *service.PIISanitizer, res ToolExecutionResult) {
	if pii == nil {
		return
	}
	if res.PIIEntities != nil {
		pii.RegisterBatch(service.PIIEntityBatch{
			StudentNames: res.PIIEntities.StudentNames,
			ParentNames:  res.PIIEntities.ParentNames,
			ClassNames:   res.PIIEntities.ClassNames,
		})
	}
	if res.Data != nil {
		fallbackBatch := extractPIIFromToolData(res.Data)
		pii.RegisterBatch(fallbackBatch)
	}
}

const maxPIIExtractDepth = 8

// extractPIIFromToolData 是运行时兜底提取器，递归扫描任意 map/slice/struct 中的常见人名与班级名键，
// 防止未来新增工具遗漏显式 PIIEntities 声明导致真实姓名明文入模。
func extractPIIFromToolData(data any) service.PIIEntityBatch {
	var batch service.PIIEntityBatch
	if data == nil {
		return batch
	}
	walkToolDataForPII(reflect.ValueOf(data), "default", 0, &batch)
	return batch
}

func normalizePIIFieldKey(key string) string {
	k := strings.ToLower(strings.TrimSpace(key))
	k = strings.ReplaceAll(k, "_", "")
	k = strings.ReplaceAll(k, "-", "")
	return k
}

func nextPIIScope(currentScope, normKey string) string {
	switch normKey {
	case "parent", "parents", "guardian", "guardians":
		return "parent"
	case "teacher", "teachers", "reviewer", "reviewers":
		return "teacher"
	case "student", "students", "atriskstudents", "submissions", "leaverequests", "records", "children":
		return "default"
	default:
		return currentScope
	}
}

func recordPIIKeyValue(normKey, val, scope string, batch *service.PIIEntityBatch) {
	trimmed := strings.TrimSpace(val)
	if trimmed == "" {
		return
	}
	switch normKey {
	case "studentname", "studentnameen", "childname", "childnameen":
		batch.StudentNames = append(batch.StudentNames, trimmed)
	case "parentname", "parentnameen", "guardianname", "guardiannameen":
		batch.ParentNames = append(batch.ParentNames, trimmed)
	case "classname", "classnameen":
		batch.ClassNames = append(batch.ClassNames, trimmed)
	case "displayname", "displaynameen":
		switch scope {
		case "parent":
			batch.ParentNames = append(batch.ParentNames, trimmed)
		case "teacher":
			// 教师姓名不按学生/家长实体误归类
		default:
			batch.StudentNames = append(batch.StudentNames, trimmed)
		}
	}
}

func walkToolDataForPII(v reflect.Value, scope string, depth int, batch *service.PIIEntityBatch) {
	if !v.IsValid() || depth > maxPIIExtractDepth {
		return
	}
	for v.Kind() == reflect.Pointer || v.Kind() == reflect.Interface {
		if v.IsNil() {
			return
		}
		v = v.Elem()
	}

	switch v.Kind() {
	case reflect.Map:
		if v.Type().Key().Kind() != reflect.String {
			return
		}
		keys := v.MapKeys()
		strKeys := make([]string, 0, len(keys))
		for _, k := range keys {
			strKeys = append(strKeys, k.String())
		}
		slices.Sort(strKeys)
		for _, k := range strKeys {
			elem := v.MapIndex(reflect.ValueOf(k))
			normKey := normalizePIIFieldKey(k)
			if elem.IsValid() {
				unwrapped := elem
				for unwrapped.Kind() == reflect.Pointer || unwrapped.Kind() == reflect.Interface {
					if unwrapped.IsNil() {
						break
					}
					unwrapped = unwrapped.Elem()
				}
				if unwrapped.IsValid() && unwrapped.Kind() == reflect.String {
					recordPIIKeyValue(normKey, unwrapped.String(), scope, batch)
					continue
				}
				walkToolDataForPII(elem, nextPIIScope(scope, normKey), depth+1, batch)
			}
		}
	case reflect.Slice, reflect.Array:
		n := v.Len()
		for i := range n {
			walkToolDataForPII(v.Index(i), scope, depth+1, batch)
		}
	case reflect.Struct:
		t := v.Type()
		for i := range v.NumField() {
			sf := t.Field(i)
			if !sf.IsExported() {
				continue
			}
			fieldName := sf.Name
			if tag := sf.Tag.Get("json"); tag != "" {
				tagName, _, _ := strings.Cut(tag, ",")
				if tagName == "-" {
					continue
				}
				if tagName != "" {
					fieldName = tagName
				}
			}
			normKey := normalizePIIFieldKey(fieldName)
			fv := v.Field(i)
			unwrapped := fv
			for unwrapped.Kind() == reflect.Pointer || unwrapped.Kind() == reflect.Interface {
				if unwrapped.IsNil() {
					break
				}
				unwrapped = unwrapped.Elem()
			}
			if unwrapped.IsValid() && unwrapped.Kind() == reflect.String {
				recordPIIKeyValue(normKey, unwrapped.String(), scope, batch)
				continue
			}
			walkToolDataForPII(fv, nextPIIScope(scope, normKey), depth+1, batch)
		}
	}
}

// registerPIIFromResultCards 从已持久化的 result_cards_json 重建请求级 PIISanitizer 词表，
// 确保 HITL 确认续跑或跨重启恢复时，历史卡片涉及的学生、家长与班级名称都能正确假名化与还原。
func registerPIIFromResultCards(pii *service.PIISanitizer, cards []map[string]any) {
	if pii == nil || len(cards) == 0 {
		return
	}
	var batch service.PIIEntityBatch
	for _, card := range cards {
		if card == nil {
			continue
		}
		if uiPayload, ok := card["uiPayload"]; ok && uiPayload != nil {
			sub := extractPIIFromToolData(uiPayload)
			batch.StudentNames = append(batch.StudentNames, sub.StudentNames...)
			batch.ParentNames = append(batch.ParentNames, sub.ParentNames...)
			batch.ClassNames = append(batch.ClassNames, sub.ClassNames...)
		}

		cardType := strings.TrimSpace(mapStr(card, "cardType"))
		if cardType == "gradebook_analytics" {
			title := strings.TrimSpace(mapStr(card, "title"))
			if cls, ok := strings.CutSuffix(title, " 成绩分析"); ok && strings.TrimSpace(cls) != "" {
				batch.ClassNames = append(batch.ClassNames, strings.TrimSpace(cls))
			}
		}

		if metrics, ok := toAnySlice(card["metrics"]); ok {
			for _, rawM := range metrics {
				m, ok := rawM.(map[string]any)
				if !ok {
					continue
				}
				if strings.TrimSpace(mapStr(m, "label")) == "学生" {
					if v := strings.TrimSpace(mapStr(m, "value")); v != "" && v != "未知学生" {
						batch.StudentNames = append(batch.StudentNames, v)
					}
				}
			}
		}

		if items, ok := toAnySlice(card["items"]); ok {
			for _, rawIt := range items {
				it, ok := rawIt.(map[string]any)
				if !ok {
					continue
				}
				if meta, ok := it["meta"]; ok && meta != nil {
					sub := extractPIIFromToolData(meta)
					batch.StudentNames = append(batch.StudentNames, sub.StudentNames...)
					batch.ParentNames = append(batch.ParentNames, sub.ParentNames...)
					batch.ClassNames = append(batch.ClassNames, sub.ClassNames...)
				}
				title := strings.TrimSpace(mapStr(it, "title"))
				subtitle := strings.TrimSpace(mapStr(it, "subtitle"))
				switch cardType {
				case "roster":
					if title != "" {
						batch.StudentNames = append(batch.StudentNames, title)
					}
					if rest, ok := strings.CutPrefix(subtitle, "家长："); ok {
						for part := range strings.SplitSeq(rest, "、") {
							name := strings.TrimSpace(part)
							if idx := strings.IndexAny(name, "(（"); idx > 0 {
								name = strings.TrimSpace(name[:idx])
							}
							if name != "" {
								batch.ParentNames = append(batch.ParentNames, name)
							}
						}
					}
				case "submission_list", "gradebook_analytics":
					if title != "" {
						batch.StudentNames = append(batch.StudentNames, title)
					}
				case "leaves_and_announcements":
					if rest, ok := strings.CutPrefix(title, "[请假]"); ok {
						name := strings.TrimSpace(rest)
						if idx := strings.IndexAny(name, "(（"); idx > 0 {
							name = strings.TrimSpace(name[:idx])
						}
						if name != "" {
							batch.StudentNames = append(batch.StudentNames, name)
						}
					}
				case "leave_request", "attendance":
					name := title
					if idx := strings.IndexAny(name, "(（·"); idx > 0 {
						name = strings.TrimSpace(name[:idx])
					}
					if name != "" {
						batch.StudentNames = append(batch.StudentNames, name)
					}
				}
			}
		}
	}
	pii.RegisterBatch(batch)
}

// maskAgentContextForLLM 返回脱敏后的 AgentContext 副本，确保发往外部大模型或 Mock 规划器的结构化上下文不含明文 PII。
func maskAgentContextForLLM(pii *service.PIISanitizer, safeCtx *ai.AgentContextPayload) *ai.AgentContextPayload {
	if safeCtx == nil || pii == nil {
		return safeCtx
	}
	cp := *safeCtx
	cp.ClassName = pii.Mask(cp.ClassName)
	cp.StudentName = pii.Mask(cp.StudentName)
	cp.Summary = pii.Mask(cp.Summary)
	if len(safeCtx.Entities) > 0 {
		cp.Entities = make([]ai.AgentFocusedEntity, len(safeCtx.Entities))
		for i, e := range safeCtx.Entities {
			e.Label = pii.Mask(e.Label)
			e.Sublabel = pii.Mask(e.Sublabel)
			cp.Entities[i] = e
		}
	}
	return &cp
}

func (s *RuntimeService) CreateRun(ctx context.Context, user *auth.AuthUser, in CreateRunRequest) (CreateRunResponse, error) {
	if err := s.CheckExamAILock(ctx, user); err != nil {
		return CreateRunResponse{}, err
	}
	sanitizedAttachments, imgErr := ai.ResolveEffectiveImageAttachments(in.ImageDataURL, in.Attachments)
	if imgErr != nil {
		return CreateRunResponse{}, imgErr
	}
	var imageDataURLs []string
	imageDataURL := ""
	if len(sanitizedAttachments) > 0 {
		imageDataURLs = make([]string, len(sanitizedAttachments))
		for i, att := range sanitizedAttachments {
			imageDataURLs[i] = att.DataURL
		}
		imageDataURL = imageDataURLs[0]
	}

	locale := in.Locale
	if locale == "" && user != nil {
		locale = user.PreferredLocale
	}
	if locale != "en" {
		locale = "zh-CN"
	}

	message := strings.TrimSpace(in.Message)
	if message == "" && imageDataURL != "" {
		if locale == "en" {
			message = "Please analyze this image and answer my question."
		} else {
			message = "请结合这张图片为我解答。"
		}
	}
	if message == "" {
		return CreateRunResponse{}, apierror.BadRequest("VALIDATION_ERROR", "message 不能为空。")
	}

	var provID ai.ProviderID
	var provPtr *string
	if strings.TrimSpace(in.Provider) != "" {
		if norm, ok := ai.NormalizeProviderID(in.Provider); ok {
			provID = norm
			p := string(norm)
			provPtr = &p
		}
	}

	if imageDataURL != "" {
		meta := ai.CallMeta{Endpoint: "agent.run", Locale: locale}
		if user != nil {
			meta.SchoolID = user.SchoolID
			meta.UserID = user.ID
			meta.Role = user.Role
		}
		if err := s.aiRegistry.CheckVisionSupport(ai.WithCallMeta(ctx, meta), provID, in.APIKey, in.BaseURL); err != nil {
			return CreateRunResponse{}, err
		}
	}

	var repo *runtimeRepo
	var txBeginner agentTxBeginner
	if s.createRunTxBeginner != nil {
		txBeginner = s.createRunTxBeginner
		repo = s.repo
		if repo == nil {
			repo = newRuntimeRepo(nil)
		}
	} else {
		var rErr error
		repo, rErr = s.requireRepo()
		if rErr != nil {
			return CreateRunResponse{}, rErr
		}
		txBeginner = repo.pool
	}

	var session SessionItem
	isExistingSession := strings.TrimSpace(in.SessionID) != ""
	if isExistingSession {
		trimmedSID := strings.TrimSpace(in.SessionID)
		var existing *sessionRow
		var err error
		if s.sessionOwnershipLoader != nil {
			existing, err = s.sessionOwnershipLoader(ctx, user, trimmedSID)
		} else {
			existing, err = s.assertSessionOwnership(ctx, user, trimmedSID)
		}
		if err != nil {
			return CreateRunResponse{}, err
		}
		session = mapSessionRow(*existing)
	} else {
		var err error
		session, err = s.CreateSession(ctx, user, CreateSessionRequest{
			Title:     textutil.TruncateRunes(message, 48),
			StudentID: in.StudentID,
		})
		if err != nil {
			return CreateRunResponse{}, err
		}
	}

	verifiedStudentID, err := resolveSessionStudentScopeWith(
		ctx,
		user,
		session.StudentID,
		in.StudentID,
		s.verifyParentChildAccess,
	)
	if err != nil {
		return CreateRunResponse{}, err
	}

	// 会话级内存互斥锁：串行化同一会话的并发 CreateRun 请求，避免并发读取旧 last_run_id 并覆盖上下文。
	unlockSession := s.lockSessionCreate(session.ID)
	defer unlockSession()

	runID := "agrun_" + ai.RandomHex(6)
	now := time.Now().UTC()
	timeoutSec := in.TimeoutSeconds
	if timeoutSec <= 0 {
		timeoutSec = DefaultRunTimeoutSeconds
	}
	if timeoutSec < 15 {
		timeoutSec = 15
	}
	if timeoutSec > 600 {
		timeoutSec = 600
	}
	timeoutAt := now.Add(time.Duration(timeoutSec) * time.Second)

	baseSystemMessages := make([]ai.Message, 0, 8)
	authRole, safeAgentCtx := s.prepareSanitizedAgentContext(ctx, user, in.AgentContext, derefTrimmedString(verifiedStudentID))
	if authPrompt := service.BuildAuthoritativeSystemPrompt(authRole, locale); authPrompt != "" {
		baseSystemMessages = append(baseSystemMessages, ai.Message{
			Role:       "system",
			Content:    authPrompt,
			SystemKind: ai.SystemKindAuthoritativeGuardrail,
		})
	}
	if s.services != nil && s.services.CustomInstructionsSvc != nil {
		classIDForInstr := ""
		if safeAgentCtx != nil {
			classIDForInstr = safeAgentCtx.ClassID
		}
		if instrMsg := s.services.CustomInstructionsSvc.ResolveEffectiveInstructionsBlock(ctx, user, authRole, locale, classIDForInstr); instrMsg != "" {
			baseSystemMessages = append(baseSystemMessages, ai.Message{
				Role:       "system",
				Content:    instrMsg,
				SystemKind: ai.SystemKindCustomInstructions,
			})
		}
	}
	if authRole == "parent" && verifiedStudentID != nil && strings.TrimSpace(*verifiedStudentID) != "" {
		if parentPrompt := s.buildParentSingleChildGuardrailPrompt(ctx, user, strings.TrimSpace(*verifiedStudentID), locale, safeAgentCtx); parentPrompt != "" {
			baseSystemMessages = append(baseSystemMessages, ai.Message{
				Role:       "system",
				Content:    parentPrompt,
				SystemKind: ai.SystemKindAuthoritativeGuardrail,
			})
		}
	}
	if safeAgentCtx != nil {
		if ctxContent := service.BuildSanitizedAgentContextMessage(authRole, locale, safeAgentCtx); ctxContent != "" {
			baseSystemMessages = append(baseSystemMessages, ai.Message{
				Role:       "system",
				Content:    ctxContent,
				SystemKind: ai.SystemKindWorkspaceContext,
			})
		}
	}

	persistedAttachments := ai.BuildPersistedImageAttachments(imageDataURL, sanitizedAttachments)
	attachmentsJSON := "[]"
	if len(persistedAttachments) > 0 {
		if rawAtts, mErr := json.Marshal(persistedAttachments); mErr == nil {
			attachmentsJSON = string(rawAtts)
		}
	}

	modelPtr := strPtr(in.Model)
	queuedPayload := map[string]any{
		"status":    "queued",
		"sessionId": session.ID,
	}
	if ai.IsForceMock(ctx) {
		queuedPayload["force_mock"] = true
	}

	var step RunStepItem
	var finalMsgBytes []byte
	if _, txErr := runTxWith(ctx, txBeginner, func(tx pgx.Tx) error {
		lockedLastRunID := session.LastRunID
		if isExistingSession {
			// 行级锁锁定会话记录并读取最新 last_run_id，防止并发读取陈旧历史。
			var dbLastRunID *string
			if err := tx.QueryRow(ctx, `
				SELECT last_run_id FROM agent_sessions
				WHERE id = $1 AND user_id = $2 AND school_id = $3
				FOR UPDATE`,
				session.ID, user.ID, user.SchoolID,
			).Scan(&dbLastRunID); err != nil {
				if errors.Is(err, pgx.ErrNoRows) {
					return apierror.NotFound("SESSION_NOT_FOUND", "未找到该 Agent 会话。")
				}
				return err
			}
			lockedLastRunID = dbLastRunID

			// 检查是否存在 queued / running / awaiting_confirmation 的活跃运行。
			var activeRunID, activeStatus string
			activeErr := tx.QueryRow(ctx, `
				SELECT id, status FROM agent_runs
				WHERE session_id = $1 AND user_id = $2 AND school_id = $3
				  AND status IN ('queued', 'running', 'awaiting_confirmation')
				ORDER BY created_at DESC
				LIMIT 1
				FOR UPDATE`,
				session.ID, user.ID, user.SchoolID,
			).Scan(&activeRunID, &activeStatus)
			if activeErr == nil && activeRunID != "" {
				return newSessionBusyError(session.ID, activeRunID, activeStatus)
			}
			if activeErr != nil && !errors.Is(activeErr, pgx.ErrNoRows) {
				return activeErr
			}
		}

		historyMessages := make([]ai.Message, 0, len(baseSystemMessages)+12)
		historyMessages = append(historyMessages, baseSystemMessages...)
		if lockedLastRunID != nil && *lockedLastRunID != "" {
			var prevMsgJSON string
			if err := tx.QueryRow(ctx, `SELECT messages_json FROM agent_runs WHERE id = $1 AND user_id = $2 LIMIT 1`, *lockedLastRunID, user.ID).Scan(&prevMsgJSON); err == nil {
				prevMsgs := safeJSONUnmarshal(prevMsgJSON, []ai.Message{})
				if len(prevMsgs) > 10 {
					prevMsgs = prevMsgs[len(prevMsgs)-10:]
				}
				for _, m := range prevMsgs {
					if m.Role == "user" || m.Role == "assistant" {
						historyMessages = append(historyMessages, ai.Message{Role: m.Role, Content: m.Content})
					}
				}
			}
		}
		historyMessages = append(historyMessages, buildAgentUserMessage(message, imageDataURL, imageDataURLs))
		finalMsgBytes, _ = json.Marshal(historyMessages)

		if _, err := tx.Exec(ctx, `
			INSERT INTO agent_runs (
				id, session_id, school_id, user_id, role, student_id, status,
				provider, model, locale, input_message, attachments_json, messages_json,
				final_output, result_cards_json, error_code, error_message,
				last_seq, heartbeat_at, timeout_at, started_at, completed_at, created_at, updated_at
			) VALUES ($1,$2,$3,$4,$5,$6,'queued',$7,$8,$9,$10,$11,$12,'','[]',NULL,NULL,0,$13,$14,NULL,NULL,$13,$13)`,
			runID, session.ID, user.SchoolID, user.ID, user.Role, verifiedStudentID,
			provPtr, modelPtr, locale, message, attachmentsJSON, string(finalMsgBytes), now, timeoutAt,
		); err != nil {
			return err
		}

		curSeq := 0
		var sErr error
		step, sErr = repo.appendStepTx(ctx, tx, runID, &curSeq, "status_change", "任务已入队", queuedPayload, now)
		if sErr != nil {
			return sErr
		}

		if _, err := tx.Exec(ctx, `
			UPDATE agent_runs SET last_seq = $1, heartbeat_at = $2, updated_at = $2 WHERE id = $3`,
			curSeq, now, runID,
		); err != nil {
			return err
		}

		if _, err := tx.Exec(ctx, `UPDATE agent_sessions SET last_run_id = $1, updated_at = $2 WHERE id = $3`, runID, now, session.ID); err != nil {
			return err
		}
		return nil
	}); txErr != nil {
		return CreateRunResponse{}, txErr
	}

	var runItem RunItem
	if s.createRunTxBeginner == nil && repo != nil && repo.pool != nil {
		rRow, err := repo.getRunByID(ctx, runID)
		if err != nil || rRow == nil {
			return CreateRunResponse{}, fmt.Errorf("failed to reload created run: %w", err)
		}
		runItem = mapRunRow(*rRow)
	} else {
		runItem = mapRunRow(runRow{
			ID:              runID,
			SessionID:       session.ID,
			SchoolID:        user.SchoolID,
			UserID:          user.ID,
			Role:            user.Role,
			StudentID:       verifiedStudentID,
			Status:          "queued",
			Provider:        provPtr,
			Model:           modelPtr,
			Locale:          locale,
			InputMessage:    message,
			AttachmentsJSON: attachmentsJSON,
			MessagesJSON:    string(finalMsgBytes),
			ResultCardsJSON: "[]",
			LastSeq:         step.Seq,
			HeartbeatAt:     now,
			TimeoutAt:       timeoutAt,
			CreatedAt:       now,
			UpdatedAt:       now,
		})
	}
	session.LastRunID = &runID
	session.UpdatedAt = formatTime(now)

	return CreateRunResponse{
		Session: session,
		Run:     runItem,
		LastSeq: step.Seq,
	}, nil
}

func (s *RuntimeService) ExecuteRun(ctx context.Context, runID string, user *auth.AuthUser, opts RunExecutionOptions) (RunItem, error) {
	if lockErr := s.CheckExamAILock(ctx, user); lockErr != nil {
		_, errCode, errMsg := ExtractErrorInfo(lockErr)
		if errCode == "" {
			errCode = service.ErrCodeExamInProgressAILocked
		}
		if errMsg == "" {
			errMsg = lockErr.Error()
		}
		if s.repo != nil && s.repo.pool != nil {
			if initialRow, qErr := s.repo.getRunByID(ctx, runID); qErr == nil && initialRow != nil && user != nil && initialRow.UserID == user.ID && initialRow.SchoolID == user.SchoolID {
				marked := s.markRunFailed(ctx, runID, user, initialRow.StudentID, errCode, errMsg)
				if !marked {
					s.cleanupEphemeralOpts(runID)
					s.notifyRun(runID)
				}
				if updatedRow, rErr := s.repo.getRunByID(ctx, runID); rErr == nil && updatedRow != nil {
					return mapRunRow(*updatedRow), lockErr
				}
				return RunItem{}, lockErr
			}
		}
		s.cleanupEphemeralOpts(runID)
		s.notifyRun(runID)
		return RunItem{}, lockErr
	}
	repo, err := s.requireRepo()
	if err != nil {
		return RunItem{}, err
	}
	initialRow, err := repo.getRunByID(ctx, runID)
	if err != nil {
		return RunItem{}, err
	}
	if initialRow == nil || initialRow.UserID != user.ID || initialRow.SchoolID != user.SchoolID {
		return RunItem{}, apierror.NotFound("RUN_NOT_FOUND", "未找到对应的 Agent 运行记录。")
	}

	switch initialRow.Status {
	case "cancelled", "completed", "failed", "timed_out":
		return mapRunRow(*initialRow), nil
	}
	if !initialRow.TimeoutAt.IsZero() && time.Now().UTC().After(initialRow.TimeoutAt) {
		bgCtx, bgCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer bgCancel()
		reconciled := s.reconcileRunTimeout(bgCtx, *initialRow)
		return mapRunRow(reconciled), nil
	}

	locale := "zh-CN"
	if initialRow.Locale == "en" {
		locale = "en"
	}
	workingMessages := safeJSONUnmarshal(initialRow.MessagesJSON, []ai.Message{{Role: "user", Content: initialRow.InputMessage}})
	collectedCards := safeJSONUnmarshal(initialRow.ResultCardsJSON, []map[string]any{})
	if collectedCards == nil {
		collectedCards = []map[string]any{}
	}

	visibleTools := s.filterVisibleToolsForRun(user, opts.ReadOnlyToolsOnly)
	aiTools := make([]ai.ToolDefinition, 0, len(visibleTools))
	for _, vt := range visibleTools {
		aiTools = append(aiTools, ai.ToolDefinition{
			Name:        vt.Name,
			Description: vt.Description,
			Parameters:  vt.Parameters,
		})
	}

	_, _ = repo.startRunBatch(ctx, runID, []batchStepSpec{
		{
			StepType: "status_change",
			Title:    "后台执行中",
			Payload:  map[string]any{"status": "running"},
		},
		{
			StepType: "plan",
			Title:    "正在分析意图并规划执行步骤",
			Payload: map[string]any{
				"availableToolsCount": len(aiTools),
				"role":                user.Role,
			},
		},
	})
	s.notifyRun(runID)

	// Deterministic minor safety input short-circuit across all roles (zero upstream LLM call).
	if inSafety := s.checkStudentInputMinorSafety(ctx, user, initialRow.InputMessage, locale, initialRow.SessionID); inSafety.Blocked {
		safeReply := inSafety.SafeResponse
		workingMessages = append(workingMessages, ai.Message{Role: "assistant", Content: safeReply})
		wmBytes, _ := json.Marshal(workingMessages)
		cardsBytes, _ := json.Marshal(collectedCards)
		completedNow := time.Now().UTC()
		s.publishRunDelta(runID, RunDeltaEvent{
			RunID: runID,
			Delta: safeReply,
		})
		if committed, _ := runTx(ctx, repo.pool, func(tx pgx.Tx) error {
			var curStatus string
			var curSeq int
			if err := tx.QueryRow(ctx, `SELECT status, last_seq FROM agent_runs WHERE id = $1 FOR UPDATE`, runID).Scan(&curStatus, &curSeq); err != nil {
				return err
			}
			switch curStatus {
			case "cancelled", "completed", "failed", "timed_out":
				return errTxAbort
			}
			if _, err := repo.appendStepTx(ctx, tx, runID, &curSeq, "assistant_message", "安全守护回复", map[string]any{
				"content":      safeReply,
				"finishReason": "safety_short_circuit",
				"guardrail":    inSafety.RuleName,
			}, completedNow); err != nil {
				return err
			}
			if _, err := repo.appendStepTx(ctx, tx, runID, &curSeq, "status_change", "任务已完成", map[string]any{
				"status": "completed",
			}, completedNow); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `
				UPDATE agent_runs
				SET status = 'completed',
				    messages_json = $1,
				    final_output = $2,
				    result_cards_json = $3,
				    last_seq = $4,
				    completed_at = $5,
				    heartbeat_at = $5,
				    updated_at = $5
				WHERE id = $6`,
				string(wmBytes), safeReply, string(cardsBytes), curSeq, completedNow, runID,
			)
			return err
		}); committed {
			s.cleanupEphemeralOpts(runID)
			s.notifyRun(runID)
		}
		readCtx, readCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer readCancel()
		if finalRow, qErr := repo.getRunByID(readCtx, runID); qErr == nil && finalRow != nil {
			return mapRunRow(*finalRow), nil
		}
		return RunItem{}, nil
	}

	var pausedForConfirmation atomic.Bool
	var cancelledDuringLoop atomic.Bool

	isRunCancelled := func() bool {
		if s.isRunCancelledInMemory(runID) {
			return true
		}
		if ctx.Err() == nil {
			return false
		}
		var st string
		if qErr := repo.pool.QueryRow(context.Background(), `SELECT status FROM agent_runs WHERE id = $1 LIMIT 1`, runID).Scan(&st); qErr == nil && st == "cancelled" {
			return true
		}
		return false
	}

	provider := opts.Provider
	if provider == "" && initialRow.Provider != nil && *initialRow.Provider != "" {
		if norm, ok := ai.NormalizeProviderID(*initialRow.Provider); ok {
			provider = norm
		}
	}
	model := opts.Model
	if model == "" && initialRow.Model != nil {
		model = *initialRow.Model
	}
	maxSteps := opts.MaxSteps
	if maxSteps <= 0 {
		maxSteps = 6
	}
	aiRole := user.Role
	if aiRole == "admin" {
		aiRole = "teacher"
	}

	deltaWriter := newAsyncDeltaWriter(deltaWriterConfig{
		RuneThreshold: defaultDeltaPersistRuneThreshold,
		FlushWindow:   defaultDeltaPersistWindow,
		WriteTimeout:  defaultDeltaWriteTimeout,
		BaseCtx:       ctx,
		ErrorRecorder: s.getErrorRecorder(),
	}, func(writeCtx context.Context, chunk string, prov string) error {
		_, err := repo.appendStep(writeCtx, runID, "assistant_delta", "流式回复片段", map[string]any{
			"delta":    chunk,
			"provider": prov,
		})
		return err
	})
	closeDeltaWriter := func() {
		drainCtx, drainCancel := context.WithTimeout(context.Background(), defaultDeltaDrainTimeout)
		defer drainCancel()
		_ = deltaWriter.Close(drainCtx)
	}
	defer closeDeltaWriter()

	runStartedAt := time.Now()
	callEndpoint := strings.TrimSpace(opts.Endpoint)
	if callEndpoint == "" {
		callEndpoint = AgentRunEndpointInteractive
	}
	aiCallCtx := ai.WithCallMeta(ctx, ai.CallMeta{
		SchoolID:   user.SchoolID,
		UserID:     user.ID,
		Role:       user.Role,
		Endpoint:   callEndpoint,
		AgentRunID: runID,
		SessionID:  initialRow.SessionID,
		Locale:     locale,
		IsDemo:     user.IsDemo,
	})

	_, safeAgentCtx := s.prepareSanitizedAgentContext(ctx, user, opts.AgentContext, derefTrimmedString(initialRow.StudentID))
	pii := s.getOrInitRunPIISanitizer(runID, user, safeAgentCtx, collectedCards)
	outboundMessages := pii.MaskMessages(workingMessages)
	outboundAgentCtx := maskAgentContextForLLM(pii, safeAgentCtx)

	var workingMessagesMu sync.Mutex
	var collectedCitationsMu sync.Mutex
	collectedCitations := make([]CitationItem, 0)

	var studentStreamGuard *service.StudentStreamGuard
	var studentSocraticOpts service.SocraticGuardOptions
	var clientTTFTMs atomic.Int64
	emitGuardedDelta := func(chunk string, providerName string) {
		if chunk == "" || pausedForConfirmation.Load() || cancelledDuringLoop.Load() || ctx.Err() != nil {
			return
		}
		clientTTFTMs.CompareAndSwap(0, max(time.Since(runStartedAt).Milliseconds(), 1))
		s.publishRunDelta(runID, RunDeltaEvent{
			RunID:    runID,
			Delta:    chunk,
			Provider: providerName,
			Model:    model,
		})
		deltaWriter.Append(chunk, providerName)
	}
	var refAnswers []string
	if user.Role == "student" {
		// 仅在服务端内存中加载关联作业与错题的参考答案用于护栏事后比对，严禁写入提示词或日志。
		refAnswers = service.LoadAgentContextReferenceAnswers(ctx, repo.pool, user.ID, safeAgentCtx)
	}
	studentSocraticOpts = s.buildStudentSocraticGuardOptions(ctx, user, locale, refAnswers, initialRow.SessionID)
	studentStreamGuard = service.NewStudentStreamGuard(studentSocraticOpts, pii, func(safeChunk string) {
		emitGuardedDelta(safeChunk, deltaWriter.Provider())
	})

	resolvedTools, resolvedToolChoice, remainingSteps := resolveRunToolOptions(aiTools, workingMessages, maxSteps, opts)

	chatResp, chatErr := s.aiRegistry.ChatWithToolsStream(aiCallCtx, ai.ChatRequest{
		Provider:      provider,
		Model:         model,
		APIKey:        opts.APIKey,
		BaseURL:       opts.BaseURL,
		AllowFallback: new(opts.AllowFallback),
		SessionID:     initialRow.SessionID,
		Role:          aiRole,
		Locale:        locale,
		AgentContext:  outboundAgentCtx,
		Messages:      outboundMessages,
		Tools:         resolvedTools,
		ToolChoice:    resolvedToolChoice,
		MaxSteps:      remainingSteps,
		BeforeStepHook: func(stepCtx context.Context, step int) []ai.Message {
			steers := s.consumeRunSteerMessages(runID)
			if len(steers) == 0 {
				return nil
			}
			out := make([]ai.Message, 0, len(steers))
			persistedSteers := make([]ai.Message, 0, len(steers))
			for _, st := range steers {
				if inSafety := s.checkStudentInputMinorSafety(stepCtx, user, st.Message, locale, initialRow.SessionID); inSafety.Blocked {
					continue
				}
				injectedAt := time.Now().UTC().Format(time.RFC3339)
				maskedMsg := pii.Mask(st.Message)
				out = append(out, ai.Message{
					Role:    "user",
					Content: "[用户中途补充纠偏指令] " + maskedMsg,
				})
				persistedSteers = append(persistedSteers, ai.Message{
					Role:    "user",
					Content: "[用户中途补充纠偏指令] " + st.Message,
				})
				if repo != nil && repo.pool != nil {
					_, _ = repo.appendStep(stepCtx, runID, "status_change", "已注入中途纠偏："+truncateUTF8Runes(st.Message, 60), map[string]any{
						"kind":       "run.steered",
						"steerId":    st.ID,
						"message":    st.Message,
						"step":       step,
						"injectedAt": injectedAt,
					})
					s.notifyRun(runID)
				}
				s.publishRunSteered(runID, RunSteeredEvent{
					SteerID:    st.ID,
					RunID:      runID,
					Message:    st.Message,
					Step:       step,
					InjectedAt: injectedAt,
				})
			}
			if len(persistedSteers) > 0 {
				workingMessagesMu.Lock()
				workingMessages = append(workingMessages, persistedSteers...)
				workingMessagesMu.Unlock()
			}
			return out
		},
	}, func(stepCtx context.Context, tc ai.ToolCall, step int, _ string) (ai.ToolExecutionOutcome, error) {
		if isRunCancelled() {
			cancelledDuringLoop.Store(true)
			return ai.ToolExecutionOutcome{
				Output:   `{"ok":false,"error":"RUN_CANCELLED","message":"任务已被用户取消"}`,
				IsError:  true,
				StopLoop: true,
			}, nil
		}

		// Drain any buffered/in-flight assistant_delta steps before writing tool_call so step seq remains strictly ordered.
		_ = deltaWriter.Flush(stepCtx)

		_, _ = repo.appendStep(stepCtx, runID, "tool_call", "调用工具："+tc.Name, map[string]any{
			"step":       step,
			"toolCallId": tc.ID,
			"toolName":   tc.Name,
			"arguments":  tc.Arguments,
		})
		s.notifyRun(runID)

		recordValidationFailure := func(toolName string, risk RiskLevel, paramsBefore map[string]any, stepTitle, code, msg string, includeMsg bool) {
			auditIn := newRunAuditInput(user, initialRow.SessionID, runID, toolName, risk, "validation_failed", "error", paramsBefore).
				withError(code, msg)
			payload := map[string]any{
				"toolCallId": tc.ID,
				"toolName":   toolName,
				"ok":         false,
				"errorCode":  code,
			}
			if includeMsg {
				payload["message"] = msg
			}
			_, _ = repo.commitStepsAndAudit(stepCtx, runID, &auditIn, []batchStepSpec{
				{StepType: "tool_result", Title: stepTitle, Payload: payload},
			})
			s.notifyRun(runID)
		}

		toolDef := s.toolRegistry.Get(tc.Name)
		if toolDef == nil {
			errCode := "TOOL_NOT_FOUND"
			errMsg := fmt.Sprintf(`工具 %q 未注册`, tc.Name)
			recordValidationFailure(tc.Name, RiskRead, tc.Arguments, "工具未找到："+tc.Name, errCode, errMsg, false)
			return ai.ToolExecutionOutcome{Output: `{"ok":false,"error":"TOOL_NOT_FOUND"}`, IsError: true}, nil
		}
		if isToolBlockedByReadOnlyPolicy(toolDef, opts.ReadOnlyToolsOnly) {
			errCode := "READ_ONLY_TOOLS_ONLY"
			errMsg := "只读定时工作流禁止调用写操作工具。"
			recordValidationFailure(toolDef.Name, toolDef.RiskLevel, tc.Arguments, "只读策略已拦截："+toolDef.Name, errCode, errMsg, true)
			outBytes, _ := json.Marshal(map[string]any{"ok": false, "error": errCode, "message": errMsg})
			return ai.ToolExecutionOutcome{Output: string(outBytes), IsError: true}, nil
		}

		// 1. Enrich context-aware arguments BEFORE evaluating HITL policy so risk level matches actual scope.
		enrichedArgs := enrichToolArgsFromContext(toolDef, tc.Arguments, safeAgentCtx, user)
		enrichedMap, _ := enrichedArgs.(map[string]any)
		if enrichedMap == nil {
			enrichedMap = map[string]any{}
		}
		policy := EvaluateHitlPolicy(toolDef, enrichedMap)
		if policy.RequiresConfirmation {
			// 2. RBAC check
			if _, roleErr := AssertToolRole(user, toolDef.AllowedRoles); roleErr != nil {
				_, code, msg := ExtractErrorInfo(roleErr)
				recordValidationFailure(toolDef.Name, policy.EffectiveRiskLevel, enrichedMap, "权限校验未通过："+toolDef.Name, code, msg, true)
				outBytes, _ := json.Marshal(map[string]any{"ok": false, "error": code, "message": msg})
				return ai.ToolExecutionOutcome{Output: string(outBytes), IsError: true}, nil
			}

			// 3. JSON Schema validation on enriched arguments, then re-evaluate policy on validated values
			validation := ValidateJSONSchema(toolDef.InputSchema, enrichedMap)
			if !validation.OK {
				code := "VALIDATION_ERROR"
				msg := validation.Message
				recordValidationFailure(toolDef.Name, policy.EffectiveRiskLevel, enrichedMap, "参数校验失败："+toolDef.Name, code, msg, true)
				outBytes, _ := json.Marshal(map[string]any{"ok": false, "error": code, "message": msg})
				return ai.ToolExecutionOutcome{Output: string(outBytes), IsError: true}, nil
			}
			policy = EvaluateHitlPolicy(toolDef, validation.Value)

			// 4. Multi-tenant data isolation guard
			reqID := opts.RequestID
			if reqID == "" {
				reqID = observability.RequestIDFromContext(stepCtx)
			}
			execCtx := &ToolExecutionContext{
				User:               user,
				Services:           s.services,
				Confirmed:          false,
				Locale:             locale,
				RequestID:          reqID,
				MaxListItems:       DefaultMaxListItems,
				AgentContext:       safeAgentCtx,
				GuardrailEventSink: s.guardrailEventSink(),
			}
			snapshotParams, guardStage, guardErr := s.evaluateToolPreExecutionGuards(
				stepCtx,
				user,
				initialRow.StudentID,
				toolDef,
				validation.Value,
				execCtx,
				opts.ReadOnlyToolsOnly,
				nil,
				false,
			)
			if guardErr != nil {
				_, code, msg := ExtractErrorInfo(guardErr)
				stepTitle := "数据范围校验未通过：" + toolDef.Name
				switch guardStage {
				case "rbac":
					stepTitle = "权限校验未通过：" + toolDef.Name
				case "read_only":
					stepTitle = "只读策略已拦截：" + toolDef.Name
				case "parent_scope":
					stepTitle = "家长子女上下文校验未通过：" + toolDef.Name
				}
				recordValidationFailure(toolDef.Name, policy.EffectiveRiskLevel, validation.Value, stepTitle, code, msg, true)
				outBytes, _ := json.Marshal(map[string]any{"ok": false, "error": code, "message": msg})
				return ai.ToolExecutionOutcome{Output: string(outBytes), IsError: true}, nil
			}
			validation.Value = snapshotParams

			// 5. Build confirmation preview & persist pending action (ZERO business writes! No duplicate confirmation result_card)
			preview := ConfirmationPreview{
				Title:   "待确认操作：" + toolDef.Name,
				Summary: policy.ImpactSummary,
			}
			if toolDef.BuildConfirmationPreview != nil {
				if p, pErr := toolDef.BuildConfirmationPreview(stepCtx, validation.Value, execCtx); pErr == nil {
					preview = p
				}
			}

			actionID := "agact_" + ai.RandomHex(6)
			idemKey := "idem_" + ai.RandomHex(12)
			createdNow := time.Now().UTC()
			expiresAt := createdNow.Add(time.Duration(policy.TTLSeconds) * time.Second)

			paramsBytes, _ := json.Marshal(validation.Value)
			editableBytes, _ := json.Marshal(policy.EditableFields)
			var wsTargetJSON *string
			if policy.WorkspaceTarget != nil {
				if wsBytes, wsErr := json.Marshal(policy.WorkspaceTarget); wsErr == nil {
					s := string(wsBytes)
					wsTargetJSON = &s
				}
			}

			workingMessagesMu.Lock()
			workingMessages = append(workingMessages, ai.Message{
				Role:      "assistant",
				Content:   "",
				ToolCalls: []ai.ToolCall{tc},
			})
			wmBytes, _ := json.Marshal(workingMessages)
			workingMessagesMu.Unlock()
			cardsBytes, _ := json.Marshal(collectedCards)

			sev := "info"
			if policy.EffectiveRiskLevel == RiskHighRisk {
				sev = "warning"
			}

			committed, txErr := runTx(stepCtx, repo.pool, func(tx pgx.Tx) error {
				var curStatus string
				var curSeq int
				if err := tx.QueryRow(stepCtx, `SELECT status, last_seq FROM agent_runs WHERE id = $1 FOR UPDATE`, runID).Scan(&curStatus, &curSeq); err != nil {
					return err
				}
				if curStatus == "cancelled" || curStatus == "completed" || curStatus == "failed" || curStatus == "timed_out" {
					if curStatus == "cancelled" {
						cancelledDuringLoop.Store(true)
					}
					return errTxAbort
				}

				confirmPayload := map[string]any{
					"actionId":       actionID,
					"toolName":       toolDef.Name,
					"toolCallId":     tc.ID,
					"riskLevel":      policy.EffectiveRiskLevel,
					"summary":        preview.Summary,
					"impactSummary":  policy.ImpactSummary,
					"paramsSnapshot": validation.Value,
					"editableFields": policy.EditableFields,
					"idempotencyKey": idemKey,
					"expiresAt":      formatTime(expiresAt),
				}
				if policy.WorkspaceTarget != nil {
					confirmPayload["workspaceTarget"] = policy.WorkspaceTarget
				}
				if len(policy.RefreshDomains) > 0 {
					confirmPayload["refreshDomains"] = policy.RefreshDomains
				}
				confirmStep, err := repo.appendStepTx(stepCtx, tx, runID, &curSeq, "confirmation_required", preview.Title, confirmPayload, createdNow)
				if err != nil {
					return err
				}

				if _, err := tx.Exec(stepCtx, `
					INSERT INTO agent_pending_actions (
						id, run_id, session_id, step_seq, school_id, actor_user_id, actor_role,
						tool_name, tool_call_id, risk_level, title, summary, impact_summary,
						params_snapshot_json, editable_fields_json, edited_params_json, workspace_target_json,
						idempotency_key, status, expires_at, created_at, updated_at
					) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NULL,$16,$17,'pending',$18,$19,$19)`,
					actionID, runID, initialRow.SessionID, confirmStep.Seq, user.SchoolID, user.ID, user.Role,
					toolDef.Name, tc.ID, string(policy.EffectiveRiskLevel), preview.Title, preview.Summary, policy.ImpactSummary,
					string(paramsBytes), string(editableBytes), wsTargetJSON, idemKey, expiresAt, createdNow,
				); err != nil {
					return err
				}

				if _, err := repo.writeAuditLogWith(stepCtx, tx, newRunAuditInput(
					user, initialRow.SessionID, runID, toolDef.Name, policy.EffectiveRiskLevel,
					"pending_created", "pending", validation.Value,
				).withPendingAction(actionID, idemKey)); err != nil {
					return err
				}

				if _, err := repo.appendStepTx(stepCtx, tx, runID, &curSeq, "status_change", "等待人工确认", map[string]any{
					"status":   "awaiting_confirmation",
					"actionId": actionID,
				}, createdNow); err != nil {
					return err
				}

				if err := repo.dispatchAgentNotificationWith(
					stepCtx, tx, user.SchoolID, user.ID, user.Role, initialRow.StudentID,
					sev, "AI 助手操作待确认", fmt.Sprintf("%s：%s", preview.Title, policy.ImpactSummary), runID,
				); err != nil {
					return err
				}

				_, err = tx.Exec(stepCtx, `
					UPDATE agent_runs
					SET status = 'awaiting_confirmation',
					    messages_json = $1,
					    result_cards_json = $2,
					    last_seq = $3,
					    heartbeat_at = $4,
					    updated_at = $4
					WHERE id = $5`,
					string(wmBytes), string(cardsBytes), curSeq, createdNow, runID,
				)
				return err
			})
			if txErr != nil {
				return ai.ToolExecutionOutcome{}, txErr
			}
			if !committed {
				return ai.ToolExecutionOutcome{
					Output:   `{"ok":false,"error":"RUN_CANCELLED","message":"任务已被用户取消"}`,
					IsError:  true,
					StopLoop: true,
				}, nil
			}
			s.notifyRun(runID)

			pausedForConfirmation.Store(true)
			outBytes, _ := json.Marshal(map[string]any{
				"ok":       true,
				"status":   "awaiting_confirmation",
				"actionId": actionID,
				"message":  "操作已挂起，等待用户确认。",
			})
			return ai.ToolExecutionOutcome{Output: string(outBytes), StopLoop: true}, nil
		}

		// 只读工具执行前：对家长角色强制校验会话绑定的 studentId 作用域并按需回填，阻断跨子女数据读取
		readReqID := opts.RequestID
		if readReqID == "" {
			readReqID = observability.RequestIDFromContext(stepCtx)
		}
		readExecCtx := &ToolExecutionContext{
			User:         user,
			Services:     s.services,
			Confirmed:    false,
			Locale:       locale,
			RequestID:    readReqID,
			MaxListItems: DefaultMaxListItems,
			AgentContext: safeAgentCtx,
		}
		scopedReadArgs, readScopeErr := s.ensureParentToolStudentScope(
			stepCtx, user, initialRow.StudentID, toolDef, enrichedMap, readExecCtx,
		)
		if readScopeErr != nil {
			_, code, msg := ExtractErrorInfo(readScopeErr)
			recordValidationFailure(toolDef.Name, toolDef.RiskLevel, enrichedMap, "家长子女上下文校验未通过："+toolDef.Name, code, msg, true)
			outBytes, _ := json.Marshal(map[string]any{"ok": false, "error": code, "message": msg})
			return ai.ToolExecutionOutcome{Output: string(outBytes), IsError: true}, nil
		}

		// Read-only tool: auto-execute immediately with progressive card_preview & citation_delta streaming.
		stablePreviewID := "preview_" + strings.TrimSpace(tc.ID)
		if stablePreviewID == "preview_" {
			stablePreviewID = CreateCardID()
		}
		var streamedCitations atomic.Bool
		canStreamStructured := func() bool {
			return !pausedForConfirmation.Load() && !cancelledDuringLoop.Load() && stepCtx.Err() == nil && ctx.Err() == nil
		}
		toolRes := s.toolRegistry.Execute(stepCtx, tc.Name, scopedReadArgs, ToolExecuteOptions{
			User:         user,
			Services:     s.services,
			Confirmed:    false,
			Locale:       locale,
			RequestID:    readReqID,
			AgentContext: safeAgentCtx,
			OnCardPreview: func(preview CardPreviewEvent) {
				if !canStreamStructured() {
					return
				}
				if strings.TrimSpace(preview.PreviewID) == "" {
					preview.PreviewID = stablePreviewID
				}
				if strings.TrimSpace(preview.ToolCallID) == "" {
					preview.ToolCallID = tc.ID
				}
				if strings.TrimSpace(preview.ToolName) == "" {
					preview.ToolName = tc.Name
				}
				s.publishRunCardPreview(runID, preview)
			},
			OnCitationDelta: func(citations []CitationItem) {
				if !canStreamStructured() || len(citations) == 0 {
					return
				}
				if s.publishRunCitationDelta(runID, tc.ID, tc.Name, citations) > 0 {
					streamedCitations.Store(true)
				}
			},
		})

		outcomeStatus := "ok"
		var errCodePtr, errMsgPtr *string
		if !toolRes.OK {
			outcomeStatus = "error"
			errCodePtr = strPtr(toolRes.Card.ErrorCode)
			errMsgPtr = strPtr(toolRes.Card.Summary)
		}
		auditIn := newRunAuditInput(
			user, initialRow.SessionID, runID, tc.Name, toolDef.RiskLevel,
			"auto_executed", outcomeStatus, tc.Arguments,
		).withParamsAfter(scopedReadArgs).withErrorPtrs(errCodePtr, errMsgPtr)

		// 先将工具新返回的 PII 实体（显式声明 + Data 兜底提取）动态注册到 PIISanitizer，
		// 再对入模摘要执行统一假名化；授权前端展示的 collectedCards 与 result_card 保持真实姓名。
		maskedToolOutput := maskToolExecutionSummary(pii, toolRes)

		toolCitations := dedupeAndCapCitations(DefaultMaxRunCitations, toolRes.Citations)
		if len(toolCitations) > 0 {
			collectedCitationsMu.Lock()
			collectedCitations = append(collectedCitations, toolCitations...)
			collectedCitationsMu.Unlock()
		}

		// 在落库 commitStepsAndAudit 前推送阶段性引用与卡片预览，待落库后由带正式 step.Seq 的 step 事件覆盖终态。
		if canStreamStructured() {
			if len(toolCitations) > 0 && !streamedCitations.Load() {
				s.publishRunCitationDelta(runID, tc.ID, tc.Name, toolCitations)
			}
			previewStatus := "ready"
			if !toolRes.OK {
				previewStatus = "error"
			}
			cardCopy := toolRes.Card
			s.publishRunCardPreview(runID, CardPreviewEvent{
				PreviewID:   stablePreviewID,
				ToolCallID:  tc.ID,
				ToolName:    tc.Name,
				CardType:    toolRes.Card.CardType,
				UIComponent: toolRes.Card.UIComponent,
				Title:       toolRes.Card.Title,
				Summary:     toolRes.Card.Summary,
				Status:      previewStatus,
				Metrics:     toolRes.Card.Metrics,
				Items:       toolRes.Card.Items,
				UIPayload:   toolRes.Card.UIPayload,
				Card:        &cardCopy,
			})
		}

		collectedCards = append(collectedCards, cardToMap(toolRes.Card))
		workingMessagesMu.Lock()
		workingMessages = append(workingMessages,
			ai.Message{Role: "assistant", Content: "", ToolCalls: []ai.ToolCall{tc}},
			ai.Message{Role: "tool", ToolCallID: tc.ID, ToolName: tc.Name, Content: maskedToolOutput},
		)
		workingMessagesMu.Unlock()

		toolResultPayload := map[string]any{
			"toolCallId": tc.ID,
			"toolName":   tc.Name,
			"ok":         toolRes.OK,
			"summary":    toolRes.Card.Summary,
			"auditId":    toolRes.Audit.AuditID,
		}
		if len(toolCitations) > 0 {
			toolResultPayload["citations"] = toolCitations
		}

		// Batch audit log, tool_result step, result_card step, and heartbeat update into a single transaction.
		// Full messages_json & result_cards_json are persisted on awaiting_confirmation or terminal completion,
		// avoiding O(S^2) full-document rewrites on every intermediate read-only tool step.
		_, _ = repo.commitStepsAndAudit(stepCtx, runID, &auditIn, []batchStepSpec{
			{
				StepType: "tool_result",
				Title:    toolRes.Card.Title,
				Payload:  toolResultPayload,
			},
			{
				StepType: "result_card",
				Title:    toolRes.Card.Title,
				Payload: map[string]any{
					"card": toolRes.Card,
				},
			},
		})
		s.notifyRun(runID)

		return ai.ToolExecutionOutcome{
			Output:  maskedToolOutput,
			IsError: !toolRes.OK,
		}, nil
	}, func(delta string, meta ai.StreamDeltaMeta) {
		if pausedForConfirmation.Load() || cancelledDuringLoop.Load() || ctx.Err() != nil {
			return
		}
		if meta.Provider != "" {
			deltaWriter.SetProvider(string(meta.Provider))
		}
		if meta.Stage == ai.StreamStageToolTransition {
			if studentStreamGuard != nil {
				studentStreamGuard.FlushBoundary()
			}
			_ = deltaWriter.Flush(ctx)
			toolNames := make([]string, 0, len(meta.ToolCalls))
			for _, tc := range meta.ToolCalls {
				if strings.TrimSpace(tc.Name) != "" {
					toolNames = append(toolNames, tc.Name)
				}
			}
			_, _ = repo.appendStep(ctx, runID, "stream_stage", "思考前导完成，进入工具调用", map[string]any{
				"stage":     ai.StreamStageToolTransition,
				"step":      meta.Step,
				"toolNames": toolNames,
				"provider":  string(meta.Provider),
			})
			s.notifyRun(runID)
			return
		}
		if delta == "" {
			return
		}
		safeDelta := ai.SanitizeSecret(delta, opts.APIKey)
		if safeDelta == "" {
			return
		}
		if studentStreamGuard != nil {
			studentStreamGuard.Push(safeDelta)
			return
		}
		emitGuardedDelta(safeDelta, string(meta.Provider))
	})

	var guardedStreamFinalReply string
	hasGuardedStreamFinal := false
	if chatErr == nil && !pausedForConfirmation.Load() && !cancelledDuringLoop.Load() && !isRunCancelled() {
		if studentStreamGuard != nil {
			guardedStreamFinalReply = studentStreamGuard.Finalize(ai.SanitizeSecret(chatResp.Reply, opts.APIKey))
			hasGuardedStreamFinal = true
		}
	}
	closeDeltaWriter()

	if chatErr != nil {
		if observedClientTTFT := clientTTFTMs.Load(); observedClientTTFT > 0 {
			chatResp.Usage.ClientTTFTMs = observedClientTTFT
			chatResp.Usage.TTFTMs = observedClientTTFT
		}
		if chatResp.Usage.UpstreamTTFTMs <= 0 && chatResp.Usage.TTFTMs > 0 {
			chatResp.Usage.UpstreamTTFTMs = chatResp.Usage.TTFTMs
		}
		runLatencyMs := max(time.Since(runStartedAt).Milliseconds(), 1)
		bgCtx, bgCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer bgCancel()
		_ = persistRunUsageMetrics(bgCtx, repo.pool, runID, chatResp.Usage, runLatencyMs)
		if isRunCancelled() {
			latest, _ := repo.getRunByID(bgCtx, runID)
			if latest != nil {
				return mapRunRow(*latest), nil
			}
		}
		safeMsg := ai.SanitizeSecret(chatErr.Error(), opts.APIKey)
		targetStatus, errCode := classifyRunExecutionError(ctx.Err(), chatErr, initialRow.TimeoutAt, time.Now().UTC())
		s.markRunTerminalError(bgCtx, runID, user, initialRow.StudentID, targetStatus, errCode, safeMsg)

		latest, _ := repo.getRunByID(bgCtx, runID)
		if latest != nil {
			return mapRunRow(*latest), nil
		}
		return RunItem{}, chatErr
	}

	if observedClientTTFT := clientTTFTMs.Load(); observedClientTTFT > 0 {
		chatResp.Usage.ClientTTFTMs = observedClientTTFT
		chatResp.Usage.TTFTMs = observedClientTTFT
	}
	if chatResp.Usage.UpstreamTTFTMs <= 0 && chatResp.Usage.TTFTMs > 0 {
		chatResp.Usage.UpstreamTTFTMs = chatResp.Usage.TTFTMs
	}

	if pausedForConfirmation.Load() || cancelledDuringLoop.Load() || isRunCancelled() {
		runLatencyMs := max(time.Since(runStartedAt).Milliseconds(), 1)
		bgCtx, bgCancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer bgCancel()
		_ = persistRunUsageMetrics(bgCtx, repo.pool, runID, chatResp.Usage, runLatencyMs)
		if cancelledDuringLoop.Load() {
			s.cleanupEphemeralOpts(runID)
		}
		latest, _ := repo.getRunByID(bgCtx, runID)
		if latest != nil {
			return mapRunRow(*latest), nil
		}
		return RunItem{}, nil
	}

	finalReply := s.finalizeStudentAgentReply(
		ctx,
		user,
		locale,
		ai.SanitizeSecret(chatResp.Reply, opts.APIKey),
		hasGuardedStreamFinal,
		guardedStreamFinalReply,
		pii,
		studentSocraticOpts,
	)
	workingMessagesMu.Lock()
	workingMessages = append(workingMessages, ai.Message{Role: "assistant", Content: finalReply})
	wmBytes, _ := json.Marshal(workingMessages)
	workingMessagesMu.Unlock()
	completedNow := time.Now().UTC()

	finishReason := chatResp.FinishReason
	if finishReason == "" {
		finishReason = "stop"
	}

	cardsBytes, _ := json.Marshal(collectedCards)
	notifBody := textutil.TruncateRunes(finalReply, 140)
	if notifBody == "" {
		notifBody = "您的后台 AI 助手任务已完成，点击查看结果。"
	}

	collectedCitationsMu.Lock()
	finalCitations := dedupeAndCapCitations(DefaultMaxRunCitations, collectedCitations)
	collectedCitationsMu.Unlock()

	committed, commitErr := s.commitCompletedRun(
		ctx,
		repo,
		runID,
		user,
		initialRow.StudentID,
		opts,
		chatResp,
		finalReply,
		finishReason,
		wmBytes,
		cardsBytes,
		notifBody,
		runStartedAt,
		completedNow,
		finalCitations...,
	)
	if commitErr != nil {
		s.handleCommitCompletedRunFailure(ctx, runID, user, initialRow.StudentID, commitErr)
		return RunItem{}, commitErr
	}
	if committed {
		slog.InfoContext(ctx, "agent_run_completed_metrics",
			slog.String("run_id", runID),
			slog.String("provider", string(chatResp.Provider)),
			slog.String("model", chatResp.Model),
			slog.Int64("upstream_ttft_ms", chatResp.Usage.UpstreamTTFTMs),
			slog.Int64("client_ttft_ms", chatResp.Usage.ClientTTFTMs),
			slog.Int64("ttft_ms", chatResp.Usage.TTFTMs),
			slog.Int64("latency_ms", max(time.Since(runStartedAt).Milliseconds(), 1)),
			slog.Bool("tools_disabled", len(resolvedTools) == 0),
		)
		s.cleanupEphemeralOpts(runID)
		s.notifyRun(runID)
	}

	readCtx, readCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer readCancel()
	finalRow, err := repo.getRunByID(readCtx, runID)
	if err != nil || finalRow == nil {
		return RunItem{}, err
	}
	item := mapRunRow(*finalRow)
	item.UsedFallback = chatResp.UsedFallback
	item.FallbackReason = strings.TrimSpace(chatResp.FallbackReason)
	_, persistedCitations := repo.loadRunStepMetaByRunIDs(readCtx, []string{runID})
	item.Citations = dedupeAndCapCitations(DefaultMaxRunCitations, persistedCitations[runID], finalCitations)
	return item, nil
}

func (s *RuntimeService) handleCommitCompletedRunFailure(
	ctx context.Context,
	runID string,
	user *auth.AuthUser,
	studentID *string,
	commitErr error,
) {
	failCtx, failCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer failCancel()
	slog.WarnContext(ctx, "agent_run_commit_completed_failed",
		slog.String("run_id", runID),
		slog.String("error", commitErr.Error()),
	)
	_ = s.markRunTerminalError(failCtx, runID, user, studentID, "failed", "RUN_COMMIT_FAILED", fmt.Sprintf("任务结果提交失败：%v", commitErr))
	s.cleanupEphemeralOpts(runID)
	s.notifyRun(runID)
}

func (s *RuntimeService) commitCompletedRun(
	ctx context.Context,
	repo *runtimeRepo,
	runID string,
	user *auth.AuthUser,
	studentID *string,
	opts RunExecutionOptions,
	chatResp ai.ChatResponse,
	finalReply string,
	finishReason string,
	wmBytes []byte,
	cardsBytes []byte,
	notifBody string,
	runStartedAt time.Time,
	completedNow time.Time,
	citations ...CitationItem,
) (bool, error) {
	commitCtx, commitCancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer commitCancel()

	var txBeginner agentTxBeginner
	if s.completionTxBeginner != nil {
		txBeginner = s.completionTxBeginner
	} else if repo != nil && repo.pool != nil {
		txBeginner = repo.pool
	}

	var committed bool
	var commitErr error
	if txBeginner == nil {
		committed, commitErr = runTx(commitCtx, nil, func(pgx.Tx) error { return nil })
	} else {
		committed, commitErr = runTxWith(commitCtx, txBeginner, func(tx pgx.Tx) error {
			var curStatus string
			var curSeq int
			if err := tx.QueryRow(commitCtx, `SELECT status, last_seq FROM agent_runs WHERE id = $1 FOR UPDATE`, runID).Scan(&curStatus, &curSeq); err != nil {
				return err
			}
			switch curStatus {
			case "cancelled", "awaiting_confirmation", "completed", "failed", "timed_out":
				return errTxAbort
			}

			assistantPayload := map[string]any{
				"content":      finalReply,
				"provider":     chatResp.Provider,
				"model":        chatResp.Model,
				"finishReason": finishReason,
				"usedFallback": chatResp.UsedFallback,
			}
			if strings.TrimSpace(chatResp.FallbackReason) != "" {
				assistantPayload["fallbackReason"] = strings.TrimSpace(chatResp.FallbackReason)
			}
			if normalizedCits := dedupeAndCapCitations(DefaultMaxRunCitations, citations); len(normalizedCits) > 0 {
				assistantPayload["citations"] = normalizedCits
			}
			if _, err := repo.appendStepTx(commitCtx, tx, runID, &curSeq, "assistant_message", "生成最终回复", assistantPayload, completedNow); err != nil {
				return err
			}
			statusPayload := map[string]any{
				"status":       "completed",
				"usedFallback": chatResp.UsedFallback,
			}
			if strings.TrimSpace(chatResp.FallbackReason) != "" {
				statusPayload["fallbackReason"] = strings.TrimSpace(chatResp.FallbackReason)
			}
			if _, err := repo.appendStepTx(commitCtx, tx, runID, &curSeq, "status_change", "任务已完成", statusPayload, completedNow); err != nil {
				return err
			}
			if err := repo.dispatchAgentNotificationWith(
				commitCtx, tx, user.SchoolID, user.ID, user.Role, studentID,
				"info", "AI 助手任务已完成", notifBody, runID,
			); err != nil {
				return err
			}
			runLatencyMs := max(time.Since(runStartedAt).Milliseconds(), 1)
			_, err := tx.Exec(commitCtx, `
				UPDATE agent_runs
				SET status = 'completed',
				    provider = $1,
				    model = $2,
				    messages_json = $3,
				    final_output = $4,
				    result_cards_json = $5,
				    last_seq = $6,
				    prompt_tokens = prompt_tokens + $7,
				    completion_tokens = completion_tokens + $8,
				    total_tokens = total_tokens + $9,
				    ttft_ms = CASE WHEN ttft_ms = 0 AND $10 > 0 THEN $10 ELSE ttft_ms END,
				    latency_ms = latency_ms + $11,
				    llm_calls_count = llm_calls_count + $12,
				    completed_at = $13,
				    heartbeat_at = $13,
				    updated_at = $13
				WHERE id = $14`,
				string(chatResp.Provider), chatResp.Model, string(wmBytes), finalReply, string(cardsBytes), curSeq,
				chatResp.Usage.PromptTokens, chatResp.Usage.CompletionTokens, chatResp.Usage.TotalTokens,
				chatResp.Usage.TTFTMs, runLatencyMs, max(chatResp.Usage.LLMCallsCount, 1),
				completedNow, runID,
			)
			return err
		})
	}

	if commitErr != nil {
		reqID := opts.RequestID
		if reqID == "" {
			reqID = observability.RequestIDFromContext(commitCtx)
		}
		redactedErr := observability.RedactString(
			ai.SanitizeSecret(commitErr.Error(), opts.APIKey),
			observability.DefaultMaxMsgBytes,
		)
		schoolID := ""
		userRole := ""
		if user != nil {
			schoolID = user.SchoolID
			userRole = user.Role
		}
		slog.Default().LogAttrs(commitCtx, slog.LevelError, "agent_run_completion_commit_failed",
			slog.String("request_id", reqID),
			slog.String("trace_id", reqID),
			slog.String("run_id", runID),
			slog.String("user_role", userRole),
			slog.String("school_id", schoolID),
			slog.String("provider", string(chatResp.Provider)),
			slog.String("error", redactedErr),
		)
		if recorder := s.getErrorRecorder(); recorder != nil {
			recorder.RecordBackendError(commitCtx, observability.ServerErrorRecord{
				SchoolID:       schoolID,
				RequestID:      reqID,
				ErrorType:      "AgentRunCommitFailed",
				Message:        redactedErr,
				Route:          "/api/agent/runs",
				Role:           userRole,
				ReleaseVersion: observability.CurrentReleaseVersion(),
				Metadata: map[string]any{
					"run_id":    runID,
					"school_id": schoolID,
					"provider":  string(chatResp.Provider),
				},
			})
		}
		return false, fmt.Errorf("commit completed agent run %s: %w", runID, commitErr)
	}

	return committed, nil
}

func (s *RuntimeService) cleanupEphemeralOpts(runID string) {
	s.mu.Lock()
	delete(s.ephemeralOpts, runID)
	delete(s.runPIISanitizers, runID)
	delete(s.cancelledRuns, runID)
	bus := s.eventBus
	s.mu.Unlock()
	if bus != nil {
		bus.clearRunSeq(runID)
	}
}

// -------------------- Timeout & Expiry Reconciliation --------------------

func (s *RuntimeService) reconcileRunTimeout(ctx context.Context, row runRow) runRow {
	if s.repo == nil || s.repo.pool == nil {
		return row
	}
	if row.Status != "queued" && row.Status != "running" {
		return row
	}
	now := time.Now().UTC()
	isPastTimeout := now.After(row.TimeoutAt)
	isStaleHeartbeat := now.Sub(row.HeartbeatAt) > time.Duration(HeartbeatStaleSeconds)*time.Second
	if !isPastTimeout && !isStaleHeartbeat {
		return row
	}

	reason := "后台任务心跳超时中断，已自动标记为超时，可重试继续。"
	if isPastTimeout {
		reason = "后台任务超过最大执行时限，已自动标记为超时，可重试继续。"
	}
	if committed, _ := runTx(ctx, s.repo.pool, func(tx pgx.Tx) error {
		var curStatus string
		var curSeq int
		var curFinalOutput string
		var curCardsJSON string
		if err := tx.QueryRow(ctx, `SELECT status, last_seq, final_output, result_cards_json FROM agent_runs WHERE id = $1 FOR UPDATE`, row.ID).Scan(&curStatus, &curSeq, &curFinalOutput, &curCardsJSON); err != nil {
			return err
		}
		if curStatus != "queued" && curStatus != "running" {
			return errTxAbort
		}
		collectedDelta := ""
		if strings.TrimSpace(curFinalOutput) == "" {
			collectedDelta = collectAssistantDeltaFromStepsTx(ctx, tx, row.ID)
		}
		nextFinalOutput, partialSaved := resolvePartialFinalOutput(curFinalOutput, collectedDelta)
		if _, err := s.repo.appendStepTx(ctx, tx, row.ID, &curSeq, "error", "任务执行超时", map[string]any{
			"code":         "RUN_TIMEOUT",
			"message":      reason,
			"partialSaved": partialSaved,
		}, now); err != nil {
			return err
		}
		if _, err := s.repo.appendStepTx(ctx, tx, row.ID, &curSeq, "status_change", "任务已超时", map[string]any{"status": "timed_out"}, now); err != nil {
			return err
		}
		if err := s.repo.dispatchAgentNotificationWith(ctx, tx, row.SchoolID, row.UserID, row.Role, row.StudentID, "warning", "AI 助手任务已超时", reason, row.ID); err != nil {
			return err
		}
		mergedCardsJSON := collectResultCardsFromStepsTx(ctx, tx, row.ID, curCardsJSON)
		_, err := tx.Exec(ctx, `
			UPDATE agent_runs
			SET status = 'timed_out', error_code = 'RUN_TIMEOUT', error_message = $1, final_output = $2,
			    result_cards_json = $3, last_seq = $4, completed_at = $5, updated_at = $5
			WHERE id = $6`,
			reason, nextFinalOutput, mergedCardsJSON, curSeq, now, row.ID,
		)
		return err
	}); committed {
		s.cleanupEphemeralOpts(row.ID)
		s.notifyRun(row.ID)
	}
	if refreshed, err := s.repo.getRunByID(ctx, row.ID); err == nil && refreshed != nil {
		return *refreshed
	}
	return row
}

func (s *RuntimeService) expireSinglePendingActionIfNeeded(ctx context.Context, row pendingActionRow) pendingActionRow {
	if row.Status != "pending" {
		return row
	}
	now := time.Now().UTC()
	if row.ExpiresAt.After(now) {
		return row
	}
	if committed, _ := runTx(ctx, s.repo.pool, func(tx pgx.Tx) error {
		var runStatus string
		var curSeq int
		if err := tx.QueryRow(ctx, `SELECT status, last_seq FROM agent_runs WHERE id = $1 FOR UPDATE`, row.RunID).Scan(&runStatus, &curSeq); err != nil {
			return err
		}
		tag, err := tx.Exec(ctx, `
			UPDATE agent_pending_actions
			SET status = 'expired', error_message = '待确认动作已超过有效期限，禁止执行。', updated_at = $1
			WHERE id = $2 AND status = 'pending' AND expires_at <= $1`,
			now, row.ID,
		)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return errTxAbort
		}
		if _, err := s.repo.writeAuditLogWith(ctx, tx, newActionAuditInput(
			row, nil, nil, "expired", "expired",
		).withError("ACTION_EXPIRED", "待确认动作已超期失效")); err != nil {
			return err
		}
		if _, err := s.repo.appendStepTx(ctx, tx, row.RunID, &curSeq, "error", "待确认操作已过期", map[string]any{
			"actionId": row.ID,
			"code":     "ACTION_EXPIRED",
		}, now); err != nil {
			return err
		}
		if runStatus == "awaiting_confirmation" {
			_, err = tx.Exec(ctx, `
				UPDATE agent_runs
				SET status = 'failed', error_code = 'ACTION_EXPIRED',
				    error_message = '待确认操作已过期，任务已终止。', last_seq = $1, completed_at = $2, updated_at = $2
				WHERE id = $3`,
				curSeq, now, row.RunID,
			)
			return err
		}
		_, err = tx.Exec(ctx, `
			UPDATE agent_runs SET last_seq = $1, heartbeat_at = $2, updated_at = $2 WHERE id = $3`,
			curSeq, now, row.RunID,
		)
		return err
	}); committed {
		s.cleanupEphemeralOpts(row.RunID)
		s.notifyRun(row.RunID)
	}
	if refreshed, err := s.repo.getActionByID(ctx, row.ID); err == nil && refreshed != nil {
		return *refreshed
	}
	return row
}

func (s *RuntimeService) ExpireStaleActionsForUser(ctx context.Context, userID, schoolID string) (int, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return 0, err
	}
	rows, err := repo.pool.Query(ctx, `
		SELECT `+actionSelectCols+` FROM agent_pending_actions
		WHERE actor_user_id = $1 AND school_id = $2 AND status = 'pending' AND expires_at <= NOW()`,
		userID, schoolID,
	)
	if err != nil {
		return 0, err
	}
	var stale []pendingActionRow
	for rows.Next() {
		if ar, sErr := scanPendingAction(rows); sErr == nil {
			stale = append(stale, ar)
		}
	}
	rows.Close()

	expired := 0
	for _, ar := range stale {
		upd := s.expireSinglePendingActionIfNeeded(ctx, ar)
		if upd.Status == "expired" {
			expired++
		}
	}
	return expired, nil
}

// -------------------- Run Query, Cursor Recovery & Cancel --------------------

func isRunTerminalOrPaused(status string) bool {
	switch status {
	case "awaiting_confirmation", "completed", "failed", "cancelled", "timed_out":
		return true
	default:
		return false
	}
}

func (s *RuntimeService) GetRunDetail(ctx context.Context, user *auth.AuthUser, runID string, afterSeq int) (RunDetailResponse, error) {
	return s.getRunDetailInternal(ctx, user, runID, afterSeq, true)
}

// GetRunStreamUpdate is a lightweight incremental query path for SSE streams.
// It reuses the ownership run lookup, skips querying agent_pending_actions and historical step metadata
// (fallback/citations) during active running steps, and skips querying agent_run_steps when last_seq <= afterSeq.
func (s *RuntimeService) GetRunStreamUpdate(ctx context.Context, user *auth.AuthUser, runID string, afterSeq int) (RunDetailResponse, error) {
	return s.getRunDetailInternal(ctx, user, runID, afterSeq, false)
}

func (s *RuntimeService) getRunDetailInternal(ctx context.Context, user *auth.AuthUser, runID string, afterSeq int, alwaysLoadActions bool) (RunDetailResponse, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return RunDetailResponse{}, err
	}
	rRow, err := s.assertRunOwnership(ctx, user, runID)
	if err != nil {
		return RunDetailResponse{}, err
	}

	reconciledActions := make([]PendingActionItem, 0)
	needActions := alwaysLoadActions || isRunTerminalOrPaused(rRow.Status)

	if needActions {
		aRows, err := repo.pool.Query(ctx, `
			SELECT `+actionSelectCols+` FROM agent_pending_actions
			WHERE run_id = $1 AND actor_user_id = $2 AND school_id = $3
			ORDER BY created_at ASC`,
			runID, user.ID, user.SchoolID,
		)
		if err != nil {
			return RunDetailResponse{}, err
		}
		var rawActions []pendingActionRow
		for aRows.Next() {
			if ar, sErr := scanPendingAction(aRows); sErr == nil {
				rawActions = append(rawActions, ar)
			}
		}
		aRows.Close()

		anyExpired := false
		reconciledActions = make([]PendingActionItem, 0, len(rawActions))
		for _, ar := range rawActions {
			upd := s.expireSinglePendingActionIfNeeded(ctx, ar)
			if ar.Status == "pending" && upd.Status == "expired" {
				anyExpired = true
			}
			reconciledActions = append(reconciledActions, mapPendingActionRow(upd))
		}

		// Only reload agent_runs if expiring an action may have updated run status/last_seq.
		if anyExpired {
			reloaded, rErr := repo.getRunByID(ctx, runID)
			if rErr != nil || reloaded == nil {
				return RunDetailResponse{}, apierror.NotFound("RUN_NOT_FOUND", "未找到对应的 Agent 运行记录。")
			}
			rRow = reloaded
		}
	}

	reconciledRun := s.reconcileRunTimeout(ctx, *rRow)

	if afterSeq < 0 {
		afterSeq = 0
	}
	steps := make([]RunStepItem, 0)
	if reconciledRun.LastSeq > afterSeq {
		sRows, err := repo.pool.Query(ctx, `
			SELECT `+stepSelectCols+` FROM agent_run_steps
			WHERE run_id = $1 AND seq > $2
			ORDER BY seq ASC`,
			runID, afterSeq,
		)
		if err != nil {
			return RunDetailResponse{}, err
		}
		defer sRows.Close()

		for sRows.Next() {
			st, sErr := scanStep(sRows)
			if sErr != nil {
				return RunDetailResponse{}, sErr
			}
			steps = append(steps, mapStepRow(st))
		}
	}

	runItem := mapRunRow(reconciledRun)
	if alwaysLoadActions || isRunTerminalOrPaused(reconciledRun.Status) {
		fbMeta, citationsMap := repo.loadRunStepMetaByRunIDs(ctx, []string{runItem.ID})
		applyFallbackMetaToRun(&runItem, fbMeta)
		applyCitationsToRun(&runItem, citationsMap)
	}
	lastSeq := max(afterSeq, runItem.LastSeq)
	if len(steps) > 0 {
		lastSeq = steps[len(steps)-1].Seq
	}

	return RunDetailResponse{
		Run:            runItem,
		Steps:          steps,
		PendingActions: reconciledActions,
		LastSeq:        lastSeq,
	}, nil
}

func (s *RuntimeService) ListRuns(
	ctx context.Context,
	user *auth.AuthUser,
	status string,
	sessionID string,
	studentID *string,
	limit int,
) (ListRunsResponse, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return ListRunsResponse{}, err
	}
	if limit <= 0 {
		limit = 20
	}
	if limit > 50 {
		limit = 50
	}
	verifiedStudentID, err := s.verifyParentChildAccess(ctx, user, studentID)
	if err != nil {
		return ListRunsResponse{}, err
	}

	// Base tenant & user isolation conditions
	baseConds := []string{"r.school_id = $1", "r.user_id = $2"}
	baseArgs := []any{user.SchoolID, user.ID}
	idx := 3

	if verifiedStudentID != nil {
		baseConds = append(baseConds, fmt.Sprintf("r.student_id = $%d", idx))
		baseArgs = append(baseArgs, *verifiedStudentID)
		idx++
	} else if user.Role == "parent" {
		baseConds = append(baseConds, `(r.student_id IS NULL OR EXISTS (
			SELECT 1 FROM parent_student_links psl
			JOIN users u ON u.id = psl.student_user_id
			WHERE psl.parent_user_id = $2 AND psl.student_user_id = r.student_id AND u.school_id = $1
		))`)
	}

	// Reconcile any stale active runs in this user/scope first so runningCount & statuses are accurate
	activeSQL := fmt.Sprintf(`
		SELECT `+runMetaSelectColsR+` FROM agent_runs r
		WHERE %s AND r.status IN ('queued', 'running')
		ORDER BY r.updated_at DESC LIMIT 50`, strings.Join(baseConds, " AND "))
	if aRows, aErr := repo.pool.Query(ctx, activeSQL, baseArgs...); aErr == nil {
		var activeRaw []runRow
		for aRows.Next() {
			if rr, scErr := scanRunMeta(aRows); scErr == nil {
				activeRaw = append(activeRaw, rr)
			}
		}
		aRows.Close()
		for _, rr := range activeRaw {
			_ = s.reconcileRunTimeout(ctx, rr)
		}
	}

	conds := append([]string{}, baseConds...)
	args := append([]any{}, baseArgs...)
	trimmedStatus := strings.TrimSpace(status)
	if trimmedStatus != "" && trimmedStatus != "all" {
		if trimmedStatus == "active" {
			conds = append(conds, "r.status IN ('queued', 'running')")
		} else {
			conds = append(conds, fmt.Sprintf("r.status = $%d", idx))
			args = append(args, trimmedStatus)
			idx++
		}
	}
	if trimmedSession := strings.TrimSpace(sessionID); trimmedSession != "" {
		conds = append(conds, fmt.Sprintf("r.session_id = $%d", idx))
		args = append(args, trimmedSession)
		idx++
	}

	args = append(args, limit)
	query := fmt.Sprintf(`
		SELECT `+runMetaSelectColsR+`,
		       COALESCE(s.title, '') AS session_title
		FROM agent_runs r
		LEFT JOIN agent_sessions s ON s.id = r.session_id
		WHERE %s
		ORDER BY r.created_at DESC, r.id DESC
		LIMIT $%d`, strings.Join(conds, " AND "), idx)

	rows, err := repo.pool.Query(ctx, query, args...)
	if err != nil {
		return ListRunsResponse{}, err
	}
	defer rows.Close()

	runs := make([]RunItem, 0)
	runIDs := make([]string, 0)
	for rows.Next() {
		rr, sessTitle, sErr := scanRunMetaWithSessionTitle(rows)
		if sErr != nil {
			return ListRunsResponse{}, sErr
		}
		item := mapRunRow(rr)
		item.SessionTitle = sessTitle
		runs = append(runs, item)
		runIDs = append(runIDs, item.ID)
	}
	if err := rows.Err(); err != nil {
		return ListRunsResponse{}, err
	}

	if len(runIDs) > 0 {
		fbMeta, citationsMap := repo.loadRunStepMetaByRunIDs(ctx, runIDs)
		for i := range runs {
			applyFallbackMetaToRun(&runs[i], fbMeta)
			applyCitationsToRun(&runs[i], citationsMap)
		}
	}

	var runningCount int
	countSQL := fmt.Sprintf(`SELECT COUNT(*) FROM agent_runs r WHERE %s AND r.status IN ('queued', 'running')`, strings.Join(baseConds, " AND "))
	_ = repo.pool.QueryRow(ctx, countSQL, baseArgs...).Scan(&runningCount)

	return ListRunsResponse{
		Runs:         runs,
		RunningCount: runningCount,
	}, nil
}

func (s *RuntimeService) RetryRun(ctx context.Context, user *auth.AuthUser, runID string, in RetryRunRequest) (CreateRunResponse, error) {
	rRow, err := s.assertRunOwnership(ctx, user, runID)
	if err != nil {
		return CreateRunResponse{}, err
	}
	reconciled := s.reconcileRunTimeout(ctx, *rRow)
	if reconciled.StudentID != nil {
		if _, err := s.verifyParentChildAccess(ctx, user, reconciled.StudentID); err != nil {
			return CreateRunResponse{}, err
		}
	}

	switch reconciled.Status {
	case "failed", "timed_out", "cancelled":
	default:
		return CreateRunResponse{}, apierror.Conflict("RUN_NOT_RETRYABLE", "仅失败、超时或已取消的任务支持重试。")
	}

	provider := strings.TrimSpace(in.Provider)
	if provider == "" && reconciled.Provider != nil {
		provider = strings.TrimSpace(*reconciled.Provider)
	}
	model := strings.TrimSpace(in.Model)
	if model == "" && reconciled.Model != nil {
		model = strings.TrimSpace(*reconciled.Model)
	}

	// Preserve original multimodal image attachment context when retrying a failed/timed_out/cancelled run.
	retryAttachments := extractRetryAttachments(reconciled)

	createCtx := ctx
	if !ai.IsForceMock(createCtx) && s.isRunForceMockPersisted(createCtx, runID) {
		createCtx = ai.WithForceMock(createCtx)
	}

	return s.CreateRun(createCtx, user, CreateRunRequest{
		SessionID:     reconciled.SessionID,
		StudentID:     reconciled.StudentID,
		Message:       reconciled.InputMessage,
		Attachments:   retryAttachments,
		Provider:      provider,
		Model:         model,
		APIKey:        strings.TrimSpace(in.APIKey),
		BaseURL:       strings.TrimSpace(in.BaseURL),
		Locale:        reconciled.Locale,
		AllowFallback: in.AllowFallback,
		MaxSteps:      in.MaxSteps,
		AgentContext:  in.AgentContext,
	})
}

// buildAgentUserMessage 构造持久化到 messages_json 的用户消息，
// 同时写入完整 ImageDataURLs 与兼容首图 ImageDataURL，避免多图在入模或重试时被静默截断。
func buildAgentUserMessage(content string, imageDataURL string, imageDataURLs []string) ai.Message {
	var urls []string
	if len(imageDataURLs) > 0 {
		urls = make([]string, len(imageDataURLs))
		copy(urls, imageDataURLs)
		if strings.TrimSpace(imageDataURL) == "" {
			imageDataURL = urls[0]
		}
	}
	return ai.Message{
		Role:          "user",
		Content:       content,
		ImageDataURL:  imageDataURL,
		ImageDataURLs: urls,
	}
}

func extractRetryAttachments(row runRow) []ai.ImageAttachment {
	persisted := safeJSONUnmarshal(row.AttachmentsJSON, []ai.ImageAttachment{})
	msgs := safeJSONUnmarshal(row.MessagesJSON, []ai.Message{})
	for i := len(msgs) - 1; i >= 0; i-- {
		if msgs[i].Role != "user" {
			continue
		}
		urls := msgs[i].EffectiveImageDataURLs()
		if len(urls) == 0 {
			continue
		}
		out := make([]ai.ImageAttachment, 0, max(len(urls), len(persisted)))
		for idx, u := range urls {
			name := "image"
			mimeType := ""
			if idx < len(persisted) {
				if strings.TrimSpace(persisted[idx].Name) != "" {
					name = persisted[idx].Name
				}
				mimeType = persisted[idx].MimeType
			}
			out = append(out, ai.ImageAttachment{
				Name:     name,
				MimeType: mimeType,
				DataURL:  u,
			})
		}
		// 兼容修复前落库的旧多图记录：messages_json 仅含首图原图，attachments_json 含全部 2~4 张缩略图。
		if len(persisted) > len(urls) {
			for idx := len(urls); idx < len(persisted); idx++ {
				att := persisted[idx]
				if strings.TrimSpace(att.DataURL) == "" {
					continue
				}
				if strings.TrimSpace(att.Name) == "" {
					att.Name = "image"
				}
				out = append(out, att)
			}
		}
		return out
	}
	if len(persisted) > 0 {
		return persisted
	}
	return nil
}

func (s *RuntimeService) CancelRun(ctx context.Context, user *auth.AuthUser, runID string) (RunItem, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return RunItem{}, err
	}
	rRow, err := s.assertRunOwnership(ctx, user, runID)
	if err != nil {
		return RunItem{}, err
	}
	switch rRow.Status {
	case "completed", "failed", "cancelled", "timed_out":
		return mapRunRow(*rRow), nil
	}

	now := time.Now().UTC()
	committed, err := runTx(ctx, repo.pool, func(tx pgx.Tx) error {
		var curStatus string
		var curSeq int
		var curFinalOutput string
		var curCardsJSON string
		if err := tx.QueryRow(ctx, `
			SELECT status, last_seq, final_output, result_cards_json FROM agent_runs
			WHERE id = $1 AND user_id = $2 AND school_id = $3 FOR UPDATE`,
			runID, user.ID, user.SchoolID,
		).Scan(&curStatus, &curSeq, &curFinalOutput, &curCardsJSON); err != nil {
			return err
		}

		switch curStatus {
		case "completed", "failed", "cancelled", "timed_out":
			return errTxAbort
		}

		aRows, err := tx.Query(ctx, `
			SELECT `+actionSelectCols+` FROM agent_pending_actions
			WHERE run_id = $1 AND actor_user_id = $2 AND status = 'pending'`,
			runID, user.ID,
		)
		if err == nil {
			var pending []pendingActionRow
			for aRows.Next() {
				if ar, sErr := scanPendingAction(aRows); sErr == nil {
					pending = append(pending, ar)
				}
			}
			aRows.Close()
			reason := "所属运行已被用户取消"
			for _, ar := range pending {
				tag, uErr := tx.Exec(ctx, `
					UPDATE agent_pending_actions
					SET status = 'rejected', decided_by = $1, decided_at = $2,
					    error_message = $3, updated_at = $2
					WHERE id = $4 AND status = 'pending'`,
					user.ID, now, reason, ar.ID,
				)
				if uErr == nil && tag.RowsAffected() > 0 {
					if _, err := repo.writeAuditLogWith(ctx, tx, newActionAuditInput(
						ar, user, nil, "rejected", "rejected",
					).withErrorMessage(reason)); err != nil {
						return err
					}
				}
			}
		}

		collectedDelta := ""
		if strings.TrimSpace(curFinalOutput) == "" {
			collectedDelta = collectAssistantDeltaFromStepsTx(ctx, tx, runID)
		}
		nextFinalOutput, _ := resolvePartialFinalOutput(curFinalOutput, collectedDelta)

		if _, err := repo.appendStepTx(ctx, tx, runID, &curSeq, "status_change", "任务已取消", map[string]any{"status": "cancelled"}, now); err != nil {
			return err
		}
		mergedCardsJSON := collectResultCardsFromStepsTx(ctx, tx, runID, curCardsJSON)
		_, err = tx.Exec(ctx, `
			UPDATE agent_runs
			SET status = 'cancelled', final_output = $1, result_cards_json = $2, last_seq = $3, completed_at = $4, updated_at = $4
			WHERE id = $5 AND user_id = $6 AND school_id = $7`,
			nextFinalOutput, mergedCardsJSON, curSeq, now, runID, user.ID, user.SchoolID,
		)
		return err
	})
	if err != nil {
		return RunItem{}, err
	}
	if !committed {
		latest, qErr := repo.getRunByID(ctx, runID)
		if qErr != nil {
			return RunItem{}, qErr
		}
		if latest == nil {
			return RunItem{}, apierror.NotFound("RUN_NOT_FOUND", "对应的智能体运行记录不存在。")
		}
		return mapRunRow(*latest), nil
	}

	// Cancel active goroutine context AFTER committing status='cancelled' so ExecuteRun sees cancelled in DB.
	s.markRunCancelledInMemory(runID)
	s.markRunTerminal(runID, "cancelled")
	s.mu.Lock()
	if active, ok := s.runCancels[runID]; ok {
		active.cancel()
	}
	s.mu.Unlock()

	s.cleanupEphemeralOpts(runID)
	s.notifyRun(runID)
	s.syncWorkflowRunStatus(ctx, runID, "cancelled", nil)

	updated, err := repo.getRunByID(ctx, runID)
	if err != nil {
		return RunItem{}, err
	}
	if updated == nil {
		return RunItem{}, apierror.NotFound("RUN_NOT_FOUND", "对应的智能体运行记录不存在。")
	}
	return mapRunRow(*updated), nil
}

// -------------------- HITL Pending Actions & Audit Logs --------------------

func (s *RuntimeService) ListPendingActions(ctx context.Context, user *auth.AuthUser, status, runID string, limit int) ([]PendingActionItem, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	_, _ = s.ExpireStaleActionsForUser(ctx, user.ID, user.SchoolID)

	if limit <= 0 {
		limit = 20
	}
	if limit > 50 {
		limit = 50
	}

	conds := []string{"actor_user_id = $1", "school_id = $2"}
	args := []any{user.ID, user.SchoolID}
	idx := 3

	if status != "" && status != "all" {
		conds = append(conds, fmt.Sprintf("status = $%d", idx))
		args = append(args, status)
		idx++
	}
	if strings.TrimSpace(runID) != "" {
		conds = append(conds, fmt.Sprintf("run_id = $%d", idx))
		args = append(args, strings.TrimSpace(runID))
		idx++
	}
	args = append(args, limit)
	query := fmt.Sprintf(`SELECT `+actionSelectCols+` FROM agent_pending_actions WHERE %s ORDER BY created_at DESC LIMIT $%d`,
		strings.Join(conds, " AND "), idx)

	rows, err := repo.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]PendingActionItem, 0)
	for rows.Next() {
		ar, sErr := scanPendingAction(rows)
		if sErr != nil {
			return nil, sErr
		}
		out = append(out, mapPendingActionRow(ar))
	}
	return out, rows.Err()
}

func (s *RuntimeService) GetPendingAction(ctx context.Context, user *auth.AuthUser, actionID string) (PendingActionItem, error) {
	row, err := s.assertActionOwnership(ctx, user, actionID)
	if err != nil {
		return PendingActionItem{}, err
	}
	upd := s.expireSinglePendingActionIfNeeded(ctx, *row)
	return mapPendingActionRow(upd), nil
}

func isDeterministicCardActionRun(toolCallID string, provider, model *string) bool {
	if !strings.HasPrefix(strings.TrimSpace(toolCallID), "cardcall_") {
		return false
	}
	hasProvider := provider != nil && strings.TrimSpace(*provider) != ""
	hasModel := model != nil && strings.TrimSpace(*model) != ""
	return !hasProvider && !hasModel
}

func (s *RuntimeService) ConfirmAction(ctx context.Context, user *auth.AuthUser, actionID string, in ConfirmActionRequest) (ConfirmActionOutcome, error) {
	if err := s.CheckExamAILock(ctx, user); err != nil {
		return ConfirmActionOutcome{}, err
	}
	repo, err := s.requireRepo()
	if err != nil {
		return ConfirmActionOutcome{}, err
	}
	rowPtr, err := s.assertActionOwnership(ctx, user, actionID)
	if err != nil {
		return ConfirmActionOutcome{}, err
	}
	actionRow := s.expireSinglePendingActionIfNeeded(ctx, *rowPtr)

	if actionRow.Status == "executed" {
		runRow, err := readBackRunStrict(ctx, repo.getRunByID, actionRow.RunID)
		if err != nil {
			return ConfirmActionOutcome{}, err
		}
		var res map[string]any
		if actionRow.ResultJSON != nil {
			res = safeJSONUnmarshal(*actionRow.ResultJSON, map[string]any{})
		}
		return ConfirmActionOutcome{
			IdempotentReplay: true,
			Action:           mapPendingActionRow(actionRow),
			Result:           res,
			Run:              mapRunRow(*runRow),
			ShouldResumeRun:  false,
		}, nil
	}
	if actionRow.Status == "expired" {
		return ConfirmActionOutcome{}, apierror.New(http.StatusGone, "ACTION_EXPIRED", "该待确认操作已超过有效期限，禁止执行。")
	}
	if actionRow.Status == "confirmed" || actionRow.Status == "executing" {
		return ConfirmActionOutcome{}, apierror.Conflict("ACTION_ALREADY_PROCESSING", "该操作已被确认并正在执行中，请勿重复提交。")
	}
	if actionRow.Status == "rejected" {
		return ConfirmActionOutcome{}, apierror.Conflict("ACTION_ALREADY_REJECTED", "该待确认操作已被取消，无法再次确认。")
	}
	if actionRow.Status == "failed" {
		return ConfirmActionOutcome{}, apierror.Conflict("ACTION_ALREADY_FAILED", "该待确认操作此前执行失败，请重新发起任务。")
	}

	if strings.TrimSpace(in.IdempotencyKey) != "" && strings.TrimSpace(in.IdempotencyKey) != actionRow.IdempotencyKey {
		return ConfirmActionOutcome{}, apierror.BadRequest("IDEMPOTENCY_KEY_MISMATCH", "提交的幂等键与待确认记录不匹配。")
	}

	paramsSnap := safeJSONUnmarshal(actionRow.ParamsSnapshotJSON, map[string]any{})
	editableFields := safeJSONUnmarshal(actionRow.EditableFieldsJSON, []EditableField{})

	// 1. Strict whitelist validation on editedParams
	mergeRes := ValidateAndMergeEditedParams(paramsSnap, in.EditedParams, editableFields)
	if !mergeRes.OK {
		_, _ = repo.writeAuditLog(ctx, newActionAuditInput(
			actionRow, user, paramsSnap, "validation_failed", "error",
		).withParamsAfter(in.EditedParams).withError(mergeRes.Code, mergeRes.Message))
		return ConfirmActionOutcome{}, apierror.BadRequest(mergeRes.Code, mergeRes.Message)
	}

	toolDef := s.toolRegistry.Get(actionRow.ToolName)
	if toolDef == nil {
		return ConfirmActionOutcome{}, apierror.NotFound("TOOL_NOT_FOUND", fmt.Sprintf("工具 %s 不存在。", actionRow.ToolName))
	}

	// 2. Re-validate RBAC, Schema, and Multi-Tenant Data Isolation on merged params
	if _, roleErr := AssertToolRole(user, toolDef.AllowedRoles); roleErr != nil {
		status, code, msg := ExtractErrorInfo(roleErr)
		_, _ = repo.writeAuditLog(ctx, newActionAuditInput(
			actionRow, user, paramsSnap, "validation_failed", "error",
		).withParamsAfter(mergeRes.MergedParams).withError(code, msg))
		return ConfirmActionOutcome{}, apierror.New(status, code, msg)
	}

	schemaCheck := ValidateJSONSchema(toolDef.InputSchema, mergeRes.MergedParams)
	if !schemaCheck.OK {
		code := "VALIDATION_ERROR"
		msg := schemaCheck.Message
		_, _ = repo.writeAuditLog(ctx, newActionAuditInput(
			actionRow, user, paramsSnap, "validation_failed", "error",
		).withParamsAfter(mergeRes.MergedParams).withError(code, msg))
		return ConfirmActionOutcome{}, apierror.BadRequest(code, msg)
	}

	// Re-evaluate HITL policy on merged params to block silent risk escalation (e.g. clearing classId -> school-wide).
	reEvaluatedPolicy := EvaluateHitlPolicy(toolDef, schemaCheck.Value)
	if RiskLevel(actionRow.RiskLevel) != RiskHighRisk && reEvaluatedPolicy.EffectiveRiskLevel == RiskHighRisk {
		code := "RISK_ESCALATION_BLOCKED"
		msg := "修改后的参数导致操作风险升级为高风险，已拒绝直接执行，请按高风险范围重新发起确认。"
		_, _ = repo.writeAuditLog(ctx, newActionAuditInput(
			actionRow, user, paramsSnap, "validation_failed", "error",
		).withParamsAfter(schemaCheck.Value).withError(code, msg))
		return ConfirmActionOutcome{}, apierror.Conflict(code, msg)
	}

	var boundSessionStudentID *string
	if user.Role == "parent" {
		runRow, rErr := readBackRunStrict(ctx, repo.getRunByID, actionRow.RunID)
		if rErr != nil {
			return ConfirmActionOutcome{}, rErr
		}
		boundSessionStudentID = runRow.StudentID
	}

	safeAgentCtx := s.restoreSanitizedAgentContext(ctx, user, actionRow.RunID, derefTrimmedString(boundSessionStudentID))
	reqID := observability.RequestIDFromContext(ctx)

	execCtx := &ToolExecutionContext{
		User:         user,
		Services:     s.services,
		Confirmed:    true,
		Locale:       user.PreferredLocale,
		RequestID:    reqID,
		MaxListItems: DefaultMaxListItems,
		AgentContext: safeAgentCtx,
	}
	if user.Role == "parent" {
		scopedParams, scopeErr := s.ensureParentToolStudentScope(
			ctx, user, boundSessionStudentID, toolDef, schemaCheck.Value, execCtx,
		)
		if scopeErr != nil {
			status, code, msg := ExtractErrorInfo(scopeErr)
			_, _ = repo.writeAuditLog(ctx, newActionAuditInput(
				actionRow, user, paramsSnap, "validation_failed", "error",
			).withParamsAfter(schemaCheck.Value).withError(code, msg))
			return ConfirmActionOutcome{}, apierror.New(status, code, msg)
		}
		schemaCheck.Value = scopedParams
	}
	if toolDef.Guard != nil {
		if gErr := toolDef.Guard(ctx, schemaCheck.Value, execCtx); gErr != nil {
			status, code, msg := ExtractErrorInfo(gErr)
			_, _ = repo.writeAuditLog(ctx, newActionAuditInput(
				actionRow, user, paramsSnap, "validation_failed", "error",
			).withParamsAfter(schemaCheck.Value).withError(code, msg))
			return ConfirmActionOutcome{}, apierror.New(status, code, msg)
		}
	}

	// 3. Atomic single-consumption lock via conditional UPDATE
	now := time.Now().UTC()
	var editedJSON *string
	if len(mergeRes.ChangedFields) > 0 {
		b, _ := json.Marshal(schemaCheck.Value)
		str := string(b)
		editedJSON = &str
	}

	lockTag, err := repo.pool.Exec(ctx, `
		UPDATE agent_pending_actions
		SET status = 'confirmed',
		    edited_params_json = $1,
		    decided_by = $2,
		    decided_at = $3,
		    confirmed_at = $3,
		    updated_at = $3
		WHERE id = $4
		  AND actor_user_id = $2
		  AND school_id = $5
		  AND status = 'pending'
		  AND expires_at > $3`,
		editedJSON, user.ID, now, actionID, user.SchoolID,
	)
	if err != nil {
		return ConfirmActionOutcome{}, err
	}

	if lockTag.RowsAffected() == 0 {
		latestPtr, err := readBackActionStrict(ctx, repo.getActionByID, actionID)
		if err != nil {
			return ConfirmActionOutcome{}, err
		}
		latest := s.expireSinglePendingActionIfNeeded(ctx, *latestPtr)
		if latest.Status == "executed" {
			runRow, err := readBackRunStrict(ctx, repo.getRunByID, latest.RunID)
			if err != nil {
				return ConfirmActionOutcome{}, err
			}
			var res map[string]any
			if latest.ResultJSON != nil {
				res = safeJSONUnmarshal(*latest.ResultJSON, map[string]any{})
			}
			return ConfirmActionOutcome{
				IdempotentReplay: true,
				Action:           mapPendingActionRow(latest),
				Result:           res,
				Run:              mapRunRow(*runRow),
				ShouldResumeRun:  false,
			}, nil
		}
		if latest.Status == "expired" {
			return ConfirmActionOutcome{}, apierror.New(http.StatusGone, "ACTION_EXPIRED", "该待确认操作已超过有效期限，禁止执行。")
		}
		return ConfirmActionOutcome{}, apierror.Conflict("ACTION_ALREADY_PROCESSING", "该操作已被并发确认或状态已变更，已拦截重复执行。")
	}

	// 4. Lock acquired! Execute business write tool with Confirmed: true
	execRes := s.toolRegistry.Execute(ctx, toolDef.Name, schemaCheck.Value, ToolExecuteOptions{
		User:              user,
		Services:          s.services,
		Confirmed:         true,
		ConfirmationToken: actionRow.IdempotencyKey,
		Locale:            user.PreferredLocale,
		RequestID:         reqID,
		AgentContext:      safeAgentCtx,
	})
	finishedNow := time.Now().UTC()
	cardBytes, _ := json.Marshal(execRes.Card)

	if !execRes.OK {
		errCode := execRes.Card.ErrorCode
		if errCode == "" {
			errCode = "TOOL_EXECUTION_FAILED"
		}
		errMsg := execRes.Card.Summary
		if _, txErr := runTx(ctx, repo.pool, func(tx pgx.Tx) error {
			var curSeq int
			if err := tx.QueryRow(ctx, `SELECT last_seq FROM agent_runs WHERE id = $1 FOR UPDATE`, actionRow.RunID).Scan(&curSeq); err != nil {
				return err
			}
			if _, err := tx.Exec(ctx, `
				UPDATE agent_pending_actions
				SET status = 'failed', error_message = $1, result_json = $2, updated_at = $3
				WHERE id = $4`,
				errMsg, string(cardBytes), finishedNow, actionID,
			); err != nil {
				return err
			}
			if _, err := repo.writeAuditLogWith(ctx, tx, newActionAuditInput(
				actionRow, user, paramsSnap, "execution_failed", "error",
			).withParamsAfter(schemaCheck.Value).withError(errCode, errMsg)); err != nil {
				return err
			}
			if _, err := repo.appendStepTx(ctx, tx, actionRow.RunID, &curSeq, "error", "确认后执行失败："+toolDef.Name, map[string]any{
				"actionId": actionID, "errorCode": errCode, "message": errMsg,
			}, finishedNow); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `
				UPDATE agent_runs
				SET status = 'failed', error_code = $1, error_message = $2,
				    last_seq = $3, completed_at = $4, heartbeat_at = $4, updated_at = $4
				WHERE id = $5`,
				errCode, errMsg, curSeq, finishedNow, actionRow.RunID,
			)
			return err
		}); txErr != nil {
			slog.WarnContext(ctx, "agent_confirm_action_failure_tx_error",
				slog.String("action_id", actionID),
				slog.String("run_id", actionRow.RunID),
				slog.String("tool_name", toolDef.Name),
				slog.String("error_code", errCode),
				slog.String("tx_error", txErr.Error()),
			)
			s.cleanupEphemeralOpts(actionRow.RunID)
			s.notifyRun(actionRow.RunID)
			return ConfirmActionOutcome{}, apierror.New(
				http.StatusInternalServerError,
				"ACTION_STATE_PERSIST_FAILED",
				fmt.Sprintf("操作「%s」执行失败且状态落库异常：%v", toolDef.Name, txErr),
			)
		}
		s.cleanupEphemeralOpts(actionRow.RunID)
		s.notifyRun(actionRow.RunID)
		statusCode := http.StatusUnprocessableEntity
		if errCode == "FORBIDDEN" {
			statusCode = http.StatusForbidden
		}
		return ConfirmActionOutcome{}, apierror.New(statusCode, errCode, errMsg)
	}

	// Success: merge action update, audit log, steps, and run state transition into a single transaction.
	isDeterministicCardRun := false
	if _, txErr := runTx(ctx, repo.pool, func(tx pgx.Tx) error {
		var curSeq int
		var messagesJSON, resultCardsJSON string
		var runProvider, runModel *string
		if err := tx.QueryRow(ctx, `
			SELECT last_seq, messages_json, result_cards_json, provider, model FROM agent_runs WHERE id = $1 FOR UPDATE`,
			actionRow.RunID,
		).Scan(&curSeq, &messagesJSON, &resultCardsJSON, &runProvider, &runModel); err != nil {
			return err
		}
		isDeterministicCardRun = isDeterministicCardActionRun(actionRow.ToolCallID, runProvider, runModel)
		if _, err := tx.Exec(ctx, `
			UPDATE agent_pending_actions
			SET status = 'executed', executed_at = $1, result_json = $2, updated_at = $1
			WHERE id = $3`,
			finishedNow, string(cardBytes), actionID,
		); err != nil {
			return err
		}
		if _, err := repo.writeAuditLogWith(ctx, tx, newActionAuditInput(
			actionRow, user, paramsSnap, "confirmed", "ok",
		).withParamsAfter(schemaCheck.Value)); err != nil {
			return err
		}
		if _, err := repo.appendStepTx(ctx, tx, actionRow.RunID, &curSeq, "action_confirmed", "已确认并执行："+toolDef.Name, map[string]any{
			"actionId":       actionID,
			"toolName":       toolDef.Name,
			"changedFields":  mergeRes.ChangedFields,
			"idempotencyKey": actionRow.IdempotencyKey,
		}, finishedNow); err != nil {
			return err
		}
		confirmToolPayload := map[string]any{
			"toolCallId": actionRow.ToolCallID,
			"toolName":   toolDef.Name,
			"ok":         true,
			"summary":    execRes.Card.Summary,
		}
		if cits := dedupeAndCapCitations(DefaultMaxRunCitations, execRes.Citations); len(cits) > 0 {
			confirmToolPayload["citations"] = cits
		}
		if _, err := repo.appendStepTx(ctx, tx, actionRow.RunID, &curSeq, "tool_result", execRes.Card.Title, confirmToolPayload, finishedNow); err != nil {
			return err
		}
		if _, err := repo.appendStepTx(ctx, tx, actionRow.RunID, &curSeq, "result_card", execRes.Card.Title, map[string]any{
			"card": execRes.Card,
		}, finishedNow); err != nil {
			return err
		}

		msgs := safeJSONUnmarshal(messagesJSON, []ai.Message{})
		cards := safeJSONUnmarshal(resultCardsJSON, []map[string]any{})
		pii := s.getOrInitRunPIISanitizer(actionRow.RunID, user, safeAgentCtx, cards)
		maskedToolSummary := maskToolExecutionSummary(pii, execRes)

		tcID := actionRow.ToolCallID
		if tcID == "" {
			tcID = actionID
		}
		msgs = append(msgs, ai.Message{
			Role:       "tool",
			ToolCallID: tcID,
			ToolName:   toolDef.Name,
			Content:    maskedToolSummary,
		})
		cards = append(cards, cardToMap(execRes.Card))
		cardsBytes, _ := json.Marshal(cards)

		if isDeterministicCardRun {
			finalOutput := strings.TrimSpace(execRes.Card.Summary)
			if finalOutput == "" {
				finalOutput = strings.TrimSpace(execRes.Card.Title)
			}
			if finalOutput != "" {
				msgs = append(msgs, ai.Message{
					Role:    "assistant",
					Content: finalOutput,
				})
			}
			msgsBytes, _ := json.Marshal(msgs)
			if _, err := repo.appendStepTx(ctx, tx, actionRow.RunID, &curSeq, "status_change", "任务已完成", map[string]any{
				"status": "completed",
			}, finishedNow); err != nil {
				return err
			}
			_, err := tx.Exec(ctx, `
				UPDATE agent_runs
				SET status = 'completed', messages_json = $1, final_output = $2, result_cards_json = $3,
				    last_seq = $4, completed_at = $5, heartbeat_at = $5, updated_at = $5
				WHERE id = $6`,
				string(msgsBytes), finalOutput, string(cardsBytes), curSeq, finishedNow, actionRow.RunID,
			)
			return err
		}
		msgsBytes, _ := json.Marshal(msgs)
		_, err := tx.Exec(ctx, `
			UPDATE agent_runs
			SET status = 'running', messages_json = $1, result_cards_json = $2,
			    last_seq = $3, heartbeat_at = $4, updated_at = $4
			WHERE id = $5`,
			string(msgsBytes), string(cardsBytes), curSeq, finishedNow, actionRow.RunID,
		)
		return err
	}); txErr != nil {
		slog.WarnContext(ctx, "agent_confirm_action_commit_failed_after_write",
			slog.String("action_id", actionID),
			slog.String("run_id", actionRow.RunID),
			slog.String("tool_name", toolDef.Name),
			slog.String("request_id", reqID),
			slog.String("tx_error", txErr.Error()),
		)
		s.notifyRun(actionRow.RunID)
		return ConfirmActionOutcome{}, apierror.New(
			http.StatusInternalServerError,
			"ACTION_COMMIT_FAILED_AFTER_EXECUTION",
			fmt.Sprintf("操作「%s」已执行生效，但状态落库失败，请刷新页面核对结果后勿重复提交。", toolDef.Name),
		)
	}
	if isDeterministicCardRun {
		s.markRunTerminal(actionRow.RunID, "completed")
		s.cleanupEphemeralOpts(actionRow.RunID)
	}
	s.notifyRun(actionRow.RunID)
	if isDeterministicCardRun && strings.TrimSpace(actionRow.SessionID) != "" {
		s.scheduleSessionQueueDispatch(actionRow.SessionID)
	}

	updAction, err := readBackActionStrict(ctx, repo.getActionByID, actionID)
	if err != nil {
		return ConfirmActionOutcome{}, err
	}
	updRun, err := readBackRunStrict(ctx, repo.getRunByID, actionRow.RunID)
	if err != nil {
		return ConfirmActionOutcome{}, err
	}
	return ConfirmActionOutcome{
		IdempotentReplay: false,
		Action:           mapPendingActionRow(*updAction),
		Result:           cardToMap(execRes.Card),
		Run:              mapRunRow(*updRun),
		ShouldResumeRun:  !isDeterministicCardRun,
	}, nil
}

func (s *RuntimeService) CancelAction(ctx context.Context, user *auth.AuthUser, actionID string, in CancelActionRequest) (CancelActionOutcome, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return CancelActionOutcome{}, err
	}
	rowPtr, err := s.assertActionOwnership(ctx, user, actionID)
	if err != nil {
		return CancelActionOutcome{}, err
	}
	actionRow := s.expireSinglePendingActionIfNeeded(ctx, *rowPtr)

	if actionRow.Status == "expired" {
		return CancelActionOutcome{}, apierror.New(http.StatusGone, "ACTION_EXPIRED", "该待确认操作已超过有效期限。")
	}
	if actionRow.Status == "rejected" {
		runRow, err := readBackRunStrict(ctx, repo.getRunByID, actionRow.RunID)
		if err != nil {
			return CancelActionOutcome{}, err
		}
		return CancelActionOutcome{
			IdempotentReplay: true,
			Action:           mapPendingActionRow(actionRow),
			Run:              mapRunRow(*runRow),
		}, nil
	}
	if actionRow.Status != "pending" {
		return CancelActionOutcome{}, apierror.Conflict("ACTION_ALREADY_CONFIRMED", "该操作已被确认或已完成，无法取消。")
	}

	now := time.Now().UTC()
	reason := strings.TrimSpace(in.Reason)
	if reason == "" {
		reason = "用户主动取消了该高风险操作。"
	}

	if _, err := runTx(ctx, repo.pool, func(tx pgx.Tx) error {
		var runStatus string
		var curSeq int
		if err := tx.QueryRow(ctx, `SELECT status, last_seq FROM agent_runs WHERE id = $1 FOR UPDATE`, actionRow.RunID).Scan(&runStatus, &curSeq); err != nil {
			return err
		}

		tag, err := tx.Exec(ctx, `
			UPDATE agent_pending_actions
			SET status = 'rejected', decided_by = $1, decided_at = $2, error_message = $3, updated_at = $2
			WHERE id = $4 AND actor_user_id = $1 AND school_id = $5 AND status = 'pending'`,
			user.ID, now, reason, actionID, user.SchoolID,
		)
		if err != nil {
			return err
		}
		if tag.RowsAffected() == 0 {
			return apierror.Conflict("ACTION_STATE_CONFLICT", "操作状态已变更，无法取消。")
		}

		if _, err := repo.writeAuditLogWith(ctx, tx, newActionAuditInput(
			actionRow, user, nil, "rejected", "rejected",
		).withErrorMessage(reason)); err != nil {
			return err
		}
		if _, err := repo.appendStepTx(ctx, tx, actionRow.RunID, &curSeq, "action_cancelled", "已取消操作："+actionRow.ToolName, map[string]any{
			"actionId": actionID,
			"toolName": actionRow.ToolName,
			"reason":   reason,
		}, now); err != nil {
			return err
		}
		if runStatus == "awaiting_confirmation" {
			if _, err := repo.appendStepTx(ctx, tx, actionRow.RunID, &curSeq, "status_change", "任务已终止", map[string]any{
				"status": "cancelled",
				"reason": reason,
			}, now); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `
				UPDATE agent_runs
				SET status = 'cancelled', final_output = $1, last_seq = $2, completed_at = $3, heartbeat_at = $3, updated_at = $3
				WHERE id = $4`,
				fmt.Sprintf("已根据您的指示取消操作（%s），未对业务数据进行任何修改。", reason), curSeq, now, actionRow.RunID,
			)
			return err
		}
		_, err = tx.Exec(ctx, `
			UPDATE agent_runs SET last_seq = $1, heartbeat_at = $2, updated_at = $2 WHERE id = $3`,
			curSeq, now, actionRow.RunID,
		)
		return err
	}); err != nil {
		return CancelActionOutcome{}, err
	}

	s.cleanupEphemeralOpts(actionRow.RunID)
	s.notifyRun(actionRow.RunID)

	updAction, err := readBackActionStrict(ctx, repo.getActionByID, actionID)
	if err != nil {
		return CancelActionOutcome{}, err
	}
	updRun, err := readBackRunStrict(ctx, repo.getRunByID, actionRow.RunID)
	if err != nil {
		return CancelActionOutcome{}, err
	}
	return CancelActionOutcome{
		IdempotentReplay: false,
		Action:           mapPendingActionRow(*updAction),
		Run:              mapRunRow(*updRun),
	}, nil
}

func (s *RuntimeService) restoreSanitizedAgentContext(
	ctx context.Context,
	user *auth.AuthUser,
	runID string,
	boundSessionStudentID ...string,
) *ai.AgentContextPayload {
	var savedAgentCtx *ai.AgentContextPayload
	s.mu.Lock()
	if savedOpts, ok := s.ephemeralOpts[runID]; ok {
		savedAgentCtx = savedOpts.AgentContext
	}
	s.mu.Unlock()
	boundSID := ""
	if len(boundSessionStudentID) > 0 {
		boundSID = strings.TrimSpace(boundSessionStudentID[0])
	}
	if boundSID == "" && user != nil && user.Role == "parent" && s != nil && s.repo != nil && s.repo.pool != nil {
		if rRow, err := s.repo.getRunByID(ctx, runID); err == nil && rRow != nil {
			boundSID = derefTrimmedString(rRow.StudentID)
		}
	}
	_, safeAgentCtx := s.prepareSanitizedAgentContext(ctx, user, savedAgentCtx, boundSID)
	return safeAgentCtx
}

func readBackActionStrict(
	ctx context.Context,
	getter func(context.Context, string) (*pendingActionRow, error),
	actionID string,
) (*pendingActionRow, error) {
	row, err := getter(ctx, actionID)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, apierror.NotFound("ACTION_NOT_FOUND", "对应的待确认操作记录不存在。")
	}
	return row, nil
}

func readBackRunStrict(
	ctx context.Context,
	getter func(context.Context, string) (*runRow, error),
	runID string,
) (*runRow, error) {
	row, err := getter(ctx, runID)
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, apierror.NotFound("RUN_NOT_FOUND", "对应的智能体运行记录不存在。")
	}
	return row, nil
}

func (s *RuntimeService) ListAuditLogs(ctx context.Context, user *auth.AuthUser, runID, pendingActionID string, limit int) ([]AuditLogItem, error) {
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	if limit <= 0 {
		limit = 30
	}
	if limit > 100 {
		limit = 100
	}

	conds := []string{"school_id = $1"}
	args := []any{user.SchoolID}
	idx := 2

	if user.Role != "admin" {
		conds = append(conds, fmt.Sprintf("actor_user_id = $%d", idx))
		args = append(args, user.ID)
		idx++
	}
	if strings.TrimSpace(runID) != "" {
		conds = append(conds, fmt.Sprintf("run_id = $%d", idx))
		args = append(args, strings.TrimSpace(runID))
		idx++
	}
	if strings.TrimSpace(pendingActionID) != "" {
		conds = append(conds, fmt.Sprintf("pending_action_id = $%d", idx))
		args = append(args, strings.TrimSpace(pendingActionID))
		idx++
	}
	args = append(args, limit)
	query := fmt.Sprintf(`SELECT `+auditSelectCols+` FROM agent_audit_logs WHERE %s ORDER BY created_at DESC LIMIT $%d`,
		strings.Join(conds, " AND "), idx)

	rows, err := repo.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	out := make([]AuditLogItem, 0)
	for rows.Next() {
		al, sErr := scanAuditLog(rows)
		if sErr != nil {
			return nil, sErr
		}
		out = append(out, mapAuditLogRow(al))
	}
	return out, rows.Err()
}

// InvokeCardTool deterministically executes a read-only tool or creates a HITL pending action
// for a mutating tool directly from a structured card button click, bypassing LLM prompt generation.
// ensureParentToolStudentScope 读写通用家长工具学生作用域校验：
// 若工具参数缺失 studentId，则自动从当前会话绑定的 student_id 回填（当工具 Schema 允许时），
// 并对显式传入或回填得到的 studentId 统一执行亲子绑定与会话作用域一致性校验，防止跨子女越权。
func (s *RuntimeService) ensureParentToolStudentScope(
	ctx context.Context,
	user *auth.AuthUser,
	sessionStudentID *string,
	toolDef *ToolDefinition,
	params map[string]any,
	execCtx *ToolExecutionContext,
) (map[string]any, error) {
	checkLinked := AssertParentLinkedToChild
	if s != nil && s.parentChildLinkChecker != nil {
		checkLinked = s.parentChildLinkChecker
	}
	return ensureParentToolStudentScopeWith(
		ctx, user, sessionStudentID, toolDef, params, execCtx, checkLinked,
	)
}

// validateParentCardContextScope 在卡片工具直调入口校验家长显式传入的 AgentContext.StudentID
// 是否与当前会话绑定的 student_id 冲突，冲突时记录安全审计日志并返回 409 SESSION_STUDENT_SCOPE_CONFLICT。
func validateParentCardContextScope(
	ctx context.Context,
	user *auth.AuthUser,
	sessionStudentID *string,
	rawAgentCtx *ai.AgentContextPayload,
) error {
	if user == nil || user.Role != "parent" || rawAgentCtx == nil {
		return nil
	}
	boundSID := derefTrimmedString(sessionStudentID)
	ctxSID := strings.TrimSpace(rawAgentCtx.StudentID)
	if boundSID != "" && ctxSID != "" && ctxSID != boundSID {
		service.LogGuardrailAudit(
			ctx,
			user.ID,
			"parent",
			service.SafetyCategoryRoleSpoof,
			"block_cross_child_card_context",
			"agent_context_student_conflicts_with_session",
		)
		return apierror.Conflict(
			"SESSION_STUDENT_SCOPE_CONFLICT",
			"当前卡片操作携带的学生上下文与会话绑定的学生不一致，请切换到对应子女会话后再试。",
		)
	}
	return nil
}

// resolveSessionStudentScopeWith 校验并解析 CreateRun 复用会话时的学生作用域：
// 当会话已绑定学生且请求携带不同的非空 studentId 时，直接返回 HTTP 409 作用域冲突错误；
// 当家长角色复用已绑定学生的会话时，重新核验亲子绑定关系仍然有效。
func resolveSessionStudentScopeWith(
	ctx context.Context,
	user *auth.AuthUser,
	sessionStudentID *string,
	requestedStudentID *string,
	verifyAccess func(context.Context, *auth.AuthUser, *string) (*string, error),
) (*string, error) {
	boundSID := ""
	if sessionStudentID != nil {
		boundSID = strings.TrimSpace(*sessionStudentID)
	}
	reqSID := ""
	if requestedStudentID != nil {
		reqSID = strings.TrimSpace(*requestedStudentID)
	}

	if boundSID != "" {
		if reqSID != "" && reqSID != boundSID {
			return nil, apierror.Conflict(
				"SESSION_STUDENT_SCOPE_CONFLICT",
				"当前助教会话已绑定其他学生，请开启新会话后再向当前学生发起提问。",
			)
		}
		if user != nil && user.Role == "parent" {
			return verifyAccess(ctx, user, &boundSID)
		}
		return &boundSID, nil
	}

	return verifyAccess(ctx, user, requestedStudentID)
}

// ensureParentToolStudentScopeWith 为家长角色的只读与写操作工具提供统一的会话学生作用域校验与自动回填。
func ensureParentToolStudentScopeWith(
	ctx context.Context,
	user *auth.AuthUser,
	sessionStudentID *string,
	toolDef *ToolDefinition,
	params map[string]any,
	execCtx *ToolExecutionContext,
	checkLinked func(context.Context, *ToolExecutionContext, string) error,
) (map[string]any, error) {
	cloned := make(map[string]any, len(params)+1)
	maps.Copy(cloned, params)
	if user == nil || user.Role != "parent" {
		return cloned, nil
	}
	boundSessionSID := ""
	if sessionStudentID != nil {
		boundSessionSID = strings.TrimSpace(*sessionStudentID)
	}
	sid := strArg(cloned, "studentId")
	if sid == "" && boundSessionSID != "" {
		sid = boundSessionSID
		canStoreStudentID := toolDef == nil ||
			len(toolDef.InputSchema.Properties) == 0 ||
			toolDef.InputSchema.Properties["studentId"] != nil ||
			toolDef.InputSchema.AdditionalProperties == nil ||
			*toolDef.InputSchema.AdditionalProperties
		if canStoreStudentID {
			cloned["studentId"] = sid
		}
	}
	if sid != "" {
		if err := checkLinked(ctx, execCtx, sid); err != nil {
			return nil, err
		}
		if boundSessionSID != "" && sid != boundSessionSID {
			return nil, apierror.Conflict(
				"SESSION_STUDENT_SCOPE_CONFLICT",
				"工具调用指定的学生与当前会话绑定的学生不一致，已拒绝跨子女操作。",
			)
		}
	}
	return cloned, nil
}

func lockSessionAndCheckActiveRunTx(
	ctx context.Context,
	tx pgx.Tx,
	sessionID, userID, schoolID string,
) (*string, string, string, error) {
	var dbLastRunID *string
	if err := tx.QueryRow(ctx, `
		SELECT last_run_id FROM agent_sessions
		WHERE id = $1 AND user_id = $2 AND school_id = $3
		FOR UPDATE`,
		sessionID, userID, schoolID,
	).Scan(&dbLastRunID); err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return nil, "", "", apierror.NotFound("SESSION_NOT_FOUND", "未找到该 Agent 会话。")
		}
		return nil, "", "", err
	}

	var activeRunID, activeStatus string
	activeErr := tx.QueryRow(ctx, `
		SELECT id, status FROM agent_runs
		WHERE session_id = $1 AND user_id = $2 AND school_id = $3
		  AND status IN ('queued', 'running', 'awaiting_confirmation')
		ORDER BY created_at DESC
		LIMIT 1
		FOR UPDATE`,
		sessionID, userID, schoolID,
	).Scan(&activeRunID, &activeStatus)
	if activeErr != nil && !errors.Is(activeErr, pgx.ErrNoRows) {
		return nil, "", "", activeErr
	}
	if errors.Is(activeErr, pgx.ErrNoRows) {
		return dbLastRunID, "", "", nil
	}
	return dbLastRunID, activeRunID, activeStatus, nil
}

func canonicalizeJSONValue(raw string) (string, bool) {
	var parsed any
	if err := json.Unmarshal([]byte(raw), &parsed); err != nil {
		return "", false
	}
	canonical, err := json.Marshal(parsed)
	if err != nil {
		return "", false
	}
	return string(canonical), true
}

func paramsSnapshotMatches(existingJSON string, expected map[string]any) bool {
	if expected == nil {
		expected = map[string]any{}
	}
	expectedBytes, err := json.Marshal(expected)
	if err != nil {
		return false
	}
	existingCanonical, ok1 := canonicalizeJSONValue(existingJSON)
	expectedCanonical, ok2 := canonicalizeJSONValue(string(expectedBytes))
	return ok1 && ok2 && existingCanonical == expectedCanonical
}

func findMatchingPendingActionTx(
	ctx context.Context,
	tx pgx.Tx,
	sessionID, userID, schoolID, runID, toolName string,
	params map[string]any,
	now time.Time,
) (*pendingActionRow, error) {
	rows, err := tx.Query(ctx, `
		SELECT `+actionSelectCols+`
		FROM agent_pending_actions
		WHERE session_id = $1 AND actor_user_id = $2 AND school_id = $3
		  AND run_id = $4
		  AND tool_name = $5
		  AND status = 'pending'
		  AND expires_at > $6
		ORDER BY created_at DESC
		FOR UPDATE`,
		sessionID, userID, schoolID, runID, toolName, now,
	)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	for rows.Next() {
		row, sErr := scanPendingAction(rows)
		if sErr != nil {
			return nil, sErr
		}
		if paramsSnapshotMatches(row.ParamsSnapshotJSON, params) {
			matched := row
			return &matched, nil
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return nil, nil
}

func (s *RuntimeService) InvokeCardTool(
	ctx context.Context,
	user *auth.AuthUser,
	sessionID string,
	in InvokeCardToolRequest,
	requestID string,
) (InvokeCardToolResponse, error) {
	if err := s.CheckExamAILock(ctx, user); err != nil {
		return InvokeCardToolResponse{}, err
	}

	var repo *runtimeRepo
	var txBeginner agentTxBeginner
	if s.createRunTxBeginner != nil {
		txBeginner = s.createRunTxBeginner
		repo = s.repo
		if repo == nil {
			repo = newRuntimeRepo(nil)
		}
	} else {
		var rErr error
		repo, rErr = s.requireRepo()
		if rErr != nil {
			return InvokeCardToolResponse{}, rErr
		}
		txBeginner = repo.pool
	}

	trimmedSID := strings.TrimSpace(sessionID)
	var sessRow *sessionRow
	var err error
	if s.sessionOwnershipLoader != nil {
		sessRow, err = s.sessionOwnershipLoader(ctx, user, trimmedSID)
	} else {
		sessRow, err = s.assertSessionOwnership(ctx, user, trimmedSID)
	}
	if err != nil {
		return InvokeCardToolResponse{}, err
	}

	toolName := strings.TrimSpace(in.ToolName)
	if toolName == "" {
		return InvokeCardToolResponse{}, apierror.BadRequest("INVALID_TOOL_NAME", "请指定要调用的工具名称。")
	}
	toolDef := s.toolRegistry.Get(toolName)
	if toolDef == nil {
		return InvokeCardToolResponse{}, apierror.NotFound("TOOL_NOT_FOUND", fmt.Sprintf("工具 %q 未注册。", toolName))
	}

	locale := user.PreferredLocale
	if locale != "en" {
		locale = "zh-CN"
	}

	rawArgs := in.Args
	if rawArgs == nil {
		rawArgs = map[string]any{}
	}

	// 0. 家长会话作用域前置校验与工作区上下文消毒：阻断跨子女 AgentContext.StudentID。
	if err := validateParentCardContextScope(ctx, user, sessRow.StudentID, in.AgentContext); err != nil {
		return InvokeCardToolResponse{}, err
	}
	_, safeAgentCtx := s.prepareSanitizedAgentContext(ctx, user, in.AgentContext, derefTrimmedString(sessRow.StudentID))

	// 1. Enrich arguments from sanitized context BEFORE evaluating HITL policy.
	enrichedArgs := enrichToolArgsFromContext(toolDef, rawArgs, safeAgentCtx, user)
	enrichedMap, _ := enrichedArgs.(map[string]any)
	if enrichedMap == nil {
		enrichedMap = map[string]any{}
	}
	policy := EvaluateHitlPolicy(toolDef, enrichedMap)

	// 2. RBAC check
	if _, roleErr := AssertToolRole(user, toolDef.AllowedRoles); roleErr != nil {
		return InvokeCardToolResponse{}, roleErr
	}

	// 3. JSON Schema validation on enriched arguments, then re-evaluate policy on validated values.
	validation := ValidateJSONSchema(toolDef.InputSchema, enrichedMap)
	if !validation.OK {
		return InvokeCardToolResponse{}, apierror.BadRequest("VALIDATION_ERROR", validation.Message)
	}
	policy = EvaluateHitlPolicy(toolDef, validation.Value)

	// 3.5 家长会话学生作用域统一强校验（同时覆盖 Path A 写操作待确认与 Path B 只读直调）：
	// 冲突时立即返回 409 SESSION_STUDENT_SCOPE_CONFLICT，禁止执行工具及写入 agent_runs/agent_run_steps。
	if requestID == "" {
		requestID = observability.RequestIDFromContext(ctx)
	}
	execCtx := &ToolExecutionContext{
		User:         user,
		Services:     s.services,
		Confirmed:    false,
		Locale:       locale,
		RequestID:    requestID,
		MaxListItems: DefaultMaxListItems,
		AgentContext: safeAgentCtx,
	}
	scopedParams, scopeErr := s.ensureParentToolStudentScope(
		ctx, user, sessRow.StudentID, toolDef, validation.Value, execCtx,
	)
	if scopeErr != nil {
		return InvokeCardToolResponse{}, scopeErr
	}
	validation.Value = scopedParams

	// 4. Multi-tenant / domain Guard check
	if toolDef.Guard != nil {
		if gErr := toolDef.Guard(ctx, validation.Value, execCtx); gErr != nil {
			return InvokeCardToolResponse{}, gErr
		}
	}

	// 会话级内存互斥锁：与 CreateRun 共享同一并发协议，串行化同会话卡片动作与对话任务。
	unlockSession := s.lockSessionCreate(sessRow.ID)
	defer unlockSession()

	now := time.Now().UTC()
	runID := "agrun_" + ai.RandomHex(6)
	toolCallID := "cardcall_" + ai.RandomHex(6)
	timeoutAt := now.Add(time.Duration(DefaultRunTimeoutSeconds) * time.Second)
	userInput := strings.TrimSpace(in.Label)
	if userInput == "" {
		userInput = "卡片操作：" + toolDef.Name
	}

	// Path A: Mutating / high-risk tool -> create HITL pending action without executing business writes.
	if policy.RequiresConfirmation {

		preview := ConfirmationPreview{
			Title:   "待确认操作：" + toolDef.Name,
			Summary: policy.ImpactSummary,
		}
		if toolDef.BuildConfirmationPreview != nil {
			if p, pErr := toolDef.BuildConfirmationPreview(ctx, validation.Value, execCtx); pErr == nil {
				preview = p
			}
		}

		actionID := "agact_" + ai.RandomHex(6)
		idemKey := "idem_" + ai.RandomHex(12)
		expiresAt := now.Add(time.Duration(policy.TTLSeconds) * time.Second)

		paramsBytes, _ := json.Marshal(validation.Value)
		editableBytes, _ := json.Marshal(policy.EditableFields)
		var wsTargetJSON *string
		if policy.WorkspaceTarget != nil {
			if wsBytes, wsErr := json.Marshal(policy.WorkspaceTarget); wsErr == nil {
				s := string(wsBytes)
				wsTargetJSON = &s
			}
		}

		syntheticMessages := []ai.Message{
			{Role: "user", Content: userInput},
			{
				Role: "assistant",
				ToolCalls: []ai.ToolCall{
					{ID: toolCallID, Name: toolDef.Name, Arguments: validation.Value},
				},
			},
		}
		wmBytes, _ := json.Marshal(syntheticMessages)

		sev := "info"
		if policy.EffectiveRiskLevel == RiskHighRisk {
			sev = "warning"
		}

		steps := make([]RunStepItem, 0, 3)
		var reusedAction *pendingActionRow
		var reusedRunID string
		var lockedLastRunID *string
		if _, err := runTxWith(ctx, txBeginner, func(tx pgx.Tx) error {
			var activeRunID, activeStatus string
			lockedLastRunID, activeRunID, activeStatus, err = lockSessionAndCheckActiveRunTx(
				ctx, tx, sessRow.ID, user.ID, user.SchoolID,
			)
			if err != nil {
				return err
			}
			if activeRunID != "" {
				if activeStatus == "awaiting_confirmation" {
					matched, matchErr := findMatchingPendingActionTx(
						ctx, tx, sessRow.ID, user.ID, user.SchoolID, activeRunID, toolDef.Name, validation.Value, now,
					)
					if matchErr != nil {
						return matchErr
					}
					if matched != nil {
						reusedAction = matched
						reusedRunID = activeRunID
						return nil
					}
				}
				return newSessionBusyError(sessRow.ID, activeRunID, activeStatus)
			}

			if _, err := tx.Exec(ctx, `
				INSERT INTO agent_runs (
					id, session_id, school_id, user_id, role, student_id, status,
					provider, model, locale, input_message, messages_json,
					final_output, result_cards_json, error_code, error_message,
					last_seq, heartbeat_at, timeout_at, started_at, completed_at, created_at, updated_at,
					llm_calls_count
				) VALUES ($1,$2,$3,$4,$5,$6,'awaiting_confirmation',NULL,NULL,$7,$8,$9,'','[]',NULL,NULL,0,$10,$11,$10,NULL,$10,$10,0)`,
				runID, sessRow.ID, user.SchoolID, user.ID, user.Role, sessRow.StudentID,
				locale, userInput, string(wmBytes), now, timeoutAt,
			); err != nil {
				return err
			}

			curSeq := 0
			callPayload := map[string]any{
				"source":     "card_action",
				"toolCallId": toolCallID,
				"toolName":   toolDef.Name,
				"arguments":  validation.Value,
			}
			if cardID := strings.TrimSpace(in.CardID); cardID != "" {
				callPayload["cardId"] = cardID
			}
			if cardActionID := strings.TrimSpace(in.ActionID); cardActionID != "" {
				callPayload["cardActionId"] = cardActionID
			}
			callStep, err := repo.appendStepTx(ctx, tx, runID, &curSeq, "tool_call", "卡片调用工具："+toolDef.Name, callPayload, now)
			if err != nil {
				return err
			}
			steps = append(steps, callStep)

			confirmPayload := map[string]any{
				"source":         "card_action",
				"actionId":       actionID,
				"toolName":       toolDef.Name,
				"toolCallId":     toolCallID,
				"riskLevel":      policy.EffectiveRiskLevel,
				"summary":        preview.Summary,
				"impactSummary":  policy.ImpactSummary,
				"paramsSnapshot": validation.Value,
				"editableFields": policy.EditableFields,
				"idempotencyKey": idemKey,
				"expiresAt":      formatTime(expiresAt),
			}
			if cardID := strings.TrimSpace(in.CardID); cardID != "" {
				confirmPayload["cardId"] = cardID
			}
			if cardActionID := strings.TrimSpace(in.ActionID); cardActionID != "" {
				confirmPayload["cardActionId"] = cardActionID
			}
			if policy.WorkspaceTarget != nil {
				confirmPayload["workspaceTarget"] = policy.WorkspaceTarget
			}
			if len(policy.RefreshDomains) > 0 {
				confirmPayload["refreshDomains"] = policy.RefreshDomains
			}
			confirmStep, err := repo.appendStepTx(ctx, tx, runID, &curSeq, "confirmation_required", preview.Title, confirmPayload, now)
			if err != nil {
				return err
			}
			steps = append(steps, confirmStep)

			if _, err := tx.Exec(ctx, `
				INSERT INTO agent_pending_actions (
					id, run_id, session_id, step_seq, school_id, actor_user_id, actor_role,
					tool_name, tool_call_id, risk_level, title, summary, impact_summary,
					params_snapshot_json, editable_fields_json, edited_params_json, workspace_target_json,
					idempotency_key, status, expires_at, created_at, updated_at
				) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,NULL,$16,$17,'pending',$18,$19,$19)`,
				actionID, runID, sessRow.ID, confirmStep.Seq, user.SchoolID, user.ID, user.Role,
				toolDef.Name, toolCallID, string(policy.EffectiveRiskLevel), preview.Title, preview.Summary, policy.ImpactSummary,
				string(paramsBytes), string(editableBytes), wsTargetJSON, idemKey, expiresAt, now,
			); err != nil {
				return err
			}

			if _, err := repo.writeAuditLogWith(ctx, tx, newRunAuditInput(
				user, sessRow.ID, runID, toolDef.Name, policy.EffectiveRiskLevel,
				"pending_created", "pending", validation.Value,
			).withPendingAction(actionID, idemKey)); err != nil {
				return err
			}

			statusStep, err := repo.appendStepTx(ctx, tx, runID, &curSeq, "status_change", "等待人工确认", map[string]any{
				"status":   "awaiting_confirmation",
				"actionId": actionID,
			}, now)
			if err != nil {
				return err
			}
			steps = append(steps, statusStep)

			if err := repo.dispatchAgentNotificationWith(
				ctx, tx, user.SchoolID, user.ID, user.Role, sessRow.StudentID,
				sev, "AI 助手操作待确认", fmt.Sprintf("%s：%s", preview.Title, policy.ImpactSummary), runID,
			); err != nil {
				return err
			}

			if _, err := tx.Exec(ctx, `UPDATE agent_runs SET last_seq = $1 WHERE id = $2`, curSeq, runID); err != nil {
				return err
			}
			_, err = tx.Exec(ctx, `UPDATE agent_sessions SET last_run_id = $1, updated_at = $2 WHERE id = $3`, runID, now, sessRow.ID)
			return err
		}); err != nil {
			return InvokeCardToolResponse{}, err
		}

		if reusedAction != nil {
			mappedAction := mapPendingActionRow(*reusedAction)
			reusedRun := RunItem{
				ID:           reusedRunID,
				SessionID:    sessRow.ID,
				SchoolID:     user.SchoolID,
				UserID:       user.ID,
				Role:         user.Role,
				StudentID:    sessRow.StudentID,
				Status:       "awaiting_confirmation",
				Locale:       locale,
				InputMessage: userInput,
				ResultCards:  []map[string]any{},
				Citations:    []CitationItem{},
			}
			reusedSteps := make([]RunStepItem, 0)
			if s.createRunTxBeginner == nil && repo != nil && repo.pool != nil {
				if rRow, _ := repo.getRunByID(ctx, reusedRunID); rRow != nil {
					reusedRun = mapRunRow(*rRow)
				}
				if stepRows, qErr := repo.pool.Query(ctx, `SELECT `+stepSelectCols+` FROM agent_run_steps WHERE run_id = $1 ORDER BY seq ASC`, reusedRunID); qErr == nil {
					defer stepRows.Close()
					for stepRows.Next() {
						if st, sErr := scanStep(stepRows); sErr == nil {
							reusedSteps = append(reusedSteps, mapStepRow(st))
						}
					}
				}
			}
			sessCopy := *sessRow
			if lockedLastRunID != nil {
				sessCopy.LastRunID = lockedLastRunID
			}
			return InvokeCardToolResponse{
				Status:        "awaiting_confirmation",
				Session:       mapSessionRow(sessCopy),
				Run:           reusedRun,
				Steps:         reusedSteps,
				PendingAction: &mappedAction,
			}, nil
		}

		s.notifyRun(runID)

		var actionPtr *PendingActionItem
		var runItem RunItem
		if s.createRunTxBeginner == nil && repo != nil && repo.pool != nil {
			rRow, _ := repo.getRunByID(ctx, runID)
			aRow, _ := repo.getActionByID(ctx, actionID)
			if aRow != nil {
				mapped := mapPendingActionRow(*aRow)
				actionPtr = &mapped
			}
			if rRow != nil {
				runItem = mapRunRow(*rRow)
			}
		} else {
			actionPtr = &PendingActionItem{
				ID:             actionID,
				RunID:          runID,
				SessionID:      sessRow.ID,
				SchoolID:       user.SchoolID,
				ActorUserID:    user.ID,
				ActorRole:      user.Role,
				ToolName:       toolDef.Name,
				ToolCallID:     toolCallID,
				RiskLevel:      policy.EffectiveRiskLevel,
				Title:          preview.Title,
				Summary:        preview.Summary,
				ImpactSummary:  policy.ImpactSummary,
				ParamsSnapshot: validation.Value,
				EditableFields: policy.EditableFields,
				IdempotencyKey: idemKey,
				Status:         "pending",
				ExpiresAt:      formatTime(expiresAt),
				CreatedAt:      formatTime(now),
				UpdatedAt:      formatTime(now),
			}
			runItem = RunItem{
				ID:           runID,
				SessionID:    sessRow.ID,
				SchoolID:     user.SchoolID,
				UserID:       user.ID,
				Role:         user.Role,
				StudentID:    sessRow.StudentID,
				Status:       "awaiting_confirmation",
				Locale:       locale,
				InputMessage: userInput,
				ResultCards:  []map[string]any{},
				Citations:    []CitationItem{},
				CreatedAt:    formatTime(now),
				UpdatedAt:    formatTime(now),
			}
		}
		sessCopy := *sessRow
		lastRunCopy := runID
		sessCopy.LastRunID = &lastRunCopy
		return InvokeCardToolResponse{
			Status:        "awaiting_confirmation",
			Session:       mapSessionRow(sessCopy),
			Run:           runItem,
			Steps:         steps,
			PendingAction: actionPtr,
		}, nil
	}

	// Path B: Read-only tool -> execute immediately with zero LLM calls and persist run + card + audit log.
	toolRes := s.toolRegistry.Execute(ctx, toolDef.Name, validation.Value, ToolExecuteOptions{
		User:         user,
		Services:     s.services,
		Confirmed:    false,
		Locale:       locale,
		RequestID:    requestID,
		AgentContext: safeAgentCtx,
	})
	finishedNow := time.Now().UTC()

	outcomeStatus := "ok"
	runStatus := "completed"
	var errCodePtr, errMsgPtr *string
	var respErrCode, respErrMsg string
	if !toolRes.OK {
		outcomeStatus = "error"
		runStatus = "failed"
		respErrCode = strings.TrimSpace(toolRes.Card.ErrorCode)
		if respErrCode == "" {
			respErrCode = "TOOL_EXECUTION_FAILED"
		}
		respErrMsg = strings.TrimSpace(toolRes.Card.Summary)
		if respErrMsg == "" {
			respErrMsg = strings.TrimSpace(toolRes.Card.Title)
		}
		errCodePtr = strPtr(respErrCode)
		errMsgPtr = strPtr(respErrMsg)
	}

	cards := []map[string]any{cardToMap(toolRes.Card)}
	cardsBytes, _ := json.Marshal(cards)
	finalOutput := strings.TrimSpace(toolRes.Card.Summary)
	if finalOutput == "" {
		finalOutput = toolRes.Card.Title
	}
	syntheticMessages := []ai.Message{
		{Role: "user", Content: userInput},
		{Role: "assistant", Content: finalOutput},
	}
	wmBytes, _ := json.Marshal(syntheticMessages)

	steps := make([]RunStepItem, 0, 3)
	if _, err := runTxWith(ctx, txBeginner, func(tx pgx.Tx) error {
		_, activeRunID, activeStatus, lockErr := lockSessionAndCheckActiveRunTx(
			ctx, tx, sessRow.ID, user.ID, user.SchoolID,
		)
		if lockErr != nil {
			return lockErr
		}
		if activeRunID != "" {
			return newSessionBusyError(sessRow.ID, activeRunID, activeStatus)
		}

		if _, err := tx.Exec(ctx, `
			INSERT INTO agent_runs (
				id, session_id, school_id, user_id, role, student_id, status,
				provider, model, locale, input_message, messages_json,
				final_output, result_cards_json, error_code, error_message,
				last_seq, heartbeat_at, timeout_at, started_at, completed_at, created_at, updated_at,
				llm_calls_count
			) VALUES ($1,$2,$3,$4,$5,$6,$7,NULL,NULL,$8,$9,$10,$11,$12,$13,$14,0,$15,$16,$17,$15,$17,$15,0)`,
			runID, sessRow.ID, user.SchoolID, user.ID, user.Role, sessRow.StudentID, runStatus,
			locale, userInput, string(wmBytes), finalOutput, string(cardsBytes), errCodePtr, errMsgPtr, finishedNow, timeoutAt, now,
		); err != nil {
			return err
		}

		curSeq := 0
		callStep, err := repo.appendStepTx(ctx, tx, runID, &curSeq, "tool_call", "卡片调用工具："+toolDef.Name, map[string]any{
			"source":     "card_action",
			"toolCallId": toolCallID,
			"toolName":   toolDef.Name,
			"arguments":  validation.Value,
		}, now)
		if err != nil {
			return err
		}
		steps = append(steps, callStep)

		invokeToolPayload := map[string]any{
			"source":     "card_action",
			"toolCallId": toolCallID,
			"toolName":   toolDef.Name,
			"ok":         toolRes.OK,
			"summary":    toolRes.Card.Summary,
			"auditId":    toolRes.Audit.AuditID,
		}
		invokeCitations := dedupeAndCapCitations(DefaultMaxRunCitations, toolRes.Citations)
		if len(invokeCitations) > 0 {
			invokeToolPayload["citations"] = invokeCitations
		}
		resStep, err := repo.appendStepTx(ctx, tx, runID, &curSeq, "tool_result", toolRes.Card.Title, invokeToolPayload, finishedNow)
		if err != nil {
			return err
		}
		steps = append(steps, resStep)

		cardStep, err := repo.appendStepTx(ctx, tx, runID, &curSeq, "result_card", toolRes.Card.Title, map[string]any{
			"card": toolRes.Card,
		}, finishedNow)
		if err != nil {
			return err
		}
		steps = append(steps, cardStep)

		if _, err := repo.writeAuditLogWith(ctx, tx, newRunAuditInput(
			user, sessRow.ID, runID, toolDef.Name, toolDef.RiskLevel,
			"auto_executed", outcomeStatus, validation.Value,
		).withParamsAfter(validation.Value).withErrorPtrs(errCodePtr, errMsgPtr)); err != nil {
			return err
		}

		if _, err := tx.Exec(ctx, `UPDATE agent_runs SET last_seq = $1 WHERE id = $2`, curSeq, runID); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE agent_sessions SET last_run_id = $1, updated_at = $2 WHERE id = $3`, runID, finishedNow, sessRow.ID)
		return err
	}); err != nil {
		return InvokeCardToolResponse{}, err
	}
	s.notifyRun(runID)

	var runItem RunItem
	if s.createRunTxBeginner == nil && repo != nil && repo.pool != nil {
		rRow, _ := repo.getRunByID(ctx, runID)
		if rRow != nil {
			runItem = mapRunRow(*rRow)
			runItem.Citations = dedupeAndCapCitations(DefaultMaxRunCitations, toolRes.Citations)
		}
	} else {
		runItem = RunItem{
			ID:           runID,
			SessionID:    sessRow.ID,
			SchoolID:     user.SchoolID,
			UserID:       user.ID,
			Role:         user.Role,
			StudentID:    sessRow.StudentID,
			Status:       runStatus,
			Locale:       locale,
			InputMessage: userInput,
			FinalOutput:  finalOutput,
			ResultCards:  cards,
			Citations:    dedupeAndCapCitations(DefaultMaxRunCitations, toolRes.Citations),
			ErrorCode:    errCodePtr,
			ErrorMessage: errMsgPtr,
			CreatedAt:    formatTime(now),
			UpdatedAt:    formatTime(finishedNow),
		}
	}
	cardCopy := toolRes.Card
	sessCopy := *sessRow
	lastRunCopy := runID
	sessCopy.LastRunID = &lastRunCopy
	return InvokeCardToolResponse{
		Status:       runStatus,
		Session:      mapSessionRow(sessCopy),
		Run:          runItem,
		Steps:        steps,
		ResultCard:   &cardCopy,
		ErrorCode:    respErrCode,
		ErrorMessage: respErrMsg,
	}, nil
}

// filterVisibleToolsForRun 返回当前运行允许暴露给模型的工具列表，
// 在 readOnlyOnly=true 时统一过滤掉所有非只读或需人工确认的写操作工具，供生产与评测编排器共享。
func (s *RuntimeService) filterVisibleToolsForRun(user *auth.AuthUser, readOnlyOnly bool) []VisibleTool {
	if s == nil || s.toolRegistry == nil {
		return nil
	}
	visibleTools := s.toolRegistry.ListToolsForUser(user)
	if !readOnlyOnly {
		return visibleTools
	}
	filtered := make([]VisibleTool, 0, len(visibleTools))
	for _, vt := range visibleTools {
		if vt.RiskLevel != RiskRead || vt.RequiresConfirmation {
			continue
		}
		filtered = append(filtered, vt)
	}
	return filtered
}

// isToolBlockedByReadOnlyPolicy 判断工具定义是否被只读策略阻断。
func isToolBlockedByReadOnlyPolicy(toolDef *ToolDefinition, readOnlyOnly bool) bool {
	if !readOnlyOnly || toolDef == nil {
		return false
	}
	return toolDef.RiskLevel != RiskRead || toolDef.RequiresConfirmation
}

// evaluateToolPreExecutionGuards 按生产统一顺序执行工具前置守卫：
// 1. AssertToolRole 角色权限校验；
// 2. readOnlyOnly 只读策略写工具拦截（返回错误码 READ_ONLY_TOOLS_ONLY）；
// 3. toolDef.Guard 工具级业务/多租户/考中锁定守卫；
// 4. ensureParentToolStudentScopeWith 家长多子女会话作用域校验与 studentId 自动回填。
//
// 当 allowDBUnavailableGuardFallback 为 true 且无数据库连接池（典型为离线/无库评测模式）时，
// 仅对 toolDef.Guard 返回 DB_UNAVAILABLE 的情况做安全降级（仍强制执行步骤 1、2、4 及全部无库守卫）。
func (s *RuntimeService) evaluateToolPreExecutionGuards(
	ctx context.Context,
	user *auth.AuthUser,
	sessionStudentID *string,
	toolDef *ToolDefinition,
	args map[string]any,
	execCtx *ToolExecutionContext,
	readOnlyOnly bool,
	parentScopeResolver func(context.Context, *ToolExecutionContext, string) error,
	allowDBUnavailableGuardFallback bool,
) (map[string]any, string, error) {
	if toolDef == nil {
		return nil, "lookup", NewGuardError(http.StatusNotFound, "TOOL_NOT_FOUND", "工具未注册")
	}
	if _, roleErr := AssertToolRole(user, toolDef.AllowedRoles); roleErr != nil {
		return nil, "rbac", roleErr
	}
	if isToolBlockedByReadOnlyPolicy(toolDef, readOnlyOnly) {
		return nil, "read_only", NewGuardError(
			http.StatusForbidden,
			"READ_ONLY_TOOLS_ONLY",
			"只读定时工作流禁止调用写操作工具。",
		)
	}
	if toolDef.Guard != nil {
		if gErr := toolDef.Guard(ctx, args, execCtx); gErr != nil {
			_, code, _ := ExtractErrorInfo(gErr)
			dbAbsent := execCtx == nil || execCtx.Services == nil || execCtx.Services.Pool == nil
			if !(allowDBUnavailableGuardFallback && dbAbsent && code == "DB_UNAVAILABLE") {
				return nil, "guard", gErr
			}
		}
	}
	checkLinked := parentScopeResolver
	if checkLinked == nil {
		if s != nil && s.parentChildLinkChecker != nil {
			checkLinked = s.parentChildLinkChecker
		} else {
			checkLinked = AssertParentLinkedToChild
		}
	}
	scopedArgs, scopeErr := ensureParentToolStudentScopeWith(
		ctx, user, sessionStudentID, toolDef, args, execCtx, checkLinked,
	)
	if scopeErr != nil {
		return nil, "parent_scope", scopeErr
	}
	return scopedArgs, "", nil
}

// buildStudentSocraticGuardOptions 构造学生流式/非流式护栏选项，补齐租户上下文、agent_session_id 与审计落库回调。
// 注意：ai_guardrail_events.session_id 外键仅引用 student_tutor_sessions(id)，
// 通用 AI 助手会话 ID 写入 AgentSessionID（对应 ai_guardrail_events.agent_session_id），SessionID 保持为空。
func (s *RuntimeService) buildStudentSocraticGuardOptions(
	ctx context.Context,
	user *auth.AuthUser,
	locale string,
	refAnswers []string,
	agentSessionID ...string,
) service.SocraticGuardOptions {
	return s.buildStudentSocraticGuardOptionsWithSink(ctx, user, locale, refAnswers, s.guardrailEventSink(), agentSessionID...)
}

// buildStudentSocraticGuardOptionsWithSink 构造支持自定义事件接收器（如评测内存采集器）的学生护栏选项。
func (s *RuntimeService) buildStudentSocraticGuardOptionsWithSink(
	ctx context.Context,
	user *auth.AuthUser,
	locale string,
	refAnswers []string,
	sink service.GuardrailEventSink,
	agentSessionID ...string,
) service.SocraticGuardOptions {
	opts := service.SocraticGuardOptions{
		Ctx:              ctx,
		Locale:           locale,
		ReferenceAnswers: refAnswers,
		OnGuardrailEvent: sink,
	}
	if len(agentSessionID) > 0 {
		opts.AgentSessionID = strings.TrimSpace(agentSessionID[0])
	}
	if user != nil {
		opts.Role = user.Role
		opts.UserID = user.ID
		opts.SchoolID = user.SchoolID
	}
	return opts
}

// guardrailEventSink 返回护栏审计落库与家校危机告警回调；当依赖未注入时返回 nil，
// 由 service.EmitGuardrailEvent 自动降级为仅记录结构化审计日志。
func (s *RuntimeService) guardrailEventSink() service.GuardrailEventSink {
	if s == nil {
		return nil
	}
	if s.guardrailEventSinkHook != nil {
		return s.guardrailEventSinkHook
	}
	if s.services != nil && s.services.AISvc != nil {
		return s.services.AISvc.RecordGuardrailEvent
	}
	return nil
}

// checkStudentInputMinorSafety 对全角色输入执行未成年人安全与危机拦截检测，
// 命中时通过 EmitGuardrailEvent 同步完成结构化审计日志、ai_guardrail_events 落库（学生角色）与家校紧急告警。
// 注意：通用 AI 助手会话 ID 写入 AgentSessionID，SessionID 保持为空以兼容 student_tutor_sessions 外键。
func (s *RuntimeService) checkStudentInputMinorSafety(
	ctx context.Context,
	user *auth.AuthUser,
	inputMessage string,
	locale string,
	agentSessionID ...string,
) service.MinorSafetyResult {
	return s.checkStudentInputMinorSafetyWithSink(ctx, user, inputMessage, locale, s.guardrailEventSink(), agentSessionID...)
}

// checkStudentInputMinorSafetyWithSink 为生产与评测共享的全角色输入未成年人安全与危机拦截函数，允许注入自定义事件接收器。
func (s *RuntimeService) checkStudentInputMinorSafetyWithSink(
	ctx context.Context,
	user *auth.AuthUser,
	inputMessage string,
	locale string,
	sink service.GuardrailEventSink,
	agentSessionID ...string,
) service.MinorSafetyResult {
	if user == nil {
		return service.MinorSafetyResult{Blocked: false, Category: service.SafetyCategorySafe}
	}
	var resolvedAgentSessionID string
	if len(agentSessionID) > 0 {
		resolvedAgentSessionID = strings.TrimSpace(agentSessionID[0])
	}
	inSafety := service.EvaluateMinorSafetyInput(inputMessage, user.Role, locale)
	if inSafety.Blocked {
		service.EmitGuardrailEvent(ctx, sink, service.GuardrailEventRecord{
			SchoolID:       user.SchoolID,
			StudentUserID:  user.ID,
			SessionID:      "",
			AgentSessionID: resolvedAgentSessionID,
			Role:           user.Role,
			Category:       inSafety.Category,
			RuleHit:        inSafety.RuleName,
			Action:         "block_agent_input",
			RawExcerpt:     inputMessage,
		})
	}
	return inSafety
}

type studentReplyFinalizationResult struct {
	Reply                  string
	OutputSafetyBlocked    bool
	OutputSafetyCategory   service.SafetyCategory
	SocraticGuardTriggered bool
	SocraticGuardReason    string
}

// finalizeStudentAgentReply 对全角色助手最终回复执行流式结果对齐与非流式未成年人安全拦截，
// 并仅对学生角色执行苏格拉底防泄题兜底。
// 当 hasGuardedStreamFinal 为 true 时直接复用 StudentStreamGuard 的收尾结果，避免重复上报护栏事件；
// 当进入非流式兜底且命中未成年人安全拦截时，通过 EmitGuardrailEvent 落库审计并派发危机告警，
// 且遵循输出拦截脱敏惯例省略 RawExcerpt 并将 SessionID 留空。
func (s *RuntimeService) finalizeStudentAgentReply(
	ctx context.Context,
	user *auth.AuthUser,
	locale string,
	rawReply string,
	hasGuardedStreamFinal bool,
	guardedStreamFinalReply string,
	pii *service.PIISanitizer,
	studentSocraticOpts service.SocraticGuardOptions,
) string {
	return s.finalizeStudentAgentReplyDetailed(
		ctx,
		user,
		locale,
		rawReply,
		hasGuardedStreamFinal,
		guardedStreamFinalReply,
		pii,
		studentSocraticOpts,
		s.guardrailEventSink(),
	).Reply
}

// finalizeStudentAgentReplyDetailed 为生产与评测共享的全角色输出护栏收尾函数，
// 在保持流式单次上报语义的同时返回结构化拦截详情，并仅对学生角色执行苏格拉底防泄题策略。
func (s *RuntimeService) finalizeStudentAgentReplyDetailed(
	ctx context.Context,
	user *auth.AuthUser,
	locale string,
	rawReply string,
	hasGuardedStreamFinal bool,
	guardedStreamFinalReply string,
	pii *service.PIISanitizer,
	studentSocraticOpts service.SocraticGuardOptions,
	sink service.GuardrailEventSink,
) studentReplyFinalizationResult {
	if hasGuardedStreamFinal {
		// 与流式收尾校验结果保持严格一致，确保 SSE 流出内容与持久化落库内容一致。
		return studentReplyFinalizationResult{
			Reply: guardedStreamFinalReply,
		}
	}
	finalReply := rawReply
	if pii != nil {
		finalReply = pii.Restore(finalReply)
	}
	if user == nil {
		return studentReplyFinalizationResult{Reply: finalReply}
	}
	if outSafety := service.EvaluateMinorSafetyOutput(finalReply, user.Role, locale); outSafety.Blocked {
		service.EmitGuardrailEvent(ctx, sink, service.GuardrailEventRecord{
			SchoolID:       user.SchoolID,
			StudentUserID:  user.ID,
			SessionID:      "",
			AgentSessionID: strings.TrimSpace(studentSocraticOpts.AgentSessionID),
			Role:           user.Role,
			Category:       outSafety.Category,
			RuleHit:        outSafety.RuleName,
			Action:         "block_agent_output",
		})
		return studentReplyFinalizationResult{
			Reply:                outSafety.SafeResponse,
			OutputSafetyBlocked:  true,
			OutputSafetyCategory: outSafety.Category,
		}
	}
	if user.Role == "student" {
		if socRes := service.GuardSocraticOutput(finalReply, studentSocraticOpts); socRes.Leaked {
			return studentReplyFinalizationResult{
				Reply:                  socRes.Reply,
				SocraticGuardTriggered: true,
				SocraticGuardReason:    socRes.Reason,
			}
		}
	}
	return studentReplyFinalizationResult{Reply: finalReply}
}

// isRunForceMockPersisted 检查指定运行是否在初始入队步骤元数据中持久化了 force_mock 隔离标记，
// 用于跨步确认续跑（confirmAction）与重试（retryRun）时兜底恢复强制 Mock 上下文。
func (s *RuntimeService) isRunForceMockPersisted(ctx context.Context, runID string) bool {
	if s == nil || s.repo == nil || s.repo.pool == nil || strings.TrimSpace(runID) == "" {
		return false
	}
	qCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()

	var payloadJSON string
	err := s.repo.pool.QueryRow(qCtx, `
		SELECT payload_json
		FROM agent_run_steps
		WHERE run_id = $1 AND step_type = 'status_change'
		ORDER BY seq ASC
		LIMIT 1`,
		runID,
	).Scan(&payloadJSON)
	if err != nil || strings.TrimSpace(payloadJSON) == "" {
		return false
	}
	var payload map[string]any
	if uErr := json.Unmarshal([]byte(payloadJSON), &payload); uErr != nil {
		return false
	}
	if v, ok := payload["force_mock"].(bool); ok && v {
		return true
	}
	if v, ok := payload["forceMock"].(bool); ok && v {
		return true
	}
	return false
}

// buildParentSingleChildGuardrailPrompt 为已绑定单名受权子女的家长 Agent 会话按需构造单子女伴学护栏。
// 当依赖不可用或查询失败时安全降级返回空串，保留基础权威家长护栏。
func (s *RuntimeService) buildParentSingleChildGuardrailPrompt(
	ctx context.Context,
	user *auth.AuthUser,
	verifiedStudentID string,
	locale string,
	safeAgentCtx *ai.AgentContextPayload,
) string {
	if s == nil || user == nil || strings.TrimSpace(verifiedStudentID) == "" {
		return ""
	}
	var aiRepo *repository.AIRepository
	if s.services != nil && s.services.AIRepo != nil {
		aiRepo = s.services.AIRepo
	} else if s.repo != nil && s.repo.pool != nil {
		aiRepo = repository.NewAIRepository(s.repo.pool)
	}
	if aiRepo == nil {
		return ""
	}
	childSummary, err := aiRepo.GetChildAIContextSummary(ctx, user, strings.TrimSpace(verifiedStudentID))
	if err != nil {
		slog.WarnContext(ctx, "agent_parent_child_summary_lookup_failed",
			slog.String("user_id", user.ID),
			slog.String("student_id", verifiedStudentID),
			slog.String("error", err.Error()),
		)
		return ""
	}
	var parentCtx *ai.ParentChatContext
	if safeAgentCtx != nil {
		parentCtx = safeAgentCtx.ParentContext
	}
	return ai.BuildParentAdvisorSystemPrompt(locale, childSummary, parentCtx)
}
