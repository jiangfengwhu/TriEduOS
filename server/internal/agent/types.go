package agent

import (
	"context"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
)

const (
	DefaultMaxListItems      = 20
	DefaultRunTimeoutSeconds = 180
	HeartbeatStaleSeconds    = 90
)

type RiskLevel string

const (
	RiskRead     RiskLevel = "read"
	RiskWrite    RiskLevel = "write"
	RiskHighRisk RiskLevel = "high_risk"
)

type ToolCategory string

const (
	CategoryTimetableAnnouncement ToolCategory = "timetable_announcement"
	CategoryAssignmentGrading     ToolCategory = "assignment_grading"
	CategoryAttendanceLeave       ToolCategory = "attendance_leave"
	CategoryStudentLearning       ToolCategory = "student_learning"
	CategoryHomeSchool            ToolCategory = "home_school"
	CategoryKnowledgeCourseware   ToolCategory = "knowledge_courseware"
)

// JSONSchema defines a zero-dependency JSON Schema subset for Agent tool input validation.
type JSONSchema struct {
	Type                 string                 `json:"type,omitempty"`
	Description          string                 `json:"description,omitempty"`
	Properties           map[string]*JSONSchema `json:"properties,omitempty"`
	Required             []string               `json:"required,omitempty"`
	AdditionalProperties *bool                  `json:"additionalProperties,omitempty"`
	Items                *JSONSchema            `json:"items,omitempty"`
	Enum                 []any                  `json:"enum,omitempty"`
	MinLength            *int                   `json:"minLength,omitempty"`
	MaxLength            *int                   `json:"maxLength,omitempty"`
	Minimum              *float64               `json:"minimum,omitempty"`
	Maximum              *float64               `json:"maximum,omitempty"`
	MinItems             *int                   `json:"minItems,omitempty"`
	MaxItems             *int                   `json:"maxItems,omitempty"`
	Pattern              string                 `json:"pattern,omitempty"`
}

// ToAIToolParameters converts JSONSchema into ai.ToolParameterSchema for LLM providers.
func (s JSONSchema) ToAIToolParameters() ai.ToolParameterSchema {
	props := make(map[string]map[string]any, len(s.Properties))
	for k, v := range s.Properties {
		if v != nil {
			props[k] = v.toMap()
		}
	}
	return ai.ToolParameterSchema{
		Type:                 "object",
		Properties:           props,
		Required:             s.Required,
		AdditionalProperties: s.AdditionalProperties,
	}
}

func (s *JSONSchema) toMap() map[string]any {
	m := map[string]any{}
	if s.Type != "" {
		m["type"] = s.Type
	}
	if s.Description != "" {
		m["description"] = s.Description
	}
	if len(s.Enum) > 0 {
		m["enum"] = s.Enum
	}
	if s.MinLength != nil {
		m["minLength"] = *s.MinLength
	}
	if s.MaxLength != nil {
		m["maxLength"] = *s.MaxLength
	}
	if s.Minimum != nil {
		m["minimum"] = *s.Minimum
	}
	if s.Maximum != nil {
		m["maximum"] = *s.Maximum
	}
	if s.MinItems != nil {
		m["minItems"] = *s.MinItems
	}
	if s.MaxItems != nil {
		m["maxItems"] = *s.MaxItems
	}
	if s.Pattern != "" {
		m["pattern"] = s.Pattern
	}
	if s.Items != nil {
		m["items"] = s.Items.toMap()
	}
	if len(s.Properties) > 0 {
		props := make(map[string]any, len(s.Properties))
		for k, v := range s.Properties {
			if v != nil {
				props[k] = v.toMap()
			}
		}
		m["properties"] = props
	}
	if len(s.Required) > 0 {
		m["required"] = s.Required
	}
	if s.AdditionalProperties != nil {
		m["additionalProperties"] = *s.AdditionalProperties
	}
	return m
}

type ValidationIssue struct {
	Path    string `json:"path"`
	Message string `json:"message"`
}

type ValidationResult struct {
	OK      bool              `json:"ok"`
	Value   map[string]any    `json:"value,omitempty"`
	Errors  []ValidationIssue `json:"errors,omitempty"`
	Message string            `json:"message,omitempty"`
}

