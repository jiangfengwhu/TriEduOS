package agent

import (
	"context"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

const (
	maxTrackedTerminalRunStatuses = 512
)

type pendingSteerMessage struct {
	ID        string
	Message   string
	CreatedAt time.Time
}

type sessionQueueEntry struct {
	ID        string
	SessionID string
	User      auth.AuthUser
	Request   CreateRunRequest
	ExecOpts  RunExecutionOptions
	CreatedAt time.Time
	UpdatedAt time.Time
}

func combineSlotReleases(fns ...func()) func() {
	var once sync.Once
	return func() {
		once.Do(func() {
			for _, fn := range fns {
				if fn != nil {
					fn()
				}
			}
		})
	}
}

func clearSessionQueueEntrySecrets(e *sessionQueueEntry) {
	if e == nil {
		return
	}
	e.Request.APIKey = ""
	e.ExecOpts.APIKey = ""
	e.Request.ImageDataURL = ""
	e.Request.Attachments = nil
}

func cloneSessionQueueEntry(e *sessionQueueEntry) *sessionQueueEntry {
	if e == nil {
		return nil
	}
	cp := *e
	if len(e.Request.Attachments) > 0 {
		atts := make([]ai.ImageAttachment, len(e.Request.Attachments))
		copy(atts, e.Request.Attachments)
		cp.Request.Attachments = atts
	}
	return &cp
}

func resolveUserSafetyLocale(user *auth.AuthUser, explicitLocale string) string {
	locale := strings.TrimSpace(explicitLocale)
	if locale == "" && user != nil {
		locale = strings.TrimSpace(user.PreferredLocale)
	}
	if locale != "en" {
		return "zh-CN"
	}
	return "en"
}

func isRunStatusTerminalOrPaused(status string) bool {
	switch strings.TrimSpace(status) {
	case "completed", "failed", "cancelled", "timed_out", "awaiting_confirmation":
		return true
	default:
		return false
	}
}

// SetQueueAdmissionController attaches a unified background admission controller
// (such as AIGovernor.AcquireBackgroundAdmission) for queued follow-up background dispatch.
// When unset, dispatchNextSessionQueueItem falls back to workflowAdmissionController if configured.
func (s *RuntimeService) SetQueueAdmissionController(ctrl WorkflowAdmissionController) {
	if s == nil {
		return
	}
	s.mu.Lock()
	s.queueAdmissionController = ctrl
	s.mu.Unlock()
}

func (s *RuntimeService) getQueueAdmissionController() WorkflowAdmissionController {
	if s == nil {
		return nil
	}
	s.mu.Lock()
	ctrl := s.queueAdmissionController
	if ctrl == nil {
		ctrl = s.workflowAdmissionController
	}
	s.mu.Unlock()
	return ctrl
}

func (s *RuntimeService) getSessionQueueItemTTLLocked() time.Duration {
	if s != nil && s.sessionQueueItemTTL > 0 {
		return s.sessionQueueItemTTL
	}
	return DefaultSessionQueueItemTTL
}

func (s *RuntimeService) getSessionQueueRetryPolicyLocked() (baseDelay, maxDelay time.Duration, maxRetries int) {
	baseDelay = DefaultSessionQueueRetryBaseDelay
	maxDelay = DefaultSessionQueueRetryMaxDelay
	maxRetries = DefaultSessionQueueMaxRetries
	if s == nil {
		return baseDelay, maxDelay, maxRetries
	}
	if s.sessionQueueRetryBase > 0 {
		baseDelay = s.sessionQueueRetryBase
	}
	if s.sessionQueueRetryMax > 0 {
		maxDelay = s.sessionQueueRetryMax
	}
	if s.sessionQueueMaxRetries > 0 {
		maxRetries = s.sessionQueueMaxRetries
	}
	return baseDelay, maxDelay, maxRetries
}

func (s *RuntimeService) cancelSessionQueueWakeupLocked(sessionID string) {
	if s.sessionQueueWakeupCancels == nil {
		return
	}
	if cancel, ok := s.sessionQueueWakeupCancels[sessionID]; ok {
		delete(s.sessionQueueWakeupCancels, sessionID)
		if cancel != nil {
			cancel()
		}
	}
}

func (s *RuntimeService) pruneExpiredSessionQueueLocked(sessionID string, now time.Time) {
	entries := s.sessionQueues[sessionID]
	if len(entries) == 0 {
		return
	}
	ttl := s.getSessionQueueItemTTLLocked()
	kept := make([]*sessionQueueEntry, 0, len(entries))
	for _, entry := range entries {
		if entry == nil {
			continue
		}
		refTime := entry.UpdatedAt
		if refTime.IsZero() {
			refTime = entry.CreatedAt
		}
		if !refTime.IsZero() && now.Sub(refTime) > ttl {
			clearSessionQueueEntrySecrets(entry)
			continue
		}
		kept = append(kept, entry)
	}
	if len(kept) == 0 {
		delete(s.sessionQueues, sessionID)
		delete(s.sessionQueueRetryCounts, sessionID)
		s.cancelSessionQueueWakeupLocked(sessionID)
	} else {
		s.sessionQueues[sessionID] = kept
	}
}

// purgeSessionQueue cancels any pending backoff wakeup timer, zeroes sensitive fields (e.g. plaintext APIKey),
// and removes all queued follow-up state for a session (called on ArchiveSession).
func (s *RuntimeService) purgeSessionQueue(sessionID string) {
	if s == nil {
		return
	}
	trimmedSID := strings.TrimSpace(sessionID)
	if trimmedSID == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.cancelSessionQueueWakeupLocked(trimmedSID)
	for _, entry := range s.sessionQueues[trimmedSID] {
		clearSessionQueueEntrySecrets(entry)
	}
	delete(s.sessionQueues, trimmedSID)
	delete(s.sessionDispatchedRuns, trimmedSID)
	delete(s.sessionQueueErrors, trimmedSID)
	delete(s.sessionQueueRetryCounts, trimmedSID)
	delete(s.sessionQueueDispatching, trimmedSID)
}

func (s *RuntimeService) purgeAllSessionQueues() {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	for sid, cancel := range s.sessionQueueWakeupCancels {
		if cancel != nil {
			cancel()
		}
		delete(s.sessionQueueWakeupCancels, sid)
	}
	for sid, entries := range s.sessionQueues {
		for _, entry := range entries {
			clearSessionQueueEntrySecrets(entry)
		}
		delete(s.sessionQueues, sid)
	}
	clear(s.sessionDispatchedRuns)
	clear(s.sessionQueueErrors)
	clear(s.sessionQueueRetryCounts)
	clear(s.sessionQueueDispatching)
}

func (s *RuntimeService) scheduleSessionQueueDispatch(sessionID string) {
	if s == nil {
		return
	}
	trimmedSID := strings.TrimSpace(sessionID)
	if trimmedSID == "" {
		return
	}
	baseCtx := s.baseCtx
	if baseCtx != nil && baseCtx.Err() != nil {
		return
	}
	s.wg.Go(func() {
		s.dispatchNextSessionQueueItem(trimmedSID)
	})
}

func (s *RuntimeService) publishRunSteered(runID string, steered RunSteeredEvent) uint64 {
	if s == nil || strings.TrimSpace(runID) == "" {
		return 0
	}
	if strings.TrimSpace(steered.RunID) == "" {
		steered.RunID = runID
	}
	if strings.TrimSpace(steered.InjectedAt) == "" {
		steered.InjectedAt = time.Now().UTC().Format(time.RFC3339)
	}
	return s.getEventBus().publishEvent(runID, RunDeltaStreamEvent{
		RunID:      runID,
		EventType:  StreamEventTypeRunSteered,
		RunSteered: &steered,
	})
}

// markRunTerminal records a run's terminal status in memory and discards any unconsumed steer messages
// to eliminate the race window between DB status updates and incoming steer requests.
func (s *RuntimeService) markRunTerminal(runID string, status string) {
	if s == nil {
		return
	}
	trimmedID := strings.TrimSpace(runID)
	trimmedStatus := strings.TrimSpace(status)
	if trimmedID == "" || trimmedStatus == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.terminalRunStatuses == nil {
		s.terminalRunStatuses = make(map[string]string)
	}
	if len(s.terminalRunStatuses) >= maxTrackedTerminalRunStatuses {
		// Evict arbitrary stale entries to keep memory strictly bounded.
		evictTarget := len(s.terminalRunStatuses) / 2
		for k := range s.terminalRunStatuses {
			delete(s.terminalRunStatuses, k)
			evictTarget--
			if evictTarget <= 0 {
				break
			}
		}
	}
	s.terminalRunStatuses[trimmedID] = trimmedStatus
	delete(s.runSteerBuffers, trimmedID)
}

func (s *RuntimeService) consumeRunSteerMessages(runID string) []pendingSteerMessage {
	if s == nil || strings.TrimSpace(runID) == "" {
		return nil
	}
	trimmedID := strings.TrimSpace(runID)
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.runSteerBuffers) == 0 {
		return nil
	}
	items := s.runSteerBuffers[trimmedID]
	if len(items) == 0 {
		return nil
	}
	delete(s.runSteerBuffers, trimmedID)
	out := make([]pendingSteerMessage, len(items))
	copy(out, items)
	return out
}

