package repository

import (
	"context"
	"errors"
	"net/http"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/jiangfengwhu/TriEduOS/server/internal/apierror"
)

type fakeTx struct {
	commitErr     error
	rollbackErr   error
	commitCalls   int
	rollbackCalls int
	closed        bool
}

func (f *fakeTx) Begin(ctx context.Context) (pgx.Tx, error) { return f, nil }
func (f *fakeTx) Commit(ctx context.Context) error {
	f.commitCalls++
	if f.closed {
		return pgx.ErrTxClosed
	}
	f.closed = true
	return f.commitErr
}
func (f *fakeTx) Rollback(ctx context.Context) error {
	f.rollbackCalls++
	if f.closed {
		return pgx.ErrTxClosed
	}
	f.closed = true
	return f.rollbackErr
}
func (f *fakeTx) CopyFrom(ctx context.Context, tableName pgx.Identifier, columnNames []string, rowSrc pgx.CopyFromSource) (int64, error) {
	return 0, nil
}
func (f *fakeTx) SendBatch(ctx context.Context, b *pgx.Batch) pgx.BatchResults { return nil }
func (f *fakeTx) LargeObjects() pgx.LargeObjects                               { return pgx.LargeObjects{} }
func (f *fakeTx) Prepare(ctx context.Context, name, sql string) (*pgconn.StatementDescription, error) {
	return nil, nil
}
func (f *fakeTx) Exec(ctx context.Context, sql string, arguments ...any) (pgconn.CommandTag, error) {
	return pgconn.CommandTag{}, nil
}
func (f *fakeTx) Query(ctx context.Context, sql string, args ...any) (pgx.Rows, error) {
	return nil, nil
}
func (f *fakeTx) QueryRow(ctx context.Context, sql string, args ...any) pgx.Row { return nil }
func (f *fakeTx) Conn() *pgx.Conn                                               { return nil }

type fakeTxBeginner struct {
	tx       *fakeTx
	beginErr error
}

func (b *fakeTxBeginner) Begin(ctx context.Context) (pgx.Tx, error) {
	if b.beginErr != nil {
		return nil, b.beginErr
	}
	return b.tx, nil
}

func TestWithTx_NilPoolReturnsDBUnavailable(t *testing.T) {
	err := WithTx(context.Background(), nil, func(tx pgx.Tx) error {
		t.Fatal("callback must not run when pool is nil")
		return nil
	})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusServiceUnavailable || apiErr.Code != "DB_UNAVAILABLE" {
		t.Fatalf("expected 503 DB_UNAVAILABLE, got %v", err)
	}
}

func TestWithTxInternal_NilPoolReturnsDBUnavailable(t *testing.T) {
	err := WithTxInternal(context.Background(), nil, "begin failed", "commit failed", func(tx pgx.Tx) error {
		t.Fatal("callback must not run when pool is nil")
		return nil
	})
	if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusServiceUnavailable || apiErr.Code != "DB_UNAVAILABLE" {
		t.Fatalf("expected 503 DB_UNAVAILABLE, got %v", err)
	}
}

func TestWithTx_CommitSuccess(t *testing.T) {
	tx := &fakeTx{}
	db := &fakeTxBeginner{tx: tx}
	called := false
	if err := withTx(context.Background(), db, func(got pgx.Tx) error {
		called = true
		if got != tx {
			t.Fatalf("unexpected tx instance")
		}
		return nil
	}); err != nil {
		t.Fatalf("expected nil error, got %v", err)
	}
	if !called {
		t.Fatal("expected callback to be called")
	}
	if tx.commitCalls != 1 {
		t.Fatalf("expected 1 commit call, got %d", tx.commitCalls)
	}
}

func TestWithTx_CallbackErrorRollsBack(t *testing.T) {
	tx := &fakeTx{}
	db := &fakeTxBeginner{tx: tx}
	sentinel := errors.New("business failure")
	err := withTx(context.Background(), db, func(pgx.Tx) error {
		return sentinel
	})
	if !errors.Is(err, sentinel) {
		t.Fatalf("expected sentinel error, got %v", err)
	}
	if tx.commitCalls != 0 {
		t.Fatalf("expected 0 commit calls, got %d", tx.commitCalls)
	}
	if tx.rollbackCalls == 0 {
		t.Fatal("expected rollback to be called on callback error")
	}
}

