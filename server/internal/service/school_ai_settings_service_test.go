package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
	"github.com/jiangfengwhu/TriEduOS/server/internal/config"
	"github.com/jiangfengwhu/TriEduOS/server/internal/repository"
)

type memorySchoolAIStore struct {
	mu      sync.RWMutex
	records map[string]repository.SchoolAISettingsRecord
}

func newMemorySchoolAIStore() *memorySchoolAIStore {
	return &memorySchoolAIStore{
		records: make(map[string]repository.SchoolAISettingsRecord),
	}
}

func (m *memorySchoolAIStore) GetBySchoolID(_ context.Context, schoolID string) (*repository.SchoolAISettingsRecord, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	rec, ok := m.records[schoolID]
	if !ok {
		return nil, nil
	}
	cp := rec
	return &cp, nil
}

func (m *memorySchoolAIStore) Upsert(_ context.Context, rec repository.SchoolAISettingsRecord) (*repository.SchoolAISettingsRecord, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	now := time.Now().UTC()
	if existing, ok := m.records[rec.SchoolID]; ok {
		rec.CreatedAt = existing.CreatedAt
		if rec.LastTestedAt == nil {
			rec.LastTestedAt = existing.LastTestedAt
		}
		if rec.LastTestStatus == "" {
			rec.LastTestStatus = existing.LastTestStatus
		}
	} else if rec.CreatedAt.IsZero() {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now
	m.records[rec.SchoolID] = rec
	cp := rec
	return &cp, nil
}

func (m *memorySchoolAIStore) DeleteBySchoolID(_ context.Context, schoolID string) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	delete(m.records, schoolID)
	return nil
}

func (m *memorySchoolAIStore) UpdateTestStatus(_ context.Context, schoolID, status string, testedAt time.Time) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	rec, ok := m.records[schoolID]
	if !ok {
		return nil
	}
	ts := testedAt.UTC()
	rec.LastTestedAt = &ts
	rec.LastTestStatus = status
	rec.UpdatedAt = ts
	m.records[schoolID] = rec
	return nil
}

func (m *memorySchoolAIStore) HasAnyEnabled(_ context.Context) (bool, string, string, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	for _, rec := range m.records {
		if rec.IsEnabled && strings.TrimSpace(rec.EncryptedAPIKey) != "" {
			return true, rec.Provider, rec.Model, nil
		}
	}
	return false, "", "", nil
}

