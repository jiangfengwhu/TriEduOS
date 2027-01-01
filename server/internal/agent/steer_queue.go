package agent

import (
	"context"
	"log/slog"
	"strings"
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

func isRunStatusTerminalOrPaused(status string) bool {
	switch strings.TrimSpace(status) {
	case "completed", "failed", "cancelled", "timed_out", "awaiting_confirmation":
		return true
	default:
		return false
	}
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

func (s *RuntimeService) lookupTerminalRunStatus(runID string) (string, bool) {
	if s == nil || strings.TrimSpace(runID) == "" {
		return "", false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.terminalRunStatuses == nil {
		return "", false
	}
	st, ok := s.terminalRunStatuses[strings.TrimSpace(runID)]
	return st, ok
}

func (s *RuntimeService) clearRunTerminalStatus(runID string) {
	if s == nil || strings.TrimSpace(runID) == "" {
		return
	}
	s.mu.Lock()
	delete(s.terminalRunStatuses, strings.TrimSpace(runID))
	s.mu.Unlock()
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
// plus any run most recently auto-dispatched from the queue.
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
	return SessionQueueResponse{
		SessionID:     trimmedSID,
		MaxSize:       DefaultMaxSessionQueueItems,
		Items:         items,
		DispatchedRun: dispatched,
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

	locale := strings.TrimSpace(in.Locale)
	if locale == "" && user != nil {
		locale = user.PreferredLocale
	}
	if locale != "en" {
		locale = "zh-CN"
	}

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
	existing := s.sessionQueues[trimmedSID]
	if len(existing) >= DefaultMaxSessionQueueItems {
		return SessionQueueItem{}, SessionQueueResponse{}, apierror.New(429, "SESSION_QUEUE_FULL", "当前会话待发追问队列已满（最多 5 条），请等待或移除部分条目。")
	}
	existing = append(existing, entry)
	s.sessionQueues[trimmedSID] = existing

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

	s.mu.Lock()
	defer s.mu.Unlock()
	entries := s.sessionQueues[trimmedSID]
	var updatedEntry *sessionQueueEntry
	for _, e := range entries {
		if e.ID == trimmedItemID {
			e.Request.Message = msg
			e.UpdatedAt = time.Now().UTC()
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
	entries := s.sessionQueues[trimmedSID]
	next := make([]*sessionQueueEntry, 0, len(entries))
	found := false
	for _, e := range entries {
		if e.ID == trimmedItemID {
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
	delete(s.sessionQueues, trimmedSID)
	delete(s.sessionDispatchedRuns, trimmedSID)
	s.mu.Unlock()

	return SessionQueueResponse{
		SessionID: trimmedSID,
		MaxSize:   DefaultMaxSessionQueueItems,
		Items:     []SessionQueueItem{},
	}, nil
}

func (s *RuntimeService) popNextSessionQueueEntry(sessionID string) *sessionQueueEntry {
	trimmedSID := strings.TrimSpace(sessionID)
	if trimmedSID == "" {
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	entries := s.sessionQueues[trimmedSID]
	if len(entries) == 0 {
		return nil
	}
	head := entries[0]
	if len(entries) == 1 {
		delete(s.sessionQueues, trimmedSID)
	} else {
		s.sessionQueues[trimmedSID] = entries[1:]
	}
	return head
}

func (s *RuntimeService) requeueSessionQueueEntryFront(entry *sessionQueueEntry) {
	if entry == nil || strings.TrimSpace(entry.SessionID) == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.sessionQueues == nil {
		s.sessionQueues = make(map[string][]*sessionQueueEntry)
	}
	existing := s.sessionQueues[entry.SessionID]
	if len(existing) >= DefaultMaxSessionQueueItems {
		return
	}
	s.sessionQueues[entry.SessionID] = append([]*sessionQueueEntry{entry}, existing...)
}

// dispatchNextSessionQueueItem pops the head follow-up item for a session after an active run
// completes normally, re-validates exam lock and concurrency slot reservation, creates the next run,
// and schedules it.
func (s *RuntimeService) dispatchNextSessionQueueItem(sessionID string) {
	if s == nil {
		return
	}
	trimmedSID := strings.TrimSpace(sessionID)
	if trimmedSID == "" {
		return
	}
	entry := s.popNextSessionQueueEntry(trimmedSID)
	if entry == nil {
		return
	}

	baseCtx := s.baseCtx
	if baseCtx == nil {
		baseCtx = context.Background()
	}
	if baseCtx.Err() != nil {
		return
	}

	if err := s.CheckExamAILock(baseCtx, &entry.User); err != nil {
		// Exam lock engaged while queued: do not execute and keep remaining queue paused.
		s.requeueSessionQueueEntryFront(entry)
		slog.Default().Warn("agent_session_queue_dispatch_exam_locked",
			slog.String("session_id", trimmedSID),
			slog.String("queue_item_id", entry.ID),
			slog.String("user_id", entry.User.ID),
		)
		return
	}

	releaseSlot, slotErr := s.TryReserveRunSlot(entry.User.ID)
	if slotErr != nil {
		s.requeueSessionQueueEntryFront(entry)
		slog.Default().Warn("agent_session_queue_dispatch_slot_busy",
			slog.String("session_id", trimmedSID),
			slog.String("queue_item_id", entry.ID),
			slog.String("user_id", entry.User.ID),
			slog.String("error", slotErr.Error()),
		)
		return
	}

	if s.queueDispatchHook != nil {
		s.queueDispatchHook(baseCtx, entry, releaseSlot)
		return
	}

	createCtx, cancel := context.WithTimeout(baseCtx, 15*time.Second)
	defer cancel()
	created, err := s.CreateRun(createCtx, &entry.User, entry.Request)
	if err != nil {
		releaseSlot()
		slog.Default().Warn("agent_session_queue_dispatch_create_failed",
			slog.String("session_id", trimmedSID),
			slog.String("queue_item_id", entry.ID),
			slog.String("user_id", entry.User.ID),
			slog.String("error", err.Error()),
		)
		return
	}

	s.mu.Lock()
	if s.sessionDispatchedRuns == nil {
		s.sessionDispatchedRuns = make(map[string]*SessionQueueDispatchedRun)
	}
	s.sessionDispatchedRuns[trimmedSID] = &SessionQueueDispatchedRun{
		ItemID:       entry.ID,
		Run:          created.Run,
		DispatchedAt: time.Now().UTC().Format(time.RFC3339),
	}
	s.mu.Unlock()

	s.ScheduleRunWithSlot(created.Run.ID, &entry.User, entry.ExecOpts, releaseSlot)
}