func (s *RuntimeService) loadOwnedRunForSteer(ctx context.Context, user *auth.AuthUser, runID string) (*runRow, error) {
	if s.runOwnershipLoader != nil {
		return s.runOwnershipLoader(ctx, user, runID)
	}
	return s.assertRunOwnership(ctx, user, runID)
}

func (s *RuntimeService) loadOwnedSessionForQueue(ctx context.Context, user *auth.AuthUser, sessionID string) (*sessionRow, error) {
	if s.sessionOwnershipLoader != nil {
		return s.sessionOwnershipLoader(ctx, user, sessionID)
	}
	return s.assertSessionOwnership(ctx, user, sessionID)
}

// SteerRun buffers a mid-run steering instruction for an active Agent run.
// If the run has already reached a terminal or paused state, it returns Status="terminal"
// so the frontend can gracefully degrade to a new follow-up request.
func (s *RuntimeService) SteerRun(ctx context.Context, user *auth.AuthUser, runID string, in SteerRunRequest) (SteerRunResponse, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return SteerRunResponse{}, apierror.Unauthorized("UNAUTHORIZED", "请先登录。")
	}
	trimmedRunID := strings.TrimSpace(runID)
	if trimmedRunID == "" {
		return SteerRunResponse{}, apierror.BadRequest("VALIDATION_ERROR", "runId 不能为空。")
	}
	msg := strings.TrimSpace(in.Message)
	if msg == "" {
		return SteerRunResponse{}, apierror.BadRequest("VALIDATION_ERROR", "纠偏补充指令不能为空。")
	}
	if len([]rune(msg)) > MaxSteerMessageRunes {
		return SteerRunResponse{}, apierror.BadRequest("VALIDATION_ERROR", "纠偏补充指令过长，请控制在 2000 字以内。")
	}
	if err := s.CheckExamAILock(ctx, user); err != nil {
		return SteerRunResponse{}, err
	}

	rRow, err := s.loadOwnedRunForSteer(ctx, user, trimmedRunID)
	if err != nil {
		return SteerRunResponse{}, err
	}

	locale := resolveUserSafetyLocale(user, "")
	if inSafety := s.checkStudentInputMinorSafety(ctx, user, msg, locale, rRow.SessionID); inSafety.Blocked {
		safeMsg := strings.TrimSpace(inSafety.SafeResponse)
		if safeMsg == "" {
			safeMsg = "当前输入触发安全守护规则，暂无法继续处理。如需帮助请联系老师或家长。"
		}
		return SteerRunResponse{}, apierror.New(http.StatusUnprocessableEntity, "MINOR_SAFETY_BLOCKED", safeMsg)
	}

	if isRunStatusTerminalOrPaused(rRow.Status) {
		return SteerRunResponse{
			RunID:     trimmedRunID,
			SessionID: rRow.SessionID,
			Status:    "terminal",
			RunStatus: rRow.Status,
		}, nil
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if termStatus, isTerm := s.terminalRunStatuses[trimmedRunID]; isTerm && isRunStatusTerminalOrPaused(termStatus) {
		return SteerRunResponse{
			RunID:     trimmedRunID,
			SessionID: rRow.SessionID,
			Status:    "terminal",
			RunStatus: termStatus,
		}, nil
	}
	if _, cancelled := s.cancelledRuns[trimmedRunID]; cancelled {
		return SteerRunResponse{
			RunID:     trimmedRunID,
			SessionID: rRow.SessionID,
			Status:    "terminal",
			RunStatus: "cancelled",
		}, nil
	}

	if s.runSteerBuffers == nil {
		s.runSteerBuffers = make(map[string][]pendingSteerMessage)
	}
	existing := s.runSteerBuffers[trimmedRunID]
	if len(existing) >= DefaultMaxRunSteerMessages {
		return SteerRunResponse{}, apierror.New(429, "STEER_BUFFER_FULL", "当前运行待消费的纠偏指令已达上限（5 条），请等待当前步骤处理完成。")
	}

	steer := pendingSteerMessage{
		ID:        "agst_" + ai.RandomHex(6),
		Message:   msg,
		CreatedAt: time.Now().UTC(),
	}
	existing = append(existing, steer)
	s.runSteerBuffers[trimmedRunID] = existing

	return SteerRunResponse{
		RunID:         trimmedRunID,
		SessionID:     rRow.SessionID,
		SteerID:       steer.ID,
		Status:        "buffered",
		RunStatus:     rRow.Status,
		Message:       msg,
		BufferedCount: len(existing),
	}, nil
}