type ResultCardMetric struct {
	Label string `json:"label"`
	Value any    `json:"value"`
	Unit  string `json:"unit,omitempty"`
	Tone  string `json:"tone,omitempty"`
}

type ResultCardItem struct {
	ID       string         `json:"id,omitempty"`
	Title    string         `json:"title"`
	Subtitle string         `json:"subtitle,omitempty"`
	Badge    string         `json:"badge,omitempty"`
	Meta     map[string]any `json:"meta,omitempty"`
}

type ResultCardAction struct {
	ID       string         `json:"id"`
	Label    string         `json:"label"`
	Kind     string         `json:"kind"` // "confirm" | "cancel" | "navigate" | "invoke_tool" | "prompt" | "prefill_form"
	Variant  string         `json:"variant,omitempty"`
	Disabled bool           `json:"disabled,omitempty"`
	Payload  map[string]any `json:"payload,omitempty"`
}

type ResultCardFollowUpChip struct {
	ID     string `json:"id,omitempty"`
	Label  string `json:"label"`
	Prompt string `json:"prompt"`
}

type ResultCard struct {
	CardID            string                   `json:"cardId,omitempty"`
	SchemaVersion     string                   `json:"schemaVersion,omitempty"`
	CardType          string                   `json:"cardType"`
	UIComponent       string                   `json:"uiComponent,omitempty"`
	UIPayload         map[string]any           `json:"uiPayload,omitempty"`
	Title             string                   `json:"title"`
	Summary           string                   `json:"summary"`
	Status            string                   `json:"status"` // "ok" | "pending_confirmation" | "error"
	RiskLevel         RiskLevel                `json:"riskLevel"`
	Metrics           []ResultCardMetric       `json:"metrics,omitempty"`
	Items             []ResultCardItem         `json:"items,omitempty"`
	Actions           []ResultCardAction       `json:"actions,omitempty"`
	FollowUpChips     []ResultCardFollowUpChip `json:"followUpChips,omitempty"`
	TotalCount        *int                     `json:"totalCount,omitempty"`
	Truncated         bool                     `json:"truncated,omitempty"`
	ConfirmationToken string                   `json:"confirmationToken,omitempty"`
	ErrorCode         string                   `json:"errorCode,omitempty"`
	ValidationErrors  []ValidationIssue        `json:"validationErrors,omitempty"`
	AuditID           string                   `json:"auditId"`
}

// LocalizedOptionLabel provides bilingual display labels for enum options in HITL forms.
type LocalizedOptionLabel struct {
	Zh string `json:"zh"`
	En string `json:"en"`
}

// WorkspacePrefillTarget describes an optional main-workspace form that can receive
// a HITL pending action's whitelisted draft without executing the backend write.
type WorkspacePrefillTarget struct {
	Tab           string `json:"tab"`
	FormKey       string `json:"formKey"`
	LabelZh       string `json:"labelZh"`
	LabelEn       string `json:"labelEn"`
	SupportsDraft bool   `json:"supportsDraft,omitempty"`
}

type EditableField struct {
	Name            string                          `json:"name"`
	Label           string                          `json:"label"`
	LabelEn         string                          `json:"labelEn,omitempty"`
	Type            string                          `json:"type"`
	Required        bool                            `json:"required,omitempty"`
	Enum            []any                           `json:"enum,omitempty"`
	EnumLabels      map[string]LocalizedOptionLabel `json:"enumLabels,omitempty"`
	Description     string                          `json:"description,omitempty"`
	Widget          string                          `json:"widget,omitempty"`
	Group           string                          `json:"group,omitempty"`
	Placeholder     string                          `json:"placeholder,omitempty"`
	PlaceholderEn   string                          `json:"placeholderEn,omitempty"`
	Min             *float64                        `json:"min,omitempty"`
	Max             *float64                        `json:"max,omitempty"`
	Step            *float64                        `json:"step,omitempty"`
	ItemPlaceholder string                          `json:"itemPlaceholder,omitempty"`
}

