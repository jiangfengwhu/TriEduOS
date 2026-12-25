-- Migration 0023: BYOD Textbook Documents, Courseware Parsing Cache & Online Reading Annotations
-- Strictly numbered sequentially after 0022_notifications_and_preferences.sql.

CREATE TABLE IF NOT EXISTS textbook_documents (
  id TEXT PRIMARY KEY,
  school_id TEXT NOT NULL,
  uploader_user_id TEXT NOT NULL,
  class_id TEXT,
  textbook_id TEXT,
  chapter_id TEXT,
  r2_key TEXT NOT NULL UNIQUE,
  filename TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  source_type TEXT NOT NULL DEFAULT 'courseware' CHECK (source_type IN ('textbook', 'courseware')),
  parse_status TEXT NOT NULL DEFAULT 'pending' CHECK (parse_status IN ('pending', 'ready', 'needs_ocr', 'failed')),
  page_count INTEGER NOT NULL DEFAULT 0,
  is_scanned INTEGER NOT NULL DEFAULT 0,
  scanned_pages_json TEXT NOT NULL DEFAULT '[]',
  outline_json TEXT NOT NULL DEFAULT '[]',
  summary_text TEXT NOT NULL DEFAULT '',
  word_count INTEGER NOT NULL DEFAULT 0,
  parse_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_textbook_documents_school_tb
  ON textbook_documents (school_id, textbook_id, chapter_id);

CREATE INDEX IF NOT EXISTS idx_textbook_documents_uploader
  ON textbook_documents (uploader_user_id, source_type);

CREATE INDEX IF NOT EXISTS idx_textbook_documents_r2_key
  ON textbook_documents (r2_key);

CREATE TABLE IF NOT EXISTS textbook_document_chunks (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES textbook_documents(id) ON DELETE CASCADE,
  chunk_index INTEGER NOT NULL,
  page_number INTEGER NOT NULL DEFAULT 1,
  chapter_id TEXT,
  heading TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  notes_text TEXT NOT NULL DEFAULT '',
  is_ocr INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_textbook_doc_chunks_doc_idx
  ON textbook_document_chunks (document_id, chunk_index);

CREATE INDEX IF NOT EXISTS idx_textbook_doc_chunks_chapter
  ON textbook_document_chunks (chapter_id);

CREATE TABLE IF NOT EXISTS textbook_annotations (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES textbook_documents(id) ON DELETE CASCADE,
  school_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  page_number INTEGER NOT NULL DEFAULT 1,
  highlight_text TEXT NOT NULL DEFAULT '',
  note_content TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT 'yellow' CHECK (color IN ('yellow', 'green', 'blue', 'pink')),
  rect_json TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_textbook_annotations_doc_page
  ON textbook_annotations (document_id, page_number, user_id);

DROP TRIGGER IF EXISTS trg_textbook_documents_updated_at ON textbook_documents;
CREATE TRIGGER trg_textbook_documents_updated_at
  BEFORE UPDATE ON textbook_documents
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();

DROP TRIGGER IF EXISTS trg_textbook_annotations_updated_at ON textbook_annotations;
CREATE TRIGGER trg_textbook_annotations_updated_at
  BEFORE UPDATE ON textbook_annotations
  FOR EACH ROW
  EXECUTE FUNCTION set_updated_at();