func mapSessionQueueEntry(e *sessionQueueEntry) SessionQueueItem {
	var atts []ai.ImageAttachment
	if len(e.Request.Attachments) > 0 {
		atts = make([]ai.ImageAttachment, len(e.Request.Attachments))
		copy(atts, e.Request.Attachments)
	}
	return SessionQueueItem{
		ID:              e.ID,
		SessionID:       e.SessionID,
		Message:         e.Request.Message,
		Attachments:     atts,
		AttachmentCount: len(atts),
		Locale:          e.Request.Locale,
		CreatedAt:       formatTime(e.CreatedAt),
		UpdatedAt:       formatTime(e.UpdatedAt),
	}
}

// ListSessionQueue returns the queued follow-up messages for an owned session,
// plus any run most recently auto-dispatched from the queue or last non-recoverable dispatch error.
func (s *RuntimeService) ListSessionQueue(ctx context.Context, user *auth.AuthUser, sessionID string) (SessionQueueResponse, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return SessionQueueResponse{}, apierror.Unauthorized("UNAUTHORIZED", "请先登录。")
	}
	trimmedSID := strings.TrimSpace(sessionID)
	if trimmedSID == "" {
		return SessionQueueResponse{}, apierror.BadRequest("VALIDATION_ERROR", "sessionId 不能为空。")
	}
	if _, err := s.loadOwnedSessionForQueue(ctx, user, trimmedSID); err != nil {
		return SessionQueueResponse{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneExpiredSessionQueueLocked(trimmedSID, time.Now().UTC())
	entries := s.sessionQueues[trimmedSID]
	items := make([]SessionQueueItem, 0, len(entries))
	for _, entry := range entries {
		items = append(items, mapSessionQueueEntry(entry))
	}
	var dispatched *SessionQueueDispatchedRun
	if d, ok := s.sessionDispatchedRuns[trimmedSID]; ok && d != nil {
		cp := *d
		dispatched = &cp
	}
	var lastErr *SessionQueueDispatchError
	if e, ok := s.sessionQueueErrors[trimmedSID]; ok && e != nil {
		cp := *e
		lastErr = &cp
	}
	return SessionQueueResponse{
		SessionID:         trimmedSID,
		MaxSize:           DefaultMaxSessionQueueItems,
		Items:             items,
		DispatchedRun:     dispatched,
		LastDispatchError: lastErr,
	}, nil
}

// EnqueueSessionMessage appends a multimodal follow-up message to an owned session's queue (capped at 5).
func (s *RuntimeService) EnqueueSessionMessage(
	ctx context.Context,
	user *auth.AuthUser,
	sessionID string,
	in EnqueueSessionMessageRequest,
	execOpts RunExecutionOptions,
) (SessionQueueItem, SessionQueueResponse, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.Unauthorized("UNAUTHORIZED", "请先登录。")
	}
	trimmedSID := strings.TrimSpace(sessionID)
	if trimmedSID == "" {
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.BadRequest("VALIDATION_ERROR", "sessionId 不能为空。")
	}
	if err := s.CheckExamAILock(ctx, user); err != nil {
		return SessionQueueItem{}, SessionQueueResponse{}, err
	}
	if _, err := s.loadOwnedSessionForQueue(ctx, user, trimmedSID); err != nil {
		return SessionQueueItem{}, SessionQueueResponse{}, err
	}

	sanitizedAttachments, imgErr := ai.ResolveEffectiveImageAttachments(in.ImageDataURL, in.Attachments)
	if imgErr != nil {
		return SessionQueueItem{}, SessionQueueResponse{}, imgErr
	}
	imageDataURL := ""
	if len(sanitizedAttachments) > 0 {
		imageDataURL = sanitizedAttachments[0].DataURL
	}

	locale := resolveUserSafetyLocale(user, in.Locale)

	msg := strings.TrimSpace(in.Message)
	if msg == "" && imageDataURL != "" {
		if locale == "en" {
			msg = "Please analyze this image and answer my question."
		} else {
			msg = "请结合这张图片为我解答。"
		}
	}
	if msg == "" {
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.BadRequest("VALIDATION_ERROR", "排队追问内容不能为空。")
	}
	if inSafety := s.checkStudentInputMinorSafety(ctx, user, msg, locale, trimmedSID); inSafety.Blocked {
		safeMsg := strings.TrimSpace(inSafety.SafeResponse)
		if safeMsg == "" {
			safeMsg = "当前输入触发安全守护规则，暂无法加入追问队列。如需帮助请联系老师或家长。"
		}
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.New(http.StatusUnprocessableEntity, "MINOR_SAFETY_BLOCKED", safeMsg)
	}

	createReq := CreateRunRequest{
		SessionID:      trimmedSID,
		StudentID:      in.StudentID,
		Message:        msg,
		ImageDataURL:   imageDataURL,
		Attachments:    sanitizedAttachments,
		Provider:       strings.TrimSpace(in.Provider),
		Model:          strings.TrimSpace(in.Model),
		APIKey:         strings.TrimSpace(in.APIKey),
		BaseURL:        strings.TrimSpace(in.BaseURL),
		Locale:         locale,
		AllowFallback:  in.AllowFallback,
		MaxSteps:       in.MaxSteps,
		TimeoutSeconds: in.TimeoutSeconds,
		AgentContext:   in.AgentContext,
	}

	now := time.Now().UTC()
	userCopy := *user
	entry := &sessionQueueEntry{
		ID:        "agq_" + ai.RandomHex(6),
		SessionID: trimmedSID,
		User:      userCopy,
		Request:   createReq,
		ExecOpts:  execOpts,
		CreatedAt: now,
		UpdatedAt: now,
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sessionQueues == nil {
		s.sessionQueues = make(map[string][]*sessionQueueEntry)
	}
	s.pruneExpiredSessionQueueLocked(trimmedSID, now)
	existing := s.sessionQueues[trimmedSID]
	if len(existing) >= DefaultMaxSessionQueueItems {
		clearSessionQueueEntrySecrets(entry)
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.New(429, "SESSION_QUEUE_FULL", "当前会话待发追问队列已满（最多 5 条），请等待或移除部分条目。")
	}
	existing = append(existing, entry)
	s.sessionQueues[trimmedSID] = existing
	delete(s.sessionQueueErrors, trimmedSID)

	items := make([]SessionQueueItem, 0, len(existing))
	for _, e := range existing {
		items = append(items, mapSessionQueueEntry(e))
	}
	createdItem := mapSessionQueueEntry(entry)
	return createdItem, SessionQueueResponse{
		SessionID: trimmedSID,
		MaxSize:   DefaultMaxSessionQueueItems,
		Items:     items,
	}, nil
}

// UpdateSessionQueueItem edits the message text of a queued item in an owned session.
func (s *RuntimeService) UpdateSessionQueueItem(
	ctx context.Context,
	user *auth.AuthUser,
	sessionID string,
	itemID string,
	in UpdateSessionQueueItemRequest,
) (SessionQueueItem, SessionQueueResponse, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.Unauthorized("UNAUTHORIZED", "请先登录。")
	}
	trimmedSID := strings.TrimSpace(sessionID)
	trimmedItemID := strings.TrimSpace(itemID)
	msg := strings.TrimSpace(in.Message)
	if trimmedSID == "" || trimmedItemID == "" {
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.BadRequest("VALIDATION_ERROR", "sessionId 与 itemId 不能为空。")
	}
	if msg == "" {
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.BadRequest("VALIDATION_ERROR", "追问内容不能为空。")
	}
	if _, err := s.loadOwnedSessionForQueue(ctx, user, trimmedSID); err != nil {
		return SessionQueueItem{}, SessionQueueResponse{}, err
	}
	locale := resolveUserSafetyLocale(user, "")
	if inSafety := s.checkStudentInputMinorSafety(ctx, user, msg, locale, trimmedSID); inSafety.Blocked {
		safeMsg := strings.TrimSpace(inSafety.SafeResponse)
		if safeMsg == "" {
			safeMsg = "当前输入触发安全守护规则，暂无法保存修改。如需帮助请联系老师或家长。"
		}
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.New(http.StatusUnprocessableEntity, "MINOR_SAFETY_BLOCKED", safeMsg)
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	now := time.Now().UTC()
	s.pruneExpiredSessionQueueLocked(trimmedSID, now)
	entries := s.sessionQueues[trimmedSID]
	var updatedEntry *sessionQueueEntry
	for _, e := range entries {
		if e.ID == trimmedItemID {
			e.Request.Message = msg
			e.UpdatedAt = now
			updatedEntry = e
			break
		}
	}
	if updatedEntry == nil {
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.NotFound("QUEUE_ITEM_NOT_FOUND", "对应的排队追问条目不存在或已被消费。")
	}
	items := make([]SessionQueueItem, 0, len(entries))
	for _, e := range entries {
		items = append(items, mapSessionQueueEntry(e))
	}
	return mapSessionQueueEntry(updatedEntry), SessionQueueResponse{
		SessionID: trimmedSID,
		MaxSize:   DefaultMaxSessionQueueItems,
		Items:     items,
	}, nil
}

// DeleteSessionQueueItem removes a single queued follow-up item from an owned session.
func (s *RuntimeService) DeleteSessionQueueItem(
	ctx context.Context,
	user *auth.AuthUser,
	sessionID string,
	itemID string,
) (SessionQueueResponse, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return SessionQueueResponse{}, apierror.Unauthorized("UNAUTHORIZED", "请先登录。")
	}
	trimmedSID := strings.TrimSpace(sessionID)
	trimmedItemID := strings.TrimSpace(itemID)
	if trimmedSID == "" || trimmedItemID == "" {
		return SessionQueueResponse{}, apierror.BadRequest("VALIDATION_ERROR", "sessionId 与 itemId 不能为空。")
	}
	if _, err := s.loadOwnedSessionForQueue(ctx, user, trimmedSID); err != nil {
		return SessionQueueResponse{}, err
	}

	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneExpiredSessionQueueLocked(trimmedSID, time.Now().UTC())
	entries := s.sessionQueues[trimmedSID]
	next := make([]*sessionQueueEntry, 0, len(entries))
	found := false
	for _, e := range entries {
		if e.ID == trimmedItemID {
			clearSessionQueueEntrySecrets(e)
			found = true
			continue
		}
		next = append(next, e)
	}
	if !found {
		return SessionQueueResponse{}, apierror.NotFound("QUEUE_ITEM_NOT_FOUND", "对应的排队追问条目不存在或已被消费。")
	}
	if len(next) == 0 {
		delete(s.sessionQueues, trimmedSID)
		delete(s.sessionQueueRetryCounts, trimmedSID)
		s.cancelSessionQueueWakeupLocked(trimmedSID)
	} else {
		s.sessionQueues[trimmedSID] = next
	}
	items := make([]SessionQueueItem, 0, len(next))
	for _, e := range next {
		items = append(items, mapSessionQueueEntry(e))
	}
	return SessionQueueResponse{
		SessionID: trimmedSID,
		MaxSize:   DefaultMaxSessionQueueItems,
		Items:     items,
	}, nil
}