// ServiceBundle provides direct in-process access to Go domain services and repositories.
type ServiceBundle struct {
	Pool          *pgxpool.Pool
	AuthRepo      *repository.AuthRepository
	ClassRepo     *repository.ClassRepository
	CommRepo      *repository.CommunicationRepository
	TextbookRepo  *repository.TextbookRepository
	AuthSvc       *service.AuthService
	ClassSvc      *service.ClassService
	AttendanceSvc      *service.AttendanceService
	TimetableSvc       *service.TimetableService
	BehaviorSvc        *service.BehaviorService
	CommSvc            *service.CommunicationService
	TextbookSvc   *service.TextbookService
	AssignmentSvc         *service.AssignmentService
	MistakeSvc            *service.MistakeService
	AIRepo                *repository.AIRepository
	AISvc                 *service.AIService
	CustomInstructionsSvc *service.AICustomInstructionsService
	TeacherWorkflowSvc    *service.TeacherWorkflowService
	RecycleBinSvc         *service.RecycleBinService
}

type ToolExecutionContext struct {
	User               *auth.AuthUser
	Services           *ServiceBundle
	Confirmed          bool
	ConfirmationToken  string
	Locale             string
	RequestID          string
	MaxListItems       int
	AgentContext       *ai.AgentContextPayload
	GuardrailEventSink service.GuardrailEventSink
	OnCardPreview      func(CardPreviewEvent)
	OnCitationDelta    func([]CitationItem)
}

// EmitCardPreview publishes a progressive pre-persistence card preview when streaming is active.
func (c *ToolExecutionContext) EmitCardPreview(preview CardPreviewEvent) {
	if c == nil || c.OnCardPreview == nil {
		return
	}
	c.OnCardPreview(preview)
}

// EmitCitationDelta publishes incremental verified citations discovered during tool execution.
func (c *ToolExecutionContext) EmitCitationDelta(citations []CitationItem) {
	if c == nil || c.OnCitationDelta == nil || len(citations) == 0 {
		return
	}
	c.OnCitationDelta(citations)
}

// ToolPIIEntities declares real names and class names discovered during tool execution
// so the runtime can dynamically register them into the request-scoped PIISanitizer
// before sending tool summaries to external LLM providers.
type ToolPIIEntities struct {
	StudentNames []string `json:"studentNames,omitempty"`
	ParentNames  []string `json:"parentNames,omitempty"`
	ClassNames   []string `json:"classNames,omitempty"`
}

// CitationItem 表示由后端只读检索工具产出的结构化可验证引用来源。
type CitationItem struct {
	CitationID   string `json:"citationId"`
	EntityType   string `json:"entityType"`
	EntityID     string `json:"entityId"`
	Label        string `json:"label"`
	Sublabel     string `json:"sublabel,omitempty"`
	Snippet      string `json:"snippet,omitempty"`
	TargetTab    string `json:"targetTab,omitempty"`
	TargetSubtab string `json:"targetSubtab,omitempty"`
	PageNumber   *int   `json:"pageNumber,omitempty"`
	ClassID      string `json:"classId,omitempty"`
	StudentID    string `json:"studentId,omitempty"`
	AssignmentID string `json:"assignmentId,omitempty"`
	TextbookID   string `json:"textbookId,omitempty"`
	ChapterID    string `json:"chapterId,omitempty"`
	ToolName     string `json:"toolName,omitempty"`
}

type ToolHandlerResult struct {
	CardID        string
	SchemaVersion string
	CardType      string
	UIComponent   string
	UIPayload     map[string]any
	Title         string
	Summary       string
	Metrics       []ResultCardMetric
	Items         []ResultCardItem
	Actions       []ResultCardAction
	FollowUpChips []ResultCardFollowUpChip
	TotalCount    *int
	Truncated     bool
	Data          any
	LLMSummary    string
	PIIEntities   *ToolPIIEntities
	Citations     []CitationItem
}

type ConfirmationPreview struct {
	Title   string
	Summary string
	Metrics []ResultCardMetric
	Items   []ResultCardItem
}

