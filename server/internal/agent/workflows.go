package agent

import (
	"context"
	"fmt"
	"slices"
	"strings"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

type WorkflowTemplateType string

const (
	TemplateTeacherDailyMissingHomework WorkflowTemplateType = "teacher_daily_missing_homework"
	TemplateTeacherWeeklyWeaknessBrief  WorkflowTemplateType = "teacher_weekly_weakness_brief"
	TemplateParentWeeklyGrowthBrief     WorkflowTemplateType = "parent_weekly_growth_brief"

	DefaultMaxWorkflowsPerUser             = 10
	DefaultMaxWorkflowsPerSchool           = 200
	DefaultWorkflowCircuitBreakerThreshold = 5

	AgentRunEndpointInteractive       = "agent.run"
	AgentRunEndpointWorkflowScheduled = "agent.workflow.scheduled"
	AgentRunEndpointWorkflowManual    = "agent.workflow.manual"
)

// WorkflowTemplateInfo describes a built-in preset scheduled workflow template.
type WorkflowTemplateInfo struct {
	TemplateType       WorkflowTemplateType `json:"templateType"`
	AllowedRoles       []string             `json:"allowedRoles"`
	TitleZh            string               `json:"titleZh"`
	TitleEn            string               `json:"titleEn"`
	DescriptionZh      string               `json:"descriptionZh"`
	DescriptionEn      string               `json:"descriptionEn"`
	DefaultCronExpr    string               `json:"defaultCronExpr"`
	DefaultTimezone    string               `json:"defaultTimezone"`
	ScheduleHintZh     string               `json:"scheduleHintZh"`
	ScheduleHintEn     string               `json:"scheduleHintEn"`
	RequiresStudentID  bool                 `json:"requiresStudentId"`
	SupportsClassScope bool                 `json:"supportsClassScope"`
}

// WorkflowItem is the API representation of an agent_workflows record.
type WorkflowItem struct {
	ID                  string               `json:"id"`
	SchoolID            string               `json:"schoolId"`
	UserID              string               `json:"userId"`
	Role                string               `json:"role"`
	StudentID           *string              `json:"studentId"`
	ClassID             *string              `json:"classId"`
	Name                string               `json:"name"`
	TemplateType        WorkflowTemplateType `json:"templateType"`
	CronExpr            string               `json:"cronExpr"`
	Timezone            string               `json:"timezone"`
	CustomPrompt        string               `json:"customPrompt"`
	Enabled             bool                 `json:"enabled"`
	NextRunAt           *string              `json:"nextRunAt"`
	LastRunAt           *string              `json:"lastRunAt"`
	LastRunStatus       *string              `json:"lastRunStatus"`
	LastRunID           *string              `json:"lastRunId"`
	LastSessionID       *string              `json:"lastSessionId"`
	LastErrorMessage    *string              `json:"lastErrorMessage"`
	ConsecutiveFailures int                  `json:"consecutiveFailures"`
	DisabledReason      *string              `json:"disabledReason,omitempty"`
	DisabledAt          *string              `json:"disabledAt,omitempty"`
	CreatedAt           string               `json:"createdAt"`
	UpdatedAt           string               `json:"updatedAt"`
}

// WorkflowRunItem is the API representation of an agent_workflow_runs record.
type WorkflowRunItem struct {
	ID           string  `json:"id"`
	WorkflowID   string  `json:"workflowId"`
	SchoolID     string  `json:"schoolId"`
	UserID       string  `json:"userId"`
	ScheduledFor string  `json:"scheduledFor"`
	TriggerType  string  `json:"triggerType"`
	Status       string  `json:"status"`
	SessionID    *string `json:"sessionId"`
	RunID        *string `json:"runId"`
	ErrorCode    *string `json:"errorCode"`
	ErrorMessage *string `json:"errorMessage"`
	CreatedAt    string  `json:"createdAt"`
	UpdatedAt    string  `json:"updatedAt"`
}

type CreateWorkflowRequest struct {
	Name         string               `json:"name,omitempty"`
	TemplateType WorkflowTemplateType `json:"templateType"`
	CronExpr     string               `json:"cronExpr,omitempty"`
	Timezone     string               `json:"timezone,omitempty"`
	StudentID    *string              `json:"studentId,omitempty"`
	ClassID      *string              `json:"classId,omitempty"`
	CustomPrompt string               `json:"customPrompt,omitempty"`
	Enabled      *bool                `json:"enabled,omitempty"`
}

type UpdateWorkflowRequest struct {
	Name         *string `json:"name,omitempty"`
	CronExpr     *string `json:"cronExpr,omitempty"`
	Timezone     *string `json:"timezone,omitempty"`
	StudentID    *string `json:"studentId,omitempty"`
	ClassID      *string `json:"classId,omitempty"`
	CustomPrompt *string `json:"customPrompt,omitempty"`
	Enabled      *bool   `json:"enabled,omitempty"`
}

type ToggleWorkflowRequest struct {
	Enabled bool `json:"enabled"`
}

type TriggerWorkflowResponse struct {
	Workflow    WorkflowItem    `json:"workflow"`
	WorkflowRun WorkflowRunItem `json:"workflowRun"`
	Session     SessionItem     `json:"session"`
	Run         RunItem         `json:"run"`
	LastSeq     int             `json:"lastSeq"`
}

var builtinWorkflowTemplates = []WorkflowTemplateInfo{
	{
		TemplateType:       TemplateTeacherDailyMissingHomework,
		AllowedRoles:       []string{"teacher", "admin"},
		TitleZh:            "每日作业催交汇总",
		TitleEn:            "Daily Missing Homework Digest",
		DescriptionZh:      "自动汇总未提交作业名单，并生成待确认的作业催交通知草案（需人工确认后发送）。",
		DescriptionEn:      "Summarizes unsubmitted homework and drafts a reminder action for your HITL confirmation.",
		DefaultCronExpr:    "0 17 * * 1-5",
		DefaultTimezone:    DefaultWorkflowTimezone,
		ScheduleHintZh:     "每个工作日 17:00",
		ScheduleHintEn:     "Weekdays at 17:00",
		RequiresStudentID:  false,
		SupportsClassScope: true,
	},
	{
		TemplateType:       TemplateTeacherWeeklyWeaknessBrief,
		AllowedRoles:       []string{"teacher", "admin"},
		TitleZh:            "每周班级薄弱点预警简报",
		TitleEn:            "Weekly Class Weakness & Risk Brief",
		DescriptionZh:      "汇总本周班级成绩分布、高频错题薄弱知识点与课堂行为趋势，输出下周教学干预建议。",
		DescriptionEn:      "Analyzes weekly gradebook trends, high-error questions, and behavior summary for early intervention.",
		DefaultCronExpr:    "0 18 * * 5",
		DefaultTimezone:    DefaultWorkflowTimezone,
		ScheduleHintZh:     "每周五 18:00",
		ScheduleHintEn:     "Fridays at 18:00",
		RequiresStudentID:  false,
		SupportsClassScope: true,
	},
	{
		TemplateType:       TemplateParentWeeklyGrowthBrief,
		AllowedRoles:       []string{"parent"},
		TitleZh:            "每周孩子成长简报",
		TitleEn:            "Weekly Child Growth Brief",
		DescriptionZh:      "仅汇总当前绑定孩子的本周作业完成度、知识图谱薄弱点、课堂表扬与出勤情况。",
		DescriptionEn:      "Summarizes your linked child's weekly homework completion, weak points, praises, and attendance.",
		DefaultCronExpr:    "0 19 * * 5",
		DefaultTimezone:    DefaultWorkflowTimezone,
		ScheduleHintZh:     "每周五 19:00",
		ScheduleHintEn:     "Fridays at 19:00",
		RequiresStudentID:  true,
		SupportsClassScope: false,
	},
}

func lookupWorkflowTemplate(t WorkflowTemplateType) (WorkflowTemplateInfo, bool) {
	for _, tpl := range builtinWorkflowTemplates {
		if tpl.TemplateType == t {
			return tpl, true
		}
	}
	return WorkflowTemplateInfo{}, false
}

func isRoleAllowedForTemplate(role string, tpl WorkflowTemplateInfo) bool {
	return slices.Contains(tpl.AllowedRoles, role)
}

func assertWorkflowRoleAllowed(user *auth.AuthUser) error {
	if user == nil {
		return apierror.Unauthorized("UNAUTHORIZED", "请先登录。")
	}
	switch user.Role {
	case "teacher", "parent", "admin":
		return nil
	default:
		return apierror.Forbidden("FORBIDDEN", "当前角色暂不支持配置定时自动化工作流。")
	}
}

// ListWorkflowTemplates returns preset templates visible to the current user's role.
func (s *RuntimeService) ListWorkflowTemplates(user *auth.AuthUser) ([]WorkflowTemplateInfo, error) {
	if err := assertWorkflowRoleAllowed(user); err != nil {
		return nil, err
	}
	out := make([]WorkflowTemplateInfo, 0, len(builtinWorkflowTemplates))
	for _, tpl := range builtinWorkflowTemplates {
		if isRoleAllowedForTemplate(user.Role, tpl) {
			out = append(out, tpl)
		}
	}
	return out, nil
}

// BuildWorkflowPrompt constructs the execution prompt for a scheduled or manually triggered workflow.
func BuildWorkflowPrompt(wf WorkflowItem) string {
	var b strings.Builder
	switch wf.TemplateType {
	case TemplateTeacherDailyMissingHomework:
		b.WriteString("【定时工作流：每日作业催交汇总】请执行以下周期巡检：\n")
		if wf.ClassID != nil && strings.TrimSpace(*wf.ClassID) != "" {
			b.WriteString(fmt.Sprintf("1. 针对班级 ID `%s` 查询近期作业与提交情况（调用 list_class_assignments、list_assignment_submissions），统计未交或逾期未交学生名单。\n", strings.TrimSpace(*wf.ClassID)))
		} else {
			b.WriteString("1. 查询我所任教班级的近期作业与提交情况（调用 list_class_assignments、list_assignment_submissions），统计未交或逾期未交学生名单。\n")
		}
		b.WriteString("2. 按作业列出未交人数、学生姓名与截止时间，给出清晰的每日作业催交汇总简报。\n")
		b.WriteString("3. 如存在需要催交的作业，请准备待人工确认的催交通知草案（调用 remind_missing_submissions，严格保留人工审批确认步骤）。")
	case TemplateTeacherWeeklyWeaknessBrief:
		b.WriteString("【定时工作流：每周班级薄弱点预警简报】请执行以下周期巡检：\n")
		if wf.ClassID != nil && strings.TrimSpace(*wf.ClassID) != "" {
			b.WriteString(fmt.Sprintf("1. 针对班级 ID `%s` 分析本周作业成绩分布、高频错题与课堂表现（调用 get_class_gradebook_analytics、get_assignment_question_analytics、get_class_behavior_summary）。\n", strings.TrimSpace(*wf.ClassID)))
		} else {
			b.WriteString("1. 分析我所任教班级本周的作业成绩分布、高频错题与课堂表现（调用 get_class_gradebook_analytics、get_assignment_question_analytics、get_class_behavior_summary）。\n")
		}
		b.WriteString("2. 提炼 Top 3 薄弱知识点、需重点关注的学生风险信号及下周分层教学/巩固练习建议。\n")
		b.WriteString("3. 结合 get_class_behavior_summary 返回的脱敏家校协同回流信号，概括本周全班家庭伴学清单参与率、平均完成率、课堂表扬家长鼓励响应率与高共鸣表扬主题，作为下周温和家校沟通参考（严禁展示家长私密短评全文，严禁输出家长或学生配合度公开排名）。\n")
		b.WriteString("4. 若需向班级发布公告或通知，必须通过待确认动作草案提交人工审批，严禁绕过确认。")
	case TemplateParentWeeklyGrowthBrief:
		b.WriteString("【定时工作流：每周孩子成长简报】请仅针对当前绑定的孩子生成本周成长简报：\n")
		if wf.StudentID != nil && strings.TrimSpace(*wf.StudentID) != "" {
			b.WriteString(fmt.Sprintf("1. 仅查询学生 ID `%s` 的本周伴学总览、课堂表扬闪光点与知识掌握薄弱点（调用 get_child_companion_overview、get_child_behavior_praise、query_student_knowledge_graph）。\n", strings.TrimSpace(*wf.StudentID)))
		} else {
			b.WriteString("1. 查询绑定孩子的本周伴学总览、课堂表扬闪光点与知识掌握薄弱点（调用 get_child_companion_overview、get_child_behavior_praise、query_student_knowledge_graph）。\n")
		}
		b.WriteString("2. 从作业完成度、薄弱知识点、出勤与课堂亮点三个维度输出温和、具体、可执行的家庭陪伴建议。")
	default:
		b.WriteString("请执行定时教学巡检并输出简报。")
	}

	if extra := strings.TrimSpace(wf.CustomPrompt); extra != "" {
		b.WriteString("\n\n补充要求：")
		b.WriteString(extra)
	}
	return b.String()
}

// SetWorkflowLimits configures active workflow count limits (per-user & per-school)
// and the minimum allowed Cron execution interval.
func (s *RuntimeService) SetWorkflowLimits(maxPerUser, maxPerSchool int, minInterval time.Duration) {
	if s == nil {
		return
	}
	if maxPerUser <= 0 {
		maxPerUser = DefaultMaxWorkflowsPerUser
	}
	if maxPerSchool <= 0 {
		maxPerSchool = DefaultMaxWorkflowsPerSchool
	}
	if minInterval <= 0 {
		minInterval = DefaultMinWorkflowInterval
	}
	s.mu.Lock()
	s.maxWorkflowsPerUser = maxPerUser
	s.maxWorkflowsPerSchool = maxPerSchool
	s.minWorkflowInterval = minInterval
	s.mu.Unlock()
}

func (s *RuntimeService) getWorkflowLimits() (int, int, time.Duration) {
	if s == nil {
		return DefaultMaxWorkflowsPerUser, DefaultMaxWorkflowsPerSchool, DefaultMinWorkflowInterval
	}
	s.mu.Lock()
	maxUser := s.maxWorkflowsPerUser
	maxSchool := s.maxWorkflowsPerSchool
	minInt := s.minWorkflowInterval
	s.mu.Unlock()
	if maxUser <= 0 {
		maxUser = DefaultMaxWorkflowsPerUser
	}
	if maxSchool <= 0 {
		maxSchool = DefaultMaxWorkflowsPerSchool
	}
	if minInt <= 0 {
		minInt = DefaultMinWorkflowInterval
	}
	return maxUser, maxSchool, minInt
}

// SetWorkflowCircuitBreakerThreshold configures how many consecutive transient failures
// trigger automatic disabling of a scheduled workflow.
func (s *RuntimeService) SetWorkflowCircuitBreakerThreshold(threshold int) {
	if s == nil {
		return
	}
	if threshold <= 0 {
		threshold = DefaultWorkflowCircuitBreakerThreshold
	}
	s.mu.Lock()
	s.workflowCircuitBreakerThreshold = threshold
	s.mu.Unlock()
}

func (s *RuntimeService) getWorkflowCircuitBreakerThreshold() int {
	if s == nil {
		return DefaultWorkflowCircuitBreakerThreshold
	}
	s.mu.Lock()
	t := s.workflowCircuitBreakerThreshold
	s.mu.Unlock()
	if t <= 0 {
		return DefaultWorkflowCircuitBreakerThreshold
	}
	return t
}

func (s *RuntimeService) checkActiveWorkflowQuota(ctx context.Context, repo *runtimeRepo, schoolID, userID, excludeWorkflowID string) error {
	maxPerUser, maxPerSchool, _ := s.getWorkflowLimits()
	userCount, schoolCount, err := repo.countActiveWorkflows(ctx, schoolID, userID, excludeWorkflowID)
	if err != nil {
		return err
	}
	if userCount >= maxPerUser {
		return apierror.BadRequest(
			"WORKFLOW_USER_LIMIT_EXCEEDED",
			fmt.Sprintf("单用户最多可启用 %d 个定时自动化工作流，请先停用或删除部分计划后再试。", maxPerUser),
		)
	}
	if schoolCount >= maxPerSchool {
		return apierror.BadRequest(
			"WORKFLOW_SCHOOL_LIMIT_EXCEEDED",
			fmt.Sprintf("当前学校启用的定时自动化工作流已达上限（%d 个），请联系学校管理员清理闲置计划。", maxPerSchool),
		)
	}
	return nil
}

func (s *RuntimeService) verifyWorkflowClassAccess(ctx context.Context, user *auth.AuthUser, classID *string) (*string, error) {
	if classID == nil || strings.TrimSpace(*classID) == "" {
		return nil, nil
	}
	trimmed := strings.TrimSpace(*classID)
	if user.Role == "parent" {
		return nil, apierror.BadRequest("VALIDATION_ERROR", "家长工作流不支持指定班级范围。")
	}
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	exists, archived, err := repo.checkWorkflowClassStatus(ctx, user.SchoolID, trimmed)
	if err != nil {
		return nil, err
	}
	if !exists {
		return nil, apierror.Forbidden("FORBIDDEN", "无权为该班级配置定时工作流。")
	}
	if archived {
		return nil, apierror.BadRequest("WORKFLOW_CLASS_ARCHIVED", "该班级已归档，无法配置或执行定时工作流。")
	}
	allowed, err := repository.NewClassAccessScope(repo.pool).CanTeacherReadClass(ctx, user, trimmed, true)
	if err != nil {
		return nil, err
	}
	if !allowed {
		return nil, apierror.Forbidden("FORBIDDEN", "无权为该班级配置定时工作流。")
	}
	return &trimmed, nil
}

func (s *RuntimeService) ListWorkflows(ctx context.Context, user *auth.AuthUser, studentID *string) ([]WorkflowItem, error) {
	if err := assertWorkflowRoleAllowed(user); err != nil {
		return nil, err
	}
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	verifiedStudentID, err := s.verifyParentChildAccess(ctx, user, studentID)
	if err != nil {
		return nil, err
	}
	rows, err := repo.listWorkflows(ctx, user.SchoolID, user.ID, verifiedStudentID)
	if err != nil {
		return nil, err
	}
	out := make([]WorkflowItem, 0, len(rows))
	for _, r := range rows {
		out = append(out, mapWorkflowRow(r))
	}
	return out, nil
}

func (s *RuntimeService) CreateWorkflow(ctx context.Context, user *auth.AuthUser, in CreateWorkflowRequest) (WorkflowItem, error) {
	if err := assertWorkflowRoleAllowed(user); err != nil {
		return WorkflowItem{}, err
	}
	tpl, ok := lookupWorkflowTemplate(in.TemplateType)
	if !ok {
		return WorkflowItem{}, apierror.BadRequest("VALIDATION_ERROR", "不支持的定时工作流模板类型。")
	}
	if !isRoleAllowedForTemplate(user.Role, tpl) {
		return WorkflowItem{}, apierror.Forbidden("FORBIDDEN", "当前角色无权创建该模板类型的定时工作流。")
	}

	cronExpr := strings.TrimSpace(in.CronExpr)
	if cronExpr == "" {
		if tpl.TemplateType == TemplateParentWeeklyGrowthBrief && in.StudentID != nil && strings.TrimSpace(*in.StudentID) != "" {
			cronExpr = repository.DefaultParentWeeklyReportCronForStudent(*in.StudentID)
		} else {
			cronExpr = tpl.DefaultCronExpr
		}
	}
	normCron, sched, err := NormalizeCronExpr(cronExpr)
	if err != nil {
		return WorkflowItem{}, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Cron 表达式无效：%v", err))
	}

	tzName, loc, err := ResolveWorkflowLocation(in.Timezone)
	if err != nil {
		return WorkflowItem{}, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("时区无效：%v", err))
	}

	now := time.Now().UTC()
	_, _, minInterval := s.getWorkflowLimits()
	if err := sched.ValidateMinInterval(minInterval, now, loc); err != nil {
		minMins := max(int(minInterval/time.Minute), 1)
		return WorkflowItem{}, apierror.BadRequest(
			"WORKFLOW_CRON_TOO_FREQUENT",
			fmt.Sprintf("定时执行频率过高：相邻两次触发间隔不得短于 %d 分钟（%v）。", minMins, err),
		)
	}

	var verifiedStudentID *string
	if tpl.RequiresStudentID || user.Role == "parent" {
		if in.StudentID == nil || strings.TrimSpace(*in.StudentID) == "" {
			return WorkflowItem{}, apierror.BadRequest("VALIDATION_ERROR", "家长定时工作流必须指定绑定的孩子。")
		}
		verifiedStudentID, err = s.verifyParentChildAccess(ctx, user, in.StudentID)
		if err != nil {
			return WorkflowItem{}, err
		}
	}

	var verifiedClassID *string
	if tpl.SupportsClassScope && in.ClassID != nil && strings.TrimSpace(*in.ClassID) != "" {
		verifiedClassID, err = s.verifyWorkflowClassAccess(ctx, user, in.ClassID)
		if err != nil {
			return WorkflowItem{}, err
		}
	}

	name := textutil.TruncateRunes(strings.TrimSpace(in.Name), 120)
	if name == "" {
		name = tpl.TitleZh
	}
	customPrompt := textutil.TruncateRunes(strings.TrimSpace(in.CustomPrompt), 1000)

	enabled := true
	if in.Enabled != nil {
		enabled = *in.Enabled
	}

	var nextRunAt *time.Time
	if enabled {
		next, err := sched.Next(now, loc)
		if err != nil {
			return WorkflowItem{}, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("无法计算下次执行时间：%v", err))
		}
		nextRunAt = &next
	}

	repo, err := s.requireRepo()
	if err != nil {
		return WorkflowItem{}, err
	}
	if enabled {
		if err := s.checkActiveWorkflowQuota(ctx, repo, user.SchoolID, user.ID, ""); err != nil {
			return WorkflowItem{}, err
		}
	}

	id := "agwf_" + ai.RandomHex(6)
	row, err := repo.insertWorkflow(ctx, workflowRow{
		ID:           id,
		SchoolID:     user.SchoolID,
		UserID:       user.ID,
		Role:         user.Role,
		StudentID:    verifiedStudentID,
		ClassID:      verifiedClassID,
		Name:         name,
		TemplateType: string(tpl.TemplateType),
		CronExpr:     normCron,
		Timezone:     tzName,
		CustomPrompt: customPrompt,
		Enabled:      enabled,
		NextRunAt:    nextRunAt,
		CreatedAt:    now,
		UpdatedAt:    now,
	})
	if err != nil {
		return WorkflowItem{}, err
	}
	return mapWorkflowRow(*row), nil
}