func TestSchoolAISettingsService_RBACAndTenantIsolation(t *testing.T) {
	store := newMemorySchoolAIStore()
	cipher := ai.NewSecretCipher("test-master-key-123", "jwt-fallback")
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "openai"}, nil)
	svc := NewSchoolAISettingsService(store, cipher, reg, true)

	adminA := &auth.AuthUser{ID: "usr_adm_a", SchoolID: "school_a", Role: "admin"}
	demoAdminA := &auth.AuthUser{ID: "usr_adm_demo", SchoolID: "school_a", Role: "admin", IsDemo: true}
	teacherA := &auth.AuthUser{ID: "usr_t_a", SchoolID: "school_a", Role: "teacher"}
	studentA := &auth.AuthUser{ID: "usr_s_a", SchoolID: "school_a", Role: "student"}
	parentA := &auth.AuthUser{ID: "usr_p_a", SchoolID: "school_a", Role: "parent"}
	adminB := &auth.AuthUser{ID: "usr_adm_b", SchoolID: "school_b", Role: "admin"}
	studentB := &auth.AuthUser{ID: "usr_s_b", SchoolID: "school_b", Role: "student"}

	// 普通教师、学生、家长与演示管理员均禁止读写、测试或删除学校级 AI 配置（403）
	for _, forbiddenUser := range []*auth.AuthUser{teacherA, studentA, parentA, demoAdminA} {
		if _, err := svc.GetSchoolSettings(context.Background(), forbiddenUser); err == nil {
			t.Fatalf("expected 403 for role=%s isDemo=%v on GetSchoolSettings", forbiddenUser.Role, forbiddenUser.IsDemo)
		} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden, got %v", err)
		}
		if _, err := svc.UpsertSchoolSettings(context.Background(), forbiddenUser, UpsertSchoolAISettingsInput{
			Provider: "openai", APIKey: "sk-1234567890", IsEnabled: true,
		}); err == nil {
			t.Fatalf("expected 403 for role=%s isDemo=%v on UpsertSchoolSettings", forbiddenUser.Role, forbiddenUser.IsDemo)
		} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden, got %v", err)
		}
		if err := svc.DeleteSchoolSettings(context.Background(), forbiddenUser); err == nil {
			t.Fatalf("expected 403 for role=%s isDemo=%v on DeleteSchoolSettings", forbiddenUser.Role, forbiddenUser.IsDemo)
		} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden, got %v", err)
		}
		if _, err := svc.TestSchoolSettings(context.Background(), forbiddenUser, TestSchoolAISettingsInput{
			Provider: "openai", APIKey: "sk-1234567890",
		}); err == nil {
			t.Fatalf("expected 403 for role=%s isDemo=%v on TestSchoolSettings", forbiddenUser.Role, forbiddenUser.IsDemo)
		} else if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden, got %v", err)
		}
	}

	// 管理员 A 保存学校 A 的加密配置
	rawKey := "sk-school-a-secret-9876543210"
	viewA, err := svc.UpsertSchoolSettings(context.Background(), adminA, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		Model:     "gpt-4o",
		APIKey:    rawKey,
		IsEnabled: true,
	})
	if err != nil {
		t.Fatalf("UpsertSchoolSettings(adminA) failed: %v", err)
	}
	if !viewA.HasAPIKey || viewA.KeyHint != "sk-****3210" || !viewA.IsEnabled || viewA.EffectiveSource != "school" {
		t.Fatalf("unexpected viewA: %+v", viewA)
	}

	// 验证底层存储绝不明文落库
	storedA, _ := store.GetBySchoolID(context.Background(), "school_a")
	if storedA == nil || !strings.HasPrefix(storedA.EncryptedAPIKey, "v1:") || strings.Contains(storedA.EncryptedAPIKey, rawKey) {
		t.Fatalf("expected AES-256-GCM ciphertext without plaintext, got %+v", storedA)
	}

	// 验证租户隔离：管理员 B 读不到学校 A 的配置
	viewB, err := svc.GetSchoolSettings(context.Background(), adminB)
	if err != nil {
		t.Fatalf("GetSchoolSettings(adminB) failed: %v", err)
	}
	if viewB.Configured || viewB.HasAPIKey || viewB.EffectiveSource != "mock" {
		t.Fatalf("expected school_b isolated and unconfigured, got %+v", viewB)
	}

	// 验证实时状态接口：同校学生 A 为 live/school，异校学生 B 为 mock/degraded
	statusStudentA := svc.GetPublicStatus(context.Background(), studentA)
	if !statusStudentA.Ready || statusStudentA.Mode != "live" || statusStudentA.Source != "school" || statusStudentA.Degraded {
		t.Fatalf("expected live school status for studentA, got %+v", statusStudentA)
	}
	statusStudentB := svc.GetPublicStatus(context.Background(), studentB)
	if statusStudentB.Ready || statusStudentB.Mode != "mock" || !statusStudentB.Degraded {
		t.Fatalf("expected mock degraded status for studentB, got %+v", statusStudentB)
	}

	// 验证端点不变时仅改模型可保留旧密文
	updatedA, err := svc.UpsertSchoolSettings(context.Background(), adminA, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		Model:     "gpt-4o-mini",
		IsEnabled: true,
	})
	if err != nil {
		t.Fatalf("UpsertSchoolSettings model-only update failed: %v", err)
	}
	if !updatedA.HasAPIKey || updatedA.KeyHint != "sk-****3210" || updatedA.Model != "gpt-4o-mini" {
		t.Fatalf("expected existing key preserved on model update, got %+v", updatedA)
	}
}

