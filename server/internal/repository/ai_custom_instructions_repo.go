package repository

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
	"github.com/jiangfengwhu/TriEduOS/server/internal/auth"
)

const (
	InstructionScopeUser  = "user"
	InstructionScopeClass = "class"
)

// AICustomInstruction represents a persisted user-level or class-level AI instruction.
type AICustomInstruction struct {
	ID        string    `json:"id"`
	SchoolID  string    `json:"schoolId"`
	UserID    string    `json:"userId"`
	Scope     string    `json:"scope"`
	ClassID   string    `json:"classId,omitempty"`
	ClassName string    `json:"className,omitempty"`
	Content   string    `json:"content"`
	IsEnabled bool      `json:"isEnabled"`
	CreatedAt time.Time `json:"createdAt"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// AccessibleClassOption represents a class a teacher/admin is authorized to bind instructions to.
type AccessibleClassOption struct {
	ID         string `json:"id"`
	Name       string `json:"name"`
	GradeLevel int    `json:"gradeLevel"`
}

// AIPromptTemplate represents a user-defined `/` slash prompt template.
type AIPromptTemplate struct {
	ID          string    `json:"id"`
	SchoolID    string    `json:"schoolId"`
	UserID      string    `json:"userId"`
	Command     string    `json:"command"`
	Title       string    `json:"title"`
	Description string    `json:"description"`
	Content     string    `json:"content"`
	Keywords    []string  `json:"keywords"`
	IsPinned    bool      `json:"isPinned"`
	UseCount    int       `json:"useCount"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// UpsertAICustomInstructionInput holds validated data for creating/updating a custom instruction.
type UpsertAICustomInstructionInput struct {
	SchoolID  string
	UserID    string
	Scope     string
	ClassID   string
	Content   string
	IsEnabled bool
}

// CreateAIPromptTemplateInput holds validated data for creating a custom prompt template.
type CreateAIPromptTemplateInput struct {
	SchoolID    string
	UserID      string
	Command     string
	Title       string
	Description string
	Content     string
	Keywords    []string
	IsPinned    bool
}

// UpdateAIPromptTemplateInput holds validated data for updating a custom prompt template.
type UpdateAIPromptTemplateInput struct {
	ID          string
	SchoolID    string
	UserID      string
	Command     string
	Title       string
	Description string
	Content     string
	Keywords    []string
	IsPinned    bool
}

// AICustomInstructionsRepository manages PostgreSQL persistence for custom AI instructions and prompt templates.
type AICustomInstructionsRepository struct {
	pool       *pgxpool.Pool
	classScope *ClassAccessScope
}

func NewAICustomInstructionsRepository(pool *pgxpool.Pool) *AICustomInstructionsRepository {
	return &AICustomInstructionsRepository{
		pool:       pool,
		classScope: NewClassAccessScope(pool),
	}
}

func (r *AICustomInstructionsRepository) ClassScope() *ClassAccessScope {
	if r == nil {
		return nil
	}
	return r.classScope
}

func (r *AICustomInstructionsRepository) ListAccessibleClasses(ctx context.Context, user *auth.AuthUser) ([]AccessibleClassOption, error) {
	if user == nil || strings.TrimSpace(user.ID) == "" || strings.TrimSpace(user.SchoolID) == "" {
		return make([]AccessibleClassOption, 0), nil
	}
	if user.Role != "teacher" && user.Role != "admin" {
		return make([]AccessibleClassOption, 0), nil
	}
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}

	var (
		query string
		args  []any
	)
	if user.Role == ClassRoleAdmin {
		query = `SELECT id, class_name, grade_level FROM grades_classes WHERE school_id = $1 ORDER BY grade_level ASC, class_name ASC, id ASC`
		args = []any{user.SchoolID}
	} else {
		query = `SELECT gc.id, gc.class_name, gc.grade_level
			FROM grades_classes gc
			WHERE ` + TeacherClassAccessPredicate("gc", "$2", "$1", true) + `
			ORDER BY gc.grade_level ASC, gc.class_name ASC, gc.id ASC`
		args = []any{user.SchoolID, user.ID}
	}

	rows, err := r.pool.Query(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]AccessibleClassOption, 0)
	for rows.Next() {
		var opt AccessibleClassOption
		if err := rows.Scan(&opt.ID, &opt.Name, &opt.GradeLevel); err != nil {
			return nil, err
		}
		items = append(items, opt)
	}
	return items, rows.Err()
}

