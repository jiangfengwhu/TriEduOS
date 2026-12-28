package service

import (
	"context"
	"fmt"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
	"github.com/jiangfengwhu/TriEduOS/server/internal/textutil"
)

const (
	customInstructionsLoadTimeout = 800 * time.Millisecond
	maxPromptTemplateKeywords     = 12
	maxPromptTemplateKeywordRunes = 24
)

// AIInstructionsBundle aggregates personal instruction, class instructions, and accessible classes.
type AIInstructionsBundle struct {
	Personal          *repository.AICustomInstruction    `json:"personal"`
	Classes           []repository.AICustomInstruction   `json:"classes"`
	AccessibleClasses []repository.AccessibleClassOption `json:"accessibleClasses"`
}

// UpsertInstructionRequest represents the payload for saving a personal or class instruction.
type UpsertInstructionRequest struct {
	Content   string `json:"content"`
	IsEnabled *bool  `json:"isEnabled,omitempty"`
}

// SavePromptTemplateRequest represents the payload for creating or updating a slash prompt template.
type SavePromptTemplateRequest struct {
	Command     string   `json:"command"`
	Title       string   `json:"title"`
	Description string   `json:"description"`
	Content     string   `json:"content"`
	Keywords    []string `json:"keywords"`
	IsPinned    bool     `json:"isPinned"`
}

// AICustomInstructionsStore abstracts persistence for unit testing without PostgreSQL.
type AICustomInstructionsStore interface {
	ListAccessibleClasses(ctx context.Context, user *auth.AuthUser) ([]repository.AccessibleClassOption, error)
	ListInstructions(ctx context.Context, schoolID, userID string) ([]repository.AICustomInstruction, error)
	GetEffectiveInstructions(ctx context.Context, schoolID, userID, classID string) (personalContent, classContent, className string, err error)
	UpsertInstruction(ctx context.Context, in repository.UpsertAICustomInstructionInput) (repository.AICustomInstruction, error)
	DeleteInstruction(ctx context.Context, schoolID, userID, scope, classID string) (bool, error)
	ListPromptTemplates(ctx context.Context, schoolID, userID string) ([]repository.AIPromptTemplate, error)
	CreatePromptTemplate(ctx context.Context, in repository.CreateAIPromptTemplateInput) (repository.AIPromptTemplate, error)
	UpdatePromptTemplate(ctx context.Context, in repository.UpdateAIPromptTemplateInput) (repository.AIPromptTemplate, error)
	DeletePromptTemplate(ctx context.Context, schoolID, userID, id string) (bool, error)
	IncrementPromptTemplateUseCount(ctx context.Context, schoolID, userID, id string) (repository.AIPromptTemplate, error)
}

// ClassAccessAuthorizer verifies whether a teacher/admin can manage instructions for a class.
type ClassAccessAuthorizer func(ctx context.Context, user *auth.AuthUser, classID string, includeTimetableSlots bool) (bool, error)

// AICustomInstructionsService enforces tenant isolation, class authorization, and prompt-injection guardrails.
type AICustomInstructionsService struct {
	store     AICustomInstructionsStore
	canAccess ClassAccessAuthorizer
}

func NewAICustomInstructionsService(repo *repository.AICustomInstructionsRepository) *AICustomInstructionsService {
	var authz ClassAccessAuthorizer
	if repo != nil && repo.ClassScope() != nil {
		authz = repo.ClassScope().CanTeacherReadClass
	}
	return &AICustomInstructionsService{
		store:     repo,
		canAccess: authz,
	}
}

// NewAICustomInstructionsServiceWithStore creates a service with an injected store & authorizer (for unit tests).
func NewAICustomInstructionsServiceWithStore(store AICustomInstructionsStore, canAccess ClassAccessAuthorizer) *AICustomInstructionsService {
	return &AICustomInstructionsService{
		store:     store,
		canAccess: canAccess,
	}
}

func requireAuthenticatedTenantUser(user *auth.AuthUser) error {
	if user == nil || strings.TrimSpace(user.ID) == "" || strings.TrimSpace(user.SchoolID) == "" {
		return apierror.Unauthorized("UNAUTHORIZED", "请先登录后再管理个性化指令与提示词模板")
	}
	return nil
}

