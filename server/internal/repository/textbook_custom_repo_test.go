package repository

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

type recordedExec struct {
	sql  string
	args []any
}

type fakeTextbookMetaRow struct {
	subjCode   string
	subjZh     string
	subjEn     string
	stage      string
	gradeLevel int
	titleZh    string
	schoolID   *string
	scanErr    error
}

func (r *fakeTextbookMetaRow) Scan(dest ...any) error {
	if r.scanErr != nil {
		return r.scanErr
	}
	*(dest[0].(*string)) = r.subjCode
	*(dest[1].(*string)) = r.subjZh
	*(dest[2].(*string)) = r.subjEn
	*(dest[3].(*string)) = r.stage
	*(dest[4].(*int)) = r.gradeLevel
	*(dest[5].(*string)) = r.titleZh
	*(dest[6].(**string)) = r.schoolID
	return nil
}

type captureExecTx struct {
	fakeTx
	lastSQL  string
	lastArgs []any
	execs    []recordedExec
	tag      pgconn.CommandTag
	tagFunc  func(callIdx int, sql string, args []any) (pgconn.CommandTag, error)
	execErr  error
	metaRow  pgx.Row
}

func (f *captureExecTx) QueryRow(_ context.Context, _ string, _ ...any) pgx.Row {
	return f.metaRow
}

func (f *captureExecTx) Exec(_ context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	callIdx := len(f.execs)
	f.lastSQL = sql
	f.lastArgs = arguments
	f.execs = append(f.execs, recordedExec{sql: sql, args: arguments})
	if f.tagFunc != nil {
		return f.tagFunc(callIdx, sql, arguments)
	}
	return f.tag, f.execErr
}

func TestUpsertChapterRowsTx_EnforcesTextbookOwnershipConditionAndRowsAffected(t *testing.T) {
	p1 := 1
	p12 := 12
	unitID := "ch_target_1"
	batch := []TextbookChapterUpsertRow{
		{
			ID:        unitID,
			SortOrder: 10,
			NodeType:  "unit",
			Code:      "第1章",
			TitleZh:   "集合与函数",
			TitleEn:   "Sets and Functions",
			KeyPoints: []string{"集合"},
			StartPage: &p1,
			EndPage:   &p12,
		},
		{
			ID:        "ch_target_2",
			ParentID:  &unitID,
			SortOrder: 20,
			NodeType:  "section",
			Code:      "1.1",
			TitleZh:   "集合的概念",
			TitleEn:   "",
			KeyPoints: nil,
			StartPage: nil,
			EndPage:   nil,
		},
	}

	t.Run("skips execution when batch is empty", func(t *testing.T) {
		tx := &captureExecTx{tag: pgconn.NewCommandTag("INSERT 0 0")}
		if err := upsertChapterRowsTx(context.Background(), tx, "tb_custom_a", nil); err != nil {
			t.Fatalf("expected nil error for empty batch, got %v", err)
		}
		if len(tx.execs) != 0 {
			t.Fatalf("expected 0 Exec calls for empty batch, got %d", len(tx.execs))
		}
	})

	t.Run("succeeds when RowsAffected matches batch size and SQL uses UNNEST with ownership guard", func(t *testing.T) {
		tx := &captureExecTx{tag: pgconn.NewCommandTag("INSERT 0 2")}
		if err := upsertChapterRowsTx(context.Background(), tx, "tb_custom_a", batch); err != nil {
			t.Fatalf("expected nil error, got %v", err)
		}
		if len(tx.execs) != 1 {
			t.Fatalf("expected 1 Exec call for batch, got %d", len(tx.execs))
		}
		for _, want := range []string{
			"FROM UNNEST(",
			"$2::text[], $3::text[], $4::int[]",
			"$12::int[], $13::int[]",
			"ON CONFLICT (id) DO UPDATE SET",
			"WHERE textbook_chapters.textbook_id = EXCLUDED.textbook_id",
		} {
			if !strings.Contains(tx.lastSQL, want) {
				t.Fatalf("expected %q in SQL, got:\n%s", want, tx.lastSQL)
			}
		}
		if len(tx.lastArgs) != 13 {
			t.Fatalf("expected 13 SQL args, got %d", len(tx.lastArgs))
		}
		if gotTB, _ := tx.lastArgs[0].(string); gotTB != "tb_custom_a" {
			t.Fatalf("expected scalar textbook_id arg tb_custom_a, got %v", tx.lastArgs[0])
		}
		parentIDs, ok := tx.lastArgs[2].([]*string)
		if !ok || len(parentIDs) != 2 || parentIDs[0] != nil || parentIDs[1] == nil || *parentIDs[1] != unitID {
			t.Fatalf("unexpected nullable parentIDs slice: %#v", tx.lastArgs[2])
		}
		titleEns, ok := tx.lastArgs[7].([]string)
		if !ok || len(titleEns) != 2 || titleEns[0] != "Sets and Functions" || titleEns[1] != "集合的概念" {
			t.Fatalf("expected empty TitleEn fallback to TitleZh, got %#v", tx.lastArgs[7])
		}
		kpJSONs, ok := tx.lastArgs[9].([]string)
		if !ok || len(kpJSONs) != 2 || kpJSONs[0] != `["集合"]` || kpJSONs[1] != `[]` {
			t.Fatalf("unexpected key_points_json slice: %#v", tx.lastArgs[9])
		}
		startPages, ok := tx.lastArgs[11].([]*int)
		if !ok || len(startPages) != 2 || startPages[0] == nil || *startPages[0] != 1 || startPages[1] != nil {
			t.Fatalf("unexpected nullable startPages slice: %#v", tx.lastArgs[11])
		}
	})

	t.Run("returns 403 Forbidden when RowsAffected is less than batch size due to cross-textbook ID conflict", func(t *testing.T) {
		tx := &captureExecTx{tag: pgconn.NewCommandTag("INSERT 0 1")}
		err := upsertChapterRowsTx(context.Background(), tx, "tb_custom_a", batch)
		apiErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden on partial rows affected, got %v", err)
		}
	})

	t.Run("returns 403 Forbidden when RowsAffected is 0", func(t *testing.T) {
		tx := &captureExecTx{tag: pgconn.NewCommandTag("INSERT 0 0")}
		err := upsertChapterRowsTx(context.Background(), tx, "tb_custom_a", batch[:1])
		apiErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden on zero rows affected, got %v", err)
		}
	})

	t.Run("returns 500 Internal on database exec error", func(t *testing.T) {
		tx := &captureExecTx{execErr: errors.New("pg boom")}
		err := upsertChapterRowsTx(context.Background(), tx, "tb_custom_a", batch)
		apiErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || apiErr.Status != http.StatusInternalServerError {
			t.Fatalf("expected 500 Internal on exec error, got %v", err)
		}
	})

	// Ensure captureExecTx satisfies pgx.Tx at compile time.
	var _ pgx.Tx = (*captureExecTx)(nil)
}