// ClearSessionQueue removes all queued follow-up items for an owned session.
func (s *RuntimeService) ClearSessionQueue(
	ctx context.Context,
	user *auth.AuthUser,
	sessionID string,
) (SessionQueueResponse, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return SessionQueueResponse{}, apierror.Unauthorized("UNAUTHORIZED", "请先登录。")
	}
	trimmedSID := strings.TrimSpace(sessionID)
	if trimmedSID == "" {
		return SessionQueueResponse{}, apierror.BadRequest("VALIDATION_ERROR", "sessionId 不能为空。")
	}
	if _, err := s.loadOwnedSessionForQueue(ctx, user, trimmedSID); err != nil {
		return SessionQueueResponse{}, err
	}

	s.mu.Lock()
	s.cancelSessionQueueWakeupLocked(trimmedSID)
	for _, entry := range s.sessionQueues[trimmedSID] {
		clearSessionQueueEntrySecrets(entry)
	}
	delete(s.sessionQueues, trimmedSID)
	delete(s.sessionDispatchedRuns, trimmedSID)
	delete(s.sessionQueueErrors, trimmedSID)
	delete(s.sessionQueueRetryCounts, trimmedSID)
	s.mu.Unlock()

	return SessionQueueResponse{
		SessionID: trimmedSID,
		MaxSize:   DefaultMaxSessionQueueItems,
		Items:     []SessionQueueItem{},
	}, nil
}