func (s *AICustomInstructionsService) verifyClassInstructionAccess(ctx context.Context, user *auth.AuthUser, classID string) error {
	if err := requireAuthenticatedTenantUser(user); err != nil {
		return err
	}
	if user.Role != "teacher" && user.Role != "admin" {
		return apierror.Forbidden("FORBIDDEN", "仅教师或校级管理员可配置班级级教学指令")
	}
	cleanClassID := strings.TrimSpace(classID)
	if cleanClassID == "" {
		return apierror.BadRequest("INVALID_CLASS_ID", "班级 ID 不能为空")
	}
	if s.canAccess == nil {
		return apierror.Forbidden("FORBIDDEN", "班级归属权限校验不可用，已拒绝访问")
	}
	allowed, err := s.canAccess(ctx, user, cleanClassID, true)
	if err != nil {
		return err
	}
	if !allowed {
		return apierror.Forbidden("FORBIDDEN", "无权读写该班级的教学指令（仅限本人授课或协作的同校班级）")
	}
	return nil
}

func (s *AICustomInstructionsService) ListInstructions(ctx context.Context, user *auth.AuthUser) (AIInstructionsBundle, error) {
	if err := requireAuthenticatedTenantUser(user); err != nil {
		return AIInstructionsBundle{}, err
	}
	if s == nil || s.store == nil {
		return AIInstructionsBundle{
			Classes:           make([]repository.AICustomInstruction, 0),
			AccessibleClasses: make([]repository.AccessibleClassOption, 0),
		}, nil
	}

	all, err := s.store.ListInstructions(ctx, user.SchoolID, user.ID)
	if err != nil {
		return AIInstructionsBundle{}, err
	}

	accessible, err := s.store.ListAccessibleClasses(ctx, user)
	if err != nil {
		return AIInstructionsBundle{}, err
	}
	accessibleSet := make(map[string]struct{}, len(accessible))
	for _, c := range accessible {
		accessibleSet[c.ID] = struct{}{}
	}

	out := AIInstructionsBundle{
		Classes:           make([]repository.AICustomInstruction, 0),
		AccessibleClasses: accessible,
	}
	for i := range all {
		item := all[i]
		if item.Scope == repository.InstructionScopeUser {
			cp := item
			out.Personal = &cp
			continue
		}
		if item.Scope == repository.InstructionScopeClass && (user.Role == "teacher" || user.Role == "admin") {
			if _, ok := accessibleSet[item.ClassID]; ok {
				out.Classes = append(out.Classes, item)
			}
		}
	}
	return out, nil
}

func (s *AICustomInstructionsService) SavePersonalInstruction(ctx context.Context, user *auth.AuthUser, req UpsertInstructionRequest) (repository.AICustomInstruction, error) {
	if err := requireAuthenticatedTenantUser(user); err != nil {
		return repository.AICustomInstruction{}, err
	}
	cleaned, err := ValidateAndSanitizeCustomInstruction(req.Content, user.Role)
	if err != nil {
		return repository.AICustomInstruction{}, err
	}
	isEnabled := true
	if req.IsEnabled != nil {
		isEnabled = *req.IsEnabled
	}
	if s == nil || s.store == nil {
		return repository.AICustomInstruction{}, apierror.Internal("自定义指令存储服务不可用")
	}
	return s.store.UpsertInstruction(ctx, repository.UpsertAICustomInstructionInput{
		SchoolID:  user.SchoolID,
		UserID:    user.ID,
		Scope:     repository.InstructionScopeUser,
		ClassID:   "",
		Content:   cleaned,
		IsEnabled: isEnabled,
	})
}

func (s *AICustomInstructionsService) DeletePersonalInstruction(ctx context.Context, user *auth.AuthUser) (bool, error) {
	if err := requireAuthenticatedTenantUser(user); err != nil {
		return false, err
	}
	if s == nil || s.store == nil {
		return false, apierror.Internal("自定义指令存储服务不可用")
	}
	return s.store.DeleteInstruction(ctx, user.SchoolID, user.ID, repository.InstructionScopeUser, "")
}

func (s *AICustomInstructionsService) SaveClassInstruction(ctx context.Context, user *auth.AuthUser, classID string, req UpsertInstructionRequest) (repository.AICustomInstruction, error) {
	if err := s.verifyClassInstructionAccess(ctx, user, classID); err != nil {
		return repository.AICustomInstruction{}, err
	}
	cleaned, err := ValidateAndSanitizeCustomInstruction(req.Content, user.Role)
	if err != nil {
		return repository.AICustomInstruction{}, err
	}
	isEnabled := true
	if req.IsEnabled != nil {
		isEnabled = *req.IsEnabled
	}
	if s == nil || s.store == nil {
		return repository.AICustomInstruction{}, apierror.Internal("自定义指令存储服务不可用")
	}
	return s.store.UpsertInstruction(ctx, repository.UpsertAICustomInstructionInput{
		SchoolID:  user.SchoolID,
		UserID:    user.ID,
		Scope:     repository.InstructionScopeClass,
		ClassID:   strings.TrimSpace(classID),
		Content:   cleaned,
		IsEnabled: isEnabled,
	})
}