type ToolDefinition struct {
	Name                     string
	Description              string
	Category                 ToolCategory
	AllowedRoles             []string
	RiskLevel                RiskLevel
	RequiresConfirmation     bool
	InputSchema              JSONSchema
	Guard                    func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) error
	BuildConfirmationPreview func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ConfirmationPreview, error)
	Execute                  func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error)
}

type ToolAuditRecord struct {
	AuditID    string       `json:"auditId"`
	ToolName   string       `json:"toolName"`
	Category   ToolCategory `json:"category"`
	UserID     string       `json:"userId"`
	UserRole   string       `json:"userRole"`
	SchoolID   string       `json:"schoolId"`
	RiskLevel  RiskLevel    `json:"riskLevel"`
	Status     string       `json:"status"`
	Confirmed  bool         `json:"confirmed"`
	DurationMs int64        `json:"durationMs"`
	Timestamp  string       `json:"timestamp"`
	ErrorCode  string       `json:"errorCode,omitempty"`
	Summary    string       `json:"summary"`
}

type ToolExecutionResult struct {
	OK          bool             `json:"ok"`
	ToolName    string           `json:"toolName"`
	Status      string           `json:"status"` // "ok" | "pending_confirmation" | "error"
	Card        ResultCard       `json:"card"`
	LLMSummary  string           `json:"llmSummary"`
	Data        any              `json:"data,omitempty"`
	Audit       ToolAuditRecord  `json:"audit"`
	PIIEntities *ToolPIIEntities `json:"-"`
	Citations   []CitationItem   `json:"citations,omitempty"`
}

type ToolExecuteOptions struct {
	User              *auth.AuthUser
	Services          *ServiceBundle
	Confirmed         bool
	ConfirmationToken string
	Locale            string
	RequestID         string
	MaxListItems      int
	AgentContext      *ai.AgentContextPayload
	AuditSink         func(ToolAuditRecord)
	OnCardPreview     func(CardPreviewEvent)
	OnCitationDelta   func([]CitationItem)
}

type VisibleTool struct {
	Name                 string
	Description          string
	Category             ToolCategory
	RiskLevel            RiskLevel
	RequiresConfirmation bool
	Parameters           ai.ToolParameterSchema
}

// -------------------- Persistent Runtime API Models (matching src/shared/types.ts) --------------------

type SessionItem struct {
	ID        string  `json:"id"`
	SchoolID  string  `json:"schoolId"`
	UserID    string  `json:"userId"`
	Role      string  `json:"role"`
	StudentID *string `json:"studentId"`
	Title     string  `json:"title"`
	Status    string  `json:"status"`
	LastRunID *string `json:"lastRunId"`
	CreatedAt string  `json:"createdAt"`
	UpdatedAt string  `json:"updatedAt"`
}

type RunItem struct {
	ID               string           `json:"id"`
	SessionID        string           `json:"sessionId"`
	SessionTitle     string           `json:"sessionTitle,omitempty"`
	SchoolID         string           `json:"schoolId"`
	UserID           string           `json:"userId"`
	Role             string           `json:"role"`
	StudentID        *string          `json:"studentId"`
	Status           string           `json:"status"`
	Provider         *string          `json:"provider"`
	Model            *string          `json:"model"`
	Locale           string               `json:"locale"`
	InputMessage     string               `json:"inputMessage"`
	Attachments      []ai.ImageAttachment `json:"attachments,omitempty"`
	FinalOutput      string               `json:"finalOutput"`
	ResultCards      []map[string]any     `json:"resultCards"`
	Citations        []CitationItem       `json:"citations"`
	UsedFallback     bool                 `json:"usedFallback,omitempty"`
	FallbackReason   string           `json:"fallbackReason,omitempty"`
	ErrorCode        *string          `json:"errorCode"`
	ErrorMessage     *string          `json:"errorMessage"`
	LastSeq          int              `json:"lastSeq"`
	PromptTokens     int              `json:"promptTokens"`
	CompletionTokens int              `json:"completionTokens"`
	TotalTokens      int              `json:"totalTokens"`
	TTFTMs           int64            `json:"ttftMs"`
	LatencyMs        int64            `json:"latencyMs"`
	LLMCallsCount    int              `json:"llmCallsCount"`
	HeartbeatAt      string           `json:"heartbeatAt"`
	TimeoutAt        string           `json:"timeoutAt"`
	StartedAt        *string          `json:"startedAt"`
	CompletedAt      *string          `json:"completedAt"`
	CreatedAt        string           `json:"createdAt"`
	UpdatedAt        string           `json:"updatedAt"`
}