func (s *RuntimeService) removeSessionQueueEntryByIDLocked(sessionID, itemID string) bool {
	entries := s.sessionQueues[sessionID]
	if len(entries) == 0 {
		return false
	}
	next := make([]*sessionQueueEntry, 0, len(entries))
	removed := false
	for _, e := range entries {
		if !removed && e != nil && e.ID == itemID {
			clearSessionQueueEntrySecrets(e)
			removed = true
			continue
		}
		next = append(next, e)
	}
	if len(next) == 0 {
		delete(s.sessionQueues, sessionID)
		delete(s.sessionQueueRetryCounts, sessionID)
		s.cancelSessionQueueWakeupLocked(sessionID)
	} else {
		s.sessionQueues[sessionID] = next
	}
	return removed
}

func isRetryableQueueDispatchError(code string) bool {
	switch strings.TrimSpace(code) {
	case "EXAM_IN_PROGRESS_AI_LOCKED",
		"AGENT_SESSION_BUSY",
		"AGENT_CONCURRENCY_LIMITED",
		"AGENT_USER_CONCURRENCY_LIMITED",
		"AI_CONCURRENCY_LIMITED",
		"AI_SCHOOL_CONCURRENCY_LIMITED",
		"AI_RPM_LIMITED",
		"AI_SCHOOL_RPM_LIMITED",
		"AI_TPM_LIMITED",
		"AI_SCHOOL_TPM_LIMITED",
		"AI_QUOTA_UNAVAILABLE":
		return true
	default:
		return false
	}
}

