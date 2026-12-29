package service

import (
	"container/list"
	"context"
	"strings"
	"sync"
	"time"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

const (
	defaultSchoolAIConfigCacheTTL  = 30 * time.Second
	defaultSchoolAIConfigCacheSize = 2048
)

type schoolAIConfigCacheEntry struct {
	schoolID  string
	cfg       *ai.SchoolAIConfig // nil 表示负缓存（未配置或未启用）
	expiresAt time.Time
	elem      *list.Element
}

// SchoolAISettingsView 是面向前端返回的学校级 AI 配置脱敏视图（严禁包含明文或密文 API Key）。
type SchoolAISettingsView struct {
	SchoolID        string  `json:"schoolId"`
	Configured      bool    `json:"configured"`
	Provider        string  `json:"provider"`
	BaseURL         string  `json:"baseUrl"`
	Model           string  `json:"model"`
	HasAPIKey       bool    `json:"hasApiKey"`
	KeyHint         string  `json:"keyHint"`
	IsEnabled       bool    `json:"isEnabled"`
	LastTestedAt    *string `json:"lastTestedAt,omitempty"`
	LastTestStatus  string  `json:"lastTestStatus"`
	UpdatedBy       *string `json:"updatedBy,omitempty"`
	UpdatedAt       *string `json:"updatedAt,omitempty"`
	EffectiveSource string  `json:"effectiveSource"` // "school" | "env" | "mock"
}

// UpsertSchoolAISettingsInput 为保存/更新学校级加密 AI 配置的请求体。
type UpsertSchoolAISettingsInput struct {
	Provider    string `json:"provider"`
	BaseURL     string `json:"baseUrl"`
	Model       string `json:"model"`
	APIKey      string `json:"apiKey,omitempty"`
	ClearAPIKey bool   `json:"clearApiKey,omitempty"`
	IsEnabled   bool   `json:"isEnabled"`
}

// TestSchoolAISettingsInput 为测试学校级 AI 配置连通性的请求体。
type TestSchoolAISettingsInput struct {
	Provider string `json:"provider"`
	BaseURL  string `json:"baseUrl,omitempty"`
	Model    string `json:"model,omitempty"`
	APIKey   string `json:"apiKey,omitempty"`
}

// AIStatusResponse 为公开及登录态实时 AI 服务状态摘要（绝不泄露密钥或敏感配置）。
type AIStatusResponse struct {
	Ready            bool   `json:"ready"`
	Mode             string `json:"mode"`   // "live" | "mock"
	Source           string `json:"source"` // "school" | "env" | "mock"
	Degraded         bool   `json:"degraded"`
	DegradeReason    string `json:"degradeReason,omitempty"`
	Provider         string `json:"provider"`
	Model            string `json:"model"`
	SchoolConfigured bool   `json:"schoolConfigured"`
}

// SchoolAISettingsService 管理学校级加密 AI 配置读写、连通性校验、租户隔离及实时状态感知。
type SchoolAISettingsService struct {
	store    repository.SchoolAISettingsStore
	cipher   *ai.SecretCipher
	registry *ai.Registry
	auditSvc *AuditService
	isProd   bool

	cacheMu     sync.Mutex
	configCache map[string]*schoolAIConfigCacheEntry
	configLRU   *list.List
	cacheTTL    time.Duration
	cacheMax    int
	now         func() time.Time
}

// SetAuditService 注入学校级安全审计日志服务。
func (s *SchoolAISettingsService) SetAuditService(auditSvc *AuditService) {
	if s == nil {
		return
	}
	s.auditSvc = auditSvc
}

// NewSchoolAISettingsService 构造学校级 AI 配置服务。
func NewSchoolAISettingsService(
	store repository.SchoolAISettingsStore,
	cipher *ai.SecretCipher,
	registry *ai.Registry,
	isProd bool,
) *SchoolAISettingsService {
	return &SchoolAISettingsService{
		store:       store,
		cipher:      cipher,
		registry:    registry,
		isProd:      isProd,
		configCache: make(map[string]*schoolAIConfigCacheEntry),
		configLRU:   list.New(),
		cacheTTL:    defaultSchoolAIConfigCacheTTL,
		cacheMax:    defaultSchoolAIConfigCacheSize,
		now:         func() time.Time { return time.Now().UTC() },
	}
}

// InvalidateSchoolAIConfigCache 主动失效指定学校的进程内 AI 配置缓存。
func (s *SchoolAISettingsService) InvalidateSchoolAIConfigCache(schoolID string) {
	if s == nil {
		return
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return
	}
	s.cacheMu.Lock()
	if entry, ok := s.configCache[sid]; ok {
		if s.configLRU != nil && entry.elem != nil {
			s.configLRU.Remove(entry.elem)
		}
		delete(s.configCache, sid)
	}
	s.cacheMu.Unlock()
}

func (s *SchoolAISettingsService) nowUTC() time.Time {
	if s != nil && s.now != nil {
		return s.now()
	}
	return time.Now().UTC()
}

func (s *SchoolAISettingsService) getCachedSchoolConfig(schoolID string, now time.Time) (*ai.SchoolAIConfig, bool) {
	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	if s.configCache == nil {
		return nil, false
	}
	entry, ok := s.configCache[schoolID]
	if !ok {
		return nil, false
	}
	if !now.Before(entry.expiresAt) {
		if s.configLRU != nil && entry.elem != nil {
			s.configLRU.Remove(entry.elem)
		}
		delete(s.configCache, schoolID)
		return nil, false
	}
	if s.configLRU != nil && entry.elem != nil {
		s.configLRU.MoveToFront(entry.elem)
	}
	if entry.cfg == nil {
		return nil, true
	}
	cp := *entry.cfg
	return &cp, true
}

func (s *SchoolAISettingsService) setCachedSchoolConfig(schoolID string, cfg *ai.SchoolAIConfig, now time.Time) {
	ttl := s.cacheTTL
	if ttl <= 0 {
		ttl = defaultSchoolAIConfigCacheTTL
	}
	maxItems := s.cacheMax
	if maxItems <= 0 {
		maxItems = defaultSchoolAIConfigCacheSize
	}
	var stored *ai.SchoolAIConfig
	if cfg != nil {
		cp := *cfg
		stored = &cp
	}

	s.cacheMu.Lock()
	defer s.cacheMu.Unlock()
	if s.configCache == nil {
		s.configCache = make(map[string]*schoolAIConfigCacheEntry)
	}
	if s.configLRU == nil {
		s.configLRU = list.New()
	}
	if existing, ok := s.configCache[schoolID]; ok {
		existing.cfg = stored
		existing.expiresAt = now.Add(ttl)
		if existing.elem != nil {
			s.configLRU.MoveToFront(existing.elem)
		}
		return
	}
	for len(s.configCache) >= maxItems {
		back := s.configLRU.Back()
		if back == nil {
			break
		}
		oldest := back.Value.(*schoolAIConfigCacheEntry)
		s.configLRU.Remove(back)
		delete(s.configCache, oldest.schoolID)
	}
	entry := &schoolAIConfigCacheEntry{
		schoolID:  schoolID,
		cfg:       stored,
		expiresAt: now.Add(ttl),
	}
	entry.elem = s.configLRU.PushFront(entry)
	s.configCache[schoolID] = entry
}

func requireSchoolConfigManager(user *auth.AuthUser) (string, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" {
		return "", apierror.Unauthorized("UNAUTHORIZED", "请先登录后再操作学校级 AI 配置。")
	}
	if user.Role != "admin" {
		return "", apierror.Forbidden("FORBIDDEN", "仅学校管理员可查看或修改学校级 AI 配置。")
	}
	if user.IsDemo || auth.IsDemoUserID(user.ID) {
		return "", apierror.Forbidden("FORBIDDEN", "演示账号无权查看或修改学校级 AI 配置。")
	}
	schoolID := strings.TrimSpace(user.SchoolID)
	if schoolID == "" {
		return "", apierror.Forbidden("FORBIDDEN", "当前账号未绑定学校租户，无法操作学校级 AI 配置。")
	}
	return schoolID, nil
}