func (s *RuntimeService) assertWorkflowOwnership(ctx context.Context, user *auth.AuthUser, workflowID string) (*workflowRow, error) {
	if err := assertWorkflowRoleAllowed(user); err != nil {
		return nil, err
	}
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	row, err := repo.getWorkflowByID(ctx, strings.TrimSpace(workflowID))
	if err != nil {
		return nil, err
	}
	if row == nil {
		return nil, apierror.NotFound("WORKFLOW_NOT_FOUND", "未找到对应的自动化计划。")
	}
	if row.SchoolID != user.SchoolID || row.UserID != user.ID {
		return nil, apierror.Forbidden("FORBIDDEN", "无权操作其他用户的自动化计划。")
	}
	return row, nil
}

func (s *RuntimeService) UpdateWorkflow(ctx context.Context, user *auth.AuthUser, workflowID string, in UpdateWorkflowRequest) (WorkflowItem, error) {
	existing, err := s.assertWorkflowOwnership(ctx, user, workflowID)
	if err != nil {
		return WorkflowItem{}, err
	}

	name := existing.Name
	if in.Name != nil {
		if trimmed := textutil.TruncateRunes(strings.TrimSpace(*in.Name), 120); trimmed != "" {
			name = trimmed
		}
	}

	cronExpr := existing.CronExpr
	if in.CronExpr != nil && strings.TrimSpace(*in.CronExpr) != "" {
		cronExpr = strings.TrimSpace(*in.CronExpr)
	}
	normCron, sched, err := NormalizeCronExpr(cronExpr)
	if err != nil {
		return WorkflowItem{}, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("Cron 表达式无效：%v", err))
	}

	tzName := existing.Timezone
	if in.Timezone != nil && strings.TrimSpace(*in.Timezone) != "" {
		tzName = strings.TrimSpace(*in.Timezone)
	}
	tzName, loc, err := ResolveWorkflowLocation(tzName)
	if err != nil {
		return WorkflowItem{}, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("时区无效：%v", err))
	}

	studentID := existing.StudentID
	if in.StudentID != nil {
		if user.Role == "parent" {
			if strings.TrimSpace(*in.StudentID) == "" {
				return WorkflowItem{}, apierror.BadRequest("VALIDATION_ERROR", "家长定时工作流必须指定绑定的孩子。")
			}
			studentID, err = s.verifyParentChildAccess(ctx, user, in.StudentID)
			if err != nil {
				return WorkflowItem{}, err
			}
		}
	}

	classID := existing.ClassID
	if in.ClassID != nil {
		if strings.TrimSpace(*in.ClassID) == "" {
			classID = nil
		} else {
			classID, err = s.verifyWorkflowClassAccess(ctx, user, in.ClassID)
			if err != nil {
				return WorkflowItem{}, err
			}
		}
	}

	customPrompt := existing.CustomPrompt
	if in.CustomPrompt != nil {
		customPrompt = textutil.TruncateRunes(strings.TrimSpace(*in.CustomPrompt), 1000)
	}

	enabled := existing.Enabled
	if in.Enabled != nil {
		enabled = *in.Enabled
	}

	now := time.Now().UTC()
	// Enforce minimum Cron interval whenever editing cronExpr or keeping/enabling a workflow.
	// Disabling a legacy high-frequency workflow (enabled=false without editing cronExpr) remains allowed.
	cronEdited := in.CronExpr != nil && strings.TrimSpace(*in.CronExpr) != ""
	if enabled || cronEdited {
		_, _, minInterval := s.getWorkflowLimits()
		if err := sched.ValidateMinInterval(minInterval, now, loc); err != nil {
			minMins := max(int(minInterval/time.Minute), 1)
			return WorkflowItem{}, apierror.BadRequest(
				"WORKFLOW_CRON_TOO_FREQUENT",
				fmt.Sprintf("定时执行频率过高：相邻两次触发间隔不得短于 %d 分钟，请先调整为合规周期（%v）。", minMins, err),
			)
		}
	}

	var nextRunAt *time.Time
	if enabled {
		next, err := sched.Next(now, loc)
		if err != nil {
			return WorkflowItem{}, apierror.BadRequest("VALIDATION_ERROR", fmt.Sprintf("无法计算下次执行时间：%v", err))
		}
		nextRunAt = &next
	}

	repo, err := s.requireRepo()
	if err != nil {
		return WorkflowItem{}, err
	}
	reEnabling := enabled && !existing.Enabled
	if reEnabling {
		if err := s.checkActiveWorkflowQuota(ctx, repo, user.SchoolID, user.ID, existing.ID); err != nil {
			return WorkflowItem{}, err
		}
	}
	updated, err := repo.updateWorkflow(ctx, existing.ID, name, normCron, tzName, studentID, classID, customPrompt, enabled, nextRunAt, reEnabling, now)
	if err != nil {
		return WorkflowItem{}, err
	}
	return mapWorkflowRow(*updated), nil
}