type RunStepItem struct {
	ID        string         `json:"id"`
	RunID     string         `json:"runId"`
	Seq       int            `json:"seq"`
	StepType  string         `json:"stepType"`
	Title     string         `json:"title"`
	Payload   map[string]any `json:"payload"`
	CreatedAt string         `json:"createdAt"`
}

type PendingActionItem struct {
	ID              string                  `json:"id"`
	RunID           string                  `json:"runId"`
	SessionID       string                  `json:"sessionId"`
	StepSeq         int                     `json:"stepSeq"`
	SchoolID        string                  `json:"schoolId"`
	ActorUserID     string                  `json:"actorUserId"`
	ActorRole       string                  `json:"actorRole"`
	ToolName        string                  `json:"toolName"`
	ToolCallID      string                  `json:"toolCallId"`
	RiskLevel       RiskLevel               `json:"riskLevel"`
	Title           string                  `json:"title"`
	Summary         string                  `json:"summary"`
	ImpactSummary   string                  `json:"impactSummary"`
	ParamsSnapshot  map[string]any          `json:"paramsSnapshot"`
	EditableFields  []EditableField         `json:"editableFields"`
	EditedParams    map[string]any          `json:"editedParams"`
	WorkspaceTarget *WorkspacePrefillTarget `json:"workspaceTarget,omitempty"`
	RefreshDomains  []string                `json:"refreshDomains,omitempty"`
	IdempotencyKey  string                  `json:"idempotencyKey"`
	Status          string                  `json:"status"`
	ExpiresAt       string                  `json:"expiresAt"`
	DecidedBy       *string                 `json:"decidedBy"`
	DecidedAt       *string                 `json:"decidedAt"`
	ConfirmedAt     *string                 `json:"confirmedAt"`
	ExecutedAt      *string                 `json:"executedAt"`
	Result          map[string]any          `json:"result"`
	ErrorMessage    *string                 `json:"errorMessage"`
	CreatedAt       string                  `json:"createdAt"`
	UpdatedAt       string                  `json:"updatedAt"`
}

type AuditLogItem struct {
	ID              string         `json:"id"`
	SchoolID        string         `json:"schoolId"`
	ActorUserID     string         `json:"actorUserId"`
	ActorRole       string         `json:"actorRole"`
	SessionID       *string        `json:"sessionId"`
	RunID           *string        `json:"runId"`
	PendingActionID *string        `json:"pendingActionId"`
	ToolName        string         `json:"toolName"`
	RiskLevel       RiskLevel      `json:"riskLevel"`
	Decision        string         `json:"decision"`
	ParamsBefore    map[string]any `json:"paramsBefore"`
	ParamsAfter     map[string]any `json:"paramsAfter"`
	OutcomeStatus   string         `json:"outcomeStatus"`
	ErrorCode       *string        `json:"errorCode"`
	ErrorMessage    *string        `json:"errorMessage"`
	IdempotencyKey  *string        `json:"idempotencyKey"`
	CreatedAt       string         `json:"createdAt"`
}

type CreateSessionRequest struct {
	Title     string  `json:"title,omitempty"`
	StudentID *string `json:"studentId,omitempty"`
}

type UpdateSessionRequest struct {
	Title string `json:"title"`
}

type ListRunsResponse struct {
	Runs         []RunItem `json:"runs"`
	RunningCount int       `json:"runningCount"`
}

type RetryRunRequest struct {
	Provider      string                  `json:"provider,omitempty"`
	Model         string                  `json:"model,omitempty"`
	APIKey        string                  `json:"apiKey,omitempty"`
	BaseURL       string                  `json:"baseUrl,omitempty"`
	AllowFallback *bool                   `json:"allowFallback,omitempty"`
	MaxSteps      int                     `json:"maxSteps,omitempty"`
	AgentContext  *ai.AgentContextPayload `json:"agentContext,omitempty"`
}

