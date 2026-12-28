package repository

import (
	"context"
	"errors"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

type captureExecTx struct {
	fakeTx
	lastSQL  string
	lastArgs []any
	tag      pgconn.CommandTag
	execErr  error
}

func (f *captureExecTx) Exec(_ context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	f.lastSQL = sql
	f.lastArgs = arguments
	return f.tag, f.execErr
}

func TestUpsertChapterRowTx_EnforcesTextbookOwnershipConditionAndRowsAffected(t *testing.T) {
	ch := TextbookChapterUpsertRow{
		ID:        "ch_target_1",
		SortOrder: 10,
		NodeType:  "unit",
		Code:      "第1章",
		TitleZh:   "集合与函数",
		TitleEn:   "Sets and Functions",
		KeyPoints: []string{"集合"},
	}

	t.Run("succeeds when RowsAffected is 1 and SQL includes textbook_id guard", func(t *testing.T) {
		tx := &captureExecTx{tag: pgconn.NewCommandTag("INSERT 0 1")}
		if err := upsertChapterRowTx(context.Background(), tx, "tb_custom_a", ch); err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if !strings.Contains(tx.lastSQL, "ON CONFLICT (id) DO UPDATE SET") {
			t.Fatalf("expected ON CONFLICT DO UPDATE in SQL, got:\n%s", tx.lastSQL)
		}
		if !strings.Contains(tx.lastSQL, "WHERE textbook_chapters.textbook_id = EXCLUDED.textbook_id") {
			t.Fatalf("expected textbook_id ownership guard in ON CONFLICT WHERE clause, got:\n%s", tx.lastSQL)
		}
	})

	t.Run("returns 403 Forbidden when RowsAffected is 0 due to cross-textbook ID conflict", func(t *testing.T) {
		tx := &captureExecTx{tag: pgconn.NewCommandTag("INSERT 0 0")}
		err := upsertChapterRowTx(context.Background(), tx, "tb_custom_a", ch)
		apiErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden on zero rows affected, got %v", err)
		}
	})

	t.Run("returns 500 Internal on database exec error", func(t *testing.T) {
		tx := &captureExecTx{execErr: errors.New("pg boom")}
		err := upsertChapterRowTx(context.Background(), tx, "tb_custom_a", ch)
		apiErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || apiErr.Status != http.StatusInternalServerError {
			t.Fatalf("expected 500 Internal on exec error, got %v", err)
		}
	})

	// Ensure captureExecTx satisfies pgx.Tx at compile time.
	var _ pgx.Tx = (*captureExecTx)(nil)
}

func TestValidateChapterBatchIntegrity(t *testing.T) {
	u1 := "ch_a_u1"
	s1 := "ch_a_s1"
	foreignUnit := "ch_school_b_u1"

	t.Run("valid unit and section batch passes", func(t *testing.T) {
		rows := []TextbookChapterUpsertRow{
			{ID: u1, NodeType: "unit", TitleZh: "第1章"},
			{ID: s1, ParentID: &u1, NodeType: "section", TitleZh: "1.1 小节"},
		}
		if err := validateChapterBatchIntegrity(rows); err != nil {
			t.Fatalf("expected valid batch to pass, got %v", err)
		}
	})

	t.Run("rejects empty chapter id", func(t *testing.T) {
		rows := []TextbookChapterUpsertRow{{ID: "   ", NodeType: "unit", TitleZh: "第1章"}}
		err := validateChapterBatchIntegrity(rows)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 BadRequest, got %v", err)
		}
	})

	t.Run("rejects duplicate chapter id", func(t *testing.T) {
		rows := []TextbookChapterUpsertRow{
			{ID: u1, NodeType: "unit", TitleZh: "第1章"},
			{ID: u1, NodeType: "unit", TitleZh: "重复第1章"},
		}
		err := validateChapterBatchIntegrity(rows)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusBadRequest {
			t.Fatalf("expected 400 BadRequest, got %v", err)
		}
	})

	t.Run("rejects cross-textbook ParentID", func(t *testing.T) {
		rows := []TextbookChapterUpsertRow{
			{ID: u1, NodeType: "unit", TitleZh: "第1章"},
			{ID: s1, ParentID: &foreignUnit, NodeType: "section", TitleZh: "越权挂载小节"},
		}
		err := validateChapterBatchIntegrity(rows)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for cross-textbook ParentID, got %v", err)
		}
	})

	t.Run("rejects section referencing another section as ParentID", func(t *testing.T) {
		rows := []TextbookChapterUpsertRow{
			{ID: u1, NodeType: "unit", TitleZh: "第1章"},
			{ID: s1, ParentID: &u1, NodeType: "section", TitleZh: "1.1 小节"},
			{ID: "ch_a_s2", ParentID: &s1, NodeType: "section", TitleZh: "非法三级小节"},
		}
		err := validateChapterBatchIntegrity(rows)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for section-as-parent, got %v", err)
		}
	})

	t.Run("rejects self-referencing ParentID", func(t *testing.T) {
		rows := []TextbookChapterUpsertRow{
			{ID: s1, ParentID: &s1, NodeType: "section", TitleZh: "自引用小节"},
		}
		err := validateChapterBatchIntegrity(rows)
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden for self-parent, got %v", err)
		}
	})
}