func TestReplaceTextbookChaptersAndSyncKGTx_BatchStatementCountsAndBoundaries(t *testing.T) {
	schoolID := "school_a"
	newMetaRow := func() pgx.Row {
		return &fakeTextbookMetaRow{
			subjCode:   "math",
			subjZh:     "数学",
			subjEn:     "Mathematics",
			stage:      "middle",
			gradeLevel: 8,
			titleZh:    "八年级数学上册",
			schoolID:   &schoolID,
		}
	}

	t.Run("120 chapters (20 units + 100 sections) executes at most 4 batch write statements", func(t *testing.T) {
		rows := make([]TextbookChapterUpsertRow, 0, 120)
		sortOrder := 10
		for u := 1; u <= 20; u++ {
			uid := fmt.Sprintf("ch_u%02d", u)
			rows = append(rows, TextbookChapterUpsertRow{
				ID:        uid,
				SortOrder: sortOrder,
				NodeType:  "unit",
				Code:      fmt.Sprintf("第%d章", u),
				TitleZh:   fmt.Sprintf("单元 %d", u),
			})
			sortOrder += 10
			for s := 1; s <= 5; s++ {
				parentRef := uid
				rows = append(rows, TextbookChapterUpsertRow{
					ID:        fmt.Sprintf("ch_u%02d_s%02d", u, s),
					ParentID:  &parentRef,
					SortOrder: sortOrder,
					NodeType:  "section",
					Code:      fmt.Sprintf("%d.%d", u, s),
					TitleZh:   fmt.Sprintf("小节 %d.%d", u, s),
				})
				sortOrder += 10
			}
		}

		tx := &captureExecTx{
			metaRow: newMetaRow(),
			tagFunc: func(_ int, sql string, args []any) (pgconn.CommandTag, error) {
				if strings.Contains(sql, "INSERT INTO textbook_chapters") {
					ids := args[1].([]string)
					return pgconn.NewCommandTag(fmt.Sprintf("INSERT 0 %d", len(ids))), nil
				}
				return pgconn.NewCommandTag("INSERT 0 1"), nil
			},
		}

		if err := replaceTextbookChaptersAndSyncKGTx(context.Background(), tx, "tb_custom_100", rows); err != nil {
			t.Fatalf("expected nil error for 120-chapter batch sync, got %v", err)
		}

		var batchWriteCount int
		var deleteCount int
		for _, rec := range tx.execs {
			if strings.Contains(rec.sql, "DELETE FROM textbook_chapters") {
				deleteCount++
			} else {
				batchWriteCount++
			}
		}
		if batchWriteCount != 4 {
			t.Fatalf("expected exactly 4 batch write statements (<= 4), got %d (total execs=%d)", batchWriteCount, len(tx.execs))
		}
		if deleteCount != 1 {
			t.Fatalf("expected 1 prune DELETE statement, got %d", deleteCount)
		}

		// Verify strict parent-before-child ordering and batch payload sizes.
		if !strings.Contains(tx.execs[0].sql, "INSERT INTO textbook_chapters") || len(tx.execs[0].args[1].([]string)) != 20 {
			t.Fatalf("expected first exec to batch upsert 20 units, got SQL=%s", tx.execs[0].sql)
		}
		if !strings.Contains(tx.execs[1].sql, "INSERT INTO textbook_chapters") || len(tx.execs[1].args[1].([]string)) != 100 {
			t.Fatalf("expected second exec to batch upsert 100 sections, got SQL=%s", tx.execs[1].sql)
		}
		if !strings.Contains(tx.execs[2].sql, "DELETE FROM textbook_chapters") {
			t.Fatalf("expected third exec to prune chapters, got SQL=%s", tx.execs[2].sql)
		}
		if !strings.Contains(tx.execs[3].sql, "INSERT INTO knowledge_nodes") || len(tx.execs[3].args[6].([]string)) != 120 {
			t.Fatalf("expected fourth exec to batch insert 120 knowledge_nodes, got SQL=%s", tx.execs[3].sql)
		}
		if !strings.Contains(tx.execs[4].sql, "INSERT INTO knowledge_edges") {
			t.Fatalf("expected fifth exec to batch insert knowledge_edges, got SQL=%s", tx.execs[4].sql)
		}
		edgeIDs := tx.execs[4].args[0].([]string)
		edgeWeights := tx.execs[4].args[3].([]float64)
		// 19 sequential unit edges (0.85) + 100 parent-section edges (0.95) = 119 edges.
		if len(edgeIDs) != 119 || len(edgeWeights) != 119 {
			t.Fatalf("expected 119 merged knowledge edges, got %d", len(edgeIDs))
		}
		var seqCount, secCount int
		for i, eid := range edgeIDs {
			switch {
			case strings.HasPrefix(eid, "ke_seq_") && edgeWeights[i] == 0.85:
				seqCount++
			case strings.HasPrefix(eid, "ke_sec_") && edgeWeights[i] == 0.95:
				secCount++
			default:
				t.Fatalf("unexpected edge %s with weight %v", eid, edgeWeights[i])
			}
		}
		if seqCount != 19 || secCount != 100 {
			t.Fatalf("expected 19 sequential + 100 section edges, got %d + %d", seqCount, secCount)
		}
	})

	t.Run("empty rows skips all 4 batch writes and executes only full DELETE", func(t *testing.T) {
		tx := &captureExecTx{
			metaRow: newMetaRow(),
			tag:     pgconn.NewCommandTag("DELETE 3"),
		}
		if err := replaceTextbookChaptersAndSyncKGTx(context.Background(), tx, "tb_custom_empty", nil); err != nil {
			t.Fatalf("expected nil error for empty rows, got %v", err)
		}
		if len(tx.execs) != 1 || !strings.Contains(tx.execs[0].sql, "DELETE FROM textbook_chapters WHERE textbook_id = $1") {
			t.Fatalf("expected single full DELETE statement, got %d execs: %+v", len(tx.execs), tx.execs)
		}
	})

	t.Run("single unit without sections skips section upsert and knowledge_edges insert", func(t *testing.T) {
		rows := []TextbookChapterUpsertRow{
			{ID: "ch_only_u1", SortOrder: 10, NodeType: "unit", Code: "第1章", TitleZh: "唯一单元"},
		}
		tx := &captureExecTx{
			metaRow: newMetaRow(),
			tag:     pgconn.NewCommandTag("INSERT 0 1"),
		}
		if err := replaceTextbookChaptersAndSyncKGTx(context.Background(), tx, "tb_custom_single", rows); err != nil {
			t.Fatalf("expected nil error for single unit, got %v", err)
		}
		if len(tx.execs) != 3 {
			t.Fatalf("expected 3 execs (units upsert, prune delete, knowledge_nodes), got %d", len(tx.execs))
		}
		if !strings.Contains(tx.execs[0].sql, "INSERT INTO textbook_chapters") ||
			!strings.Contains(tx.execs[1].sql, "DELETE FROM textbook_chapters") ||
			!strings.Contains(tx.execs[2].sql, "INSERT INTO knowledge_nodes") {
			t.Fatalf("unexpected SQL sequence for single unit: %+v", tx.execs)
		}
	})

	t.Run("cross-textbook chapter ID conflict aborts transaction with 403 Forbidden", func(t *testing.T) {
		rows := []TextbookChapterUpsertRow{
			{ID: "ch_a_u1", SortOrder: 10, NodeType: "unit", TitleZh: "A校章节"},
			{ID: "ch_b_u1", SortOrder: 20, NodeType: "unit", TitleZh: "B校章节"},
		}
		tx := &captureExecTx{
			metaRow: newMetaRow(),
			tag:     pgconn.NewCommandTag("INSERT 0 1"),
		}
		err := replaceTextbookChaptersAndSyncKGTx(context.Background(), tx, "tb_custom_a", rows)
		apiErr, ok := errors.AsType[*apierror.AppError](err)
		if !ok || apiErr.Status != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden on cross-textbook conflict, got %v", err)
		}
		if len(tx.execs) != 1 {
			t.Fatalf("expected transaction to abort immediately after failed units upsert, got %d execs", len(tx.execs))
		}
	})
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