func (s *RuntimeService) ToggleWorkflow(ctx context.Context, user *auth.AuthUser, workflowID string, enabled bool) (WorkflowItem, error) {
	return s.UpdateWorkflow(ctx, user, workflowID, UpdateWorkflowRequest{Enabled: &enabled})
}

func (s *RuntimeService) DeleteWorkflow(ctx context.Context, user *auth.AuthUser, workflowID string) error {
	existing, err := s.assertWorkflowOwnership(ctx, user, workflowID)
	if err != nil {
		return err
	}
	repo, err := s.requireRepo()
	if err != nil {
		return err
	}
	return repo.deleteWorkflow(ctx, existing.ID, user.SchoolID, user.ID)
}

func (s *RuntimeService) ListWorkflowRuns(ctx context.Context, user *auth.AuthUser, workflowID string, limit int) ([]WorkflowRunItem, error) {
	existing, err := s.assertWorkflowOwnership(ctx, user, workflowID)
	if err != nil {
		return nil, err
	}
	repo, err := s.requireRepo()
	if err != nil {
		return nil, err
	}
	rows, err := repo.listWorkflowRuns(ctx, existing.ID, limit)
	if err != nil {
		return nil, err
	}
	out := make([]WorkflowRunItem, 0, len(rows))
	for _, r := range rows {
		out = append(out, mapWorkflowRunRow(r))
	}
	return out, nil
}