func normalizeComparableBaseURL(raw string) string {
	return strings.TrimRight(strings.TrimSpace(raw), "/")
}

func schoolEndpointChanged(existing *repository.SchoolAISettingsRecord, providerID ai.ProviderID, baseURL string) bool {
	if existing == nil {
		return false
	}
	existingProvider := strings.ToLower(strings.TrimSpace(existing.Provider))
	existingBaseURL := normalizeComparableBaseURL(existing.BaseURL)
	targetBaseURL := normalizeComparableBaseURL(baseURL)
	return existingProvider != string(providerID) || existingBaseURL != targetBaseURL
}

func schoolAISettingsAuditSnapshot(rec *repository.SchoolAISettingsRecord) map[string]any {
	if rec == nil {
		return map[string]any{
			"configured": false,
		}
	}
	return map[string]any{
		"configured":     true,
		"provider":       rec.Provider,
		"base_url":       rec.BaseURL,
		"model":          rec.Model,
		"is_enabled":     rec.IsEnabled,
		"key_configured": strings.TrimSpace(rec.EncryptedAPIKey) != "",
		"key_hint":       rec.KeyHint,
	}
}

func normalizeSchoolProvider(raw string) (ai.ProviderID, error) {
	id, ok := ai.NormalizeProviderID(raw)
	if !ok || id == ai.ProviderMock {
		return "", apierror.BadRequest("INVALID_PROVIDER", "学校级 AI 提供商仅支持 openai、gemini、anthropic 或 custom。")
	}
	return id, nil
}

