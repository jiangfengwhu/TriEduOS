package repository

import (
	"context"
	"encoding/json"
	"strings"

	"github.com/jiangfengwhu/TriEduOS/server/internal/ai"
)

// SaveTutorMessageAttachments persists lightweight multimodal attachment metadata
// on an existing student_tutor_messages row (stored in attachments_json added by migration 0042).
func (r *AIRepository) SaveTutorMessageAttachments(
	ctx context.Context,
	messageID string,
	attachments []ai.ImageAttachment,
) error {
	if r == nil || r.pool == nil || strings.TrimSpace(messageID) == "" || len(attachments) == 0 {
		return nil
	}
	raw, err := json.Marshal(attachments)
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx,
		`UPDATE student_tutor_messages SET attachments_json = $1 WHERE id = $2`,
		string(raw),
		strings.TrimSpace(messageID),
	)
	return err
}

// GetTutorSessionAttachments returns a map of messageID -> persisted lightweight attachments
// for all messages in a Socratic tutor session that have attachments.
func (r *AIRepository) GetTutorSessionAttachments(
	ctx context.Context,
	sessionID string,
) (map[string][]ai.ImageAttachment, error) {
	out := make(map[string][]ai.ImageAttachment)
	if r == nil || r.pool == nil || strings.TrimSpace(sessionID) == "" {
		return out, nil
	}
	rows, err := r.pool.Query(ctx,
		`SELECT id, attachments_json
		 FROM student_tutor_messages
		 WHERE session_id = $1 AND attachments_json IS NOT NULL AND attachments_json <> '' AND attachments_json <> '[]'
		 ORDER BY created_at ASC, id ASC`,
		strings.TrimSpace(sessionID),
	)
	if err != nil {
		return out, err
	}
	defer rows.Close()

	for rows.Next() {
		var msgID, raw string
		if err := rows.Scan(&msgID, &raw); err != nil {
			return out, err
		}
		var items []ai.ImageAttachment
		if err := json.Unmarshal([]byte(raw), &items); err == nil && len(items) > 0 {
			out[msgID] = items
		}
	}
	return out, rows.Err()
}
