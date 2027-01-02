package agent

import (
	"fmt"
	"maps"
	"strings"
)

const (
	DefaultWriteActionTTLSeconds    = 15 * 60
	DefaultHighRiskActionTTLSeconds = 10 * 60
)

type HitlPolicyDecision struct {
	RequiresConfirmation bool
	EffectiveRiskLevel   RiskLevel
	TTLSeconds           int
	EditableFields       []EditableField
	ImpactSummary        string
	WorkspaceTarget      *WorkspacePrefillTarget
	RefreshDomains       []string
}

var toolEditableFieldWhitelist = map[string][]string{
	"publish_announcement":        {"classId", "titleZh", "titleEn", "bodyZh", "bodyEn", "audience", "priority"},
	"remind_unread_parents":       {"parentIds"},
	"create_class_assignment":     {"classId", "targetClassIds", "titleZh", "titleEn", "descriptionZh", "descriptionEn", "dueAt", "publishAt", "assignmentType", "status", "maxScore"},
	"grade_assignment_submission": {"score", "feedback", "reason"},
	"remind_missing_submissions":  {"studentIds"},
	"record_class_attendance":     {"recordDate", "records", "notifyGuardiansOnAnomaly"},
	"review_leave_request":        {"decision", "reviewerNote"},
	"create_parent_leave_request": {"leaveType", "startDate", "endDate", "reason"},
	"send_home_school_message":        {"body", "subject"},
	"list_and_ack_notifications":      {"markAllRead"},
	"acknowledge_parent_announcement": {"announcementId"},
	"schedule_mistake_review":     {"rating", "elapsedMs"},
	"add_student_mistake":             {"subject", "knowledgePoint", "questionText", "studentAnswer", "correctAnswer", "errorReason", "difficulty", "notes"},
	"create_and_save_lesson_plan":     {"classId", "stage", "gradeLevel", "subject", "topic", "durationMinutes", "objectives", "keyPoints", "difficultPoints", "notes"},
	"collect_questions_to_bank":       {"subjectCode", "difficulty", "gradeLevel", "knowledgePoints"},
	"create_teacher_comment_template": {"category", "content", "isPinned"},
	"update_class_gradebook_weights":  {"weights", "missingCategoryPolicy"},
	"create_timetable_date_override":       {"overrideDate", "overrideType", "startTime", "endTime", "subject", "room", "reason", "handoverNote"},
	"grant_assignment_extensions":          {"studentIds", "extendedDueAt", "waiveLatePenalty", "reason", "recalculateSubmitted"},
	"revoke_assignment_extensions":         {"studentIds"},
	"swap_timetable_date_overrides":        {"slotA", "slotB", "reason"},
	"respond_timetable_override_handover":  {"status", "declineReason"},
	"submit_timetable_override_feedback":   {"postClassProgress", "postClassHomework", "postClassNotes"},
	"award_class_behavior":            {"studentUserIds", "labelZh", "category", "delta", "comment", "notifyParents"},
	"send_batch_parent_messages":      {"subjectTemplate", "bodyTemplate"},
	"release_assignment_grades":       {"releaseNote"},
	"set_submission_grade_release":    {"release"},
	"upsert_gradebook_cell_exempt":    {"excused", "gradeNote", "notify"},
	"restore_recycle_bin_item":        {"entityType", "restoreNote"},
}

var fieldLabels = map[string]string{
	"titleZh":                  "中文标题",
	"titleEn":                  "英文标题",
	"bodyZh":                   "中文正文",
	"bodyEn":                   "英文正文",
	"descriptionZh":            "中文说明",
	"descriptionEn":            "英文说明",
	"body":                     "消息内容",
	"audience":                 "目标受众",
	"priority":                 "优先级",
	"classId":                  "目标班级",
	"targetClassIds":           "多班级目标列表",
	"parentIds":                "提醒家长列表",
	"studentIds":               "催交学生列表",
	"subject":                  "学科 / 主题",
	"dueAt":                    "截止时间",
	"publishAt":                "定时发布时间",
	"assignmentType":           "作业类型",
	"status":                   "发布状态",
	"maxScore":                 "满分分值",
	"score":                    "评分",
	"feedback":                 "评语反馈",
	"message":                  "催交提醒内容",
	"recordDate":               "考勤日期",
	"attendanceDate":           "考勤日期",
	"records":                  "考勤明细",
	"notifyGuardiansOnAnomaly": "异常时通知家长",
	"decision":                 "审批结论",
	"reviewerNote":             "审批备注",
	"reviewNote":               "审批备注",
	"leaveType":                "请假类型",
	"startDate":                "开始日期",
	"endDate":                  "结束日期",
	"reason":                   "请假原因",
	"markAllRead":              "全部标记已读",
	"announcementId":           "学校公告 ID",
	"rating":                   "掌握度评分",
	"elapsedMs":                "复习耗时（毫秒）",
	"knowledgePoint":           "知识点",
	"questionText":             "错题题干",
	"studentAnswer":            "原错误作答",
	"correctAnswer":            "正确思路 / 答案",
	"errorReason":              "错因分析",
	"difficulty":               "难度",
	"notes":                    "复盘笔记",
	"topic":                    "教案课题",
	"stage":                    "学段",
	"gradeLevel":               "年级",
	"durationMinutes":          "课时时长（分钟）",
	"objectives":               "教学目标",
	"keyPoints":             "教学重点",
	"difficultPoints":       "教学难点",
	"subjectCode":           "学科代码",
	"knowledgePoints":       "关联知识点",
	"category":              "评语分类",
	"content":               "评语内容",
	"isPinned":              "是否置顶",
	"weights":               "权重配置",
	"missingCategoryPolicy": "缺失类别策略",
	"overrideDate":          "生效日期",
	"overrideType":          "调代课类型",
	"startTime":             "开始时间",
	"endTime":               "结束时间",
	"room":                  "教室",
	"studentUserIds":        "目标学生列表",
	"labelZh":               "行为标签",
	"delta":                 "积分分值",
	"comment":               "课堂点评",
	"notifyParents":         "通知家长",
	"subjectTemplate":       "群发主题模板",
	"bodyTemplate":          "群发正文模板",
	"releaseNote":           "放分说明备注",
	"release":               "是否公开成绩",
	"excused":               "标记为免评/豁免（EX）",
	"gradeNote":             "免评原因备注",
	"notify":                "是否通知学生",
	"entityType":            "教学资产类型",
	"restoreNote":           "恢复说明备注",
	"extendedDueAt":         "延期后截止时间",
	"waiveLatePenalty":      "免除逾期扣分",
	"recalculateSubmitted":  "重算已交逾期记录",
	"handoverNote":          "代课交接备注",
	"slotA":                 "互换节次 A",
	"slotB":                 "互换节次 B",
	"declineReason":         "拒单原因",
	"postClassProgress":     "课后教学进度",
	"postClassHomework":     "课后作业布置",
	"postClassNotes":        "课堂情况备注",
}