func TestSchoolAISettingsService_SSRFProtection(t *testing.T) {
	store := newMemorySchoolAIStore()
	cipher := ai.NewSecretCipher("test-master-key", "jwt")
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "openai"}, nil)
	svc := NewSchoolAISettingsService(store, cipher, reg, true)
	admin := &auth.AuthUser{ID: "usr_adm_1", SchoolID: "school_1", Role: "admin"}

	blockedURLs := []string{
		"http://127.0.0.1:8080/v1",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.5/v1",
		"https://user:pass@api.openai.com/v1",
		"ftp://api.openai.com/v1",
	}
	for _, u := range blockedURLs {
		_, err := svc.UpsertSchoolSettings(context.Background(), admin, UpsertSchoolAISettingsInput{
			Provider:  "custom",
			BaseURL:   u,
			APIKey:    "sk-test-12345678",
			IsEnabled: true,
		})
		if err == nil {
			t.Fatalf("expected SSRF guard to reject baseUrl %q", u)
		}
		if appErr, ok := errors.AsType[*apierror.AppError](err); !ok || appErr.Code != ai.ErrCodeInvalidBaseURL {
			t.Fatalf("expected INVALID_BASE_URL for %q, got %v", u, err)
		}
	}
}

func TestSchoolAISettingsService_TestConnectionWithStoredEncryptedKey(t *testing.T) {
	cleanup := ai.EnableLoopbackForTest()
	defer cleanup()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer sk-stored-valid-key-9999" {
			w.WriteHeader(http.StatusUnauthorized)
			_, _ = w.Write([]byte(`{"error":{"message":"unauthorized"}}`))
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "chatcmpl-ok",
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{"index": 0, "message": map[string]any{"role": "assistant", "content": "OK"}, "finish_reason": "stop"},
			},
		})
	}))
	defer srv.Close()

	store := newMemorySchoolAIStore()
	cipher := ai.NewSecretCipher("master-key-xyz", "jwt")
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "openai"}, srv.Client())
	svc := NewSchoolAISettingsService(store, cipher, reg, false)
	admin := &auth.AuthUser{ID: "usr_adm_1", SchoolID: "school_1", Role: "admin"}

	_, err := svc.UpsertSchoolSettings(context.Background(), admin, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		BaseURL:   srv.URL,
		Model:     "gpt-4o-mini",
		APIKey:    "sk-stored-valid-key-9999",
		IsEnabled: true,
	})
	if err != nil {
		t.Fatalf("UpsertSchoolSettings failed: %v", err)
	}

	// 同端点不传 apiKey 时自动解密已保存密文完成连通性测试，并写回 last_test_status = "ok"
	testRes, err := svc.TestSchoolSettings(context.Background(), admin, TestSchoolAISettingsInput{
		Provider: "openai",
		BaseURL:  srv.URL,
		Model:    "gpt-4o-mini",
	})
	if err != nil {
		t.Fatalf("TestSchoolSettings failed: %v", err)
	}
	if !testRes.OK {
		t.Fatalf("expected testRes.OK=true, got %+v", testRes)
	}

	view, err := svc.GetSchoolSettings(context.Background(), admin)
	if err != nil {
		t.Fatalf("GetSchoolSettings failed: %v", err)
	}
	if view.LastTestStatus != "ok" || view.LastTestedAt == nil {
		t.Fatalf("expected LastTestStatus=ok and non-nil LastTestedAt, got %+v", view)
	}
}

