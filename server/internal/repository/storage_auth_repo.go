package repository

import (
	"context"
	"errors"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// StorageAuthRepository queries DB metadata tables for fine-grained attachment download authorization.
type StorageAuthRepository struct {
	pool *pgxpool.Pool
}

func NewStorageAuthRepository(pool *pgxpool.Pool) *StorageAuthRepository {
	return &StorageAuthRepository{pool: pool}
}

type LeaveAttachmentRecord struct {
	ParentID string
	ClassID  string
}

type MessageAttachmentRecord struct {
	SenderUserID    string
	RecipientUserID string
	RecalledAt      *time.Time
}

type TextbookDocumentAuthRecord struct {
	SchoolID       string
	UploaderUserID string
	ClassID        *string
	SourceType     string
}

func (r *StorageAuthRepository) FindLeaveByAttachmentKey(ctx context.Context, key string) (*LeaveAttachmentRecord, error) {
	if r.pool == nil {
		return nil, nil
	}
	var rec LeaveAttachmentRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT parent_id, class_id FROM leave_requests WHERE attachment_key = $1 LIMIT 1`,
		key,
	).Scan(&rec.ParentID, &rec.ClassID)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *StorageAuthRepository) FindMessageByAttachmentKey(ctx context.Context, key string) (*MessageAttachmentRecord, error) {
	if r.pool == nil {
		return nil, nil
	}
	var rec MessageAttachmentRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT sender_user_id, recipient_user_id, recalled_at
		 FROM home_school_messages
		 WHERE attachment_key = $1
		 LIMIT 1`,
		key,
	).Scan(&rec.SenderUserID, &rec.RecipientUserID, &rec.RecalledAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}

func (r *StorageAuthRepository) FindTextbookDocumentByKey(ctx context.Context, key string) (*TextbookDocumentAuthRecord, error) {
	if r.pool == nil {
		return nil, nil
	}
	var rec TextbookDocumentAuthRecord
	err := r.pool.QueryRow(
		ctx,
		`SELECT school_id, uploader_user_id, class_id, source_type
		 FROM textbook_documents
		 WHERE r2_key = $1
		 LIMIT 1`,
		key,
	).Scan(&rec.SchoolID, &rec.UploaderUserID, &rec.ClassID, &rec.SourceType)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	return &rec, nil
}
