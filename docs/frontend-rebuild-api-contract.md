# TriEduOS 前端重建后端 API 契约文档（Milestone 1 固化基线）

> **铁律**：本轮前端基于 `kevintngo/looseleaf`（MIT）彻底从零重造，**严禁修改 `server/` 下任何 Go 后端代码或 PostgreSQL 迁移文件**。本文档固化 `server/internal/router/router.go` 与 `server/internal/handler/*_handler.go` 暴露的全部 REST API、SSE 流式事件、三端角色权限、多账号切换 Vault、只读沙盒、BYOK AI 设置与渐进式功能开关契约。

---

## 1. 通用协议与认证机制

- **基础前缀**：所有后端接口统一挂载于 `/api`（开发态由 Vite 代理至 `http://127.0.0.1:8787`，生产态由 Go Gin 同源托管 `dist/client` 并对非 `/api/*` 执行 SPA 回退）。
- **会话凭证**：HttpOnly Cookie（默认 `trieduos_session`）+ 可选 `Authorization: Bearer <token>`；前端请求统一携带 `credentials: "include"`。
- **请求追踪**：响应头包含 `X-Request-ID`，错误体统一遵循：
  ```json
  {
    "error": {
      "code": "ERROR_CODE",
      "message": "可读错误信息",
      "requestId": "req_..."
    }
  }
  ```
- **统一状态探针**：`GET /api/health`（无需鉴权），返回 `{ "ok": true, "db": true, "storage": true, ... }`。

---

## 2. 角色权限模型（RBAC）

| 角色 (`AuthUser.role`) | 工作台路由 | 核心权限范围 |
|---|---|---|
| `teacher` | `/teacher` | 班级生命周期、花名册/预邀、课表与调课、考勤与请假审批、课堂行为加分、教案与作业、AI 辅助批改与成绩册、家校消息与批量发送、教材绑定、回收站、教师端 Agent |
| `student` | `/student` | 学生中心（Hub）、作业作答/草稿/限时测验/撤回、苏格拉底 AI 导师与变式自测、FSRS 错题本与照片识题、教材阅读器与章节进度、知识图谱、学习鼓励、学生端 Agent |
| `parent` | `/parent` | 统一家校动态流（Feed）、子女绑定与关系管理、子女全景 Hub/概览、温暖周报与清单勾选、请假申请、课堂正向亮点与家长鼓励、家校对话、AI 导师只读复盘与护栏确认、家长端 Agent |
| `admin` | `/teacher`（兼容管理员视图） | 拥有 `teacher` 全部权限，额外拥有学校 BYOK AI 配置、全校 AI 配额与用量治理、全校审计日志、前端/后端错误可观测性、知识图谱边管理与 OER 资源导入 |

---

## 3. 只读体验沙盒（`SANDBOX_READ_ONLY`）

由 `server/internal/middleware/sandbox_readonly.go` 强制拦截：
- **启动方式**：`POST /api/auth/sandbox-tour`，Body `{ "role": "teacher" | "student" | "parent" }`，签发带 `sbx_` 前缀的只读体验会话（`user.isSandbox === true`）。
- **放行范围**：
  - 所有安全只读方法：`GET`、`HEAD`、`OPTIONS`。
  - 显式会话升级/切换接口：`/api/auth/logout`、`/api/auth/sandbox-tour`、`/api/auth/login`、`/api/auth/register`、`/api/auth/accounts/switch`、`/api/auth/demo`。
- **写操作与配额拦截**：其余任意 `POST`/`PUT`/`PATCH`/`DELETE` 均返回 HTTP `403 Forbidden`，错误码 `SANDBOX_READ_ONLY`。前端在 `SandboxContext` 中感知 `isSandbox`，以 Looseleaf `Alert` / `StickyNote` 清晰提示并提供一键切换体验角色或升级登录正式账号入口。

---

## 4. 多账号切换 Vault 与跨标签页同步

- **接口契约**：
  - `GET /api/auth/accounts`（OptionalAuth）：返回当前浏览器 Vault 已保存账号列表 `{ accounts: SavedAccountItem[], currentUserId?: string }`。
  - `POST /api/auth/accounts/switch`：Body `{ userId: string }`，切换当前活跃会话。
  - `DELETE /api/auth/accounts/:userId`：从本地 Vault 移除指定账号。
  - `POST /api/auth/logout`：退出当前账号（若 Vault 有其他账号可平滑切回或回登录页）。
  - `POST /api/auth/logout-all`：清空所有已保存账号并吊销会话。
- **前端同步**：通过 `src/client/lib/account-sync.ts`（`BroadcastChannel` + `storage` 事件）跨标签页广播登录/切换/登出事件，配合 `src/client/lib/logout-cleanup.ts` 清理敏感本地缓存。