func defaultModelForProvider(id ai.ProviderID) string {
	switch id {
	case ai.ProviderOpenAI:
		return config.DefaultOpenAIModel
	case ai.ProviderGemini:
		return config.DefaultGeminiModel
	case ai.ProviderAnthropic:
		return config.DefaultAnthropicModel
	case ai.ProviderCustom:
		return config.DefaultCustomAIModel
	default:
		return config.DefaultOpenAIModel
	}
}

func (s *SchoolAISettingsService) validateSchoolBaseURL(provider ai.ProviderID, rawBaseURL string) (string, error) {
	trimmed := strings.TrimSpace(rawBaseURL)
	if provider == ai.ProviderCustom && trimmed == "" {
		return "", apierror.BadRequest(ai.ErrCodeInvalidBaseURL, "自定义兼容接口必须填写合法的公网 Base URL。")
	}
	if trimmed == "" {
		return "", nil
	}
	normalized, err := ai.ValidateBaseURL(trimmed, s.isProd)
	if err != nil {
		return "", apierror.BadRequest(ai.ErrCodeInvalidBaseURL, "Base URL 不合法或命中内网/受限地址（SSRF 防护已拦截）。")
	}
	return normalized, nil
}

func (s *SchoolAISettingsService) effectiveSourceForSchool(rec *repository.SchoolAISettingsRecord) string {
	if rec != nil && rec.IsEnabled && strings.TrimSpace(rec.EncryptedAPIKey) != "" {
		return "school"
	}
	if s.registry != nil {
		if _, _, ok := s.registry.HasConfiguredExternalEnvProvider(); ok {
			return "env"
		}
	}
	return "mock"
}

func (s *SchoolAISettingsService) toView(schoolID string, rec *repository.SchoolAISettingsRecord) SchoolAISettingsView {
	view := SchoolAISettingsView{
		SchoolID:        schoolID,
		Configured:      false,
		Provider:        string(ai.ProviderOpenAI),
		BaseURL:         "",
		Model:           config.DefaultOpenAIModel,
		HasAPIKey:       false,
		KeyHint:         "",
		IsEnabled:       false,
		LastTestStatus:  "",
		EffectiveSource: s.effectiveSourceForSchool(rec),
	}
	if rec == nil {
		return view
	}
	view.Configured = true
	view.Provider = rec.Provider
	view.BaseURL = rec.BaseURL
	view.Model = rec.Model
	view.HasAPIKey = strings.TrimSpace(rec.EncryptedAPIKey) != ""
	view.KeyHint = rec.KeyHint
	view.IsEnabled = rec.IsEnabled
	view.LastTestStatus = rec.LastTestStatus
	view.UpdatedBy = rec.UpdatedBy
	if rec.LastTestedAt != nil {
		formatted := rec.LastTestedAt.UTC().Format(time.RFC3339)
		view.LastTestedAt = &formatted
	}
	if !rec.UpdatedAt.IsZero() {
		formatted := rec.UpdatedAt.UTC().Format(time.RFC3339)
		view.UpdatedAt = &formatted
	}
	return view
}