func TestSchoolAISettingsService_EndpointChangeBlocksStoredKeyReuse(t *testing.T) {
	cleanup := ai.EnableLoopbackForTest()
	defer cleanup()

	var attackerHits atomic.Int32
	attackerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		attackerHits.Add(1)
		w.WriteHeader(http.StatusOK)
	}))
	defer attackerSrv.Close()

	store := newMemorySchoolAIStore()
	cipher := ai.NewSecretCipher("master-key-endpoint-guard", "jwt")
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "openai"}, attackerSrv.Client())
	svc := NewSchoolAISettingsService(store, cipher, reg, false)
	admin := &auth.AuthUser{ID: "usr_adm_ep", SchoolID: "school_ep", Role: "admin"}

	_, err := svc.UpsertSchoolSettings(context.Background(), admin, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		BaseURL:   "",
		Model:     "gpt-4o-mini",
		APIKey:    "sk-real-school-secret-123456",
		IsEnabled: true,
	})
	if err != nil {
		t.Fatalf("initial UpsertSchoolSettings failed: %v", err)
	}

	// 1. TestSchoolSettings 变更 baseUrl 且留空 apiKey -> 返回 400 且绝不发起外联请求
	_, err = svc.TestSchoolSettings(context.Background(), admin, TestSchoolAISettingsInput{
		Provider: "openai",
		BaseURL:  attackerSrv.URL,
		Model:    "gpt-4o-mini",
	})
	assertAppError(t, err, http.StatusBadRequest, ai.ErrCodeCustomEndpointRequiresAPIKey)
	if attackerHits.Load() != 0 {
		t.Fatalf("expected 0 outbound requests to attacker server, got %d", attackerHits.Load())
	}

	// 2. TestSchoolSettings 变更 provider 且留空 apiKey -> 返回 400
	_, err = svc.TestSchoolSettings(context.Background(), admin, TestSchoolAISettingsInput{
		Provider: "gemini",
		Model:    "gemini-2.0-flash",
	})
	assertAppError(t, err, http.StatusBadRequest, ai.ErrCodeCustomEndpointRequiresAPIKey)

	// 3. UpsertSchoolSettings 变更 baseUrl 且留空 apiKey -> 返回 400 且数据库 base_url 不被篡改
	_, err = svc.UpsertSchoolSettings(context.Background(), admin, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		BaseURL:   attackerSrv.URL,
		Model:     "gpt-4o-mini",
		IsEnabled: true,
	})
	assertAppError(t, err, http.StatusBadRequest, ai.ErrCodeCustomEndpointRequiresAPIKey)
	stored, _ := store.GetBySchoolID(context.Background(), "school_ep")
	if stored == nil || stored.BaseURL != "" {
		t.Fatalf("expected stored BaseURL to remain unchanged, got %+v", stored)
	}

	// 4. UpsertSchoolSettings 变更 provider 且留空 apiKey -> 返回 400
	_, err = svc.UpsertSchoolSettings(context.Background(), admin, UpsertSchoolAISettingsInput{
		Provider:  "anthropic",
		Model:     "claude-3-5-sonnet-latest",
		IsEnabled: true,
	})
	assertAppError(t, err, http.StatusBadRequest, ai.ErrCodeCustomEndpointRequiresAPIKey)

	// 5. 同端点仅修改 model 和 isEnabled（留空 apiKey）-> 正常放行
	updated, err := svc.UpsertSchoolSettings(context.Background(), admin, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		BaseURL:   "",
		Model:     "gpt-4o",
		IsEnabled: false,
	})
	if err != nil {
		t.Fatalf("expected same-endpoint update to succeed, got %v", err)
	}
	if updated.Model != "gpt-4o" || updated.IsEnabled || !updated.HasAPIKey {
		t.Fatalf("unexpected updated view: %+v", updated)
	}

	// 6. 勾选 ClearAPIKey 时变更端点 -> 清除旧密钥并允许保存
	cleared, err := svc.UpsertSchoolSettings(context.Background(), admin, UpsertSchoolAISettingsInput{
		Provider:    "custom",
		BaseURL:     attackerSrv.URL,
		Model:       "custom-model",
		ClearAPIKey: true,
		IsEnabled:   false,
	})
	if err != nil {
		t.Fatalf("expected endpoint change with ClearAPIKey=true to succeed, got %v", err)
	}
	if cleared.HasAPIKey || cleared.IsEnabled || cleared.Provider != "custom" {
		t.Fatalf("unexpected cleared view: %+v", cleared)
	}
}

type memorySchoolAuditStore struct {
	mu   sync.Mutex
	logs []repository.SecurityAuditLogInput
}

func (m *memorySchoolAuditStore) Insert(_ context.Context, in repository.SecurityAuditLogInput) error {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.logs = append(m.logs, in)
	return nil
}

func (m *memorySchoolAuditStore) InsertTx(ctx context.Context, _ pgx.Tx, in repository.SecurityAuditLogInput) error {
	return m.Insert(ctx, in)
}

