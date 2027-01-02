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
			Description: "在对话流中渲染交互式全学科教具 GenUI 卡片（支持 10 款插件：函数图像与微积分 math-function-grapher、几何与函数画板 geometry-function-board、交直流电路实验台 circuit-lab、力学仿真实验室 physics-mechanics-lab、几何光学实验台 physics-optics-lab、电磁与热力学实验台 physics-em-thermo-lab、元素周期表 periodic-table、化学溶液与滴定实验台 chemistry-solution-lab、生物显微与遗传实验台 biology-lab、地理天文与地形实验台 geography-astronomy-lab），用于直观辅助数学、物理、化学、生物、地理天文等教学场景。在学生导学模式下仅用于概念可视化探究，严禁在标题、说明或参数中泄露作业/考试最终答案。",
			Category:             CategoryKnowledgeCourseware,
			AllowedRoles:         []string{"teacher", "student", "parent", "admin"},
			RiskLevel:            RiskRead,
			RequiresConfirmation: false,
			InputSchema: JSONSchema{
				Type: "object",
				Properties: map[string]*JSONSchema{
					"tool_id": {
						Type:        "string",
						Description: "已注册学科教具插件 ID（严格 10 工具白名单：math-function-grapher、geometry-function-board、circuit-lab、physics-mechanics-lab、physics-optics-lab、physics-em-thermo-lab、periodic-table、chemistry-solution-lab、biology-lab、geography-astronomy-lab）",
						Enum:        subjecttool.AllowedToolIDsAny(),
					},
					"title": {
						Type:        "string",
						Description: "可选，简短中文标题（如「导数切线与积分面积探究」「平抛运动轨迹实验台」「酸碱滴定曲线实验」「DNA 转录与遗传探究」）",
						MaxLength:   new(80),
					},
					"subject": {
						Type:        "string",
						Description: "可选，学科标签（如「数学」「物理」「化学」「生物」「地理」）",
						MaxLength:   new(32),
					},
					"initial_state": {
						Type:        "object",
						Description: "可选初始状态 JSON 对象，须严格按前端状态契约传入：math-function-grapher 支持 coordinateMode(cartesian/polar/parametric)、showKeyPoints、angleMode(rad/deg)、integral、curves(含 showDerivative/expressionY/tMin/tMax)；geometry-function-board 支持 presetId(quadratic/linear/trigonometric/pythagorean/inscribed-angle/circumcircle/incircle/custom)、functions、parameters、shapes、dynamicScene；periodic-table 支持 highlightedElements、selectedElement、categoryFilter、phaseFilter、periodFilter、groupFilter、formulaInput；circuit-lab 支持 presetId(series/parallel/ohms-law/mixed)、sourceMode(dc/ac)、acFrequencyHz、voltageV、components；6 款实验台使用 activeTab 与对应嵌套子对象：physics-mechanics-lab(activeTab: incline|pendulum|projectile)、physics-optics-lab(activeTab: lens|refraction)、chemistry-solution-lab(activeTab: titration|solubility)、physics-em-thermo-lab(activeTab: fields|faraday|lorentz|gas)、biology-lab(activeTab: microscope|genetics|dna|enzyme-photo，子键 enzymePhoto)、geography-astronomy-lab(activeTab: earth-orbit|contour|circulation|timezone，子键 earthOrbit)。",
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