---

## 5. 全量 REST API 路由总表

### 5.1 认证、会话与亲子绑定（`auth_handler.go`）
| 方法与路径 | 角色 | 说明 |
|---|---|---|
| `GET /api/auth/session` | OptionalAuth | 检查当前登录态与公开认证能力开关，返回 `{ authenticated: boolean, user?: AuthUser, capabilities?: { demoLoginEnabled: boolean, sandboxTourEnabled: boolean } }` |
| `GET /api/auth/me` | AnyAuth | 获取当前用户信息 |
| `POST /api/auth/login` | Public | 邮箱/手机号 + 密码登录 |
| `POST /api/auth/register` | Public | 注册账号（后端拒绝直接注册 `teacher`/`admin`，默认归属 `sch_triedu_01`） |
| `POST /api/auth/register-parent-phone` | Public | 家长手机号快捷注册 |
| `POST /api/auth/claim-student` | Public | 学生通过预邀码认领账号 |
| `POST /api/auth/demo` | Public | 演示账号一键登录（`{ role: "teacher" \| "student" \| "parent" }`，受 `ENABLE_DEMO_LOGIN` 控制） |
| `POST /api/auth/sandbox-tour` | Public | 30 秒只读沙盒体验（`{ role }`） |
| `POST /api/auth/logout` / `logout-all` | Public | 登出当前账号 / 全部账号 |
| `GET /api/auth/accounts` | OptionalAuth | 列出 Vault 保存账号 |
| `POST /api/auth/accounts/switch` | Public | 切换已保存账号 |
| `DELETE /api/auth/accounts/:userId` | Public | 移除已保存账号 |
| `GET /api/auth/recovery-status` | Public | 密码找回能力状态 |
| `POST /api/auth/forgot-password` / `reset-password` | Public | 忘记/重置密码 |
| `POST /api/auth/admin/students/:studentId/reset-token` | teacher/admin | 签发学生重置令牌 |
| `POST /api/auth/change-password` | AnyAuth | 修改当前密码 |
| `PATCH /api/auth/profile` | AnyAuth | 更新个人资料 |
| `GET /api/auth/sessions` / `POST /api/auth/sessions/revoke-all` | AnyAuth | 查看/吊销活跃设备会话 |
| `GET / POST /api/parent-links/codes` | student/teacher/admin | 查看/生成亲子绑定码 |
| `POST /api/parent-links/redeem` | parent | 家长兑换绑定码 |
| `POST /api/classes/:classId/parent-links/batch` | teacher/admin | 批量生成全班家长绑定码 |
| `GET /api/parent/children` | parent | 获取已绑定子女列表 |
| `PATCH / DELETE /api/parent/children/:studentId` | parent | 更新亲子关系/解除绑定 |

### 5.2 三端工作台概览、教案、作业与成绩册（`assignment_handler.go`）
| 方法与路径 | 角色 | 说明 |
|---|---|---|
| `GET /api/workspace/:role` | AnyAuth | 获取 `teacher` / `student` / `parent` 三端工作台聚合概览（含 `school`、`stats`、`classes`、`assignments`、`children` 等） |
| `GET / POST /api/teacher/lesson-plans` | teacher/admin | 教案列表与创建 |
| `PUT / DELETE /api/teacher/lesson-plans/:id` | teacher/admin | 更新/删除教案 |
| `GET / POST /api/classes/:classId/assignments` | AnyAuth / teacher | 班级作业列表与发布 |
| `GET / PUT / DELETE /api/assignments/:assignmentId` | AnyAuth / teacher | 作业详情/编辑/删除 |
| `POST /api/assignments/:assignmentId/{clone,remind-missing,release-answers,release-grades,regrade/preview,regrade}` | teacher/admin | 作业克隆、催交、发布答案/成绩、批量重评 |
| `GET /api/assignments/:assignmentId/submissions` | teacher/admin | 作业提交列表 |
| `POST /api/assignments/:assignmentId/{start,submit}` | student | 开始限时测验/提交作业 |
| `PUT /api/assignments/:assignmentId/draft` | student | 自动保存云端草稿 |
| `POST /api/student/assignments/:assignmentId/unsubmit` | student | 撤回提交 |
| `PUT /api/submissions/:submissionId/{grade,release}` | teacher/admin | 评分/发布单个成绩 |
| `PUT /api/assignments/:assignmentId/questions/:questionId/scores` | teacher/admin | 按题号单题增量合并与批量评分（幂等） |
| `GET /api/submissions/:submissionId/versions` | AnyAuth | 提交历史版本 |
| `POST /api/submissions/:submissionId/return` | teacher/admin | 退回重做 |
| `GET /api/classes/:classId/gradebook` | teacher/admin | 班级成绩册 |
| `PUT /api/classes/:classId/assignments/:assignmentId/students/:studentId/grade` | teacher/admin | 单元格直改成绩 |
| `POST /api/classes/:classId/assignments/:assignmentId/batch-grade` | teacher/admin | 整列批量评分 |
| `POST /api/classes/:classId/gradebook/import/{preview,commit}` | teacher/admin | CSV 成绩导入预览与提交 |
| `GET /api/student/{hub,assignments,progress}` | student | 学生中心、作业清单、成长进度 |