// GetSchoolSettings 返回当前用户所属学校的 AI 配置脱敏视图（仅教师/管理员可访问）。
func (s *SchoolAISettingsService) GetSchoolSettings(ctx context.Context, user *auth.AuthUser) (SchoolAISettingsView, error) {
	schoolID, err := requireSchoolConfigManager(user)
	if err != nil {
		return SchoolAISettingsView{}, err
	}
	if s.store == nil {
		return s.toView(schoolID, nil), nil
	}
	rec, err := s.store.GetBySchoolID(ctx, schoolID)
	if err != nil {
		return SchoolAISettingsView{}, apierror.Internal("读取学校级 AI 配置失败。")
	}
	return s.toView(schoolID, rec), nil
}

// UpsertSchoolSettings 校验权限、SSRF 防护并使用 AES-256-GCM 加密后持久化学校级 AI 配置。
func (s *SchoolAISettingsService) UpsertSchoolSettings(
	ctx context.Context,
	user *auth.AuthUser,
	in UpsertSchoolAISettingsInput,
) (SchoolAISettingsView, error) {
	schoolID, err := requireSchoolConfigManager(user)
	if err != nil {
		return SchoolAISettingsView{}, err
	}
	if s.store == nil || s.cipher == nil {
		return SchoolAISettingsView{}, apierror.Internal("学校级 AI 配置存储未初始化。")
	}

	providerID, err := normalizeSchoolProvider(in.Provider)
	if err != nil {
		return SchoolAISettingsView{}, err
	}
	baseURL, err := s.validateSchoolBaseURL(providerID, in.BaseURL)
	if err != nil {
		return SchoolAISettingsView{}, err
	}
	model := strings.TrimSpace(in.Model)
	if model == "" {
		model = defaultModelForProvider(providerID)
	}

	existing, err := s.store.GetBySchoolID(ctx, schoolID)
	if err != nil {
		return SchoolAISettingsView{}, apierror.Internal("读取学校级 AI 配置失败。")
	}

	encryptedKey := ""
	keyHint := ""
	recID := "sai_" + ai.RandomHex(6)
	if existing != nil {
		recID = existing.ID
		encryptedKey = existing.EncryptedAPIKey
		keyHint = existing.KeyHint
	}

	trimmedNewKey := strings.TrimSpace(in.APIKey)
	endpointChanged := schoolEndpointChanged(existing, providerID, baseURL)
	if existing != nil && strings.TrimSpace(existing.EncryptedAPIKey) != "" && !in.ClearAPIKey && trimmedNewKey == "" && endpointChanged {
		return SchoolAISettingsView{}, apierror.BadRequest(
			ai.ErrCodeCustomEndpointRequiresAPIKey,
			"变更 AI 提供商或 Base URL 时必须重新输入 API Key，或先清除已保存密钥。",
		)
	}
	if in.ClearAPIKey {
		encryptedKey = ""
		keyHint = ""
	} else if trimmedNewKey != "" {
		enc, encErr := s.cipher.Encrypt(trimmedNewKey)
		if encErr != nil {
			return SchoolAISettingsView{}, apierror.Internal("加密 API Key 失败。")
		}
		encryptedKey = enc
		keyHint = ai.MaskAPIKey(trimmedNewKey)
	}

	isEnabled := in.IsEnabled
	if isEnabled && strings.TrimSpace(encryptedKey) == "" {
		return SchoolAISettingsView{}, apierror.BadRequest("API_KEY_REQUIRED", "启用学校级 AI 配置前必须提供有效的 API Key。")
	}
	if in.ClearAPIKey {
		isEnabled = false
	}

	updatedBy := user.ID
	saved, err := s.store.Upsert(ctx, repository.SchoolAISettingsRecord{
		ID:              recID,
		SchoolID:        schoolID,
		Provider:        string(providerID),
		BaseURL:         baseURL,
		Model:           model,
		EncryptedAPIKey: encryptedKey,
		KeyHint:         keyHint,
		IsEnabled:       isEnabled,
		UpdatedBy:       &updatedBy,
	})
	if err != nil {
		return SchoolAISettingsView{}, apierror.Internal("保存学校级 AI 配置失败。")
	}
	s.InvalidateSchoolAIConfigCache(schoolID)
	if s.auditSvc != nil {
		afterSnap := schoolAISettingsAuditSnapshot(saved)
		afterSnap["key_updated"] = trimmedNewKey != ""
		afterSnap["key_cleared"] = in.ClearAPIKey
		afterSnap["endpoint_changed"] = endpointChanged
		if auditErr := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       schoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "school.ai_settings.update",
			ResourceType:   "school_ai_settings",
			ResourceID:     saved.ID,
			BeforeSnapshot: schoolAISettingsAuditSnapshot(existing),
			AfterSnapshot:  afterSnap,
		}); auditErr != nil {
			return SchoolAISettingsView{}, auditErr
		}
	}
	return s.toView(schoolID, saved), nil
}