func (r *AICustomInstructionsRepository) ListInstructions(ctx context.Context, schoolID, userID string) ([]AICustomInstruction, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		SELECT ci.id, ci.school_id, ci.user_id, ci.scope, ci.class_id,
		       COALESCE(gc.class_name, ''),
		       ci.content, ci.is_enabled, ci.created_at, ci.updated_at
		FROM ai_custom_instructions ci
		LEFT JOIN grades_classes gc
		  ON ci.scope = 'class' AND gc.id = ci.class_id AND gc.school_id = ci.school_id
		WHERE ci.school_id = $1 AND ci.user_id = $2
		ORDER BY CASE WHEN ci.scope = 'user' THEN 0 ELSE 1 END, ci.updated_at DESC, ci.id ASC
	`, schoolID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]AICustomInstruction, 0)
	for rows.Next() {
		var item AICustomInstruction
		if err := rows.Scan(
			&item.ID,
			&item.SchoolID,
			&item.UserID,
			&item.Scope,
			&item.ClassID,
			&item.ClassName,
			&item.Content,
			&item.IsEnabled,
			&item.CreatedAt,
			&item.UpdatedAt,
		); err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

// GetEffectiveInstructions fetches enabled personal and (optionally) class-level instructions in a single query.
func (r *AICustomInstructionsRepository) GetEffectiveInstructions(
	ctx context.Context,
	schoolID, userID, classID string,
) (personalContent string, classContent string, className string, err error) {
	if err := RequirePool(r.pool); err != nil {
		return "", "", "", err
	}
	cleanClassID := strings.TrimSpace(classID)
	rows, err := r.pool.Query(ctx, `
		SELECT ci.scope, ci.content, COALESCE(gc.class_name, '')
		FROM ai_custom_instructions ci
		LEFT JOIN grades_classes gc
		  ON ci.scope = 'class' AND gc.id = ci.class_id AND gc.school_id = ci.school_id
		WHERE ci.school_id = $1
		  AND ci.user_id = $2
		  AND ci.is_enabled = TRUE
		  AND (
		    (ci.scope = 'user' AND ci.class_id = '')
		    OR ($3 <> '' AND ci.scope = 'class' AND ci.class_id = $3)
		  )
	`, schoolID, userID, cleanClassID)
	if err != nil {
		return "", "", "", err
	}
	defer rows.Close()

	for rows.Next() {
		var scope, content, cName string
		if err := rows.Scan(&scope, &content, &cName); err != nil {
			return "", "", "", err
		}
		if scope == InstructionScopeUser {
			personalContent = content
		} else if scope == InstructionScopeClass {
			classContent = content
			className = cName
		}
	}
	return personalContent, classContent, className, rows.Err()
}

func (r *AICustomInstructionsRepository) UpsertInstruction(ctx context.Context, in UpsertAICustomInstructionInput) (AICustomInstruction, error) {
	if err := RequirePool(r.pool); err != nil {
		return AICustomInstruction{}, err
	}
	id := "aci_" + ai.RandomHex(6)
	var out AICustomInstruction
	err := r.pool.QueryRow(ctx, `
		INSERT INTO ai_custom_instructions (id, school_id, user_id, scope, class_id, content, is_enabled, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, NOW(), NOW())
		ON CONFLICT (school_id, user_id, scope, class_id)
		DO UPDATE SET
			content = EXCLUDED.content,
			is_enabled = EXCLUDED.is_enabled,
			updated_at = NOW()
		RETURNING id, school_id, user_id, scope, class_id, content, is_enabled, created_at, updated_at
	`, id, in.SchoolID, in.UserID, in.Scope, in.ClassID, in.Content, in.IsEnabled).Scan(
		&out.ID,
		&out.SchoolID,
		&out.UserID,
		&out.Scope,
		&out.ClassID,
		&out.Content,
		&out.IsEnabled,
		&out.CreatedAt,
		&out.UpdatedAt,
	)
	if err != nil {
		return AICustomInstruction{}, err
	}
	if out.Scope == InstructionScopeClass && out.ClassID != "" {
		_ = r.pool.QueryRow(ctx, `SELECT class_name FROM grades_classes WHERE id = $1 AND school_id = $2`, out.ClassID, out.SchoolID).Scan(&out.ClassName)
	}
	return out, nil
}

func (r *AICustomInstructionsRepository) DeleteInstruction(ctx context.Context, schoolID, userID, scope, classID string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		DELETE FROM ai_custom_instructions
		WHERE school_id = $1 AND user_id = $2 AND scope = $3 AND class_id = $4
	`, schoolID, userID, scope, classID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (r *AICustomInstructionsRepository) ListPromptTemplates(ctx context.Context, schoolID, userID string) ([]AIPromptTemplate, error) {
	if err := RequirePool(r.pool); err != nil {
		return nil, err
	}
	rows, err := r.pool.Query(ctx, `
		SELECT id, school_id, user_id, command, title, description, content, keywords, is_pinned, use_count, created_at, updated_at
		FROM ai_prompt_templates
		WHERE school_id = $1 AND user_id = $2
		ORDER BY is_pinned DESC, use_count DESC, updated_at DESC, id ASC
	`, schoolID, userID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	items := make([]AIPromptTemplate, 0)
	for rows.Next() {
		item, err := scanPromptTemplateRow(rows)
		if err != nil {
			return nil, err
		}
		items = append(items, item)
	}
	return items, rows.Err()
}

func (r *AICustomInstructionsRepository) CreatePromptTemplate(ctx context.Context, in CreateAIPromptTemplateInput) (AIPromptTemplate, error) {
	if err := RequirePool(r.pool); err != nil {
		return AIPromptTemplate{}, err
	}
	kwJSON, err := json.Marshal(nonNilStringSlice(in.Keywords))
	if err != nil {
		return AIPromptTemplate{}, err
	}
	id := "apt_" + ai.RandomHex(6)
	row := r.pool.QueryRow(ctx, `
		INSERT INTO ai_prompt_templates (id, school_id, user_id, command, title, description, content, keywords, is_pinned, use_count, created_at, updated_at)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, 0, NOW(), NOW())
		RETURNING id, school_id, user_id, command, title, description, content, keywords, is_pinned, use_count, created_at, updated_at
	`, id, in.SchoolID, in.UserID, in.Command, in.Title, in.Description, in.Content, string(kwJSON), in.IsPinned)
	item, err := scanPromptTemplateRow(row)
	if err != nil {
		if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23505" {
			return AIPromptTemplate{}, apierror.Conflict("DUPLICATE_PROMPT_COMMAND", "已存在同名的斜杠指令，请更换命令名")
		}
		return AIPromptTemplate{}, err
	}
	return item, nil
}

func (r *AICustomInstructionsRepository) UpdatePromptTemplate(ctx context.Context, in UpdateAIPromptTemplateInput) (AIPromptTemplate, error) {
	if err := RequirePool(r.pool); err != nil {
		return AIPromptTemplate{}, err
	}
	kwJSON, err := json.Marshal(nonNilStringSlice(in.Keywords))
	if err != nil {
		return AIPromptTemplate{}, err
	}
	row := r.pool.QueryRow(ctx, `
		UPDATE ai_prompt_templates
		SET command = $4,
		    title = $5,
		    description = $6,
		    content = $7,
		    keywords = $8::jsonb,
		    is_pinned = $9,
		    updated_at = NOW()
		WHERE id = $1 AND school_id = $2 AND user_id = $3
		RETURNING id, school_id, user_id, command, title, description, content, keywords, is_pinned, use_count, created_at, updated_at
	`, in.ID, in.SchoolID, in.UserID, in.Command, in.Title, in.Description, in.Content, string(kwJSON), in.IsPinned)
	item, err := scanPromptTemplateRow(row)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return AIPromptTemplate{}, apierror.NotFound("PROMPT_TEMPLATE_NOT_FOUND", "提示词模板不存在或无权编辑")
		}
		if pgErr, ok := errors.AsType[*pgconn.PgError](err); ok && pgErr.Code == "23505" {
			return AIPromptTemplate{}, apierror.Conflict("DUPLICATE_PROMPT_COMMAND", "已存在同名的斜杠指令，请更换命令名")
		}
		return AIPromptTemplate{}, err
	}
	return item, nil
}