### 5.3 班级管理、考勤、课表与课堂行为（`class_handler.go`, `attendance_handler.go`, `timetable_handler.go`, `behavior_handler.go`）
- **班级**：`GET / POST /api/classes`、`PATCH /api/classes/:classId`、`POST /api/classes/:classId/{archive,restore,promote}`、`POST /api/classes/join`、`GET/POST/PATCH /api/classes/:classId/invite-code*`、协管教师 `/teachers*`、花名册 `/students*`（含 CSV 导出与批量导入）、预邀 `/pre-invites*`、学习小组 `/study-groups*`。
- **考勤与请假**：`GET /api/classes/:classId/attendance`、`POST /api/classes/:classId/attendance/bulk`、`GET /api/classes/:classId/leave-requests`、`PATCH .../review`；家长侧 `GET/POST /api/parent/children/:studentId/leave-requests`、`PATCH .../cancel`。
- **课表**：`GET/POST /api/classes/:classId/timetable`、`GET/POST /api/classes/:classId/timetable/overrides`、`POST /api/timetable/overrides/swap`、`DELETE /api/timetable/overrides/:overrideId`、`GET /api/timetable/overrides/:overrideId/handover-pack`、`POST /api/timetable/overrides/:overrideId/handover-response`、`POST /api/timetable/overrides/:overrideId/handover-feedback`、`GET /api/school/{teachers,timetable}`、`POST /api/school/timetable/{bulk,allocate-quotas}`、`PUT/DELETE /api/timetable/:slotId`。
- **课堂行为与鼓励**：`GET/POST/DELETE /api/classes/:classId/behavior/rules*`、`GET .../summary`、`POST .../award`；家长侧 `GET .../behavior`、`POST/DELETE .../encouragements*`；学生侧 `GET /api/student/encouragements`。

### 5.4 家校沟通、通知、家长中心与周报（`communication_handler.go`）
- **角标与通知**：`GET /api/badges/summary`（支持 `?skipMessages=1`）、`GET /api/notifications`、`POST /api/notifications/{read-all,:id/read}`、`GET/PUT /api/notification-preferences`。
- **公告**：`GET/POST /api/announcements`、`PATCH/DELETE /api/announcements/:id`、`POST .../remind`、`PATCH .../pin`、`POST .../acknowledge`、`GET .../receipts`。
- **家校私信**：`POST /api/messages`、`DELETE /api/messages/:messageId/recall`、`GET /api/parent/unread-summary`、`GET/POST /api/parent/children/:studentId/threads*`、`GET/POST /api/teacher/messages/threads*`、`POST /api/teacher/messages/batch`。
- **家长统一流与周报**：`GET /api/parent/feed`、`GET /api/parent/children/:studentId/{overview,hub,reports,reports/:reportId}`、`PATCH /api/parent/children/:studentId/reports/:reportId`、`PATCH /api/parent/children/:studentId/reports/:reportId/checklist`。

### 5.5 教材、PDF 阅读器、文档解析、知识图谱与错题本（`textbook_handler.go`, `mistake_handler.go`, `teacher_workflow_handler.go`）
- **教材与工作台**：`GET /api/textbooks/{regions,workbench,bindings}`、`POST/DELETE /api/textbooks/workbench*`、`POST/DELETE /api/textbooks/bindings*`、`GET /api/textbooks`、`GET /api/textbooks/:id`、`GET /api/textbooks/:id/pdf`、`POST /api/textbooks/:id/open-reader`。
- **学生阅读进度与图谱**：`GET /api/student/textbooks/:id/progress`、`PUT /api/student/textbooks/:textbookId/chapters/:chapterId/progress`、`GET /api/student/knowledge-graph`、`GET /api/oer/{sources,questions}`、`POST /api/oer/questions/:id/attempt`。
- **文档与批注**：`GET /api/documents`、`POST /api/documents/{parse,reparse}`、`GET/DELETE /api/documents/:id`、`POST/PATCH/DELETE /api/documents/:id/annotations*`。
- **错题本与练习**：`GET /api/student/mistakes{,/due,/review-stats}`、`POST /api/student/mistakes{,/import-from-submission,/:id/review,/:id/review/undo}`、`PUT/DELETE /api/student/mistakes/:id`、`GET /api/student/practice`、`POST /api/student/practice/:sessionId/submit`。
- **教师工作流**：校本题库 `/api/teacher/question-bank*`、评语模板 `/api/teacher/comment-templates*`、评分量规 `/api/teacher/rubric-templates*`、家校沟通模板 `/api/teacher/message-templates*`、成绩权重 `/api/classes/:classId/gradebook/weights`、题目分析 `/api/assignments/:assignmentId/question-analytics`、学生 360 档案 `/api/classes/:classId/students/:studentId/profile360`、班级错题分析 `/api/classes/:classId/mistakes/analytics`。