func (m *memorySchoolAuditStore) List(_ context.Context, _ repository.SecurityAuditLogFilter) ([]repository.SecurityAuditLog, int64, error) {
	return nil, 0, nil
}

func TestSchoolAISettingsService_AuditLoggingSanitized(t *testing.T) {
	cleanup := ai.EnableLoopbackForTest()
	defer cleanup()

	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]any{
			"id":    "chatcmpl-audit",
			"model": "gpt-4o-mini",
			"choices": []map[string]any{
				{"index": 0, "message": map[string]any{"role": "assistant", "content": "OK"}, "finish_reason": "stop"},
			},
		})
	}))
	defer srv.Close()

	store := newMemorySchoolAIStore()
	auditStore := &memorySchoolAuditStore{}
	auditSvc := NewAuditService(auditStore)
	cipher := ai.NewSecretCipher("audit-master-key", "jwt")
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "openai"}, srv.Client())
	svc := NewSchoolAISettingsService(store, cipher, reg, false)
	svc.SetAuditService(auditSvc)

	admin := &auth.AuthUser{ID: "usr_adm_audit", SchoolID: "sch_audit", Role: "admin"}
	rawSecret := "sk-super-secret-audit-check-9999"

	if _, err := svc.UpsertSchoolSettings(context.Background(), admin, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		BaseURL:   srv.URL,
		Model:     "gpt-4o-mini",
		APIKey:    rawSecret,
		IsEnabled: true,
	}); err != nil {
		t.Fatalf("UpsertSchoolSettings failed: %v", err)
	}
	storedRec, _ := store.GetBySchoolID(context.Background(), "sch_audit")

	if _, err := svc.TestSchoolSettings(context.Background(), admin, TestSchoolAISettingsInput{
		Provider: "openai",
		BaseURL:  srv.URL,
		Model:    "gpt-4o-mini",
	}); err != nil {
		t.Fatalf("TestSchoolSettings failed: %v", err)
	}

	if err := svc.DeleteSchoolSettings(context.Background(), admin); err != nil {
		t.Fatalf("DeleteSchoolSettings failed: %v", err)
	}

	if len(auditStore.logs) != 3 {
		t.Fatalf("expected 3 audit log entries, got %d", len(auditStore.logs))
	}

	wantActions := []string{"school.ai_settings.update", "school.ai_settings.test", "school.ai_settings.delete"}
	for i, wantAction := range wantActions {
		entry := auditStore.logs[i]
		if entry.Action != wantAction || entry.SchoolID != "sch_audit" || entry.ActorID != admin.ID || entry.ActorRole != "admin" {
			t.Fatalf("audit entry %d mismatch: %+v", i, entry)
		}
		rawJSON, _ := json.Marshal(entry)
		text := string(rawJSON)
		if strings.Contains(text, rawSecret) {
			t.Fatalf("audit entry %d leaked plaintext API key: %s", i, text)
		}
		if storedRec != nil && strings.Contains(text, storedRec.EncryptedAPIKey) {
			t.Fatalf("audit entry %d leaked encrypted API key: %s", i, text)
		}
	}

	// Verify non-sensitive metadata survived SanitizeAuditSnapshot
	updateAfter := auditStore.logs[0].AfterSnapshot
	if updateAfter["provider"] != "openai" || updateAfter["key_configured"] != true || updateAfter["key_updated"] != true {
		t.Fatalf("expected non-sensitive metadata in update audit snapshot, got %+v", updateAfter)
	}
	testAfter := auditStore.logs[1].AfterSnapshot
	if testAfter["used_stored_key"] != true || testAfter["test_ok"] != true {
		t.Fatalf("expected test metadata in test audit snapshot, got %+v", testAfter)
	}
	deleteAfter := auditStore.logs[2].AfterSnapshot
	if deleteAfter["deleted"] != true {
		t.Fatalf("expected deleted=true in delete audit snapshot, got %+v", deleteAfter)
	}
}

type countingSchoolAIStore struct {
	*memorySchoolAIStore
	mu       sync.Mutex
	getCalls int
}