// TriggerWorkflowNow executes a workflow immediately on demand (manual dry-run / test run),
// reusing TryReserveRunSlot, CreateRun, and ScheduleRunWithSlot.
func (s *RuntimeService) TriggerWorkflowNow(
	ctx context.Context,
	user *auth.AuthUser,
	workflowID string,
	opts RunExecutionOptions,
	releaseGovSlot func(),
) (TriggerWorkflowResponse, error) {
	handedOff := false
	defer func() {
		if !handedOff && releaseGovSlot != nil {
			releaseGovSlot()
		}
	}()

	existing, err := s.assertWorkflowOwnership(ctx, user, workflowID)
	if err != nil {
		return TriggerWorkflowResponse{}, err
	}
	if existing.Role == "parent" {
		if _, err := s.verifyParentChildAccess(ctx, user, existing.StudentID); err != nil {
			return TriggerWorkflowResponse{}, err
		}
	} else if existing.ClassID != nil && strings.TrimSpace(*existing.ClassID) != "" {
		if _, err := s.verifyWorkflowClassAccess(ctx, user, existing.ClassID); err != nil {
			return TriggerWorkflowResponse{}, err
		}
	}
	if err := s.CheckExamAILock(ctx, user); err != nil {
		return TriggerWorkflowResponse{}, err
	}

	releaseRunSlot, slotErr := s.TryReserveRunSlot(user.ID)
	if slotErr != nil {
		return TriggerWorkflowResponse{}, slotErr
	}
	combinedRelease := combineWorkflowSlotReleases(releaseRunSlot, releaseGovSlot)
	handedOff = true

	wfItem := mapWorkflowRow(*existing)
	repo, err := s.requireRepo()
	if err != nil {
		combinedRelease()
		return TriggerWorkflowResponse{}, err
	}

	// 家长每周成长周报在 AISvc 可用时直接调用 GenerateParentWeeklyReport 幂等持久化写入 parent_weekly_reports 并发送温和送达通知。
	if wfItem.TemplateType == TemplateParentWeeklyGrowthBrief &&
		s.services != nil && s.services.AISvc != nil &&
		wfItem.StudentID != nil && strings.TrimSpace(*wfItem.StudentID) != "" {
		defer combinedRelease()
		studentID := strings.TrimSpace(*wfItem.StudentID)
		now := time.Now().UTC()
		wfRunID := "agwfr_" + ai.RandomHex(6)
		wfRunRow, insErr := repo.insertManualWorkflowRun(ctx, workflowRunRow{
			ID:           wfRunID,
			WorkflowID:   existing.ID,
			SchoolID:     user.SchoolID,
			UserID:       user.ID,
			ScheduledFor: now,
			TriggerType:  "manual",
			Status:       "running",
			CreatedAt:    now,
			UpdatedAt:    now,
		})
		if insErr != nil {
			return TriggerWorkflowResponse{}, insErr
		}
		report, genErr := s.executeParentWeeklyReportPersistence(ctx, user, studentID, existing.Timezone)
		completedAt := time.Now().UTC()
		if genErr != nil {
			_, errCode, errMsg := ExtractErrorInfo(genErr)
			if errCode == "" {
				errCode = "WEEKLY_REPORT_GENERATION_FAILED"
			}
			if errMsg == "" {
				errMsg = genErr.Error()
			}
			_ = repo.updateWorkflowRunRecord(ctx, wfRunID, "failed", nil, nil, strPtr(errCode), strPtr(errMsg))
			_ = repo.updateWorkflowLastRun(ctx, existing.ID, completedAt, "failed", nil, nil, strPtr(errMsg))
			return TriggerWorkflowResponse{}, genErr
		}
		_ = repo.updateWorkflowRunRecord(ctx, wfRunID, "completed", nil, nil, nil, nil)
		_ = repo.updateWorkflowLastRun(ctx, existing.ID, completedAt, "completed", nil, nil, nil)
		s.dispatchParentWeeklyReportReadyNotification(ctx, user, studentID, report)
		wfRunRow.Status = "completed"
		wfRunRow.UpdatedAt = completedAt
		if reloaded, relErr := repo.getWorkflowByID(ctx, existing.ID); relErr == nil && reloaded != nil {
			wfItem = mapWorkflowRow(*reloaded)
		}
		return TriggerWorkflowResponse{
			Workflow:    wfItem,
			WorkflowRun: mapWorkflowRunRow(*wfRunRow),
		}, nil
	}

	created, err := s.createRunForWorkflow(ctx, user, wfItem, opts)
	if err != nil {
		combinedRelease()
		return TriggerWorkflowResponse{}, err
	}

	now := time.Now().UTC()
	wfRunID := "agwfr_" + ai.RandomHex(6)
	wfRunRow, err := repo.insertManualWorkflowRun(ctx, workflowRunRow{
		ID:           wfRunID,
		WorkflowID:   existing.ID,
		SchoolID:     user.SchoolID,
		UserID:       user.ID,
		ScheduledFor: now,
		TriggerType:  "manual",
		Status:       "queued",
		SessionID:    &created.Session.ID,
		RunID:        &created.Run.ID,
		CreatedAt:    now,
		UpdatedAt:    now,
	})
	if err != nil {
		combinedRelease()
		return TriggerWorkflowResponse{}, err
	}

	_ = repo.updateWorkflowLastRun(ctx, existing.ID, now, "queued", &created.Run.ID, &created.Session.ID, nil)

	execOpts := opts
	execOpts.AllowFallback = true
	if strings.TrimSpace(execOpts.Endpoint) == "" {
		execOpts.Endpoint = AgentRunEndpointWorkflowManual
	}
	if execOpts.AgentContext == nil {
		execOpts.AgentContext = buildWorkflowAgentContext(wfItem)
	}
	s.ScheduleRunWithSlot(created.Run.ID, user, execOpts, combinedRelease)

	reloaded, err := repo.getWorkflowByID(ctx, existing.ID)
	if err == nil && reloaded != nil {
		wfItem = mapWorkflowRow(*reloaded)
	}

	return TriggerWorkflowResponse{
		Workflow:    wfItem,
		WorkflowRun: mapWorkflowRunRow(*wfRunRow),
		Session:     created.Session,
		Run:         created.Run,
		LastSeq:     created.LastSeq,
	}, nil
}