### 5.6 AI 能力、BYOK 设置与配额治理（`ai_handler.go`, `ai_admin_handler.go`）
- **服务状态与 BYOK**：
  - `GET /api/ai/status`（OptionalAuth）：平台 AI 可用性状态。
  - `GET /api/ai/providers`（AnyAuth）：可用模型提供商列表。
  - `GET /api/ai/quota/me`：当前用户 AI 配额余额。
  - `GET/PUT/DELETE /api/school/ai-settings` & `POST /api/school/ai-settings/test`（Admin）：学校级 BYOK API Key（后端加密存储并脱敏）。
  - 客户端个人 BYOK 偏好存储于 `localStorage`（`src/client/lib/ai-settings.ts`），请求时按需透传自定义 provider/model/baseUrl。
- **对话与专项 AI**：`POST /api/ai/test`、`POST /api/ai/chat`（支持 SSE 流式输出）、`POST /api/ai/inline-polish`、教案/作业/试卷解析/AI 批改、错题拍照识题/变式练习、苏格拉底导师会话 `/api/student/tutor/sessions*`、家校导师复盘 `/api/tutor/review/*`、家长周报生成、消息翻译、文档 OCR。
- **管理端配额**：`GET /api/admin/ai/usage/summary`、`GET/PUT/DELETE /api/admin/ai/quotas*`。

### 5.7 Agent 运行时、SSE 流式事件与 HITL（`agent_handler.go`）
- **会话与运行**：`GET/POST /api/agent/sessions`、`GET/PATCH/DELETE /api/agent/sessions/:sessionId`、`GET/POST /api/agent/runs`、`POST /api/agent/sessions/:sessionId/runs`、`GET /api/agent/runs/:runId`、`POST /api/agent/runs/:runId/{cancel,retry}`。
- **SSE 事件流**：`GET /api/agent/runs/:runId/events`（`text/event-stream`）与 `POST /api/ai/chat`（`stream: true` 时返回 `text/event-stream`）。
  - 典型事件格式：
    ```text
    event: delta
    data: {"content":"..."}

    event: tool_call
    data: {"id":"...","name":"...","status":"running"}

    event: action_required
    data: {"actionId":"...","toolName":"...","paramsSnapshot":{...}}

    event: done
    data: {"finishReason":"stop","usage":{...}}
    ```
  - 心跳注释 `: ping` 忽略，`data: [DONE]` 或 `event: done` 正常结束流。
- **HITL 动作确认与工作流**：`POST /api/agent/sessions/:sessionId/actions/invoke`、`GET /api/agent/actions*`、`POST /api/agent/actions/:actionId/{confirm,cancel}`、`GET /api/agent/audit-logs`、自动化工作流 `/api/agent/workflows*`。

### 5.8 搜索、存储、回收站与可观测性
- `GET /api/search?q=...`：全局跨模块搜索（⌘K 命令面板数据源）。
- `POST /api/storage/upload`、`GET /api/storage/download`：附件上传与鉴权下载。
- `GET /api/recycle-bin`、`POST /api/recycle-bin/:entityType/:id/restore`、`DELETE /api/recycle-bin/:entityType/:id`、`POST /api/recycle-bin/purge-expired`。
- `POST /api/v1/telemetry/client-errors`、`GET/PATCH /api/v1/observability/errors/*`、`GET /api/admin/audit-logs`。

---

## 6. 渐进式功能开关（Feature Flags）

由 `src/client/lib/featureFlags.ts` 管理（按 `userId` 隔离持久化于 `localStorage`），用于渐进式披露高级模块，保持默认界面克制舒朗：
- 教师端默认展开核心教学模块，进阶模块（如校本题库、AI 工作流、成绩册高阶权重、回收站等）可通过全局外壳「功能开关抽屉（`Sheet` + `Switch`）」按需启用。
- 学生端与家长端同样遵循渐进式披露，按角色过滤可用开关项。