func TestWithTx_PanicRollsBackAndRethrows(t *testing.T) {
	tx := &fakeTx{}
	db := &fakeTxBeginner{tx: tx}
	defer func() {
		r := recover()
		if r != "boom" {
			t.Fatalf("expected panic 'boom', got %v", r)
		}
		if tx.commitCalls != 0 {
			t.Fatalf("expected 0 commit calls on panic, got %d", tx.commitCalls)
		}
		if tx.rollbackCalls == 0 {
			t.Fatal("expected rollback to be called on panic")
		}
	}()
	_ = withTx(context.Background(), db, func(pgx.Tx) error {
		panic("boom")
	})
}

func TestWithTxInternal_MapsBeginAndCommitErrorsOnly(t *testing.T) {
	t.Run("begin error mapped to apierror.Internal(beginMsg)", func(t *testing.T) {
		db := &fakeTxBeginner{beginErr: errors.New("dial refused")}
		err := withTxInternal(context.Background(), db, "Failed to begin tx", "Failed to commit tx", func(pgx.Tx) error {
			t.Fatal("callback must not execute when Begin fails")
			return nil
		})
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusInternalServerError || apiErr.Message != "Failed to begin tx" {
			t.Fatalf("expected internal error 'Failed to begin tx', got %v", err)
		}
	})

	t.Run("callback error preserved unchanged", func(t *testing.T) {
		tx := &fakeTx{}
		db := &fakeTxBeginner{tx: tx}
		expected := apierror.Forbidden("FORBIDDEN", "denied")
		err := withTxInternal(context.Background(), db, "Failed to begin tx", "Failed to commit tx", func(pgx.Tx) error {
			return expected
		})
		if !errors.Is(err, expected) {
			t.Fatalf("expected callback error preserved, got %v", err)
		}
		if tx.commitCalls != 0 || tx.rollbackCalls == 0 {
			t.Fatalf("expected rollback without commit, got commit=%d rollback=%d", tx.commitCalls, tx.rollbackCalls)
		}
	})

	t.Run("commit error mapped to apierror.Internal(commitMsg)", func(t *testing.T) {
		tx := &fakeTx{commitErr: errors.New("serialization failure")}
		db := &fakeTxBeginner{tx: tx}
		err := withTxInternal(context.Background(), db, "Failed to begin tx", "Failed to commit tx", func(pgx.Tx) error {
			return nil
		})
		if apiErr, ok := errors.AsType[*apierror.AppError](err); !ok || apiErr.Status != http.StatusInternalServerError || apiErr.Message != "Failed to commit tx" {
			t.Fatalf("expected internal error 'Failed to commit tx', got %v", err)
		}
		if tx.commitCalls != 1 {
			t.Fatalf("expected 1 commit attempt, got %d", tx.commitCalls)
		}
	})

	t.Run("commit success returns nil", func(t *testing.T) {
		tx := &fakeTx{}
		db := &fakeTxBeginner{tx: tx}
		if err := withTxInternal(context.Background(), db, "begin", "commit", func(pgx.Tx) error {
			return nil
		}); err != nil {
			t.Fatalf("expected nil, got %v", err)
		}
		if tx.commitCalls != 1 {
			t.Fatalf("expected 1 commit call, got %d", tx.commitCalls)
		}
	})

	t.Run("panic rolls back and propagates", func(t *testing.T) {
		tx := &fakeTx{}
		db := &fakeTxBeginner{tx: tx}
		defer func() {
			r := recover()
			if r != "internal-boom" {
				t.Fatalf("expected panic 'internal-boom', got %v", r)
			}
			if tx.commitCalls != 0 || tx.rollbackCalls == 0 {
				t.Fatalf("expected rollback without commit on panic, got commit=%d rollback=%d", tx.commitCalls, tx.rollbackCalls)
			}
		}()
		_ = withTxInternal(context.Background(), db, "begin", "commit", func(pgx.Tx) error {
			panic("internal-boom")
		})
	})
}