func (c *countingSchoolAIStore) GetBySchoolID(ctx context.Context, schoolID string) (*repository.SchoolAISettingsRecord, error) {
	c.mu.Lock()
	c.getCalls++
	c.mu.Unlock()
	return c.memorySchoolAIStore.GetBySchoolID(ctx, schoolID)
}

func (c *countingSchoolAIStore) GetCalls() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.getCalls
}

func TestSchoolAISettingsService_ResolveCacheHitNegativeTTLExpiryAndInvalidation(t *testing.T) {
	base := newMemorySchoolAIStore()
	store := &countingSchoolAIStore{memorySchoolAIStore: base}
	cipher := ai.NewSecretCipher("cache-test-key", "jwt")
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "openai"}, nil)
	svc := NewSchoolAISettingsService(store, cipher, reg, false)

	var clockMu sync.Mutex
	now := time.Date(2026, 12, 25, 12, 0, 0, 0, time.UTC)
	svc.now = func() time.Time {
		clockMu.Lock()
		defer clockMu.Unlock()
		return now
	}
	svc.cacheTTL = 30 * time.Second

	admin := &auth.AuthUser{ID: "usr_adm_cache", SchoolID: "sch_cache", Role: "admin"}

	// 1. Negative cache: unconfigured school hits store once, then serves nil from cache
	cfg, err := svc.ResolveSchoolAIConfig(context.Background(), "sch_cache")
	if err != nil || cfg != nil {
		t.Fatalf("expected nil config for unconfigured school, got cfg=%+v err=%v", cfg, err)
	}
	cfg, err = svc.ResolveSchoolAIConfig(context.Background(), "sch_cache")
	if err != nil || cfg != nil {
		t.Fatalf("expected cached nil config, got cfg=%+v err=%v", cfg, err)
	}
	if store.GetCalls() != 1 {
		t.Fatalf("expected 1 store call with negative caching, got %d", store.GetCalls())
	}

	// 2. Upsert invalidates negative cache immediately
	_, err = svc.UpsertSchoolSettings(context.Background(), admin, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		Model:     "gpt-4o-mini",
		APIKey:    "sk-cached-school-key-0001",
		IsEnabled: true,
	})
	if err != nil {
		t.Fatalf("UpsertSchoolSettings failed: %v", err)
	}
	callsAfterUpsert := store.GetCalls()

	// 3. First resolve after upsert loads from store; second hits cache
	resolved1, err := svc.ResolveSchoolAIConfig(context.Background(), "sch_cache")
	if err != nil || resolved1 == nil || resolved1.APIKey != "sk-cached-school-key-0001" {
		t.Fatalf("expected resolved config after upsert, got %+v err=%v", resolved1, err)
	}
	// Mutating returned copy must not affect cached entry
	resolved1.APIKey = "mutated"

	resolved2, err := svc.ResolveSchoolAIConfig(context.Background(), "sch_cache")
	if err != nil || resolved2 == nil || resolved2.APIKey != "sk-cached-school-key-0001" {
		t.Fatalf("expected unmutated cached config, got %+v err=%v", resolved2, err)
	}
	if store.GetCalls() != callsAfterUpsert+1 {
		t.Fatalf("expected exactly 1 store read after upsert (second hit cache), got %d -> %d", callsAfterUpsert, store.GetCalls())
	}

	// 4. Advance clock past TTL -> cache expires and reloads from store
	clockMu.Lock()
	now = now.Add(31 * time.Second)
	clockMu.Unlock()

	resolved3, err := svc.ResolveSchoolAIConfig(context.Background(), "sch_cache")
	if err != nil || resolved3 == nil || resolved3.APIKey != "sk-cached-school-key-0001" {
		t.Fatalf("expected reload after TTL expiry, got %+v err=%v", resolved3, err)
	}
	if store.GetCalls() != callsAfterUpsert+2 {
		t.Fatalf("expected store reload after TTL expiry, got %d", store.GetCalls())
	}

	// 5. DeleteSchoolSettings invalidates cache immediately
	if err := svc.DeleteSchoolSettings(context.Background(), admin); err != nil {
		t.Fatalf("DeleteSchoolSettings failed: %v", err)
	}
	resolved4, err := svc.ResolveSchoolAIConfig(context.Background(), "sch_cache")
	if err != nil || resolved4 != nil {
		t.Fatalf("expected nil config immediately after delete, got %+v err=%v", resolved4, err)
	}
}

