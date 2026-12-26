package agent

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

type fakeAgentTx struct {
	commitErr     error
	rollbackErr   error
	commitCalls   int
	rollbackCalls int
	closed        bool
}

func (f *fakeAgentTx) Begin(ctx context.Context) (pgx.Tx, error) { return f, nil }
func (f *fakeAgentTx) Commit(ctx context.Context) error {
	f.commitCalls++
	if f.closed {
		return pgx.ErrTxClosed
	}
	f.closed = true
	return f.commitErr
}
func (f *fakeAgentTx) Rollback(ctx context.Context) error {
	f.rollbackCalls++
	if f.closed {
		return pgx.ErrTxClosed
	}
	f.closed = true
	return f.rollbackErr
}
func (f *fakeAgentTx) CopyFrom(ctx context.Context, tableName pgx.Identifier, columnNames []string, rowSrc pgx.CopyFromSource) (int64, error) {
	return 0, nil
}
func (f *fakeAgentTx) SendBatch(ctx context.Context, b *pgx.Batch) pgx.BatchResults { return nil }
func (f *fakeAgentTx) LargeObjects() pgx.LargeObjects                               { return pgx.LargeObjects{} }
func (f *fakeAgentTx) Prepare(ctx context.Context, name, sql string) (*pgconn.StatementDescription, error) {
	return nil, nil
}
func (f *fakeAgentTx) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	return pgconn.CommandTag{}, nil
}
func (f *fakeAgentTx) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	return nil, nil
}
func (f *fakeAgentTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row { return nil }
func (f *fakeAgentTx) Conn() *pgx.Conn                                               { return nil }

type fakeAgentTxBeginner struct {
	tx       *fakeAgentTx
	beginErr error
}

func (b *fakeAgentTxBeginner) Begin(ctx context.Context) (pgx.Tx, error) {
	if b.beginErr != nil {
		return nil, b.beginErr
	}
	return b.tx, nil
}

func TestRunTx_NilPoolReturnsDBUnavailable(t *testing.T) {
	committed, err := runTx(context.Background(), nil, func(pgx.Tx) error {
		t.Fatal("callback must not execute when pool is nil")
		return nil
	})
	if committed {
		t.Fatal("expected committed=false")
	}
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusServiceUnavailable || apiErr.Code != "DB_UNAVAILABLE" {
		t.Fatalf("expected 503 DB_UNAVAILABLE, got %v", err)
	}
}

func TestRunTxWith_CommitSuccess(t *testing.T) {
	tx := &fakeAgentTx{}
	db := &fakeAgentTxBeginner{tx: tx}
	committed, err := runTxWith(context.Background(), db, func(pgx.Tx) error {
		return nil
	})
	if err != nil || !committed {
		t.Fatalf("expected (true, nil), got (%v, %v)", committed, err)
	}
	if tx.commitCalls != 1 {
		t.Fatalf("expected 1 commit call, got %d", tx.commitCalls)
	}
}

func TestRunTxWith_SentinelAbortRollsBackWithoutError(t *testing.T) {
	tx := &fakeAgentTx{}
	db := &fakeAgentTxBeginner{tx: tx}
	committed, err := runTxWith(context.Background(), db, func(pgx.Tx) error {
		return errTxAbort
	})
	if err != nil || committed {
		t.Fatalf("expected (false, nil) on errTxAbort, got (%v, %v)", committed, err)
	}
	if tx.commitCalls != 0 {
		t.Fatalf("expected 0 commit calls on errTxAbort, got %d", tx.commitCalls)
	}
	if tx.rollbackCalls == 0 {
		t.Fatal("expected rollback to be called on errTxAbort")
	}
}

func TestRunTxWith_BusinessErrorRollsBack(t *testing.T) {
	tx := &fakeAgentTx{}
	db := &fakeAgentTxBeginner{tx: tx}
	sentinel := errors.New("lock conflict")
	committed, err := runTxWith(context.Background(), db, func(pgx.Tx) error {
		return sentinel
	})
	if committed || !errors.Is(err, sentinel) {
		t.Fatalf("expected (false, sentinel), got (%v, %v)", committed, err)
	}
	if tx.commitCalls != 0 || tx.rollbackCalls == 0 {
		t.Fatalf("expected rollback without commit, got commit=%d rollback=%d", tx.commitCalls, tx.rollbackCalls)
	}
}

func TestRunTxWith_BeginAndCommitErrors(t *testing.T) {
	beginErr := errors.New("begin failed")
	committed, err := runTxWith(context.Background(), &fakeAgentTxBeginner{beginErr: beginErr}, func(pgx.Tx) error {
		t.Fatal("callback must not run when Begin fails")
		return nil
	})
	if committed || !errors.Is(err, beginErr) {
		t.Fatalf("expected (false, beginErr), got (%v, %v)", committed, err)
	}

	commitErr := errors.New("commit failed")
	tx := &fakeAgentTx{commitErr: commitErr}
	committed, err = runTxWith(context.Background(), &fakeAgentTxBeginner{tx: tx}, func(pgx.Tx) error {
		return nil
	})
	if committed || !errors.Is(err, commitErr) {
		t.Fatalf("expected (false, commitErr), got (%v, %v)", committed, err)
	}
	if tx.commitCalls != 1 {
		t.Fatalf("expected 1 commit attempt, got %d", tx.commitCalls)
	}
}

func TestRunTxWith_PanicRollsBackAndPropagates(t *testing.T) {
	tx := &fakeAgentTx{}
	db := &fakeAgentTxBeginner{tx: tx}
	defer func() {
		r := recover()
		if r != "agent-boom" {
			t.Fatalf("expected panic 'agent-boom', got %v", r)
		}
		if tx.commitCalls != 0 || tx.rollbackCalls == 0 {
			t.Fatalf("expected rollback without commit on panic, got commit=%d rollback=%d", tx.commitCalls, tx.rollbackCalls)
		}
	}()
	_, _ = runTxWith(context.Background(), db, func(pgx.Tx) error {
		panic("agent-boom")
	})
}
