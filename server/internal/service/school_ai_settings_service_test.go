package service

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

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

	teacherA := &auth.AuthUser{ID: "usr_t_a", SchoolID: "school_a", Role: "teacher"}
	studentA := &auth.AuthUser{ID: "usr_s_a", SchoolID: "school_a", Role: "student"}
	parentA := &auth.AuthUser{ID: "usr_p_a", SchoolID: "school_a", Role: "parent"}
	teacherB := &auth.AuthUser{ID: "usr_t_b", SchoolID: "school_b", Role: "teacher"}
	studentB := &auth.AuthUser{ID: "usr_s_b", SchoolID: "school_b", Role: "student"}

	// 学生与家长禁止读写学校级 AI 配置（403）
	for _, forbiddenUser := range []*auth.AuthUser{studentA, parentA} {
		if _, err := svc.GetSchoolSettings(context.Background(), forbiddenUser); err == nil {
			t.Fatalf("expected 403 for role=%s on GetSchoolSettings", forbiddenUser.Role)
		} else {
			var appErr *apierror.AppError
			if !errors.As(err, &appErr) || appErr.Status != http.StatusForbidden {
				t.Fatalf("expected 403 Forbidden, got %v", err)
			}
		}
		if _, err := svc.UpsertSchoolSettings(context.Background(), forbiddenUser, UpsertSchoolAISettingsInput{
			Provider: "openai", APIKey: "sk-1234567890", IsEnabled: true,
		}); err == nil {
			t.Fatalf("expected 403 for role=%s on UpsertSchoolSettings", forbiddenUser.Role)
		}
	}

	// 教师 A 保存学校 A 的加密配置
	rawKey := "sk-school-a-secret-9876543210"
	viewA, err := svc.UpsertSchoolSettings(context.Background(), teacherA, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		Model:     "gpt-4o",
		APIKey:    rawKey,
		IsEnabled: true,
	})
	if err != nil {
		t.Fatalf("UpsertSchoolSettings(teacherA) failed: %v", err)
	}
	if !viewA.HasAPIKey || viewA.KeyHint != "sk-****3210" || !viewA.IsEnabled || viewA.EffectiveSource != "school" {
		t.Fatalf("unexpected viewA: %+v", viewA)
	}

	// 验证底层存储绝不明文落库
	storedA, _ := store.GetBySchoolID(context.Background(), "school_a")
	if storedA == nil || !strings.HasPrefix(storedA.EncryptedAPIKey, "v1:") || strings.Contains(storedA.EncryptedAPIKey, rawKey) {
		t.Fatalf("expected AES-256-GCM ciphertext without plaintext, got %+v", storedA)
	}

	// 验证租户隔离：教师 B 读不到学校 A 的配置
	viewB, err := svc.GetSchoolSettings(context.Background(), teacherB)
	if err != nil {
		t.Fatalf("GetSchoolSettings(teacherB) failed: %v", err)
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

	// 验证密钥轮换不传新 Key 时保留旧密文
	updatedA, err := svc.UpsertSchoolSettings(context.Background(), teacherA, UpsertSchoolAISettingsInput{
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
	teacher := &auth.AuthUser{ID: "usr_t_1", SchoolID: "school_1", Role: "teacher"}

	blockedURLs := []string{
		"http://127.0.0.1:8080/v1",
		"http://169.254.169.254/latest/meta-data/",
		"http://10.0.0.5/v1",
		"https://user:pass@api.openai.com/v1",
		"ftp://api.openai.com/v1",
	}
	for _, u := range blockedURLs {
		_, err := svc.UpsertSchoolSettings(context.Background(), teacher, UpsertSchoolAISettingsInput{
			Provider:  "custom",
			BaseURL:   u,
			APIKey:    "sk-test-12345678",
			IsEnabled: true,
		})
		if err == nil {
			t.Fatalf("expected SSRF guard to reject baseUrl %q", u)
		}
		var appErr *apierror.AppError
		if !errors.As(err, &appErr) || appErr.Code != ai.ErrCodeInvalidBaseURL {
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
	teacher := &auth.AuthUser{ID: "usr_t_1", SchoolID: "school_1", Role: "teacher"}

	_, err := svc.UpsertSchoolSettings(context.Background(), teacher, UpsertSchoolAISettingsInput{
		Provider:  "openai",
		BaseURL:   srv.URL,
		Model:     "gpt-4o-mini",
		APIKey:    "sk-stored-valid-key-9999",
		IsEnabled: true,
	})
	if err != nil {
		t.Fatalf("UpsertSchoolSettings failed: %v", err)
	}

	// 不传 apiKey 时自动解密已保存密文完成连通性测试，并写回 last_test_status = "ok"
	testRes, err := svc.TestSchoolSettings(context.Background(), teacher, TestSchoolAISettingsInput{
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

	view, err := svc.GetSchoolSettings(context.Background(), teacher)
	if err != nil {
		t.Fatalf("GetSchoolSettings failed: %v", err)
	}
	if view.LastTestStatus != "ok" || view.LastTestedAt == nil {
		t.Fatalf("expected LastTestStatus=ok and non-nil LastTestedAt, got %+v", view)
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

	teacher := &auth.AuthUser{ID: "usr_t_cache", SchoolID: "sch_cache", Role: "teacher"}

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
	_, err = svc.UpsertSchoolSettings(context.Background(), teacher, UpsertSchoolAISettingsInput{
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
	if err := svc.DeleteSchoolSettings(context.Background(), teacher); err != nil {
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
	teacher := &auth.AuthUser{ID: "usr_t_conc", SchoolID: "sch_conc", Role: "teacher"}

	_, err := svc.UpsertSchoolSettings(context.Background(), teacher, UpsertSchoolAISettingsInput{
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