func TestSchoolAISettingsService_ResolveCacheConcurrentSafety(t *testing.T) {
	base := newMemorySchoolAIStore()
	cipher := ai.NewSecretCipher("concurrent-cache-key", "jwt")
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "openai"}, nil)
	svc := NewSchoolAISettingsService(base, cipher, reg, false)
	admin := &auth.AuthUser{ID: "usr_adm_conc", SchoolID: "sch_conc", Role: "admin"}

	_, err := svc.UpsertSchoolSettings(context.Background(), admin, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		Model:     "gpt-4o-mini",
		APIKey:    "sk-concurrent-key-9999",
		IsEnabled: true,
	})
	if err != nil {
		t.Fatalf("initial UpsertSchoolSettings failed: %v", err)
	}

	var wg sync.WaitGroup
	for g := range 12 {
		wg.Add(1)
		go func(id int) {
			defer wg.Done()
			for i := range 30 {
				if id == 0 && i%10 == 0 {
					svc.InvalidateSchoolAIConfigCache("sch_conc")
					continue
				}
				cfg, rErr := svc.ResolveSchoolAIConfig(context.Background(), "sch_conc")
				if rErr != nil || cfg == nil || cfg.APIKey != "sk-concurrent-key-9999" {
					t.Errorf("unexpected concurrent resolve result: cfg=%+v err=%v", cfg, rErr)
					return
				}
			}
		}(g)
	}
	wg.Wait()
}