// DeleteSchoolSettings 清除当前学校的 AI 配置，使其回退至服务端环境变量或本地模拟模式。
func (s *SchoolAISettingsService) DeleteSchoolSettings(ctx context.Context, user *auth.AuthUser) error {
	schoolID, err := requireSchoolConfigManager(user)
	if err != nil {
		return err
	}
	if s.store == nil {
		return nil
	}
	var existing *repository.SchoolAISettingsRecord
	if s.auditSvc != nil {
		existing, _ = s.store.GetBySchoolID(ctx, schoolID)
	}
	if err := s.store.DeleteBySchoolID(ctx, schoolID); err != nil {
		return apierror.Internal("清除学校级 AI 配置失败。")
	}
	s.InvalidateSchoolAIConfigCache(schoolID)
	if s.auditSvc != nil {
		resourceID := schoolID
		if existing != nil && strings.TrimSpace(existing.ID) != "" {
			resourceID = existing.ID
		}
		if auditErr := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       schoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "school.ai_settings.delete",
			ResourceType:   "school_ai_settings",
			ResourceID:     resourceID,
			BeforeSnapshot: schoolAISettingsAuditSnapshot(existing),
			AfterSnapshot: map[string]any{
				"deleted":    true,
				"configured": false,
			},
		}); auditErr != nil {
			return auditErr
		}
	}
	return nil
}