type fieldUIMetadata struct {
	LabelEn         string
	Widget          string
	Group           string
	Placeholder     string
	PlaceholderEn   string
	ItemPlaceholder string
	Step            *float64
}

var fieldUIMetaMap = map[string]fieldUIMetadata{
	"titleZh": {
		LabelEn: "Title (Chinese)", Widget: "text", Group: "basic",
		Placeholder: "请输入中文标题", PlaceholderEn: "Enter Chinese title",
	},
	"titleEn": {
		LabelEn: "Title (English)", Widget: "text", Group: "basic",
		Placeholder: "可选，输入英文标题", PlaceholderEn: "Optional English title",
	},
	"bodyZh": {
		LabelEn: "Body (Chinese)", Widget: "textarea", Group: "content",
		Placeholder: "请输入中文正文内容", PlaceholderEn: "Enter Chinese body content",
	},
	"bodyEn": {
		LabelEn: "Body (English)", Widget: "textarea", Group: "content",
		Placeholder: "可选，输入英文正文", PlaceholderEn: "Optional English body content",
	},
	"descriptionZh": {
		LabelEn: "Instructions (Chinese)", Widget: "textarea", Group: "content",
		Placeholder: "请输入作业要求或说明", PlaceholderEn: "Enter assignment instructions",
	},
	"descriptionEn": {
		LabelEn: "Instructions (English)", Widget: "textarea", Group: "content",
		Placeholder: "可选，输入英文说明", PlaceholderEn: "Optional English instructions",
	},
	"body": {
		LabelEn: "Message Body", Widget: "textarea", Group: "content",
		Placeholder: "请输入家校沟通正文", PlaceholderEn: "Enter message body",
	},
	"announcementId": {
		LabelEn: "Announcement ID", Widget: "text", Group: "basic",
		Placeholder: "请输入待确认回执的学校公告 ID", PlaceholderEn: "Enter school announcement ID to acknowledge",
	},
	"audience": {
		LabelEn: "Audience", Widget: "segmented", Group: "recipients",
	},
	"priority": {
		LabelEn: "Priority", Widget: "segmented", Group: "basic",
	},
	"classId": {
		LabelEn: "Target Class", Widget: "text", Group: "recipients",
		Placeholder: "留空表示全校范围", PlaceholderEn: "Leave empty for school-wide",
	},
	"targetClassIds": {
		LabelEn: "Additional Target Classes", Widget: "tag_list", Group: "recipients",
		Placeholder: "输入班级 ID 后按回车添加", PlaceholderEn: "Enter class ID and press Enter",
		ItemPlaceholder: "输入班级 ID（如 cls_mid_8b）",
	},
	"parentIds": {
		LabelEn: "Parents to Remind", Widget: "tag_list", Group: "recipients",
		Placeholder: "输入家长 ID 后按回车添加", PlaceholderEn: "Enter parent ID and press Enter",
		ItemPlaceholder: "输入家长 ID",
	},
	"studentIds": {
		LabelEn: "Students to Remind", Widget: "tag_list", Group: "recipients",
		Placeholder: "输入学生 ID 后按回车添加", PlaceholderEn: "Enter student ID and press Enter",
		ItemPlaceholder: "输入学生 ID",
	},
	"subject": {
		LabelEn: "Subject / Topic", Widget: "text", Group: "basic",
		Placeholder: "请输入学科或主题", PlaceholderEn: "Enter subject or topic",
	},
	"dueAt": {
		LabelEn: "Due Date & Time", Widget: "datetime", Group: "schedule",
	},
	"publishAt": {
		LabelEn: "Scheduled Publish Time", Widget: "datetime", Group: "schedule",
	},
	"assignmentType": {
		LabelEn: "Assignment Type", Widget: "segmented", Group: "basic",
	},
	"status": {
		LabelEn: "Publish Status", Widget: "segmented", Group: "basic",
	},
	"maxScore": {
		LabelEn: "Max Score", Widget: "number", Group: "details", Step: new(1.0),
	},
	"score": {
		LabelEn: "Score", Widget: "number", Group: "basic", Step: new(0.5),
	},
	"feedback": {
		LabelEn: "Grading Feedback", Widget: "textarea", Group: "content",
		Placeholder: "请输入鼓励性评语或订正建议", PlaceholderEn: "Enter grading feedback",
	},
	"message": {
		LabelEn: "Reminder Message", Widget: "textarea", Group: "content",
		Placeholder: "请输入温和的催交提醒内容", PlaceholderEn: "Enter reminder message",
	},
	"recordDate": {
		LabelEn: "Attendance Date", Widget: "date", Group: "schedule",
	},
	"attendanceDate": {
		LabelEn: "Attendance Date", Widget: "date", Group: "schedule",
	},
	"records": {
		LabelEn: "Attendance Records", Widget: "attendance_records", Group: "content",
		ItemPlaceholder: "输入学生 ID",
	},
	"notifyGuardiansOnAnomaly": {
		LabelEn: "Notify Guardians on Anomaly", Widget: "boolean", Group: "recipients",
	},
	"decision": {
		LabelEn: "Approval Decision", Widget: "segmented", Group: "basic",
	},
	"reviewerNote": {
		LabelEn: "Reviewer Note", Widget: "textarea", Group: "content",
		Placeholder: "可选，填写审批意见或备注", PlaceholderEn: "Optional approval note",
	},
	"reviewNote": {
		LabelEn: "Reviewer Note", Widget: "textarea", Group: "content",
		Placeholder: "可选，填写审批意见或备注", PlaceholderEn: "Optional approval note",
	},
	"leaveType": {
		LabelEn: "Leave Type", Widget: "segmented", Group: "basic",
	},
	"startDate": {
		LabelEn: "Start Date", Widget: "date", Group: "schedule",
	},
	"endDate": {
		LabelEn: "End Date", Widget: "date", Group: "schedule",
	},
	"reason": {
		LabelEn: "Leave Reason", Widget: "textarea", Group: "content",
		Placeholder: "请简述请假原因", PlaceholderEn: "Describe the reason for leave",
	},
	"markAllRead": {
		LabelEn: "Mark All as Read", Widget: "boolean", Group: "basic",
	},
	"rating": {
		LabelEn: "Mastery Rating", Widget: "segmented", Group: "basic",
	},
	"elapsedMs": {
		LabelEn: "Review Duration (ms)", Widget: "number", Group: "details", Step: new(1000.0),
	},
	"knowledgePoint": {
		LabelEn: "Knowledge Point", Widget: "text", Group: "basic",
		Placeholder: "请输入关联知识点", PlaceholderEn: "Enter knowledge point",
	},
	"questionText": {
		LabelEn: "Question Text", Widget: "textarea", Group: "content",
		Placeholder: "请输入错题题干", PlaceholderEn: "Enter question stem",
	},
	"studentAnswer": {
		LabelEn: "Original Answer", Widget: "textarea", Group: "content",
		Placeholder: "可选，记录原错误作答", PlaceholderEn: "Optional original answer",
	},
	"correctAnswer": {
		LabelEn: "Correct Solution / Answer", Widget: "textarea", Group: "content",
		Placeholder: "可选，记录正确思路或答案", PlaceholderEn: "Optional correct solution",
	},
	"errorReason": {
		LabelEn: "Error Analysis", Widget: "textarea", Group: "details",
		Placeholder: "可选，归类错因与反思", PlaceholderEn: "Optional error analysis",
	},
	"difficulty": {
		LabelEn: "Difficulty", Widget: "segmented", Group: "details",
	},
	"notes": {
		LabelEn: "Notes", Widget: "textarea", Group: "details",
		Placeholder: "可选，补充备注与反思", PlaceholderEn: "Optional notes",
	},
	"topic": {
		LabelEn: "Lesson Topic", Widget: "text", Group: "basic",
		Placeholder: "请输入教案课题名称", PlaceholderEn: "Enter lesson topic",
	},
	"stage": {
		LabelEn: "Education Stage", Widget: "segmented", Group: "basic",
	},
	"gradeLevel": {
		LabelEn: "Grade Level", Widget: "number", Group: "basic", Step: new(1.0),
	},
	"durationMinutes": {
		LabelEn: "Duration (Minutes)", Widget: "number", Group: "schedule", Step: new(5.0),
	},
	"objectives": {
		LabelEn: "Learning Objectives", Widget: "tag_list", Group: "content",
		ItemPlaceholder: "添加一条教学目标（如：掌握一次函数图像性质）",
	},
	"keyPoints": {
		LabelEn: "Key Points", Widget: "tag_list", Group: "content",
		ItemPlaceholder: "添加一条教学重点",
	},
	"difficultPoints": {
		LabelEn: "Difficult Points", Widget: "tag_list", Group: "content",
		ItemPlaceholder: "添加一条教学难点",
	},
	"subjectCode": {
		LabelEn: "Subject Code", Widget: "text", Group: "basic",
		Placeholder: "例如 math、english", PlaceholderEn: "e.g. math, english",
	},
	"knowledgePoints": {
		LabelEn: "Knowledge Points", Widget: "tag_list", Group: "content",
		ItemPlaceholder: "添加关联知识点",
	},
	"category": {
		LabelEn: "Template Category", Widget: "text", Group: "basic",
		Placeholder: "如 praise、correction、general", PlaceholderEn: "e.g. praise, correction, general",
	},
	"content": {
		LabelEn: "Comment Content", Widget: "textarea", Group: "content",
		Placeholder: "请输入高频评语内容", PlaceholderEn: "Enter comment template content",
	},
	"isPinned": {
		LabelEn: "Pin Template", Widget: "boolean", Group: "basic",
	},
	"weights": {
		LabelEn: "Category Weights", Widget: "gradebook_weights", Group: "content",
		Placeholder: "设置各类别权重百分比，总和须等于 100%", PlaceholderEn: "Configure category weights summing to 100%",
	},
	"missingCategoryPolicy": {
		LabelEn: "Missing Category Policy", Widget: "segmented", Group: "details",
	},
	"overrideDate": {
		LabelEn: "Override Date", Widget: "date", Group: "schedule",
	},
	"overrideType": {
		LabelEn: "Override Type", Widget: "segmented", Group: "basic",
	},
	"startTime": {
		LabelEn: "Start Time", Widget: "text", Group: "schedule",
		Placeholder: "HH:MM（如 08:00）", PlaceholderEn: "HH:MM (e.g. 08:00)",
	},
	"endTime": {
		LabelEn: "End Time", Widget: "text", Group: "schedule",
		Placeholder: "HH:MM（如 08:45）", PlaceholderEn: "HH:MM (e.g. 08:45)",
	},
	"room": {
		LabelEn: "Room", Widget: "text", Group: "details",
		Placeholder: "如 教学楼 302", PlaceholderEn: "e.g. Room 302",
	},
	"studentUserIds": {
		LabelEn: "Target Students", Widget: "tag_list", Group: "recipients",
		Placeholder: "输入学生 ID 后按回车添加", PlaceholderEn: "Enter student ID and press Enter",
	},
	"labelZh": {
		LabelEn: "Behavior Label", Widget: "text", Group: "basic",
		Placeholder: "如 积极发言、作业工整", PlaceholderEn: "e.g. Active participation",
	},
	"delta": {
		LabelEn: "Points Delta", Widget: "number", Group: "basic", Step: new(1.0),
	},
	"comment": {
		LabelEn: "Comment", Widget: "textarea", Group: "content",
		Placeholder: "可选，输入课堂点评说明", PlaceholderEn: "Optional classroom comment",
	},
	"notifyParents": {
		LabelEn: "Notify Parents", Widget: "boolean", Group: "recipients",
	},
	"subjectTemplate": {
		LabelEn: "Subject Template", Widget: "text", Group: "basic",
		Placeholder: "支持 {{studentName}}、{{parentName}}、{{className}}", PlaceholderEn: "Supports {{studentName}}, {{parentName}}, {{className}}",
	},
	"bodyTemplate": {
		LabelEn: "Body Template", Widget: "textarea", Group: "content",
		Placeholder: "支持 {{parentName}}、{{studentName}}、{{className}}", PlaceholderEn: "Supports {{parentName}}, {{studentName}}, {{className}}",
	},
	"releaseNote": {
		LabelEn: "Release Note", Widget: "textarea", Group: "details",
		Placeholder: "可选，填写本次放分的说明备注", PlaceholderEn: "Optional note for grade release",
	},
	"release": {
		LabelEn: "Release Grade to Student & Parent", Widget: "boolean", Group: "basic",
	},
	"excused": {
		LabelEn: "Mark as Excused (EX)", Widget: "boolean", Group: "basic",
	},
	"gradeNote": {
		LabelEn: "Exemption Note", Widget: "textarea", Group: "details",
		Placeholder: "可选，填写免评/豁免原因（如病假、公假）", PlaceholderEn: "Optional note for exemption",
	},
	"notify": {
		LabelEn: "Notify Student", Widget: "boolean", Group: "recipients",
	},
	"entityType": {
		LabelEn: "Asset Type", Widget: "segmented", Group: "basic",
	},
	"restoreNote": {
		LabelEn: "Restore Note", Widget: "textarea", Group: "details",
		Placeholder: "可选，填写恢复教学资产的原因说明", PlaceholderEn: "Optional note for restoring asset",
	},
	"extendedDueAt": {
		LabelEn: "Extended Due Date & Time", Widget: "datetime", Group: "schedule",
	},
	"waiveLatePenalty": {
		LabelEn: "Waive Late Penalty", Widget: "boolean", Group: "details",
	},
	"recalculateSubmitted": {
		LabelEn: "Recalculate Submitted Late Records", Widget: "boolean", Group: "details",
	},
	"handoverNote": {
		LabelEn: "Handover Note", Widget: "textarea", Group: "content",
		Placeholder: "可选，填写代课交接进度与注意事项", PlaceholderEn: "Optional handover note for substitute teacher",
	},
	"slotA": {
		LabelEn: "Swap Slot A", Widget: "json", Group: "schedule",
	},
	"slotB": {
		LabelEn: "Swap Slot B", Widget: "json", Group: "schedule",
	},
	"declineReason": {
		LabelEn: "Decline Reason", Widget: "textarea", Group: "content",
		Placeholder: "拒单时建议说明原因，便于教务尽快改派", PlaceholderEn: "Optional reason for declining substitute handover",
	},
	"postClassProgress": {
		LabelEn: "Post-Class Progress", Widget: "textarea", Group: "content",
		Placeholder: "请填写本节实际完成的教学进度", PlaceholderEn: "Enter teaching progress completed in class",
	},
	"postClassHomework": {
		LabelEn: "Post-Class Homework", Widget: "textarea", Group: "content",
		Placeholder: "可选，填写本节布置的作业内容", PlaceholderEn: "Optional homework assigned in class",
	},
	"postClassNotes": {
		LabelEn: "Classroom Notes", Widget: "textarea", Group: "details",
		Placeholder: "可选，填写学生课堂表现与需要跟进事项", PlaceholderEn: "Optional classroom notes for the original teacher",
	},
}