func (r *AICustomInstructionsRepository) DeletePromptTemplate(ctx context.Context, schoolID, userID, id string) (bool, error) {
	if err := RequirePool(r.pool); err != nil {
		return false, err
	}
	tag, err := r.pool.Exec(ctx, `
		DELETE FROM ai_prompt_templates
		WHERE id = $1 AND school_id = $2 AND user_id = $3
	`, id, schoolID, userID)
	if err != nil {
		return false, err
	}
	return tag.RowsAffected() > 0, nil
}

func (r *AICustomInstructionsRepository) IncrementPromptTemplateUseCount(ctx context.Context, schoolID, userID, id string) (AIPromptTemplate, error) {
	if err := RequirePool(r.pool); err != nil {
		return AIPromptTemplate{}, err
	}
	row := r.pool.QueryRow(ctx, `
		UPDATE ai_prompt_templates
		SET use_count = use_count + 1,
		    updated_at = NOW()
		WHERE id = $1 AND school_id = $2 AND user_id = $3
		RETURNING id, school_id, user_id, command, title, description, content, keywords, is_pinned, use_count, created_at, updated_at
	`, id, schoolID, userID)
	item, err := scanPromptTemplateRow(row)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return AIPromptTemplate{}, apierror.NotFound("PROMPT_TEMPLATE_NOT_FOUND", "提示词模板不存在")
		}
		return AIPromptTemplate{}, err
	}
	return item, nil
}

type promptTemplateScanner interface {
	Scan(dest ...any) error
}

func scanPromptTemplateRow(row promptTemplateScanner) (AIPromptTemplate, error) {
	var (
		item  AIPromptTemplate
		kwRaw []byte
	)
	if err := row.Scan(
		&item.ID,
		&item.SchoolID,
		&item.UserID,
		&item.Command,
		&item.Title,
		&item.Description,
		&item.Content,
		&kwRaw,
		&item.IsPinned,
		&item.UseCount,
		&item.CreatedAt,
		&item.UpdatedAt,
	); err != nil {
		return AIPromptTemplate{}, err
	}
	if len(kwRaw) > 0 {
		_ = json.Unmarshal(kwRaw, &item.Keywords)
	}
	if item.Keywords == nil {
		item.Keywords = make([]string, 0)
	}
	return item, nil
}

func nonNilStringSlice(in []string) []string {
	if in == nil {
		return make([]string, 0)
	}
	return in
}