// TestSchoolSettings 测试学校级 AI 配置连通性（支持使用新传入的 Key 或已加密落库的 Key），并记录测试状态。
func (s *SchoolAISettingsService) TestSchoolSettings(
	ctx context.Context,
	user *auth.AuthUser,
	in TestSchoolAISettingsInput,
) (ai.TestConnectionResponse, error) {
	schoolID, err := requireSchoolConfigManager(user)
	if err != nil {
		return ai.TestConnectionResponse{}, err
	}
	if s.registry == nil {
		return ai.TestConnectionResponse{}, apierror.Internal("AI 注册中心未初始化。")
	}

	providerID, err := normalizeSchoolProvider(in.Provider)
	if err != nil {
		return ai.TestConnectionResponse{}, err
	}
	baseURL, err := s.validateSchoolBaseURL(providerID, in.BaseURL)
	if err != nil {
		return ai.TestConnectionResponse{}, err
	}

	var existing *repository.SchoolAISettingsRecord
	if s.store != nil {
		existing, err = s.store.GetBySchoolID(ctx, schoolID)
		if err != nil {
			return ai.TestConnectionResponse{}, apierror.Internal("读取学校级 AI 配置失败。")
		}
	}

	apiKey := strings.TrimSpace(in.APIKey)
	providedNewKey := apiKey != ""
	endpointChanged := schoolEndpointChanged(existing, providerID, baseURL)
	usedStoredKey := false
	if apiKey == "" && existing != nil && strings.TrimSpace(existing.EncryptedAPIKey) != "" {
		if endpointChanged {
			return ai.TestConnectionResponse{}, apierror.BadRequest(
				ai.ErrCodeCustomEndpointRequiresAPIKey,
				"变更 AI 提供商或 Base URL 时必须重新输入 API Key，严禁将已保存密钥发往新端点。",
			)
		}
		if s.cipher != nil {
			decrypted, decErr := s.cipher.Decrypt(existing.EncryptedAPIKey)
			if decErr != nil {
				return ai.TestConnectionResponse{}, apierror.Internal("解密已保存的学校 AI 密钥失败，请重新输入新密钥。")
			}
			apiKey = decrypted
			usedStoredKey = true
		}
	}

	if apiKey == "" && providerID != ai.ProviderMock {
		return ai.TestConnectionResponse{}, apierror.BadRequest(
			"SCHOOL_AI_API_KEY_REQUIRED",
			"当前学校尚未保存可用 AI API Key，请先填写 API Key 后再测试连通性，禁止空密钥回退平台默认密钥。",
		)
	}

	model := strings.TrimSpace(in.Model)
	if model == "" && existing != nil && existing.Provider == string(providerID) && strings.TrimSpace(existing.Model) != "" {
		model = existing.Model
	}
	if model == "" {
		model = defaultModelForProvider(providerID)
	}

	testCtx := withUserCallMeta(ctx, user, "school.ai_settings.test")
	if providerID != ai.ProviderMock {
		testCtx = ai.WithRequireBYOK(testCtx)
	}
	res := s.registry.TestConnection(testCtx, ai.TestConnectionRequest{
		Provider: string(providerID),
		Model:    model,
		APIKey:   apiKey,
		BaseURL:  baseURL,
	})
	if res.Error != "" && apiKey != "" {
		res.Error = ai.SanitizeSecrets(res.Error, apiKey)
	}

	if existing != nil && s.store != nil {
		status := "failed"
		if res.OK {
			status = "ok"
		}
		_ = s.store.UpdateTestStatus(ctx, schoolID, status, time.Now().UTC())
	}

	if s.auditSvc != nil {
		resourceID := schoolID
		if existing != nil && strings.TrimSpace(existing.ID) != "" {
			resourceID = existing.ID
		}
		if auditErr := s.auditSvc.Record(ctx, AuditRecordInput{
			SchoolID:       schoolID,
			ActorID:        user.ID,
			ActorRole:      user.Role,
			Action:         "school.ai_settings.test",
			ResourceType:   "school_ai_settings",
			ResourceID:     resourceID,
			BeforeSnapshot: schoolAISettingsAuditSnapshot(existing),
			AfterSnapshot: map[string]any{
				"provider":         string(providerID),
				"base_url":         baseURL,
				"model":            model,
				"used_stored_key":  usedStoredKey,
				"provided_new_key": providedNewKey,
				"endpoint_changed": endpointChanged,
				"test_ok":          res.OK,
				"latency_ms":       res.LatencyMs,
			},
		}); auditErr != nil {
			return ai.TestConnectionResponse{}, auditErr
		}
	}

	return res, nil
}

