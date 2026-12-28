package repository

import (
	"context"
	"encoding/json"
	"strings"
)

// SaveTutorMessageResultCards 将结构化 GenUI 卡片（如学科互动教具卡片）持久化到 student_tutor_messages.result_cards_json。
func (r *AIRepository) SaveTutorMessageResultCards(
	ctx context.Context,
	messageID string,
	cards []map[string]any,
) error {
	if r == nil || r.pool == nil || strings.TrimSpace(messageID) == "" || len(cards) == 0 {
		return nil
	}
	raw, err := json.Marshal(cards)
	if err != nil {
		return err
	}
	_, err = r.pool.Exec(ctx,
		`UPDATE student_tutor_messages SET result_cards_json = $1 WHERE id = $2`,
		string(raw),
		strings.TrimSpace(messageID),
	)
	return err
}

// GetTutorSessionResultCards 批量读取某次苏格拉底导学会话中每条消息已持久化的 GenUI 卡片。
func (r *AIRepository) GetTutorSessionResultCards(
	ctx context.Context,
	sessionID string,
) (map[string][]map[string]any, error) {
	out := make(map[string][]map[string]any)
	if r == nil || r.pool == nil || strings.TrimSpace(sessionID) == "" {
		return out, nil
	}
	rows, err := r.pool.Query(ctx,
		`SELECT id, result_cards_json
		 FROM student_tutor_messages
		 WHERE session_id = $1 AND result_cards_json IS NOT NULL AND result_cards_json <> '' AND result_cards_json <> '[]'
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
		var items []map[string]any
		if err := json.Unmarshal([]byte(raw), &items); err == nil && len(items) > 0 {
			out[msgID] = items
		}
	}
	return out, rows.Err()
}