var fieldEnumLabelsMap = map[string]map[string]LocalizedOptionLabel{
	"audience": {
		"all":      {Zh: "全员", En: "All"},
		"teachers": {Zh: "教师", En: "Teachers"},
		"students": {Zh: "学生", En: "Students"},
		"parents":  {Zh: "家长", En: "Parents"},
	},
	"priority": {
		"normal":    {Zh: "普通", En: "Normal"},
		"important": {Zh: "重要", En: "Important"},
		"urgent":    {Zh: "紧急", En: "Urgent"},
	},
	"assignmentType": {
		"homework": {Zh: "课后作业", En: "Homework"},
		"quiz":     {Zh: "随堂测验", En: "Quiz"},
	},
	"status": {
		"draft":     {Zh: "草稿", En: "Draft"},
		"published": {Zh: "立即发布", En: "Published"},
		"closed":    {Zh: "已截止", En: "Closed"},
		"accepted":  {Zh: "确认接单", En: "Accept"},
		"declined":  {Zh: "婉拒代课", En: "Decline"},
	},
	"decision": {
		"approved": {Zh: "批准", En: "Approve"},
		"rejected": {Zh: "驳回", En: "Reject"},
	},
	"leaveType": {
		"sick":     {Zh: "病假", En: "Sick Leave"},
		"personal": {Zh: "事假", En: "Personal Leave"},
	},
	"rating": {
		"1": {Zh: "重来", En: "Again"},
		"2": {Zh: "困难", En: "Hard"},
		"3": {Zh: "良好", En: "Good"},
		"4": {Zh: "简单", En: "Easy"},
	},
	"difficulty": {
		"easy":   {Zh: "基础", En: "Easy"},
		"medium": {Zh: "中等", En: "Medium"},
		"hard":   {Zh: "拔高", En: "Hard"},
	},
	"stage": {
		"elementary": {Zh: "小学", En: "Elementary"},
		"middle":     {Zh: "初中", En: "Middle School"},
		"high":       {Zh: "高中", En: "High School"},
	},
	"missingCategoryPolicy": {
		"normalize": {Zh: "按已有类别归一化", En: "Normalize Remaining"},
		"zero":      {Zh: "缺失按 0 分计入", En: "Count Missing as Zero"},
	},
	"overrideType": {
		"substitute": {Zh: "临时代课", En: "Substitute"},
		"reschedule": {Zh: "临时调课", En: "Reschedule"},
		"cancelled":  {Zh: "临时停课", En: "Cancelled"},
	},
	"category": {
		"positive":   {Zh: "表扬加分", En: "Positive"},
		"needs_work": {Zh: "待改进", En: "Needs Work"},
	},
	"latePolicy": {
		"allow":  {Zh: "允许补交", En: "Allow Late"},
		"block":  {Zh: "截止后禁止", En: "Block Late"},
		"window": {Zh: "宽限窗口内补交", En: "Grace Window"},
		"deduct": {Zh: "逾期扣分", En: "Late Deduction"},
	},
	"entityType": {
		"assignment":        {Zh: "作业", En: "Assignment"},
		"lesson_plan":       {Zh: "教案", En: "Lesson Plan"},
		"announcement":      {Zh: "公告", En: "Announcement"},
		"textbook_document": {Zh: "教材/课件", En: "Courseware"},
	},
}