func (s *AICustomInstructionsService) DeleteClassInstruction(ctx context.Context, user *auth.AuthUser, classID string) (bool, error) {
	if err := s.verifyClassInstructionAccess(ctx, user, classID); err != nil {
		return false, err
	}
	if s == nil || s.store == nil {
		return false, apierror.Internal("自定义指令存储服务不可用")
	}
	return s.store.DeleteInstruction(ctx, user.SchoolID, user.ID, repository.InstructionScopeClass, strings.TrimSpace(classID))
}

func normalizePromptTemplateInput(req SavePromptTemplateRequest, role string) (command, title, desc, content string, keywords []string, err error) {
	cmd := strings.TrimSpace(req.Command)
	cmd = strings.TrimPrefix(cmd, "/")
	cmd = textutil.SanitizeControlChars(cmd)
	if cmd == "" {
		return "", "", "", "", nil, apierror.BadRequest("INVALID_PROMPT_COMMAND", "斜杠命令名不能为空")
	}
	if utf8.RuneCountInString(cmd) > MaxPromptTemplateCommandRunes {
		return "", "", "", "", nil, apierror.BadRequest("INVALID_PROMPT_COMMAND", fmt.Sprintf("斜杠命令名不能超过 %d 个字符", MaxPromptTemplateCommandRunes))
	}
	for _, r := range cmd {
		if unicode.IsSpace(r) || r == '/' {
			return "", "", "", "", nil, apierror.BadRequest("INVALID_PROMPT_COMMAND", "斜杠命令名不能包含空格或斜杠符号")
		}
	}

	title = textutil.SanitizeControlChars(req.Title)
	if title == "" {
		title = cmd
	}
	if utf8.RuneCountInString(title) > MaxPromptTemplateTitleRunes {
		return "", "", "", "", nil, apierror.BadRequest("INVALID_PROMPT_TITLE", fmt.Sprintf("模板标题不能超过 %d 个字符", MaxPromptTemplateTitleRunes))
	}
	if containsSpoofedSystemPrefix(title) || rePromptInjection.MatchString(title) {
		return "", "", "", "", nil, apierror.BadRequest("PROMPT_INJECTION_DETECTED", "模板标题包含不安全或受保护的内容")
	}

	desc = textutil.SanitizeControlChars(req.Description)
	if utf8.RuneCountInString(desc) > MaxPromptTemplateDescRunes {
		return "", "", "", "", nil, apierror.BadRequest("INVALID_PROMPT_DESCRIPTION", fmt.Sprintf("模板说明不能超过 %d 个字符", MaxPromptTemplateDescRunes))
	}
	if desc != "" && (containsSpoofedSystemPrefix(desc) || rePromptInjection.MatchString(desc)) {
		return "", "", "", "", nil, apierror.BadRequest("PROMPT_INJECTION_DETECTED", "模板说明包含不安全或受保护的内容")
	}

	content, err = ValidateAndSanitizePromptTemplateContent(req.Content, role)
	if err != nil {
		return "", "", "", "", nil, err
	}

	seen := make(map[string]struct{}, len(req.Keywords))
	keywords = make([]string, 0, min(len(req.Keywords), maxPromptTemplateKeywords))
	for _, rawKw := range req.Keywords {
		kw := textutil.TruncateRunesNoLimit(textutil.SanitizeControlChars(rawKw), maxPromptTemplateKeywordRunes)
		if kw == "" {
			continue
		}
		lower := strings.ToLower(kw)
		if _, dup := seen[lower]; dup {
			continue
		}
		seen[lower] = struct{}{}
		keywords = append(keywords, kw)
		if len(keywords) >= maxPromptTemplateKeywords {
			break
		}
	}

	return cmd, title, desc, content, keywords, nil
}

func (s *AICustomInstructionsService) ListPromptTemplates(ctx context.Context, user *auth.AuthUser) ([]repository.AIPromptTemplate, error) {
	if err := requireAuthenticatedTenantUser(user); err != nil {
		return nil, err
	}
	if s == nil || s.store == nil {
		return make([]repository.AIPromptTemplate, 0), nil
	}
	return s.store.ListPromptTemplates(ctx, user.SchoolID, user.ID)
}