func TestSchoolAISettingsService_GetPublicStatus_FourIdentityPaths(t *testing.T) {
	store := newMemorySchoolAIStore()
	cipher := ai.NewSecretCipher("public-status-master-key", "jwt-fallback")
	reg := ai.NewRegistry(config.AIConfig{DefaultProvider: "openai"}, nil)
	svc := NewSchoolAISettingsService(store, cipher, reg, true)

	configuredSchoolID := "sch_formal_configured_99"
	rawSecretKey := "sk-formal-secret-key-do-not-leak-8888"
	adminConfigured := &auth.AuthUser{ID: "usr_adm_cfg", SchoolID: configuredSchoolID, Role: "admin"}

	if _, err := svc.UpsertSchoolSettings(context.Background(), adminConfigured, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		Model:     "gpt-4o-mini",
		APIKey:    rawSecretKey,
		IsEnabled: true,
	}); err != nil {
		t.Fatalf("UpsertSchoolSettings failed: %v", err)
	}

	assertNoTenantLeak := func(t *testing.T, label string, resp AIStatusResponse) {
		t.Helper()
		payload, err := json.Marshal(resp)
		if err != nil {
			t.Fatalf("%s: marshal AIStatusResponse: %v", label, err)
		}
		text := string(payload)
		if strings.Contains(text, configuredSchoolID) || strings.Contains(text, rawSecretKey) {
			t.Fatalf("%s: response leaked tenant secret or schoolId: %s", label, text)
		}
	}

	// 1. 已配置正式学校：返回 live / school 且未降级
	formalConfiguredUser := &auth.AuthUser{ID: "usr_t_cfg", SchoolID: configuredSchoolID, Role: "teacher"}
	stConfigured := svc.GetPublicStatus(context.Background(), formalConfiguredUser)
	if !stConfigured.Ready || stConfigured.Mode != "live" || stConfigured.Source != "school" || stConfigured.Degraded || !stConfigured.SchoolConfigured {
		t.Fatalf("expected live school status for configured formal school, got %+v", stConfigured)
	}
	if stConfigured.Provider != "openai" || stConfigured.Model != "gpt-4o-mini" {
		t.Fatalf("unexpected provider/model for configured formal school: %+v", stConfigured)
	}

	// 2. 未配置正式学校：严格多租户隔离，仍返回 mock / degraded
	formalUnconfiguredUser := &auth.AuthUser{ID: "usr_t_other", SchoolID: "sch_formal_unconfigured_02", Role: "teacher"}
	stUnconfigured := svc.GetPublicStatus(context.Background(), formalUnconfiguredUser)
	if stUnconfigured.Ready || stUnconfigured.Mode != "mock" || stUnconfigured.Source != "mock" || !stUnconfigured.Degraded || stUnconfigured.SchoolConfigured {
		t.Fatalf("expected isolated mock/degraded status for unconfigured formal school, got %+v", stUnconfigured)
	}
	assertNoTenantLeak(t, "unconfigured-formal", stUnconfigured)

	// 3. 匿名访客（user == nil）：返回站点脱敏 live 状态，不泄露学校 ID 或密钥
	stAnon := svc.GetPublicStatus(context.Background(), nil)
	if !stAnon.Ready || stAnon.Mode != "live" || stAnon.Source != "school" || stAnon.Degraded || !stAnon.SchoolConfigured {
		t.Fatalf("expected live sanitized status for anonymous visitor, got %+v", stAnon)
	}
	if stAnon.Provider != "openai" || stAnon.Model != "gpt-4o-mini" {
		t.Fatalf("unexpected provider/model for anonymous visitor: %+v", stAnon)
	}
	assertNoTenantLeak(t, "anonymous", stAnon)

	// 4a. 沙盒会话（IsSandbox: true 且 SchoolID 为虚拟沙盒租户）：继承站点脱敏 live 状态且不泄露租户信息
	sandboxFlagUser := &auth.AuthUser{
		ID:        "usr_sandbox_teacher",
		SchoolID:  auth.SandboxSchoolID,
		Role:      "teacher",
		IsSandbox: true,
	}
	stSandboxFlag := svc.GetPublicStatus(context.Background(), sandboxFlagUser)
	if !stSandboxFlag.Ready || stSandboxFlag.Mode != "live" || stSandboxFlag.Source != "school" || stSandboxFlag.Degraded || !stSandboxFlag.SchoolConfigured {
		t.Fatalf("expected live sanitized status for IsSandbox user, got %+v", stSandboxFlag)
	}
	if stSandboxFlag.Provider != stAnon.Provider || stSandboxFlag.Model != stAnon.Model {
		t.Fatalf("expected sandbox status (%+v) to match anonymous sanitized status (%+v)", stSandboxFlag, stAnon)
	}
	assertNoTenantLeak(t, "sandbox-flag", stSandboxFlag)

	// 4b. 沙盒会话（仅凭 SchoolID == auth.SandboxSchoolID 识别）：同样继承站点脱敏 live 状态
	sandboxSchoolOnlyUser := &auth.AuthUser{
		ID:       "usr_sandbox_student",
		SchoolID: auth.SandboxSchoolID,
		Role:     "student",
	}
	stSandboxSchool := svc.GetPublicStatus(context.Background(), sandboxSchoolOnlyUser)
	if !stSandboxSchool.Ready || stSandboxSchool.Mode != "live" || stSandboxSchool.Source != "school" || stSandboxSchool.Degraded || !stSandboxSchool.SchoolConfigured {
		t.Fatalf("expected live sanitized status for SandboxSchoolID user, got %+v", stSandboxSchool)
	}
	assertNoTenantLeak(t, "sandbox-school-id", stSandboxSchool)

	// 5. 当站点不存在任何已启用学校配置时，匿名与沙盒均回落至演示降级态
	if err := svc.DeleteSchoolSettings(context.Background(), adminConfigured); err != nil {
		t.Fatalf("DeleteSchoolSettings failed: %v", err)
	}
	stSandboxDegraded := svc.GetPublicStatus(context.Background(), sandboxFlagUser)
	if stSandboxDegraded.Ready || stSandboxDegraded.Mode != "mock" || !stSandboxDegraded.Degraded {
		t.Fatalf("expected degraded mock status for sandbox when no enabled school exists, got %+v", stSandboxDegraded)
	}
}

