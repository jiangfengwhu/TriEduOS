package agent

import (
	"context"
	"fmt"
	"net/http"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/service"
	"github.com/jiangfengwhu/TriEduOS/server/internal/subjecttool"
)

const (
	// ToolNameRenderSubjectTool 学科互动教具渲染工具名称。
	ToolNameRenderSubjectTool = "render_subject_tool"
)

// SubjectToolTools 返回可扩展学科互动教具 Agent 工具定义列表。
func SubjectToolTools() []*ToolDefinition {
	return []*ToolDefinition{
		{
			Name: ToolNameRenderSubjectTool,
			Description: "在对话流中渲染交互式学科教具 GenUI 卡片（支持元素周期表 periodic-table、几何与函数画板 geometry-function-board、直流电路实验台 circuit-lab），用于直观辅助讲解元素周期律、函数与几何变换、直流电路与欧姆定律等教学场景。在学生导学模式下仅用于概念可视化探究，严禁在标题、说明或参数中泄露作业/考试最终答案。",
			Category:             CategoryKnowledgeCourseware,
			AllowedRoles:         []string{"teacher", "student", "parent", "admin"},
			RiskLevel:            RiskRead,
			RequiresConfirmation: false,
			InputSchema: JSONSchema{
				Type: "object",
				Properties: map[string]*JSONSchema{
					"tool_id": {
						Type:        "string",
						Description: "已注册学科教具插件 ID（严格白名单：periodic-table、geometry-function-board、circuit-lab）",
						Enum:        subjecttool.AllowedToolIDsAny(),
					},
					"title": {
						Type:        "string",
						Description: "可选，简短中文标题（如「碱金属与卤素元素对比」「二次函数顶点变换画板」「串并联分压实验台」）",
						MaxLength:   new(80),
					},
					"subject": {
						Type:        "string",
						Description: "可选，学科标签（如「化学」「数学」「物理」）",
						MaxLength:   new(32),
					},
					"initial_state": {
						Type:        "object",
						Description: "可选初始状态 JSON 对象：periodic-table 支持 highlightedElements/selectedElement/categoryFilter/searchQuery；geometry-function-board 支持 presetId/viewport/functions/parameters/shapes；circuit-lab 支持 presetId/voltageV/mainSwitchClosed/branchSwitchClosed/components",
					},
					"caption": {
						Type:        "string",
						Description: "可选，简短使用引导说明（学生模式下严禁包含最终答案）",
						MaxLength:   new(240),
					},
					"guiding_question": {
						Type:        "string",
						Description: "可选，配套苏格拉底启发提问（引导学生通过动手操作自主发现规律）",
						MaxLength:   new(240),
					},
				},
				Required:             []string{"tool_id"},
				AdditionalProperties: new(false),
			},
			Guard: func(ctx context.Context, _ map[string]any, execCtx *ToolExecutionContext) error {
				if execCtx == nil || execCtx.User == nil {
					return NewGuardError(http.StatusUnauthorized, "UNAUTHORIZED", "调用学科互动教具需要登录认证")
				}
				if strings.TrimSpace(execCtx.User.SchoolID) == "" {
					return NewGuardError(http.StatusForbidden, "FORBIDDEN", "缺少有效的学校租户上下文，无法调用学科互动教具")
				}
				// 学生端严格执行考试锁定（exam lock）门禁，禁止在限时测验进行期间借教具绕过锁定。
				if execCtx.User.Role == "student" && execCtx.Services != nil && execCtx.Services.AISvc != nil {
					if lockErr := execCtx.Services.AISvc.CheckExamAILock(ctx, execCtx.User); lockErr != nil {
						return lockErr
					}
				}
				return nil
			},
			Execute: func(ctx context.Context, args map[string]any, execCtx *ToolExecutionContext) (ToolHandlerResult, error) {
				rawInput := subjecttool.ParseRawRenderInput(args)
				sanitized, err := subjecttool.ValidateAndSanitize(rawInput)
				if err != nil {
					return ToolHandlerResult{}, NewGuardError(http.StatusBadRequest, "VALIDATION_ERROR", err.Error())
				}

				// 学生端苏格拉底防泄题护栏：对标题、引导说明、提问及初始状态中的文本/表达式/元素字段进行严格防泄题清洗并落库审计。
				guardTriggered := false
				if execCtx != nil && execCtx.User != nil && execCtx.User.Role == "student" {
					var refAnswers []string
					if execCtx.Services != nil && execCtx.Services.Pool != nil && execCtx.AgentContext != nil {
						refAnswers = service.LoadAgentContextReferenceAnswers(ctx, execCtx.Services.Pool, execCtx.User.ID, execCtx.AgentContext)
					}
					var onEvent service.GuardrailEventSink
					if execCtx.GuardrailEventSink != nil {
						onEvent = execCtx.GuardrailEventSink
					} else if execCtx.Services != nil && execCtx.Services.AISvc != nil {
						onEvent = execCtx.Services.AISvc.RecordGuardrailEvent
					}
					sanitized, guardTriggered = service.GuardSubjectToolPayloadForStudent(ctx, sanitized, execCtx.User.ID, execCtx.User.SchoolID, execCtx.Locale, refAnswers, onEvent)
				}

				userRole := "teacher"
				if execCtx != nil && execCtx.User != nil && strings.TrimSpace(execCtx.User.Role) != "" {
					userRole = execCtx.User.Role
				}

				artifact := BuildSubjectToolCardPayload(sanitized, userRole)
				summary := sanitized.Caption
				if summary == "" {
					summary = fmt.Sprintf("已为你打开「%s」（%s），可在下方直接交互操作或点击「在工作台打开」进入全尺寸演示空间。", sanitized.Title, sanitized.Subject)
				}
				llmSummary := fmt.Sprintf("已在对话中呈现学科互动教具卡片「%s」（tool_id=%s，学科=%s）。请结合该教具继续引导用户思考与探究。", sanitized.Title, sanitized.ToolID, sanitized.Subject)
				if guardTriggered {
					llmSummary += "（提示：已触发学生端苏格拉底防泄题护栏，教具文案已自动脱敏为启发式引导，请继续保持不直接泄露答案的原则。）"
				}

				return ToolHandlerResult{
					SchemaVersion: artifact.SchemaVersion,
					CardType:      UIComponentSubjectTool,
					UIComponent:   artifact.UIComponent,
					UIPayload:     artifact.UIPayload,
					Title:         sanitized.Title,
					Summary:       summary,
					Actions:       artifact.Actions,
					FollowUpChips: artifact.FollowUpChips,
					Data: map[string]any{
						"toolId":         sanitized.ToolID,
						"subject":        sanitized.Subject,
						"initialState":   sanitized.InitialState,
						"guardTriggered": guardTriggered,
					},
					LLMSummary: llmSummary,
				}, nil
			},
		},
	}
}