type CreateRunRequest struct {
	SessionID      string                  `json:"sessionId,omitempty"`
	StudentID      *string                 `json:"studentId,omitempty"`
	Message        string                  `json:"message"`
	ImageDataURL   string                  `json:"imageDataUrl,omitempty"`
	Attachments    []ai.ImageAttachment    `json:"attachments,omitempty"`
	Provider       string                  `json:"provider,omitempty"`
	Model          string                  `json:"model,omitempty"`
	APIKey         string                  `json:"apiKey,omitempty"`
	BaseURL        string                  `json:"baseUrl,omitempty"`
	Locale         string                  `json:"locale,omitempty"`
	AllowFallback  *bool                   `json:"allowFallback,omitempty"`
	MaxSteps       int                     `json:"maxSteps,omitempty"`
	TimeoutSeconds int                     `json:"timeoutSeconds,omitempty"`
	AgentContext   *ai.AgentContextPayload `json:"agentContext,omitempty"`
}

type CreateRunResponse struct {
	Session SessionItem `json:"session"`
	Run     RunItem     `json:"run"`
	LastSeq int         `json:"lastSeq"`
}

type RunDetailResponse struct {
	Run            RunItem             `json:"run"`
	Steps          []RunStepItem       `json:"steps"`
	PendingActions []PendingActionItem `json:"pendingActions"`
	LastSeq        int                 `json:"lastSeq"`
}

type SessionDetailResponse struct {
	Session        SessionItem         `json:"session"`
	Runs           []RunItem           `json:"runs"`
	Steps          []RunStepItem       `json:"steps"`
	PendingActions []PendingActionItem `json:"pendingActions"`
}

type ConfirmActionRequest struct {
	EditedParams   map[string]any `json:"editedParams,omitempty"`
	IdempotencyKey string         `json:"idempotencyKey,omitempty"`
}

type ConfirmActionOutcome struct {
	IdempotentReplay bool              `json:"idempotentReplay"`
	Action           PendingActionItem `json:"action"`
	Result           map[string]any    `json:"result"`
	Run              RunItem           `json:"run"`
	ShouldResumeRun  bool              `json:"shouldResumeRun"`
}

type CancelActionRequest struct {
	Reason string `json:"reason,omitempty"`
}

type CancelActionOutcome struct {
	IdempotentReplay bool              `json:"idempotentReplay"`
	Action           PendingActionItem `json:"action"`
	Run              RunItem           `json:"run"`
}

type InvokeCardToolRequest struct {
	ToolName     string                  `json:"toolName"`
	Args         map[string]any          `json:"args,omitempty"`
	CardID       string                  `json:"cardId,omitempty"`
	ActionID     string                  `json:"actionId,omitempty"`
	Label        string                  `json:"label,omitempty"`
	Locale       string                  `json:"locale,omitempty"`
	AgentContext *ai.AgentContextPayload `json:"agentContext,omitempty"`
}

type InvokeCardToolResponse struct {
	Status        string             `json:"status"` // "completed" | "awaiting_confirmation" | "failed"
	Session       SessionItem        `json:"session"`
	Run           RunItem            `json:"run"`
	Steps         []RunStepItem      `json:"steps"`
	ResultCard    *ResultCard        `json:"resultCard,omitempty"`
	PendingAction *PendingActionItem `json:"pendingAction,omitempty"`
	ErrorCode     string             `json:"errorCode,omitempty"`
	ErrorMessage  string             `json:"errorMessage,omitempty"`
}

type RunExecutionOptions struct {
	Provider      ai.ProviderID
	Model         string
	APIKey        string
	BaseURL       string
	AllowFallback bool
	MaxSteps          int
	DisableTools      bool
	ReadOnlyToolsOnly bool
	AgentContext      *ai.AgentContextPayload
	RequestID     string
	RequireBYOK   bool
	ForceMock     bool
	Endpoint      string
}

// RunDeltaEvent represents an in-memory real-time text delta pushed directly to active SSE subscribers.
type RunDeltaEvent struct {
	RunID    string `json:"runId"`
	Delta    string `json:"delta"`
	Provider string `json:"provider,omitempty"`
	Model    string `json:"model,omitempty"`
}