// ResolveSchoolAIConfig 实现 ai.SchoolAIConfigResolver，供 ai.Registry 按学校租户解析已启用的加密配置。
// 内部使用短 TTL 进程内缓存（含负缓存支持），在配置写入/删除时主动失效。
func (s *SchoolAISettingsService) ResolveSchoolAIConfig(ctx context.Context, schoolID string) (*ai.SchoolAIConfig, error) {
	if s == nil || s.store == nil || s.cipher == nil {
		return nil, nil
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return nil, nil
	}
	now := s.nowUTC()
	if cached, hit := s.getCachedSchoolConfig(sid, now); hit {
		return cached, nil
	}

	rec, err := s.store.GetBySchoolID(ctx, sid)
	if err != nil {
		return nil, err
	}
	if rec == nil || !rec.IsEnabled || strings.TrimSpace(rec.EncryptedAPIKey) == "" {
		s.setCachedSchoolConfig(sid, nil, now)
		return nil, nil
	}
	providerID, ok := ai.NormalizeProviderID(rec.Provider)
	if !ok || providerID == ai.ProviderMock {
		s.setCachedSchoolConfig(sid, nil, now)
		return nil, nil
	}
	plainKey, err := s.cipher.Decrypt(rec.EncryptedAPIKey)
	if err != nil {
		return nil, err
	}
	if strings.TrimSpace(plainKey) == "" {
		s.setCachedSchoolConfig(sid, nil, now)
		return nil, nil
	}
	model := strings.TrimSpace(rec.Model)
	if model == "" {
		model = defaultModelForProvider(providerID)
	}
	resolved := &ai.SchoolAIConfig{
		SchoolID: sid,
		Provider: providerID,
		BaseURL:  strings.TrimSpace(rec.BaseURL),
		Model:    model,
		APIKey:   plainKey,
	}
	s.setCachedSchoolConfig(sid, resolved, now)
	return resolved, nil
}

// GetPublicStatus 返回实时 AI 服务状态摘要（正式登录态严格隔离至当前学校，匿名态与沙盒体验态仅返回站点脱敏摘要）。
func (s *SchoolAISettingsService) GetPublicStatus(ctx context.Context, user *auth.AuthUser) AIStatusResponse {
	isSandboxUser := user != nil && (user.IsSandbox || strings.TrimSpace(user.SchoolID) == auth.SandboxSchoolID)

	// 1. 已登录正式用户：严格按当前学校租户检查学校级加密配置（沙盒虚拟租户跳过此步）
	if user != nil && !isSandboxUser && strings.TrimSpace(user.SchoolID) != "" && s.store != nil {
		if rec, err := s.store.GetBySchoolID(ctx, user.SchoolID); err == nil && rec != nil && rec.IsEnabled && strings.TrimSpace(rec.EncryptedAPIKey) != "" {
			model := strings.TrimSpace(rec.Model)
			if providerID, ok := ai.NormalizeProviderID(rec.Provider); ok && model == "" {
				model = defaultModelForProvider(providerID)
			}
			return AIStatusResponse{
				Ready:            true,
				Mode:             "live",
				Source:           "school",
				Degraded:         false,
				Provider:         rec.Provider,
				Model:            model,
				SchoolConfigured: true,
			}
		}
	}

	// 2. 服务端环境变量配置检查
	if s.registry != nil {
		if provID, model, ok := s.registry.HasConfiguredExternalEnvProvider(); ok {
			return AIStatusResponse{
				Ready:            true,
				Mode:             "live",
				Source:           "env",
				Degraded:         false,
				Provider:         string(provID),
				Model:            model,
				SchoolConfigured: false,
			}
		}
	}

	// 3. 匿名态（登录页）与只读沙盒体验态：检查是否存在已启用的学校配置（仅返回脱敏摘要，不暴露学校 ID 或密钥）
	if (user == nil || isSandboxUser) && s.store != nil {
		if hasAny, provider, model, err := s.store.HasAnyEnabled(ctx); err == nil && hasAny {
			model = strings.TrimSpace(model)
			if providerID, ok := ai.NormalizeProviderID(provider); ok && model == "" {
				model = defaultModelForProvider(providerID)
			}
			return AIStatusResponse{
				Ready:            true,
				Mode:             "live",
				Source:           "school",
				Degraded:         false,
				Provider:         provider,
				Model:            model,
				SchoolConfigured: true,
			}
		}
	}

	// 4. 均未配置真实外部模型：明确返回演示降级态
	return AIStatusResponse{
		Ready:            false,
		Mode:             "mock",
		Source:           "mock",
		Degraded:         true,
		DegradeReason:    "未配置学校级加密 AI 密钥或服务端环境变量，当前运行于本地演示降级模式。",
		Provider:         string(ai.ProviderMock),
		Model:            "trieduos-k12-dev-mock-v1",
		SchoolConfigured: false,
	}
}