func (s *RuntimeService) recordSessionQueueDispatchErrorLocked(sessionID, itemID, code, rawMsg, apiKey string) {
	if s.sessionQueueErrors == nil {
		s.sessionQueueErrors = make(map[string]*SessionQueueDispatchError)
	}
	safeMsg := strings.TrimSpace(ai.SanitizeSecret(rawMsg, apiKey))
	if safeMsg == "" {
		safeMsg = "排队追问自动派发失败，请稍后重试。"
	}
	if strings.TrimSpace(code) == "" {
		code = "QUEUE_DISPATCH_FAILED"
	}
	s.sessionQueueErrors[sessionID] = &SessionQueueDispatchError{
		ItemID:     itemID,
		Code:       code,
		Message:    safeMsg,
		OccurredAt: time.Now().UTC().Format(time.RFC3339),
	}
}

func (s *RuntimeService) scheduleSessionQueueRetryOrFailLocked(
	baseCtx context.Context,
	sessionID string,
	itemID string,
	errCode string,
	errMsg string,
	apiKey string,
) {
	if baseCtx == nil || baseCtx.Err() != nil {
		return
	}
	if len(s.sessionQueues[sessionID]) == 0 {
		return
	}
	baseDelay, maxDelay, maxRetries := s.getSessionQueueRetryPolicyLocked()
	if s.sessionQueueRetryCounts == nil {
		s.sessionQueueRetryCounts = make(map[string]int)
	}
	attempt := s.sessionQueueRetryCounts[sessionID] + 1
	if attempt > maxRetries {
		s.removeSessionQueueEntryByIDLocked(sessionID, itemID)
		delete(s.sessionQueueRetryCounts, sessionID)
		s.recordSessionQueueDispatchErrorLocked(sessionID, itemID, errCode, errMsg, apiKey)
		return
	}
	s.sessionQueueRetryCounts[sessionID] = attempt

	delay := baseDelay
	for i := 1; i < attempt && delay < maxDelay; i++ {
		delay *= 2
		if delay > maxDelay {
			delay = maxDelay
		}
	}

	s.cancelSessionQueueWakeupLocked(sessionID)
	timerCtx, timerCancel := context.WithCancel(baseCtx)
	if s.sessionQueueWakeupCancels == nil {
		s.sessionQueueWakeupCancels = make(map[string]context.CancelFunc)
	}
	s.sessionQueueWakeupCancels[sessionID] = timerCancel

	s.wg.Go(func() {
		defer timerCancel()
		timer := time.NewTimer(delay)
		defer timer.Stop()
		select {
		case <-timerCtx.Done():
			return
		case <-timer.C:
			s.dispatchNextSessionQueueItem(sessionID)
		}
	})
}

