package repository

import (
	"strings"
	"testing"
)

func TestBuildListDocumentChunksQuery(t *testing.T) {
	t.Run("default full query uses document_id and chunk_index ordering", func(t *testing.T) {
		sql, args := buildListDocumentChunksQuery("doc_1", DocumentChunksQuery{})
		if !strings.Contains(sql, "WHERE document_id = $1") {
			t.Fatalf("expected document_id filter, got: %s", sql)
		}
		if !strings.Contains(sql, "ORDER BY chunk_index ASC") {
			t.Fatalf("expected chunk_index ordering for default query, got: %s", sql)
		}
		if strings.Contains(sql, "LIMIT") || strings.Contains(sql, "OFFSET") {
			t.Fatalf("did not expect LIMIT/OFFSET for default query, got: %s", sql)
		}
		if len(args) != 1 || args[0] != "doc_1" {
			t.Fatalf("unexpected args: %#v", args)
		}
	})

	t.Run("single page query uses composite index (document_id, page_number)", func(t *testing.T) {
		sql, args := buildListDocumentChunksQuery("doc_1", DocumentChunksQuery{
			Page:   12,
			Limit:  20,
			Offset: 5,
		})
		if !strings.Contains(sql, "document_id = $1 AND page_number = $2") {
			t.Fatalf("expected composite index predicate, got: %s", sql)
		}
		if !strings.Contains(sql, "ORDER BY page_number ASC, chunk_index ASC") {
			t.Fatalf("expected page_number ordering, got: %s", sql)
		}
		if !strings.Contains(sql, "LIMIT $3 OFFSET $4") {
			t.Fatalf("expected LIMIT/OFFSET bindings, got: %s", sql)
		}
		if len(args) != 4 || args[0] != "doc_1" || args[1] != 12 || args[2] != 20 || args[3] != 5 {
			t.Fatalf("unexpected args: %#v", args)
		}
	})

	t.Run("page range query binds pageStart and pageEnd", func(t *testing.T) {
		sql, args := buildListDocumentChunksQuery("doc_2", DocumentChunksQuery{
			PageStart: 3,
			PageEnd:   8,
			Limit:     50,
		})
		if !strings.Contains(sql, "document_id = $1 AND page_number >= $2 AND page_number <= $3") {
			t.Fatalf("expected page range predicate, got: %s", sql)
		}
		if !strings.Contains(sql, "LIMIT $4") {
			t.Fatalf("expected LIMIT $4, got: %s", sql)
		}
		if len(args) != 4 || args[1] != 3 || args[2] != 8 || args[3] != 50 {
			t.Fatalf("unexpected args: %#v", args)
		}
	})

	t.Run("exact page takes precedence over pageStart/pageEnd", func(t *testing.T) {
		sql, args := buildListDocumentChunksQuery("doc_3", DocumentChunksQuery{
			Page:      5,
			PageStart: 1,
			PageEnd:   10,
		})
		if !strings.Contains(sql, "page_number = $2") {
			t.Fatalf("expected exact page filter, got: %s", sql)
		}
		if strings.Contains(sql, "page_number >=") || strings.Contains(sql, "page_number <=") {
			t.Fatalf("did not expect range predicates when exact page is set, got: %s", sql)
		}
		if len(args) != 2 || args[1] != 5 {
			t.Fatalf("unexpected args: %#v", args)
		}
	})
}