var toolWorkspacePrefillTargets = map[string]WorkspacePrefillTarget{
	"create_and_save_lesson_plan": {
		Tab: "lesson-prep", FormKey: "lesson_plan",
		LabelZh: "备课室教案表单", LabelEn: "Lesson Prep Form", SupportsDraft: true,
	},
	"create_class_assignment": {
		Tab: "grading", FormKey: "assignment",
		LabelZh: "作业发布表单", LabelEn: "Assignment Form", SupportsDraft: true,
	},
	"publish_announcement": {
		Tab: "admin", FormKey: "announcement",
		LabelZh: "公告发布表单", LabelEn: "Announcement Form", SupportsDraft: true,
	},
	"record_class_attendance": {
		Tab: "classes", FormKey: "attendance",
		LabelZh: "班级考勤录入", LabelEn: "Class Attendance Form", SupportsDraft: true,
	},
	"create_parent_leave_request": {
		Tab: "attendance", FormKey: "leave_request",
		LabelZh: "请假申请表单", LabelEn: "Leave Request Form", SupportsDraft: true,
	},
	"review_leave_request": {
		Tab: "classes", FormKey: "leave_review",
		LabelZh: "请假审批工作区", LabelEn: "Leave Review Panel", SupportsDraft: true,
	},
	"send_home_school_message": {
		Tab: "messages", FormKey: "home_school_message",
		LabelZh: "家校消息草稿", LabelEn: "Home-School Message", SupportsDraft: true,
	},
	"add_student_mistake": {
		Tab: "mistakes", FormKey: "student_mistake",
		LabelZh: "错题本录入", LabelEn: "Mistake Notebook Form", SupportsDraft: true,
	},
	"collect_questions_to_bank": {
		Tab: "grading", FormKey: "question_bank_collect",
		LabelZh: "校本题库收录", LabelEn: "School Question Bank", SupportsDraft: true,
	},
	"create_teacher_comment_template": {
		Tab: "grading", FormKey: "comment_template",
		LabelZh: "高频评语模板库", LabelEn: "Comment Templates", SupportsDraft: true,
	},
	"update_class_gradebook_weights": {
		Tab: "gradebook", FormKey: "gradebook_weights",
		LabelZh: "成绩册权重配置", LabelEn: "Gradebook Weights", SupportsDraft: true,
	},
	"acknowledge_parent_announcement": {
		Tab: "attendance", FormKey: "announcement_ack",
		LabelZh: "学校公告回执", LabelEn: "Announcement Receipt", SupportsDraft: true,
	},
}