// dispatchNextSessionQueueItem atomically locks the session's head follow-up item under a per-session
// dispatching guard, enforces exam lock, AIGovernor background admission, and concurrency slot reservation,
// creates and schedules the next run, and only dequeues the head item after CreateRun succeeds.
func (s *RuntimeService) dispatchNextSessionQueueItem(sessionID string) {
	if s == nil {
		return
	}
	trimmedSID := strings.TrimSpace(sessionID)
	if trimmedSID == "" {
		return
	}

	baseCtx := s.baseCtx
	if baseCtx == nil {
		baseCtx = context.Background()
	}
	if baseCtx.Err() != nil {
		return
	}

	s.mu.Lock()
	if s.sessionQueueDispatching == nil {
		s.sessionQueueDispatching = make(map[string]bool)
	}
	if s.sessionQueueDispatching[trimmedSID] {
		s.mu.Unlock()
		return
	}
	s.pruneExpiredSessionQueueLocked(trimmedSID, time.Now().UTC())
	entries := s.sessionQueues[trimmedSID]
	if len(entries) == 0 {
		s.mu.Unlock()
		return
	}
	entry := cloneSessionQueueEntry(entries[0])
	s.sessionQueueDispatching[trimmedSID] = true
	s.cancelSessionQueueWakeupLocked(trimmedSID)
	s.mu.Unlock()

	defer func() {
		s.mu.Lock()
		delete(s.sessionQueueDispatching, trimmedSID)
		s.mu.Unlock()
	}()

	if entry == nil {
		return
	}
	rawAPIKey := entry.Request.APIKey
	if rawAPIKey == "" {
		rawAPIKey = entry.ExecOpts.APIKey
	}

	if err := s.CheckExamAILock(baseCtx, &entry.User); err != nil {
		_, errCode, errMsg := ExtractErrorInfo(err)
		if errCode == "" {
			errCode = "EXAM_IN_PROGRESS_AI_LOCKED"
		}
		s.mu.Lock()
		s.scheduleSessionQueueRetryOrFailLocked(baseCtx, trimmedSID, entry.ID, errCode, errMsg, rawAPIKey)
		s.mu.Unlock()
		clearSessionQueueEntrySecrets(entry)
		slog.Default().Warn("agent_session_queue_dispatch_exam_locked",
			slog.String("session_id", trimmedSID),
			slog.String("queue_item_id", entry.ID),
			slog.String("user_id", entry.User.ID),
		)
		return
	}

	var releaseAdmission func()
	if admissionCtrl := s.getQueueAdmissionController(); admissionCtrl != nil {
		relAdm, forceMock, admErr := admissionCtrl(
			baseCtx,
			entry.User.SchoolID,
			entry.User.ID,
			entry.User.Role,
			entry.User.IsDemo,
		)
		if admErr != nil {
			_, errCode, errMsg := ExtractErrorInfo(admErr)
			s.mu.Lock()
			if isRetryableQueueDispatchError(errCode) {
				s.scheduleSessionQueueRetryOrFailLocked(baseCtx, trimmedSID, entry.ID, errCode, errMsg, rawAPIKey)
			} else {
				s.removeSessionQueueEntryByIDLocked(trimmedSID, entry.ID)
				delete(s.sessionQueueRetryCounts, trimmedSID)
				s.recordSessionQueueDispatchErrorLocked(trimmedSID, entry.ID, errCode, errMsg, rawAPIKey)
			}
			s.mu.Unlock()
			clearSessionQueueEntrySecrets(entry)
			slog.Default().Warn("agent_session_queue_dispatch_admission_rejected",
				slog.String("session_id", trimmedSID),
				slog.String("queue_item_id", entry.ID),
				slog.String("user_id", entry.User.ID),
				slog.String("error_code", errCode),
			)
			return
		}
		releaseAdmission = relAdm
		if forceMock {
			entry.ExecOpts.ForceMock = true
		}
	}

	releaseSlot, slotErr := s.TryReserveRunSlot(entry.User.ID)
	if slotErr != nil {
		if releaseAdmission != nil {
			releaseAdmission()
		}
		_, errCode, errMsg := ExtractErrorInfo(slotErr)
		if errCode == "" {
			errCode = "AGENT_USER_CONCURRENCY_LIMITED"
		}
		s.mu.Lock()
		s.scheduleSessionQueueRetryOrFailLocked(baseCtx, trimmedSID, entry.ID, errCode, errMsg, rawAPIKey)
		s.mu.Unlock()
		clearSessionQueueEntrySecrets(entry)
		slog.Default().Warn("agent_session_queue_dispatch_slot_busy",
			slog.String("session_id", trimmedSID),
			slog.String("queue_item_id", entry.ID),
			slog.String("user_id", entry.User.ID),
			slog.String("error", ai.SanitizeSecret(slotErr.Error(), rawAPIKey)),
		)
		return
	}

	combinedRelease := combineSlotReleases(releaseSlot, releaseAdmission)

	if s.queueDispatchHook != nil {
		s.mu.Lock()
		s.removeSessionQueueEntryByIDLocked(trimmedSID, entry.ID)
		delete(s.sessionQueueRetryCounts, trimmedSID)
		delete(s.sessionQueueErrors, trimmedSID)
		s.mu.Unlock()
		s.queueDispatchHook(baseCtx, entry, combinedRelease)
		return
	}

	createCtx, cancel := context.WithTimeout(baseCtx, 15*time.Second)
	defer cancel()
	created, err := s.CreateRun(createCtx, &entry.User, entry.Request)
	if err != nil {
		combinedRelease()
		_, errCode, errMsg := ExtractErrorInfo(err)
		s.mu.Lock()
		if isRetryableQueueDispatchError(errCode) {
			s.scheduleSessionQueueRetryOrFailLocked(baseCtx, trimmedSID, entry.ID, errCode, errMsg, rawAPIKey)
		} else {
			s.removeSessionQueueEntryByIDLocked(trimmedSID, entry.ID)
			delete(s.sessionQueueRetryCounts, trimmedSID)
			s.recordSessionQueueDispatchErrorLocked(trimmedSID, entry.ID, errCode, errMsg, rawAPIKey)
		}
		s.mu.Unlock()
		clearSessionQueueEntrySecrets(entry)
		slog.Default().Warn("agent_session_queue_dispatch_create_failed",
			slog.String("session_id", trimmedSID),
			slog.String("queue_item_id", entry.ID),
			slog.String("user_id", entry.User.ID),
			slog.String("error_code", errCode),
			slog.String("error", ai.SanitizeSecret(err.Error(), rawAPIKey)),
		)
		return
	}

	userCopy := entry.User
	execOpts := entry.ExecOpts
	clearSessionQueueEntrySecrets(entry)

	s.mu.Lock()
	s.removeSessionQueueEntryByIDLocked(trimmedSID, entry.ID)
	delete(s.sessionQueueRetryCounts, trimmedSID)
	delete(s.sessionQueueErrors, trimmedSID)
	if s.sessionDispatchedRuns == nil {
		s.sessionDispatchedRuns = make(map[string]*SessionQueueDispatchedRun)
	}
	s.sessionDispatchedRuns[trimmedSID] = &SessionQueueDispatchedRun{
		ItemID:       entry.ID,
		Run:          created.Run,
		DispatchedAt: time.Now().UTC().Format(time.RFC3339),
	}
	s.mu.Unlock()

	s.ScheduleRunWithSlot(created.Run.ID, &userCopy, execOpts, combinedRelease)
}