func (s *RuntimeService) createRunForWorkflow(
	ctx context.Context,
	user *auth.AuthUser,
	wf WorkflowItem,
	opts RunExecutionOptions,
) (CreateRunResponse, error) {
	allowFallback := true
	agentCtx := opts.AgentContext
	if agentCtx == nil {
		agentCtx = buildWorkflowAgentContext(wf)
	}
	return s.CreateRun(ctx, user, CreateRunRequest{
		StudentID:     wf.StudentID,
		Message:       BuildWorkflowPrompt(wf),
		Provider:      string(opts.Provider),
		Model:         opts.Model,
		APIKey:        opts.APIKey,
		BaseURL:       opts.BaseURL,
		Locale:        user.PreferredLocale,
		AllowFallback: &allowFallback,
		MaxSteps:      opts.MaxSteps,
		AgentContext:  agentCtx,
	})
}

func buildWorkflowAgentContext(wf WorkflowItem) *ai.AgentContextPayload {
	ctx := &ai.AgentContextPayload{
		Role:      wf.Role,
		ActiveTab: "agent_workflow",
		TabLabel:  wf.Name,
	}
	if wf.ClassID != nil && strings.TrimSpace(*wf.ClassID) != "" {
		ctx.ClassID = strings.TrimSpace(*wf.ClassID)
	}
	if wf.StudentID != nil && strings.TrimSpace(*wf.StudentID) != "" {
		ctx.StudentID = strings.TrimSpace(*wf.StudentID)
	}
	return ctx
}

func combineWorkflowSlotReleases(fns ...func()) func() {
	return func() {
		for _, fn := range fns {
			if fn != nil {
				fn()
			}
		}
	}
}