// toolWorkspaceRefreshDomains is the single source of truth mapping every HITL write tool
// to the frontend workspace refresh domains that should silently reload upon execution.
var toolWorkspaceRefreshDomains = map[string][]string{
	"publish_announcement":            {"announcements"},
	"remind_unread_parents":           {"announcements"},
	"acknowledge_parent_announcement": {"announcements"},
	"create_class_assignment":         {"assignments"},
	"grade_assignment_submission":     {"assignments"},
	"remind_missing_submissions":      {"assignments"},
	"record_class_attendance":         {"attendance", "leaves"},
	"review_leave_request":            {"attendance", "leaves"},
	"create_parent_leave_request":     {"attendance", "leaves"},
	"create_timetable_date_override":      {"attendance", "leaves"},
	"grant_assignment_extensions":         {"assignments", "gradebook"},
	"revoke_assignment_extensions":        {"assignments", "gradebook"},
	"swap_timetable_date_overrides":       {"attendance", "leaves"},
	"respond_timetable_override_handover": {"attendance", "leaves"},
	"submit_timetable_override_feedback":  {"attendance", "leaves"},
	"send_home_school_message":        {"messages"},
	"send_batch_parent_messages":      {"messages"},
	"list_and_ack_notifications":      {"notifications"},
	"schedule_mistake_review":         {"mistakes"},
	"add_student_mistake":             {"mistakes"},
	"create_and_save_lesson_plan":     {"lesson_plans"},
	"collect_questions_to_bank":       {"question_bank"},
	"create_teacher_comment_template": {"comment_templates"},
	"update_class_gradebook_weights":  {"gradebook"},
	"award_class_behavior":            {"behavior"},
	"release_assignment_grades":       {"assignments", "gradebook"},
	"set_submission_grade_release":    {"assignments", "gradebook"},
	"upsert_gradebook_cell_exempt":    {"gradebook", "assignments"},
	"restore_recycle_bin_item":        {"assignments", "lesson_plans", "announcements", "recycle_bin"},
}

// BuildWorkspaceRefreshDomains returns a copy of the workspace refresh domains
// associated with the given HITL write tool, or nil if none are declared.
func BuildWorkspaceRefreshDomains(toolName string) []string {
	domains, ok := toolWorkspaceRefreshDomains[strings.TrimSpace(toolName)]
	if !ok || len(domains) == 0 {
		return nil
	}
	copied := make([]string, len(domains))
	copy(copied, domains)
	return copied
}

// BuildWorkspacePrefillTarget returns optional main-workspace prefill target metadata
// for write tools that can be handed off to a full workspace form as a draft.
func BuildWorkspacePrefillTarget(toolName string) *WorkspacePrefillTarget {
	target, ok := toolWorkspacePrefillTargets[toolName]
	if !ok {
		return nil
	}
	copied := target
	return &copied
}

func mapSchemaType(s *JSONSchema) string {
	if s == nil {
		return "string"
	}
	switch s.Type {
	case "string", "number", "integer", "boolean", "array", "object":
		return s.Type
	default:
		return "string"
	}
}