const (
	DefaultMaxSessionQueueItems       = 5
	DefaultMaxRunSteerMessages        = 5
	MaxSteerMessageRunes              = 2000
	DefaultSessionQueueItemTTL        = 30 * time.Minute
	DefaultSessionQueueRetryBaseDelay = 2 * time.Second
	DefaultSessionQueueRetryMaxDelay  = 30 * time.Second
	DefaultSessionQueueMaxRetries     = 5
)

// SteerRunRequest carries a mid-run steering constraint for an active Agent run.
type SteerRunRequest struct {
	Message string `json:"message"`
}

// SteerRunResponse reports whether a steering message was buffered for an active run
// or the run has already reached a terminal/paused state (so the client can degrade to a follow-up).
type SteerRunResponse struct {
	RunID         string `json:"runId"`
	SessionID     string `json:"sessionId,omitempty"`
	SteerID       string `json:"steerId,omitempty"`
	Status        string `json:"status"` // "buffered" | "terminal"
	RunStatus     string `json:"runStatus"`
	Message       string `json:"message,omitempty"`
	BufferedCount int    `json:"bufferedCount,omitempty"`
}

// SessionQueueItem represents a queued follow-up message waiting for the active session run to complete.
type SessionQueueItem struct {
	ID              string                  `json:"id"`
	SessionID       string                  `json:"sessionId"`
	Message         string                  `json:"message"`
	Attachments     []ai.ImageAttachment    `json:"attachments,omitempty"`
	AttachmentCount int                     `json:"attachmentCount,omitempty"`
	Locale          string                  `json:"locale,omitempty"`
	CreatedAt       string                  `json:"createdAt"`
	UpdatedAt       string                  `json:"updatedAt"`
}

// EnqueueSessionMessageRequest adds a multimodal follow-up message to a session's queue.
type EnqueueSessionMessageRequest struct {
	StudentID      *string                 `json:"studentId,omitempty"`
	Message        string                  `json:"message"`
	ImageDataURL   string                  `json:"imageDataUrl,omitempty"`
	Attachments    []ai.ImageAttachment    `json:"attachments,omitempty"`
	Provider       string                  `json:"provider,omitempty"`
	Model          string                  `json:"model,omitempty"`
	APIKey         string                  `json:"apiKey,omitempty"`
	BaseURL        string                  `json:"baseUrl,omitempty"`
	Locale         string                  `json:"locale,omitempty"`
	AllowFallback  *bool                   `json:"allowFallback,omitempty"`
	MaxSteps       int                     `json:"maxSteps,omitempty"`
	TimeoutSeconds int                     `json:"timeoutSeconds,omitempty"`
	AgentContext   *ai.AgentContextPayload `json:"agentContext,omitempty"`
}

// UpdateSessionQueueItemRequest updates a queued follow-up message's text before execution.
type UpdateSessionQueueItemRequest struct {
	Message string `json:"message"`
}

// SessionQueueDispatchedRun describes a run automatically created and scheduled from the session queue
// when the previous active run completed normally.
type SessionQueueDispatchedRun struct {
	ItemID       string  `json:"itemId"`
	Run          RunItem `json:"run"`
	DispatchedAt string  `json:"dispatchedAt"`
}

// SessionQueueDispatchError records the most recent non-recoverable dispatch error for a session queue item
// so the frontend can surface a clear message instead of silently dropping the queued follow-up.
type SessionQueueDispatchError struct {
	ItemID     string `json:"itemId"`
	Code       string `json:"code"`
	Message    string `json:"message"`
	OccurredAt string `json:"occurredAt"`
}

// SessionQueueResponse returns the current session queue items and any recently auto-dispatched run.
type SessionQueueResponse struct {
	SessionID         string                     `json:"sessionId"`
	MaxSize           int                        `json:"maxSize"`
	Items             []SessionQueueItem         `json:"items"`
	DispatchedRun     *SessionQueueDispatchedRun `json:"dispatchedRun,omitempty"`
	LastDispatchError *SessionQueueDispatchError `json:"lastDispatchError,omitempty"`
}