func (s *AICustomInstructionsService) CreatePromptTemplate(ctx context.Context, user *auth.AuthUser, req SavePromptTemplateRequest) (repository.AIPromptTemplate, error) {
	if err := requireAuthenticatedTenantUser(user); err != nil {
		return repository.AIPromptTemplate{}, err
	}
	cmd, title, desc, content, keywords, err := normalizePromptTemplateInput(req, user.Role)
	if err != nil {
		return repository.AIPromptTemplate{}, err
	}
	if s == nil || s.store == nil {
		return repository.AIPromptTemplate{}, apierror.Internal("提示词模板存储服务不可用")
	}
	return s.store.CreatePromptTemplate(ctx, repository.CreateAIPromptTemplateInput{
		SchoolID:    user.SchoolID,
		UserID:      user.ID,
		Command:     cmd,
		Title:       title,
		Description: desc,
		Content:     content,
		Keywords:    keywords,
		IsPinned:    req.IsPinned,
	})
}

func (s *AICustomInstructionsService) UpdatePromptTemplate(ctx context.Context, user *auth.AuthUser, id string, req SavePromptTemplateRequest) (repository.AIPromptTemplate, error) {
	if err := requireAuthenticatedTenantUser(user); err != nil {
		return repository.AIPromptTemplate{}, err
	}
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return repository.AIPromptTemplate{}, apierror.BadRequest("INVALID_PROMPT_TEMPLATE_ID", "模板 ID 不能为空")
	}
	cmd, title, desc, content, keywords, err := normalizePromptTemplateInput(req, user.Role)
	if err != nil {
		return repository.AIPromptTemplate{}, err
	}
	if s == nil || s.store == nil {
		return repository.AIPromptTemplate{}, apierror.Internal("提示词模板存储服务不可用")
	}
	return s.store.UpdatePromptTemplate(ctx, repository.UpdateAIPromptTemplateInput{
		ID:          cleanID,
		SchoolID:    user.SchoolID,
		UserID:      user.ID,
		Command:     cmd,
		Title:       title,
		Description: desc,
		Content:     content,
		Keywords:    keywords,
		IsPinned:    req.IsPinned,
	})
}

func (s *AICustomInstructionsService) DeletePromptTemplate(ctx context.Context, user *auth.AuthUser, id string) (bool, error) {
	if err := requireAuthenticatedTenantUser(user); err != nil {
		return false, err
	}
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return false, apierror.BadRequest("INVALID_PROMPT_TEMPLATE_ID", "模板 ID 不能为空")
	}
	if s == nil || s.store == nil {
		return false, apierror.Internal("提示词模板存储服务不可用")
	}
	return s.store.DeletePromptTemplate(ctx, user.SchoolID, user.ID, cleanID)
}

func (s *AICustomInstructionsService) RecordPromptTemplateUse(ctx context.Context, user *auth.AuthUser, id string) (repository.AIPromptTemplate, error) {
	if err := requireAuthenticatedTenantUser(user); err != nil {
		return repository.AIPromptTemplate{}, err
	}
	cleanID := strings.TrimSpace(id)
	if cleanID == "" {
		return repository.AIPromptTemplate{}, apierror.BadRequest("INVALID_PROMPT_TEMPLATE_ID", "模板 ID 不能为空")
	}
	if s == nil || s.store == nil {
		return repository.AIPromptTemplate{}, apierror.Internal("提示词模板存储服务不可用")
	}
	return s.store.IncrementPromptTemplateUseCount(ctx, user.SchoolID, user.ID, cleanID)
}

// ResolveEffectiveInstructionsBlock loads and sanitizes the user's personal instruction and (for teacher/admin)
// authorized class-level instruction for runtime prompt injection. It is strictly fail-open so DB hiccups
// or timeouts never block AI chat.
func (s *AICustomInstructionsService) ResolveEffectiveInstructionsBlock(
	ctx context.Context,
	user *auth.AuthUser,
	authRole, locale, classID string,
) string {
	if s == nil || s.store == nil || user == nil || strings.TrimSpace(user.ID) == "" || strings.TrimSpace(user.SchoolID) == "" {
		return ""
	}
	loadCtx, cancel := context.WithTimeout(ctx, customInstructionsLoadTimeout)
	defer cancel()

	effectiveClassID := ""
	cleanClassID := strings.TrimSpace(classID)
	if cleanClassID != "" && (user.Role == "teacher" || user.Role == "admin") && s.canAccess != nil {
		if allowed, err := s.canAccess(loadCtx, user, cleanClassID, true); err == nil && allowed {
			effectiveClassID = cleanClassID
		}
	}

	personal, classInstr, className, err := s.store.GetEffectiveInstructions(loadCtx, user.SchoolID, user.ID, effectiveClassID)
	if err != nil {
		return ""
	}
	return BuildSanitizedCustomInstructionsMessage(authRole, locale, personal, classInstr, className)
}