func BuildEditableFields(tool *ToolDefinition) []EditableField {
	props := tool.InputSchema.Properties
	reqSet := make(map[string]bool, len(tool.InputSchema.Required))
	for _, r := range tool.InputSchema.Required {
		reqSet[r] = true
	}

	var allowedNames []string
	if wl, ok := toolEditableFieldWhitelist[tool.Name]; ok {
		for _, name := range wl {
			if _, exists := props[name]; exists {
				allowedNames = append(allowedNames, name)
			}
		}
	} else {
		for name := range props {
			if !strings.HasSuffix(name, "Id") && !strings.HasSuffix(name, "Ids") && name != "id" {
				allowedNames = append(allowedNames, name)
			}
		}
	}

	fields := make([]EditableField, 0, len(allowedNames))
	for _, name := range allowedNames {
		prop := props[name]
		label := fieldLabels[name]
		if label == "" && prop != nil && prop.Description != "" {
			label = prop.Description
		}
		if label == "" {
			label = name
		}
		ef := EditableField{
			Name:     name,
			Label:    label,
			Type:     mapSchemaType(prop),
			Required: reqSet[name],
		}
		if prop != nil {
			if len(prop.Enum) > 0 {
				ef.Enum = prop.Enum
			}
			ef.Description = prop.Description
			if prop.Minimum != nil {
				ef.Min = prop.Minimum
			}
			if prop.Maximum != nil {
				ef.Max = prop.Maximum
			}
		}
		if meta, ok := fieldUIMetaMap[name]; ok {
			ef.LabelEn = meta.LabelEn
			ef.Widget = meta.Widget
			ef.Group = meta.Group
			ef.Placeholder = meta.Placeholder
			ef.PlaceholderEn = meta.PlaceholderEn
			ef.ItemPlaceholder = meta.ItemPlaceholder
			if meta.Step != nil {
				ef.Step = meta.Step
			}
		}
		if tool.Name == "grade_assignment_submission" && name == "reason" {
			ef.Label = "打回订正原因"
			ef.LabelEn = "Return Reason"
			ef.Placeholder = "可选，填写退回订正的具体原因"
			ef.PlaceholderEn = "Optional reason for returning the submission"
		} else if tool.Name == "grant_assignment_extensions" && name == "studentIds" {
			ef.Label = "延期学生列表"
			ef.LabelEn = "Students to Extend"
		} else if tool.Name == "grant_assignment_extensions" && name == "reason" {
			ef.Label = "延期原因"
			ef.LabelEn = "Extension Reason"
			ef.Placeholder = "可选，填写个性化延期原因（如病假、竞赛外出）"
			ef.PlaceholderEn = "Optional reason for due date extension"
		} else if tool.Name == "revoke_assignment_extensions" && name == "studentIds" {
			ef.Label = "撤销延期学生列表"
			ef.LabelEn = "Students to Revoke"
		} else if tool.Name == "create_timetable_date_override" && name == "reason" {
			ef.Label = "调代课原因"
			ef.LabelEn = "Override Reason"
			ef.Placeholder = "可选，填写临时调课、代课或停课原因"
			ef.PlaceholderEn = "Optional reason for timetable override"
		} else if tool.Name == "swap_timetable_date_overrides" && name == "reason" {
			ef.Label = "调课互换原因"
			ef.LabelEn = "Swap Reason"
			ef.Placeholder = "可选，填写双师互换调课原因"
			ef.PlaceholderEn = "Optional reason for swapping timetable slots"
		} else if tool.Name == "respond_timetable_override_handover" && name == "status" {
			ef.Label = "交接回执"
			ef.LabelEn = "Handover Response"
		}
		if ef.Widget == "" {
			switch ef.Type {
			case "boolean":
				ef.Widget = "boolean"
			case "number", "integer":
				ef.Widget = "number"
			case "array":
				if prop != nil && prop.Items != nil && prop.Items.Type == "string" {
					ef.Widget = "tag_list"
				}
			case "object":
				ef.Widget = "json"
			default:
				if len(ef.Enum) > 0 {
					if len(ef.Enum) <= 4 {
						ef.Widget = "segmented"
					} else {
						ef.Widget = "select"
					}
				} else {
					ef.Widget = "text"
				}
			}
		}
		if len(ef.Enum) > 0 {
			if labels, ok := fieldEnumLabelsMap[name]; ok {
				cloned := make(map[string]LocalizedOptionLabel, len(ef.Enum))
				for _, opt := range ef.Enum {
					key := fmt.Sprintf("%v", opt)
					if lbl, exists := labels[key]; exists {
						cloned[key] = lbl
					}
				}
				if len(cloned) > 0 {
					ef.EnumLabels = cloned
				}
			}
		}
		fields = append(fields, ef)
	}
	return fields
}

