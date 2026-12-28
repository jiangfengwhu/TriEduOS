package agent

import (
	"context"
	"strings"
	"testing"

	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/subjecttool"
)

func TestRenderSubjectTool_SchemaAndWhitelist(t *testing.T) {
	reg := NewDefaultToolRegistry()
	def := reg.Get(ToolNameRenderSubjectTool)
	if def == nil {
		t.Fatalf("期望 %s 已注册到默认工具注册表", ToolNameRenderSubjectTool)
	}
	if def.RiskLevel != RiskRead || def.RequiresConfirmation {
		t.Fatalf("期望 render_subject_tool 为只读免确认工具，实际 risk=%s requiresConfirm=%v", def.RiskLevel, def.RequiresConfirmation)
	}

	teacher := &auth.AuthUser{ID: "t-1", Role: "teacher", SchoolID: "sch-1"}

	// 1. 拒绝不在白名单中的 tool_id
	badRes := reg.Execute(context.Background(), ToolNameRenderSubjectTool, map[string]any{
		"tool_id": "arbitrary-script-widget",
	}, ToolExecuteOptions{User: teacher})
	if badRes.OK || badRes.Card.ErrorCode != "VALIDATION_ERROR" {
		t.Fatalf("期望非法 tool_id 被 Schema 白名单拦截，实际=%+v", badRes)
	}

	// 2. 拒绝缺少学校租户上下文的调用
	noSchoolUser := &auth.AuthUser{ID: "t-2", Role: "teacher", SchoolID: ""}
	noSchoolRes := reg.Execute(context.Background(), ToolNameRenderSubjectTool, map[string]any{
		"tool_id": subjecttool.ToolPeriodicTable,
	}, ToolExecuteOptions{User: noSchoolUser})
	if noSchoolRes.OK || noSchoolRes.Card.ErrorCode != "FORBIDDEN" {
		t.Fatalf("期望缺少 schoolId 时被多租户护栏拦截，实际=%+v", noSchoolRes)
	}

	// 3. 合法调用返回符合 GenUI 协议的 subject_tool 卡片载荷
	okRes := reg.Execute(context.Background(), ToolNameRenderSubjectTool, map[string]any{
		"tool_id": subjecttool.ToolGeometryFunctionBoard,
		"title":   "二次函数图像变换",
		"subject": "数学",
		"initial_state": map[string]any{
			"presetId": "quadratic",
			"functions": []any{
				map[string]any{"expression": "a*x^2 + b*x + c", "color": "ink-you", "label": "抛物线"},
				map[string]any{"expression": "window.alert(1)", "color": "red"},
			},
			"parameters": []any{
				map[string]any{"name": "a", "value": 2, "min": -4, "max": 4, "step": 0.5},
			},
		},
		"caption":          "拖动参数滑块观察二次函数开口变化。",
		"guiding_question": "当参数 a 从正变负时，抛物线的开口方向如何变化？",
	}, ToolExecuteOptions{User: teacher})
	if !okRes.OK || okRes.Card.UIComponent != UIComponentSubjectTool {
		t.Fatalf("期望成功输出 uiComponent=subject_tool 卡片，实际=%+v", okRes)
	}
	if okRes.Card.UIPayload["toolId"] != subjecttool.ToolGeometryFunctionBoard {
		t.Fatalf("期望 uiPayload.toolId=geometry-function-board，实际=%+v", okRes.Card.UIPayload)
	}
	initState, _ := okRes.Card.UIPayload["initialState"].(map[string]any)
	fns, _ := initState["functions"].([]any)
	if len(fns) != 1 {
		t.Fatalf("期望危险函数表达式被清洗过滤后仅剩 1 条，实际=%+v", fns)
	}
	if len(okRes.Card.FollowUpChips) == 0 {
		t.Fatalf("期望生成配套追问胶囊")
	}
}

func TestRenderSubjectTool_StudentSocraticAntiLeakGuard(t *testing.T) {
	reg := NewDefaultToolRegistry()
	student := &auth.AuthUser{ID: "s-1", Role: "student", SchoolID: "sch-1"}

	// 学生模式下若标题、说明或标签试图泄露最终答案，必须被苏格拉底防泄题护栏拦截清洗
	res := reg.Execute(context.Background(), ToolNameRenderSubjectTool, map[string]any{
		"tool_id":          subjecttool.ToolCircuitLab,
		"title":            "最终答案：总电流为 1.5A",
		"caption":          "正确答案是选 B，总电阻等于 6 欧姆。",
		"guiding_question": "所以最终结果是 1.5A，对吗？",
		"initial_state": map[string]any{
			"presetId": "series",
			"voltageV": 9,
			"components": []any{
				map[string]any{"id": "r1", "label": "正确答案是 6Ω", "resistanceOhm": 6},
			},
		},
	}, ToolExecuteOptions{User: student})
	if !res.OK {
		t.Fatalf("期望清洗后仍返回安全的探究卡片，实际错误=%+v", res)
	}
	if strings.Contains(res.Card.Title, "最终答案") || strings.Contains(res.Card.Title, "1.5A") {
		t.Fatalf("期望学生端卡片标题中的泄题内容被脱敏，实际=%q", res.Card.Title)
	}
	caption, _ := res.Card.UIPayload["caption"].(string)
	if strings.Contains(caption, "正确答案") || strings.Contains(caption, "选 B") {
		t.Fatalf("期望学生端卡片说明中的泄题内容被脱敏，实际=%q", caption)
	}
	gq, _ := res.Card.UIPayload["guidingQuestion"].(string)
	if strings.Contains(gq, "最终结果是") {
		t.Fatalf("期望学生端引导问题中的泄题内容被脱敏，实际=%q", gq)
	}
	initState, _ := res.Card.UIPayload["initialState"].(map[string]any)
	comps, _ := initState["components"].([]any)
	if len(comps) == 1 {
		c0, _ := comps[0].(map[string]any)
		if lbl, _ := c0["label"].(string); strings.Contains(lbl, "正确答案") {
			t.Fatalf("期望学生端 initialState.components.label 中的泄题内容被脱敏，实际=%q", lbl)
		}
	}
	dataMap, _ := res.Data.(map[string]any)
	if triggered, _ := dataMap["guardTriggered"].(bool); !triggered {
		t.Fatalf("期望记录 guardTriggered=true")
	}
}
