package repository

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// SchoolAISettingsRecord 对应 PostgreSQL 表 school_ai_settings 的持久化记录。
type SchoolAISettingsRecord struct {
	ID              string
	SchoolID        string
	Provider        string
	BaseURL         string
	Model           string
	EncryptedAPIKey string
	KeyHint         string
	IsEnabled       bool
	LastTestedAt    *time.Time
	LastTestStatus  string
	UpdatedBy       *string
	CreatedAt       time.Time
	UpdatedAt       time.Time
}

// SchoolAISettingsStore 定义学校级加密 AI 配置的持久化接口（支持单元测试注入与 PostgreSQL 实现）。
type SchoolAISettingsStore interface {
	GetBySchoolID(ctx context.Context, schoolID string) (*SchoolAISettingsRecord, error)
	Upsert(ctx context.Context, rec SchoolAISettingsRecord) (*SchoolAISettingsRecord, error)
	DeleteBySchoolID(ctx context.Context, schoolID string) error
	UpdateTestStatus(ctx context.Context, schoolID, status string, testedAt time.Time) error
	HasAnyEnabled(ctx context.Context) (bool, string, string, error)
}

// SchoolAISettingsRepository 提供基于 PostgreSQL 16 的 school_ai_settings 仓储实现。
type SchoolAISettingsRepository struct {
	pool *pgxpool.Pool
}

// NewSchoolAISettingsRepository 创建学校级 AI 配置仓储实例。
func NewSchoolAISettingsRepository(pool *pgxpool.Pool) *SchoolAISettingsRepository {
	return &SchoolAISettingsRepository{pool: pool}
}

func (r *SchoolAISettingsRepository) GetBySchoolID(ctx context.Context, schoolID string) (*SchoolAISettingsRecord, error) {
	if r == nil || r.pool == nil {
		return nil, nil
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return nil, nil
	}
	var rec SchoolAISettingsRecord
	err := r.pool.QueryRow(ctx, `
		SELECT id, school_id, provider, base_url, model, encrypted_api_key, key_hint,
		       is_enabled, last_tested_at, last_test_status, updated_by, created_at, updated_at
		FROM school_ai_settings
		WHERE school_id = $1
		LIMIT 1
	`, sid).Scan(
		&rec.ID,
		&rec.SchoolID,
		&rec.Provider,
		&rec.BaseURL,
		&rec.Model,
		&rec.EncryptedAPIKey,
		&rec.KeyHint,
		&rec.IsEnabled,
		&rec.LastTestedAt,
		&rec.LastTestStatus,
		&rec.UpdatedBy,
		&rec.CreatedAt,
		&rec.UpdatedAt,
	)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *SchoolAISettingsRepository) Upsert(ctx context.Context, rec SchoolAISettingsRecord) (*SchoolAISettingsRecord, error) {
	if r == nil || r.pool == nil {
		return nil, errors.New("database pool is not initialized")
	}
	now := time.Now().UTC()
	if rec.CreatedAt.IsZero() {
		rec.CreatedAt = now
	}
	rec.UpdatedAt = now

	var out SchoolAISettingsRecord
	err := r.pool.QueryRow(ctx, `
		INSERT INTO school_ai_settings (
			id, school_id, provider, base_url, model, encrypted_api_key, key_hint,
			is_enabled, last_tested_at, last_test_status, updated_by, created_at, updated_at
		) VALUES (
			$1, $2, $3, $4, $5, $6, $7,
			$8, $9, $10, $11, $12, $13
		)
		ON CONFLICT (school_id) DO UPDATE SET
			provider = EXCLUDED.provider,
			base_url = EXCLUDED.base_url,
			model = EXCLUDED.model,
			encrypted_api_key = EXCLUDED.encrypted_api_key,
			key_hint = EXCLUDED.key_hint,
			is_enabled = EXCLUDED.is_enabled,
			last_tested_at = COALESCE(EXCLUDED.last_tested_at, school_ai_settings.last_tested_at),
			last_test_status = CASE
				WHEN EXCLUDED.last_test_status <> '' THEN EXCLUDED.last_test_status
				ELSE school_ai_settings.last_test_status
			END,
			updated_by = EXCLUDED.updated_by,
			updated_at = EXCLUDED.updated_at
		RETURNING id, school_id, provider, base_url, model, encrypted_api_key, key_hint,
		          is_enabled, last_tested_at, last_test_status, updated_by, created_at, updated_at
	`,
		rec.ID,
		rec.SchoolID,
		rec.Provider,
		rec.BaseURL,
		rec.Model,
		rec.EncryptedAPIKey,
		rec.KeyHint,
		rec.IsEnabled,
		rec.LastTestedAt,
		rec.LastTestStatus,
		rec.UpdatedBy,
		rec.CreatedAt,
		rec.UpdatedAt,
	).Scan(
		&out.ID,
		&out.SchoolID,
		&out.Provider,
		&out.BaseURL,
		&out.Model,
		&out.EncryptedAPIKey,
		&out.KeyHint,
		&out.IsEnabled,
		&out.LastTestedAt,
		&out.LastTestStatus,
		&out.UpdatedBy,
		&out.CreatedAt,
		&out.UpdatedAt,
	)
	if err != nil {
		return nil, err
	}
	return &out, nil
}

func (r *SchoolAISettingsRepository) DeleteBySchoolID(ctx context.Context, schoolID string) error {
	if r == nil || r.pool == nil {
		return nil
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return nil
	}
	_, err := r.pool.Exec(ctx, `DELETE FROM school_ai_settings WHERE school_id = $1`, sid)
	return err
}

func (r *SchoolAISettingsRepository) UpdateTestStatus(ctx context.Context, schoolID, status string, testedAt time.Time) error {
	if r == nil || r.pool == nil {
		return nil
	}
	sid := strings.TrimSpace(schoolID)
	if sid == "" {
		return nil
	}
	_, err := r.pool.Exec(ctx, `
		UPDATE school_ai_settings
		SET last_tested_at = $2,
		    last_test_status = $3,
		    updated_at = NOW()
		WHERE school_id = $1
	`, sid, testedAt.UTC(), status)
	return err
}

// HasAnyEnabled 检查是否存在任意已启用且配置了密文密钥的学校级 AI 配置（仅供公开状态摘要使用，不返回学校或密钥细节）。
func (r *SchoolAISettingsRepository) HasAnyEnabled(ctx context.Context) (bool, string, string, error) {
	if r == nil || r.pool == nil {
		return false, "", "", nil
	}
	var provider, model string
	err := r.pool.QueryRow(ctx, `
		SELECT provider, model
		FROM school_ai_settings
		WHERE is_enabled = TRUE AND encrypted_api_key <> ''
		ORDER BY updated_at DESC
		LIMIT 1
	`).Scan(&provider, &model)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, "", "", nil
	}
	if err != nil {
		return false, "", "", err
	}
	return true, provider, model, nil
}