func BuildImpactSummary(tool *ToolDefinition, args map[string]any, effectiveRisk RiskLevel) string {
	riskTag := "【写操作需确认】"
	if effectiveRisk == RiskHighRisk {
		riskTag = "【高风险写操作】"
	}

	switch tool.Name {
	case "publish_announcement":
		scope := "全校师生及家长"
		if cid, ok := args["classId"].(string); ok && strings.TrimSpace(cid) != "" {
			scope = "班级 " + cid
		}
		title := "未命名公告"
		if t, ok := args["titleZh"].(string); ok && strings.TrimSpace(t) != "" {
			title = t
		} else if t, ok := args["titleEn"].(string); ok && strings.TrimSpace(t) != "" {
			title = t
		}
		return fmt.Sprintf("%s将向%s发布公告《%s》并推送站内通知，确认前不会写入数据库或发送通知。", riskTag, scope, title)
	case "create_class_assignment":
		title := "未命名作业"
		if t, ok := args["titleZh"].(string); ok && strings.TrimSpace(t) != "" {
			title = t
		}
		cid := "指定班级"
		if c, ok := args["classId"].(string); ok && strings.TrimSpace(c) != "" {
			cid = c
		}
		return fmt.Sprintf("%s将在班级 %s 创建作业《%s》并通知班级学生，确认前不会落库。", riskTag, cid, title)
	case "grade_assignment_submission":
		subID := "指定提交"
		if s, ok := args["submissionId"].(string); ok && strings.TrimSpace(s) != "" {
			subID = s
		}
		scoreText := "待定分数"
		if sc, ok := args["score"]; ok && sc != nil {
			scoreText = fmt.Sprintf("%v 分", sc)
		}
		return fmt.Sprintf("%s将为作业提交 %s 录入成绩（%s）并更新学生成绩通知。", riskTag, subID, scoreText)
	case "remind_missing_submissions", "remind_unread_parents":
		return fmt.Sprintf("%s将批量向未完成或未读家长/学生发送站内催办提醒，确认前不会触发外发消息。", riskTag)
	case "record_class_attendance":
		count := 0
		if recs, ok := toAnySlice(args["records"]); ok {
			count = len(recs)
		}
		notify := "不自动外发家长通知"
		if b, _ := args["notifyGuardiansOnAnomaly"].(bool); b {
			notify = "并向异常学生家长发送通知"
		}
		return fmt.Sprintf("%s将批量写入 %d 条班级考勤记录（%s），确认前不会修改考勤表。", riskTag, count, notify)
	case "review_leave_request":
		decision := "审批"
		if d, _ := args["decision"].(string); d == "approved" {
			decision = "批准"
		} else if d == "rejected" {
			decision = "驳回"
		}
		reqID := "指定请假单"
		if id, ok := args["requestId"].(string); ok && id != "" {
			reqID = id
		}
		return fmt.Sprintf("%s将%s请假申请 %s；若批准将同步覆盖对应日期考勤为请假并通知家长。", riskTag, decision, reqID)
	case "create_parent_leave_request":
		start, _ := args["startDate"].(string)
		end, _ := args["endDate"].(string)
		rangeStr := start
		if end != "" {
			rangeStr += " 至 " + end
		}
		return fmt.Sprintf("%s将提交学生请假申请（%s）并通知班主任审批。", riskTag, rangeStr)
	case "send_home_school_message":
		return fmt.Sprintf("%s将向家校沟通会话发送正式消息并推送站内提醒，确认前不会发出。", riskTag)
	case "acknowledge_parent_announcement":
		annID := "指定学校公告"
		if id, ok := args["announcementId"].(string); ok && strings.TrimSpace(id) != "" {
			annID = strings.TrimSpace(id)
		}
		return fmt.Sprintf("%s将提交学校公告 %s 的家长已读回执并记录确认时间，确认前不会写入回执状态。", riskTag, annID)
	case "add_student_mistake":
		subj, _ := args["subject"].(string)
		kp, _ := args["knowledgePoint"].(string)
		return fmt.Sprintf("%s将把「%s · %s」录入个人错题本并加入 FSRS 复习队列，确认前不会写入数据库。", riskTag, subj, kp)
	case "create_and_save_lesson_plan":
		subj, _ := args["subject"].(string)
		topic, _ := args["topic"].(string)
		if strings.TrimSpace(topic) == "" {
			topic = "未命名课题"
		}
		return fmt.Sprintf("%s将保存 %s 教案《%s》到备课室，确认前不会写入数据库。", riskTag, subj, topic)
	case "collect_questions_to_bank":
		aid, _ := args["assignmentId"].(string)
		return fmt.Sprintf("%s将把作业 %s 中的题目批量沉淀至本校校本题库，确认前不会写入数据库。", riskTag, aid)
	case "create_teacher_comment_template":
		cat, _ := args["category"].(string)
		if strings.TrimSpace(cat) == "" {
			cat = "general"
		}
		return fmt.Sprintf("%s将在个人评语库中新增一条「%s」分类评语模板，确认前不会落库。", riskTag, cat)
	case "update_class_gradebook_weights":
		cid, _ := args["classId"].(string)
		return fmt.Sprintf("%s将更新班级 %s 的成绩册加权配置并影响加权总分计算，确认前不会修改配置。", riskTag, cid)
	case "create_timetable_date_override":
		cid, _ := args["classId"].(string)
		ovDate, _ := args["overrideDate"].(string)
		ovType := formatOverrideTypeLabel(strArg(args, "overrideType"))
		return fmt.Sprintf("%s将为班级 %s 在 %s 创建「%s」单日课表覆盖并向学生及家长推送课表变更通知，确认前不会写入。", riskTag, cid, ovDate, ovType)
	case "award_class_behavior":
		cid, _ := args["classId"].(string)
		count := len(strSliceArg(args, "studentUserIds"))
		return fmt.Sprintf("%s将为班级 %s 的 %d 名学生登记课堂行为积分并按设置通知家长，确认前不会写入。", riskTag, cid, count)
	case "send_batch_parent_messages":
		cid, _ := args["classId"].(string)
		count := 0
		if recips, ok := toAnySlice(args["recipients"]); ok {
			count = len(recips)
		}
		if count > 0 {
			return fmt.Sprintf("%s将向班级 %s 的 %d 位家长批量发送个性化私信（受确认令牌幂等键保护），确认前不会投递。", riskTag, cid, count)
		}
		return fmt.Sprintf("%s将向班级 %s 的目标家长群体批量发送个性化私信（受确认令牌幂等键保护），确认前不会投递。", riskTag, cid)
	case "release_assignment_grades":
		aid := fallbackText(strArg(args, "assignmentId"), "指定作业")
		return fmt.Sprintf("%s将对作业 %s 下全部已批改但未公开的成绩执行统一放分，并向学生与家长推送成绩通知，确认前不会公开。", riskTag, aid)
	case "set_submission_grade_release":
		subID := fallbackText(strArg(args, "submissionId"), "指定提交")
		if boolArg(args, "release", true) {
			return fmt.Sprintf("%s将单独公开作业提交 %s 的批改成绩并通知学生与家长，确认前不会修改放分状态。", riskTag, subID)
		}
		return fmt.Sprintf("%s将重新隐藏作业提交 %s 的批改成绩（恢复为草稿态），确认前不会修改放分状态。", riskTag, subID)
	case "upsert_gradebook_cell_exempt":
		cid := fallbackText(strArg(args, "classId"), "指定班级")
		sid := fallbackText(strArg(args, "studentId"), "指定学生")
		aid := fallbackText(strArg(args, "assignmentId"), "指定作业")
		if boolArg(args, "excused", true) {
			return fmt.Sprintf("%s将在班级 %s 成绩册中把学生 %s 的作业 %s 标记为免评/豁免（EX），确认前不会修改成绩册。", riskTag, cid, sid, aid)
		}
		return fmt.Sprintf("%s将在班级 %s 成绩册中取消学生 %s 作业 %s 的免评状态并恢复待评，确认前不会修改成绩册。", riskTag, cid, sid, aid)
	case "restore_recycle_bin_item":
		label := formatRecycleEntityTypeLabel(strArg(args, "entityType"))
		id := fallbackText(strArg(args, "id"), "指定条目")
		return fmt.Sprintf("%s将从教学资产回收站恢复%s记录（%s），使其重新在工作区可见，确认前不会写入数据库。", riskTag, label, id)
	case "grant_assignment_extensions":
		aid := fallbackText(strArg(args, "assignmentId"), "指定作业")
		count := len(strSliceArg(args, "studentIds"))
		extDue := fallbackText(strArg(args, "extendedDueAt"), "指定时间")
		return fmt.Sprintf("%s将为作业 %s 下 %d 名学生延长个人截止时间至 %s 并发送温和通知，确认前不会落库。", riskTag, aid, count, extDue)
	case "revoke_assignment_extensions":
		aid := fallbackText(strArg(args, "assignmentId"), "指定作业")
		count := len(strSliceArg(args, "studentIds"))
		return fmt.Sprintf("%s将撤销作业 %s 下 %d 名学生的个人延期设置并恢复全局截止时间（不会改写已评分成绩），确认前不会落库。", riskTag, aid, count)
	case "swap_timetable_date_overrides":
		return fmt.Sprintf("%s将在单事务内原子互换两节已排课程并写入成对临时调课记录及通知师生家长，确认前不会落库。", riskTag)
	case "respond_timetable_override_handover":
		ovID := fallbackText(strArg(args, "overrideId"), "指定代课记录")
		st := "确认接单"
		if strings.EqualFold(strArg(args, "status"), "declined") {
			st = "婉拒代课"
		}
		return fmt.Sprintf("%s将对代课记录 %s 提交「%s」交接回执并通知原任课教师，确认前不会落库。", riskTag, ovID, st)
	case "submit_timetable_override_feedback":
		ovID := fallbackText(strArg(args, "overrideId"), "指定代课记录")
		return fmt.Sprintf("%s将为代课记录 %s 提交课后教学进度与作业反馈并通知原任课教师，确认前不会落库。", riskTag, ovID)
	default:
		return fmt.Sprintf("%s将执行工具 %s 并修改业务数据，请核对参数后确认执行。", riskTag, tool.Name)
	}
}

func EvaluateHitlPolicy(tool *ToolDefinition, args map[string]any) HitlPolicyDecision {
	if tool.RiskLevel == RiskRead && !tool.RequiresConfirmation {
		return HitlPolicyDecision{
			RequiresConfirmation: false,
			EffectiveRiskLevel:   RiskRead,
		}
	}

	// list_and_ack_notifications is read-only when neither markAllRead nor ackNotificationId is provided
	if tool.Name == "list_and_ack_notifications" {
		markAll, _ := args["markAllRead"].(bool)
		ackID, _ := args["ackNotificationId"].(string)
		if !markAll && strings.TrimSpace(ackID) == "" {
			return HitlPolicyDecision{
				RequiresConfirmation: false,
				EffectiveRiskLevel:   RiskRead,
			}
		}
	}

	// record_class_attendance is read-only when records is empty/omitted
	if tool.Name == "record_class_attendance" {
		if recs, ok := toAnySlice(args["records"]); !ok || len(recs) == 0 {
			return HitlPolicyDecision{
				RequiresConfirmation: false,
				EffectiveRiskLevel:   RiskRead,
			}
		}
	}

	effectiveRisk := tool.RiskLevel
	if tool.Name == "publish_announcement" {
		cid, _ := args["classId"].(string)
		if strings.TrimSpace(cid) == "" {
			effectiveRisk = RiskHighRisk
		}
	}

	requiresConf := effectiveRisk == RiskHighRisk || effectiveRisk == RiskWrite || tool.RequiresConfirmation
	ttl := DefaultWriteActionTTLSeconds
	if effectiveRisk == RiskHighRisk {
		ttl = DefaultHighRiskActionTTLSeconds
	}

	var editable []EditableField
	var impact string
	var wsTarget *WorkspacePrefillTarget
	var refreshDomains []string
	if requiresConf {
		editable = BuildEditableFields(tool)
		impact = BuildImpactSummary(tool, args, effectiveRisk)
		wsTarget = BuildWorkspacePrefillTarget(tool.Name)
		refreshDomains = BuildWorkspaceRefreshDomains(tool.Name)
	}

	return HitlPolicyDecision{
		RequiresConfirmation: requiresConf,
		EffectiveRiskLevel:   effectiveRisk,
		TTLSeconds:           ttl,
		EditableFields:       editable,
		ImpactSummary:        impact,
		WorkspaceTarget:      wsTarget,
		RefreshDomains:       refreshDomains,
	}
}

type EditedParamsValidationResult struct {
	OK               bool
	MergedParams     map[string]any
	ChangedFields    []string
	Code             string
	Message          string
	DisallowedFields []string
}

func ValidateAndMergeEditedParams(
	paramsSnapshot map[string]any,
	editedParams map[string]any,
	editableFields []EditableField,
) EditedParamsValidationResult {
	merged := make(map[string]any, len(paramsSnapshot))
	maps.Copy(merged, paramsSnapshot)
	if len(editedParams) == 0 {
		return EditedParamsValidationResult{OK: true, MergedParams: merged}
	}

	allowed := make(map[string]bool, len(editableFields))
	for _, f := range editableFields {
		allowed[f.Name] = true
	}

	var disallowed []string
	for k := range editedParams {
		if !allowed[k] {
			disallowed = append(disallowed, k)
		}
	}
	if len(disallowed) > 0 {
		return EditedParamsValidationResult{
			OK:               false,
			Code:             "FIELD_NOT_EDITABLE",
			Message:          fmt.Sprintf("以下字段不允许在确认阶段编辑：%s", strings.Join(disallowed, ", ")),
			DisallowedFields: disallowed,
		}
	}

	var changed []string
	for k, v := range editedParams {
		if v != nil {
			merged[k] = v
			changed = append(changed, k)
		}
	}
	return EditedParamsValidationResult{
		OK:            true,
		MergedParams:  merged,
		ChangedFields: changed,
	}
}
