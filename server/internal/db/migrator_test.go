package db

import (
	"context"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	embeddedmigrations "github.com/jiangfengwhu/TriEduOS/server/migrations"
)

const (
	expectedMigrationCount = 101
	latestMigrationFile    = "0101_guardrail_agent_session_and_handover_closure.sql"
)

var forbiddenSQLitePatterns = []struct {
	name    string
	pattern *regexp.Regexp
}{
	{name: "AUTOINCREMENT", pattern: regexp.MustCompile(`(?i)\bAUTOINCREMENT\b`)},
	{name: "INSERT OR IGNORE", pattern: regexp.MustCompile(`(?i)\bINSERT\s+OR\s+IGNORE\b`)},
	{name: "PRAGMA", pattern: regexp.MustCompile(`(?i)\bPRAGMA\b`)},
	{name: "datetime('now')", pattern: regexp.MustCompile(`(?i)datetime\s*\(\s*'now'\s*\)`)},
	{name: "strftime(", pattern: regexp.MustCompile(`(?i)\bstrftime\s*\(`)},
}

// TestMigrationsStaticValidation runs without PostgreSQL and verifies:
// 1. All 36 migrations (0001..0036) exist in both server/migrations/ and embed.FS in exact sequential order.
// 2. No SQLite-specific dialect syntax remains in any PostgreSQL 16 migration file.
func TestMigrationsStaticValidation(t *testing.T) {
	diskDir := filepath.Join("..", "..", "migrations")

	diskFiles, err := ListMigrationFiles(os.DirFS(diskDir))
	if err != nil {
		t.Fatalf("ListMigrationFiles(disk) failed: %v", err)
	}
	embedFiles, err := ListMigrationFiles(embeddedmigrations.FS)
	if err != nil {
		t.Fatalf("ListMigrationFiles(embed) failed: %v", err)
	}

	if len(diskFiles) != expectedMigrationCount {
		t.Fatalf("expected exactly %d PostgreSQL migration files on disk, got %d: %v", expectedMigrationCount, len(diskFiles), diskFiles)
	}
	if diskFiles[expectedMigrationCount-1] != latestMigrationFile {
		t.Fatalf("expected latest migration file %q, got %q", latestMigrationFile, diskFiles[expectedMigrationCount-1])
	}
	if len(embedFiles) != len(diskFiles) {
		t.Fatalf("embedded migrations count (%d) does not match disk count (%d)", len(embedFiles), len(diskFiles))
	}

	for i, name := range diskFiles {
		if embedFiles[i] != name {
			t.Fatalf("mismatch at index %d: disk=%q embed=%q", i, name, embedFiles[i])
		}
		expectedPrefix := fmt.Sprintf("%04d_", i+1)
		if !strings.HasPrefix(name, expectedPrefix) {
			t.Fatalf("migration %q does not have expected sequential prefix %q", name, expectedPrefix)
		}

		raw, err := fs.ReadFile(embeddedmigrations.FS, name)
		if err != nil {
			t.Fatalf("read embedded migration %s: %v", name, err)
		}
		content := string(raw)
		if strings.TrimSpace(content) == "" {
			t.Fatalf("migration %s must not be empty", name)
		}

		for _, rule := range forbiddenSQLitePatterns {
			if rule.pattern.MatchString(content) {
				t.Errorf("migration %s contains forbidden SQLite dialect %q", name, rule.name)
			}
		}
	}
}

func TestOpenPostgresRejectsEmptyURL(t *testing.T) {
	_, err := OpenPostgres(context.Background(), PoolConfig{URL: "   "})
	if err == nil {
		t.Fatalf("expected error for empty DATABASE_URL")
	}
}

func TestCheckHealthRejectsNilPool(t *testing.T) {
	if err := CheckHealth(context.Background(), nil); err == nil {
		t.Fatalf("expected error for nil pool")
	}
}

// TestRunAllPostgresMigrationsAndIdempotency executes all 26 PostgreSQL 16 migrations
// against a real PostgreSQL instance when TEST_DATABASE_URL is set.
func TestRunAllPostgresMigrationsAndIdempotency(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping real PostgreSQL 16 migration integration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()

	// Create an isolated temporary schema so parallel test packages never collide.
	adminPool, err := OpenPostgres(ctx, PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_mig_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated test schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	pool, err := OpenPostgres(ctx, PoolConfig{
		URL:        testDSN,
		MaxConns:   4,
		MinConns:   1,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema=%s) failed: %v", schemaName, err)
	}
	defer pool.Close()

	migrationsDir := filepath.Join("..", "..", "migrations")

	// First run: all expected migrations should apply cleanly in exact order.
	firstRes, err := RunMigrations(ctx, pool, migrationsDir)
	if err != nil {
		t.Fatalf("first RunMigrations failed: %v", err)
	}
	if firstRes.Total != expectedMigrationCount {
		t.Fatalf("expected %d migration files, got %d", expectedMigrationCount, firstRes.Total)
	}
	if len(firstRes.Applied) != expectedMigrationCount {
		t.Fatalf("expected %d applied migrations on first run, got %d", expectedMigrationCount, len(firstRes.Applied))
	}
	if len(firstRes.Skipped) != 0 {
		t.Fatalf("expected 0 skipped migrations on first run, got %d", len(firstRes.Skipped))
	}
	if firstRes.Applied[0] != "0001_initial_schema.sql" || firstRes.Applied[expectedMigrationCount-1] != latestMigrationFile {
		t.Fatalf("unexpected migration boundaries: first=%q last=%q", firstRes.Applied[0], firstRes.Applied[expectedMigrationCount-1])
	}

	// Verify key tables from early, mid, and latest (0027) migrations exist in the isolated schema.
	requiredTables := []string{
		"schools",
		"users",
		"user_sessions",
		"submissions",
		"textbooks",
		"textbook_chapters",
		"knowledge_nodes",
		"oer_questions",
		"leave_requests",
		"notifications",
		"notification_preferences",
		"textbook_documents",
		"agent_sessions",
		"agent_runs",
		"agent_pending_actions",
		"agent_audit_logs",
		"school_questions",
		"teacher_comment_templates",
		"class_gradebook_weights",
		"observability_error_groups",
		"observability_error_events",
		"security_audit_logs",
		"ai_quota_policies",
		"ai_quota_daily_usage",
		"teacher_message_batches",
		"teacher_message_batch_items",
		"school_ai_settings",
		"class_student_pre_invites",
		"class_study_groups",
		"timetable_date_overrides",
		"classroom_behavior_rules",
		"classroom_behavior_logs",
		"parent_encouragements",
		"agent_workflows",
		"agent_workflow_runs",
		"class_teachers",
		"user_textbook_shelf",
		"bkt_observation_idempotency",
		"ai_guardrail_events",
		"ai_governance_concurrency_leases",
		"ai_governance_rate_counters",
		"ai_governance_daily_reservations",
		"student_claim_codes",
		"school_plans",
		"quota_expansion_requests",
		"school_billing_orders",
		"school_invoice_profiles",
		"school_billing_vouchers",
		"family_ai_packs",
		"family_ai_pack_deductions",
		"family_ai_pack_reservations",
		"ai_custom_instructions",
		"ai_prompt_templates",
		"class_comments",
		"paper_scan_batches",
		"paper_scan_pages",
		"print_worksheet_batches",
		"user_identities",
		"term_report_cards",
		"public_share_links",
		"public_announcement_receipts",
		"announcement_forms",
		"announcement_form_submissions",
		"user_feedback_tickets",
		"user_feedback_attachments",
		"teacher_message_templates",
		"assignment_due_overrides",
		"schema_migrations",
	}
	for _, table := range requiredTables {
		var exists bool
		err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.tables
				WHERE table_schema = $1 AND table_name = $2
			)`,
			schemaName,
			table,
		).Scan(&exists)
		if err != nil || !exists {
			t.Fatalf("expected table %q to exist in schema %s (exists=%v, err=%v)", table, schemaName, exists, err)
		}
	}

	// Verify demo seed rows & updated constraints from 0002, 0007, 0013, 0019, 0026.
	var schoolCount, userCount, textbookCount, kgNodeCount int
	if err := pool.QueryRow(ctx, "SELECT COUNT(*) FROM schools").Scan(&schoolCount); err != nil || schoolCount < 1 {
		t.Fatalf("expected seeded schools >= 1, got %d (err=%v)", schoolCount, err)
	}
	if err := pool.QueryRow(ctx, "SELECT COUNT(*) FROM users").Scan(&userCount); err != nil || userCount < 6 {
		t.Fatalf("expected seeded users >= 6, got %d (err=%v)", userCount, err)
	}
	if err := pool.QueryRow(ctx, "SELECT COUNT(*) FROM textbooks").Scan(&textbookCount); err != nil || textbookCount < 20 {
		t.Fatalf("expected seeded textbooks >= 20, got %d (err=%v)", textbookCount, err)
	}
	if err := pool.QueryRow(ctx, "SELECT COUNT(*) FROM knowledge_nodes").Scan(&kgNodeCount); err != nil || kgNodeCount < 10 {
		t.Fatalf("expected seeded knowledge_nodes >= 10, got %d (err=%v)", kgNodeCount, err)
	}

	// Verify 0013 expanded submissions status CHECK constraint to allow 'returned'.
	if _, err := pool.Exec(ctx, `UPDATE submissions SET status = 'returned', revision_count = 1 WHERE id = 'sub_03'`); err != nil {
		t.Fatalf("expected submissions.status='returned' to be allowed after migration 0013: %v", err)
	}

	// Verify 0026 expanded notifications category CHECK constraint to allow 'agent'.
	if _, err := pool.Exec(ctx, `
		INSERT INTO notifications (id, school_id, user_id, role, category, title)
		VALUES ('ntf_agent_test', 'sch_triedu_01', 'usr_teacher_01', 'teacher', 'agent', 'Agent Run Completed')
	`); err != nil {
		t.Fatalf("expected notifications.category='agent' to be allowed after migration 0026: %v", err)
	}

	// Verify 0093 expanded notifications category CHECK constraint to allow 'conference'.
	if _, err := pool.Exec(ctx, `
		INSERT INTO notifications (id, school_id, user_id, role, category, title, target_view)
		VALUES ('ntf_conference_test', 'sch_triedu_01', 'usr_parent_01', 'parent', 'conference', '家长会预约开放', 'messages')
	`); err != nil {
		t.Fatalf("expected notifications.category='conference' to be allowed after migration 0093: %v", err)
	}

	// Verify 0032 and 0033 composite/isolation indexes exist and direct SQL re-execution is idempotent.
	requiredIndexes := []string{
		"idx_grades_classes_homeroom_teacher",
		"idx_student_mistakes_student_textbook_chapter",
		"idx_assignments_textbook_chapter",
		"idx_textbook_doc_chunks_doc_page",
		"idx_knowledge_edges_source_target",
		"uq_obs_error_groups_school_fingerprint",
		"idx_obs_error_groups_school_last_seen",
		"idx_obs_error_events_school_created",
		"idx_teacher_message_batches_school_teacher_created",
		"idx_teacher_message_batch_items_batch_seq",
		"uq_school_ai_settings_school_id",
		"idx_school_ai_settings_enabled",
		"idx_class_pre_invites_email_status",
		"idx_class_pre_invites_class_status",
		"idx_parent_link_codes_student_active",
		"idx_class_study_groups_school_class",
		"idx_class_study_groups_class_tier",
		"idx_assignments_auto_remind_due",
		"idx_assignments_target_student_ids_jsonb_gin",
		"idx_assignments_class_all_students",
		"idx_grades_classes_search_trgm",
		"idx_assignments_search_trgm",
		"idx_announcements_search_trgm",
		"idx_users_search_trgm",
		"idx_textbooks_search_trgm",
		"idx_textbook_documents_search_trgm",
		"idx_lesson_plans_search_trgm",
		"idx_student_mistakes_search_trgm",
		"idx_subjects_courses_search_trgm",
		"idx_attendance_class_date_slot",
		"idx_timetable_overrides_school_date",
		"idx_timetable_overrides_class_date",
		"idx_behavior_rules_school_class",
		"idx_behavior_logs_class_created",
		"idx_behavior_logs_student_created",
		"idx_textbooks_pdf_source_type",
		"idx_textbooks_grade_subject",
		"idx_class_teachers_teacher",
		"idx_class_teachers_class_role",
		"idx_grades_classes_school_archived",
		"idx_user_textbook_shelf_school_user",
		"idx_user_textbook_shelf_textbook",
		"idx_obs_error_groups_school_status_last_seen",
		"idx_obs_error_groups_school_status_count",
		"idx_obs_error_events_school_event_id",
		"idx_ai_guardrail_events_student_created",
		"idx_ai_guardrail_events_school_status_created",
		"idx_ai_guardrail_events_session",
		"idx_student_mistakes_submission_dedupe",
		"idx_student_mistakes_source_dedupe",
		"idx_knowledge_nodes_textbook_chapter",
		"idx_textbook_chapters_textbook_pages",
		"idx_textbook_doc_chunks_doc_chapter_idx",
		"idx_student_mistakes_class_status_updated",
		"idx_student_mistakes_school_student_status_updated",
		"idx_student_mistakes_textbook_chapter_status",
		"idx_users_school_status_role",
		"idx_users_phone_lookup",
		"uq_role_profiles_school_student_no",
		"uq_parent_encouragements_parent_target_reaction",
		"idx_parent_encouragements_student_created",
		"idx_parent_encouragements_target",
		"idx_agent_workflows_due",
		"idx_agent_workflows_owner",
		"idx_agent_workflows_owner_student",
		"idx_agent_workflow_runs_idempotent",
		"idx_agent_workflow_runs_workflow_created",
		"idx_agent_workflow_runs_run_id",
		"idx_knowledge_nodes_name_zh",
		"idx_knowledge_nodes_lower_name_en",
		"idx_knowledge_nodes_chapter_id",
		"idx_agent_workflows_school_enabled",
		"idx_agent_workflows_due_school_fair",
		"idx_users_lower_email",
		"idx_class_pre_invites_lower_email_status",
		"idx_student_practice_tutor_session",
		"idx_student_mistakes_student_updated_id",
		"idx_obs_error_groups_last_seen_at",
		"idx_obs_error_groups_route_trgm",
		"idx_obs_error_events_route_trgm",
		"idx_obs_error_groups_affected_roles_gin",
		"idx_ai_gov_leases_scope_expires",
		"idx_ai_gov_leases_expires",
		"idx_ai_gov_rate_counters_expires",
		"idx_ai_gov_daily_res_lookup",
		"idx_ai_gov_daily_res_expires",
		"uq_student_claim_codes_active_student",
		"idx_student_claim_codes_school_student",
		"idx_student_claim_codes_expires",
		"idx_school_plans_status",
		"idx_quota_expansion_requests_school_status_created",
		"idx_quota_expansion_requests_requester_day",
		"idx_quota_expansion_requests_one_pending_per_day",
		"idx_class_comments_target_active",
		"idx_class_comments_class_type_active",
		"idx_class_comments_author",
		"idx_class_comments_parent",
		"idx_submissions_paper_scan_batch",
		"idx_paper_scan_batches_assignment",
		"idx_paper_scan_batches_school_class",
		"idx_paper_scan_pages_batch_idx",
		"idx_print_worksheet_batches_school_creator",
		"idx_print_worksheet_batches_student",
		"idx_print_worksheet_batches_class",
		"idx_submissions_voice_feedback_key",
		"idx_user_sessions_user_active",
		"uq_user_identities_provider_subject",
		"idx_user_identities_user_id",
		"idx_timetable_overrides_substitute_lookup",
		"idx_submissions_voice_transcript_status",
		"idx_home_school_messages_audio_transcript_status",
		"idx_submissions_annotated_attachment_key",
		"idx_school_billing_orders_school_created",
		"idx_school_billing_orders_school_status",
		"idx_school_billing_vouchers_school_order",
		"idx_family_ai_packs_school_parent_status",
		"idx_family_ai_packs_school_student_status",
		"idx_public_share_links_school_resource",
		"idx_public_share_links_creator",
		"idx_public_share_links_active_expires",
		"uq_public_announcement_receipts_ann_student",
		"idx_public_announcement_receipts_ann_confirmed",
		"idx_public_announcement_receipts_share_link",
		"idx_announcements_scheduled_publish_due",
		"idx_announcement_forms_school",
		"idx_ann_form_sub_form_submitted",
		"idx_ann_form_sub_announcement",
		"idx_ann_form_sub_respondent",
		"idx_student_mistakes_student_subject_weak_updated",
		"uq_family_ai_pack_deductions_req_pack",
		"idx_family_ai_pack_deductions_pack_created",
		"idx_family_ai_pack_reservations_lookup",
		"idx_family_ai_pack_reservations_expires",
	}
	for _, idxName := range requiredIndexes {
		var exists bool
		err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM pg_indexes
				WHERE schemaname = $1 AND indexname = $2
			)`,
			schemaName,
			idxName,
		).Scan(&exists)
		if err != nil || !exists {
			t.Fatalf("expected index %q to exist in schema %s (exists=%v, err=%v)", idxName, schemaName, exists, err)
		}
	}
	for _, droppedIdx := range []string{
		"idx_obs_error_groups_count_last_seen",
		"idx_obs_error_events_request_id",
		"idx_obs_error_groups_route_last_seen",
		"idx_obs_error_events_route_role_created",
	} {
		var exists bool
		err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM pg_indexes
				WHERE schemaname = $1 AND indexname = $2
			)`,
			schemaName,
			droppedIdx,
		).Scan(&exists)
		if err != nil || exists {
			t.Fatalf("expected redundant index %q to be dropped in schema %s (exists=%v, err=%v)", droppedIdx, schemaName, exists, err)
		}
	}
	for _, migFile := range []string{"0032_hub_progress_composite_indexes.sql", "0033_observability_school_isolation.sql", "0034_teacher_message_batches.sql", "0035_school_ai_settings.sql", "0036_class_pre_invites_and_parent_link_reuse.sql", "0037_assignment_targeting_and_deadline_policy.sql", "0038_global_search_trgm_indexes.sql", "0039_period_attendance_timetable_overrides_behavior.sql", "0040_pep_grade9_textbooks_and_reader.sql", "0041_class_collaborators_and_lifecycle.sql", "0042_multimodal_chat_attachments.sql", "0043_parent_weekly_checklist.sql", "0044_ai_metering_cost_and_token_details.sql", "0045_user_textbook_shelf.sql", "0047_observability_group_triage_and_event_id_index.sql", "0048_ai_guardrail_events.sql", "0049_student_mistakes_auto_ingest.sql", "0050_quiz_policy_regrade_draft.sql", "0051_grade9_textbook_kg_rag_and_deeplink.sql", "0052_class_mistakes_analytics_index.sql", "0053_gradebook_ledger_excused_drop_lowest.sql", "0054_k12_unclaimed_roster_and_student_no.sql", "0057_agent_pending_action_workspace_target.sql", "0058_parent_encouragements.sql", "0059_agent_workflows.sql", "0060_knowledge_nodes_indexes.sql", "0061_agent_workflows_governance.sql", "0062_lower_email_functional_indexes.sql", "0063_bkt_fsrs_integrity_and_pagination.sql", "0064_observability_indexes_and_cleanup_tuning.sql", "0065_ai_governance_shared_state.sql", "0066_student_claim_codes.sql", "0067_school_plans_and_quota_requests.sql", "0068_school_custom_textbooks_and_k12_catalog.sql", "0069_ai_custom_instructions_and_prompts.sql", "0070_school_onboarding_and_teacher_invites.sql", "0071_class_comments.sql", "0072_paper_scan_and_print_worksheets.sql", "0073_voice_feedback_and_audio_support.sql", "0074_session_metadata_and_oauth_identities.sql", "0075_paper_scan_processing_status.sql", "0076_ai_governance_daily_reservations_expires_idx.sql", "0077_tutor_message_result_cards.sql", "0078_substitute_handover_pack.sql", "0079_voice_feedback_transcripts.sql", "0080_paper_scan_multipage_and_photo_annotations.sql", "0081_school_billing_orders_and_family_packs.sql", "0086_calendar_forms_and_scheduled_announcements.sql", "0090_billing_lifecycle_and_gateways.sql", "0091_student_mistakes_weak_topn_index.sql", "0092_family_ai_pack_billing_closure.sql", "0093_notification_conference_category.sql", "0094_teacher_message_templates.sql", "0095_corporate_po_finance_review.sql", "0096_two_phase_refund_state_machine.sql", "0097_family_ai_pack_cancelled_status.sql", "0098_parent_weekly_email_summary.sql"} {
		rawMig, err := fs.ReadFile(embeddedmigrations.FS, migFile)
		if err != nil {
			t.Fatalf("read embedded %s migration: %v", migFile, err)
		}
		if _, err := pool.Exec(ctx, string(rawMig)); err != nil {
			t.Fatalf("direct idempotent re-execution of %s failed: %v", migFile, err)
		}
	}

	// Verify 0044 added cache/reasoning token and estimated_cost_micros columns to ai_usage_logs.
	for _, colName := range []string{"cached_tokens", "cache_creation_tokens", "reasoning_tokens", "estimated_cost_micros"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'ai_usage_logs' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected ai_usage_logs.%s column to exist (exists=%v, err=%v)", colName, colExists, err)
		}
	}

	// Verify 0043 added checklist_state_json column to parent_weekly_reports with default '[]'.
	var checklistColExists bool
	if err := pool.QueryRow(
		ctx,
		`SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_schema = $1 AND table_name = 'parent_weekly_reports' AND column_name = 'checklist_state_json'
		)`,
		schemaName,
	).Scan(&checklistColExists); err != nil || !checklistColExists {
		t.Fatalf("expected parent_weekly_reports.checklist_state_json column to exist (exists=%v, err=%v)", checklistColExists, err)
	}

	// Verify 0040 seeded exactly 27 PEP Grade 9 textbooks under national_pep, all with pdf_source_id and chapters.
	var pepCount, pepWithPDFCount, pepWithChaptersCount int
	if err := pool.QueryRow(
		ctx,
		`SELECT COUNT(*)::int,
		        COUNT(*) FILTER (WHERE pdf_source_type = 'gdrive' AND pdf_source_id <> '')::int,
		        COUNT(*) FILTER (WHERE EXISTS (SELECT 1 FROM textbook_chapters tc WHERE tc.textbook_id = textbooks.id))::int
		 FROM textbooks
		 WHERE region_code = 'national_pep' AND grade_level = 9`,
	).Scan(&pepCount, &pepWithPDFCount, &pepWithChaptersCount); err != nil {
		t.Fatalf("query national_pep grade 9 textbooks failed: %v", err)
	}
	if pepCount != 27 || pepWithPDFCount != 27 || pepWithChaptersCount != 27 {
		t.Fatalf("expected 27 national_pep grade 9 textbooks with pdf_source_id and chapters, got total=%d pdf=%d chapters=%d", pepCount, pepWithPDFCount, pepWithChaptersCount)
	}

	// Verify 0049 expanded student_mistakes.source_type CHECK constraint to allow 'oer' and 'practice'.
	for _, srcType := range []string{"oer", "practice"} {
		if _, err := pool.Exec(ctx, `
			INSERT INTO student_mistakes (
				id, school_id, student_user_id, subject, knowledge_point, question_text, source_type
			) VALUES ($1, 'sch_triedu_01', 'usr_student_01', '数学', '一元二次方程', $2, $3)
		`, "mst_mig0049_"+srcType, "migration 0049 test "+srcType, srcType); err != nil {
			t.Fatalf("expected student_mistakes.source_type=%q to be allowed after migration 0049: %v", srcType, err)
		}
	}

	// Verify 0050 added quiz policy columns to assignments and draft/timeout columns to submissions.
	for _, colName := range []string{"answer_release_policy", "answers_released_at", "shuffle_questions", "shuffle_options", "time_limit_grace_seconds", "multi_select_scoring"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'assignments' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected assignments.%s column to exist after migration 0050 (exists=%v, err=%v)", colName, colExists, err)
		}
	}
	for _, colName := range []string{"draft_answers_json", "draft_updated_at", "timed_out", "time_limit_exceeded_seconds", "timeout_reason"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'submissions' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected submissions.%s column to exist after migration 0050 (exists=%v, err=%v)", colName, colExists, err)
		}
	}

	// Verify 0051 seeded Grade 9 knowledge_nodes for all 27 PEP textbooks, backfilled legacy nodes, and added page columns.
	var g9TextbookWithKGNodes, g9EdgeCount, legacyLinkedCount int
	if err := pool.QueryRow(
		ctx,
		`SELECT COUNT(DISTINCT kn.textbook_id)::int
		 FROM knowledge_nodes kn
		 JOIN textbooks tb ON tb.id = kn.textbook_id
		 WHERE tb.region_code = 'national_pep' AND tb.grade_level = 9 AND kn.chapter_id IS NOT NULL`,
	).Scan(&g9TextbookWithKGNodes); err != nil || g9TextbookWithKGNodes != 27 {
		t.Fatalf("expected all 27 national_pep grade 9 textbooks to have chapter-linked knowledge_nodes, got %d (err=%v)", g9TextbookWithKGNodes, err)
	}
	if err := pool.QueryRow(ctx, `SELECT COUNT(*)::int FROM knowledge_edges WHERE id LIKE 'ke_g9_%'`).Scan(&g9EdgeCount); err != nil || g9EdgeCount < 30 {
		t.Fatalf("expected >= 30 grade 9 knowledge_edges after migration 0051, got %d (err=%v)", g9EdgeCount, err)
	}
	if err := pool.QueryRow(
		ctx,
		`SELECT COUNT(*)::int FROM knowledge_nodes WHERE id IN ('kn_math_rational_ops','kn_math_linear_eq','kn_math_coord_plane','kn_math_linear_func','kn_math_linear_model','kn_math_rational_expr','kn_math_rational_eq','kn_phy_density','kn_phy_liquid_pressure','kn_phy_archimedes') AND textbook_id IS NOT NULL AND chapter_id IS NOT NULL`,
	).Scan(&legacyLinkedCount); err != nil || legacyLinkedCount != 10 {
		t.Fatalf("expected all 10 legacy grade 7/8 knowledge_nodes to have textbook_id/chapter_id backfilled, got %d (err=%v)", legacyLinkedCount, err)
	}

	// Verify 0054 allows 'unclaimed' status and enforces same-school unique non-empty student_no.
	if _, err := pool.Exec(ctx, `
		INSERT INTO users (id, school_id, email, display_name, display_name_en, role, status, parent_phone)
		VALUES ('usr_unclaimed_mig54_a', 'sch_triedu_01', 'unclaimed+mig54a@placeholder.trieduos.local', '测试占位甲', 'Test Placeholder A', 'student', 'unclaimed', '13800138001'),
		       ('usr_unclaimed_mig54_b', 'sch_triedu_01', 'unclaimed+mig54b@placeholder.trieduos.local', '测试占位乙', 'Test Placeholder B', 'student', 'unclaimed', '13800138002')
	`); err != nil {
		t.Fatalf("expected users.status='unclaimed' to be allowed after migration 0054: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO role_profiles (id, school_id, user_id, role, student_no)
		VALUES ('prf_mig54_a', 'sch_triedu_01', 'usr_unclaimed_mig54_a', 'student', 'MIG54-001')
	`); err != nil {
		t.Fatalf("expected role_profiles insert with school_id and student_no to succeed: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO role_profiles (id, school_id, user_id, role, student_no)
		VALUES ('prf_mig54_b', 'sch_triedu_01', 'usr_unclaimed_mig54_b', 'student', 'MIG54-001')
	`); err == nil {
		t.Fatalf("expected duplicate student_no in same school to fail uq_role_profiles_school_student_no")
	}

	// Verify 0057 added nullable workspace_target_json column to agent_pending_actions.
	var wsTargetColExists bool
	if err := pool.QueryRow(
		ctx,
		`SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_schema = $1 AND table_name = 'agent_pending_actions' AND column_name = 'workspace_target_json'
		)`,
		schemaName,
	).Scan(&wsTargetColExists); err != nil || !wsTargetColExists {
		t.Fatalf("expected agent_pending_actions.workspace_target_json column to exist after migration 0057 (exists=%v, err=%v)", wsTargetColExists, err)
	}

	// Verify 0058 parent_encouragements unique index and CHECK constraints work as expected.
	if _, err := pool.Exec(ctx, `
		INSERT INTO parent_encouragements (id, school_id, student_user_id, parent_user_id, target_type, target_id, reaction_type, note)
		VALUES ('enc_mig58_1', 'sch_triedu_01', 'usr_student_01', 'usr_parent_01', 'behavior_log', 'cbl_test_1', 'flower', '今天真棒！')
	`); err != nil {
		t.Fatalf("expected valid parent_encouragements insert to succeed: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO parent_encouragements (id, school_id, student_user_id, parent_user_id, target_type, target_id, reaction_type, note)
		VALUES ('enc_mig58_2', 'sch_triedu_01', 'usr_student_01', 'usr_parent_01', 'behavior_log', 'cbl_test_1', 'flower', '重复贴纸')
	`); err == nil {
		t.Fatalf("expected duplicate (parent_user_id, target_type, target_id, reaction_type) to fail unique constraint")
	}

	// Verify 0059 agent_workflows references grades_classes(id) and enforces idempotent (workflow_id, scheduled_for).
	var seededClassID string
	if err := pool.QueryRow(ctx, `SELECT id FROM grades_classes WHERE school_id = 'sch_triedu_01' LIMIT 1`).Scan(&seededClassID); err != nil {
		t.Fatalf("expected at least one seeded grades_classes row: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO agent_workflows (id, school_id, user_id, role, class_id, name, template_type, cron_expr)
		VALUES ('agwf_mig59_1', 'sch_triedu_01', 'usr_teacher_01', 'teacher', $1, '迁移测试工作流', 'teacher_daily_missing_homework', '0 17 * * 1-5')
	`, seededClassID); err != nil {
		t.Fatalf("expected agent_workflows insert referencing grades_classes(%s) to succeed: %v", seededClassID, err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO agent_workflow_runs (id, workflow_id, school_id, user_id, scheduled_for)
		VALUES ('agwfr_mig59_1', 'agwf_mig59_1', 'sch_triedu_01', 'usr_teacher_01', '2026-12-27T09:00:00Z')
	`); err != nil {
		t.Fatalf("expected valid agent_workflow_runs insert to succeed: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO agent_workflow_runs (id, workflow_id, school_id, user_id, scheduled_for)
		VALUES ('agwfr_mig59_2', 'agwf_mig59_1', 'sch_triedu_01', 'usr_teacher_01', '2026-12-27T09:00:00Z')
	`); err == nil {
		t.Fatalf("expected duplicate (workflow_id, scheduled_for) to fail idx_agent_workflow_runs_idempotent")
	}

	// Verify 0061 added governance circuit-breaker metadata columns to agent_workflows.
	for _, colName := range []string{"consecutive_failures", "disabled_reason", "disabled_at"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'agent_workflows' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected agent_workflows.%s column to exist after migration 0061 (exists=%v, err=%v)", colName, colExists, err)
		}
	}

	// Verify 0063 added tutor_session_id to student_practice_sessions and snapshot/BKT rollback columns to mistake_review_logs.
	for _, tc := range []struct {
		table string
		col   string
	}{
		{"student_practice_sessions", "tutor_session_id"},
		{"mistake_review_logs", "previous_snapshot_json"},
		{"mistake_review_logs", "bkt_idempotency_key"},
		{"mistake_review_logs", "bkt_node_id"},
		{"mistake_review_logs", "bkt_p_know_before"},
		{"mistake_review_logs", "bkt_attempts_before"},
		{"mistake_review_logs", "bkt_correct_before"},
	} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = $2 AND column_name = $3
			)`,
			schemaName,
			tc.table,
			tc.col,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected %s.%s column to exist after migration 0063 (exists=%v, err=%v)", tc.table, tc.col, colExists, err)
		}
	}

	// Verify 0068 added school_id & created_by_user_id on textbooks, school_custom region, and full K12 grade coverage.
	for _, colName := range []string{"school_id", "created_by_user_id"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'textbooks' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected textbooks.%s column to exist after migration 0068 (exists=%v, err=%v)", colName, colExists, err)
		}
	}
	var customRegionExists bool
	if err := pool.QueryRow(ctx, `SELECT EXISTS (SELECT 1 FROM curriculum_regions WHERE code = 'school_custom')`).Scan(&customRegionExists); err != nil || !customRegionExists {
		t.Fatalf("expected school_custom curriculum region after migration 0068 (exists=%v, err=%v)", customRegionExists, err)
	}
	var distinctGrades int
	if err := pool.QueryRow(ctx, `SELECT COUNT(DISTINCT grade_level)::int FROM textbooks WHERE school_id IS NULL`).Scan(&distinctGrades); err != nil || distinctGrades < 12 {
		t.Fatalf("expected all 12 K12 grades covered in built-in textbooks after migration 0068, got %d (err=%v)", distinctGrades, err)
	}

	// Verify 0069 created unique & query indexes for ai_custom_instructions and ai_prompt_templates.
	for _, idxName := range []string{
		"uq_ai_custom_instructions_scope",
		"idx_ai_custom_instructions_user_scope",
		"idx_ai_custom_instructions_class_lookup",
		"uq_ai_prompt_templates_user_command",
		"idx_ai_prompt_templates_user_order",
	} {
		var idxExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM pg_indexes
				WHERE schemaname = $1 AND indexname = $2
			)`,
			schemaName,
			idxName,
		).Scan(&idxExists); err != nil || !idxExists {
			t.Fatalf("expected index %q to exist after migration 0069 (exists=%v, err=%v)", idxName, idxExists, err)
		}
	}

	// Verify 0070 created teacher_activation_tokens table and indexes.
	for _, idxName := range []string{
		"idx_schools_formal_lookup",
		"idx_teacher_activation_tokens_user",
		"idx_teacher_activation_tokens_school",
		"idx_teacher_activation_tokens_active",
		"idx_role_profiles_school_employee_no",
	} {
		var idxExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM pg_indexes
				WHERE schemaname = $1 AND indexname = $2
			)`,
			schemaName,
			idxName,
		).Scan(&idxExists); err != nil || !idxExists {
			t.Fatalf("expected index %q to exist after migration 0070 (exists=%v, err=%v)", idxName, idxExists, err)
		}
	}

	// Verify 0071 added allow_comments column to assignments and announcements, and class_comments accepts valid rows.
	for _, tableName := range []string{"assignments", "announcements"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = $2 AND column_name = 'allow_comments'
			)`,
			schemaName,
			tableName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected %s.allow_comments column to exist after migration 0071 (exists=%v, err=%v)", tableName, colExists, err)
		}
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO class_comments (id, school_id, class_id, target_type, target_id, visibility, author_user_id, author_role, body)
		VALUES ('cmt_mig71_1', 'sch_triedu_01', $1, 'class_qa', $1, 'public', 'usr_student_01', 'student', '老师请问第三题怎么理解？')
	`, seededClassID); err != nil {
		t.Fatalf("expected valid class_comments insert to succeed after migration 0071: %v", err)
	}

	// Verify 0072 added submission_source/paper_scan_batch_id and paper_scan_batches/print_worksheet_batches accept valid rows.
	for _, colName := range []string{"submission_source", "paper_scan_batch_id"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'submissions' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected submissions.%s column to exist after migration 0072 (exists=%v, err=%v)", colName, colExists, err)
		}
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO print_worksheet_batches (id, batch_code, school_id, creator_user_id, creator_role, scope_type, student_user_id, title)
		VALUES ('pwb_mig72_1', 'PW-20261227-MIG72', 'sch_triedu_01', 'usr_student_01', 'student', 'student_mistakes', 'usr_student_01', '迁移测试巩固卷')
	`); err != nil {
		t.Fatalf("expected valid print_worksheet_batches insert to succeed after migration 0072: %v", err)
	}

	// Verify 0073 added voice_feedback_key, voice_feedback_mime, and voice_feedback_duration_sec to submissions.
	for _, colName := range []string{"voice_feedback_key", "voice_feedback_mime", "voice_feedback_duration_sec"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'submissions' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected submissions.%s column to exist after migration 0073 (exists=%v, err=%v)", colName, colExists, err)
		}
	}

	// Verify 0074 added device metadata columns to user_sessions and created user_identities with unique (provider, provider_subject).
	for _, colName := range []string{"device_type", "browser_name", "os_name", "client_ip", "user_agent_summary", "last_active_at"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'user_sessions' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected user_sessions.%s column to exist after migration 0074 (exists=%v, err=%v)", colName, colExists, err)
		}
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO user_identities (id, user_id, provider, provider_subject, email, email_verified, display_name)
		VALUES ('uid_mig74_1', 'usr_teacher_01', 'google', 'sub-mig74-001', 'teacher@example.com', TRUE, '张老师')
	`); err != nil {
		t.Fatalf("expected valid user_identities insert to succeed after migration 0074: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO user_identities (id, user_id, provider, provider_subject, email, email_verified, display_name)
		VALUES ('uid_mig74_2', 'usr_student_01', 'google', 'sub-mig74-001', 'student@example.com', TRUE, '重复主体')
	`); err == nil {
		t.Fatalf("expected duplicate (provider, provider_subject) to fail uq_user_identities_provider_subject")
	}

	// Verify 0075 expanded paper_scan_batches.status CHECK constraint to allow 'processing' while preserving existing states.
	var seededAssignmentID string
	if err := pool.QueryRow(ctx, `SELECT id FROM assignments LIMIT 1`).Scan(&seededAssignmentID); err != nil {
		t.Fatalf("expected seeded assignment for migration 0075 check: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO paper_scan_batches (id, school_id, class_id, assignment_id, teacher_user_id, status, total_pages, matched_count, archived_count, ocr_mode)
		VALUES ('psb_mig75_1', 'sch_triedu_01', $1, $2, 'usr_teacher_01', 'processing', 10, 0, 0, 'vision')
	`, seededClassID, seededAssignmentID); err != nil {
		t.Fatalf("expected paper_scan_batches status='processing' insert to succeed after migration 0075: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE paper_scan_batches SET status = 'draft' WHERE id = 'psb_mig75_1'
	`); err != nil {
		t.Fatalf("expected paper_scan_batches status='draft' update to succeed after migration 0075: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE paper_scan_batches SET status = 'invalid_status' WHERE id = 'psb_mig75_1'
	`); err == nil {
		t.Fatalf("expected invalid paper_scan_batches status to fail CHECK constraint after migration 0075")
	}

	// Verify 0077 added result_cards_json column to student_tutor_messages.
	var resultCardsColExists bool
	if err := pool.QueryRow(
		ctx,
		`SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_schema = $1 AND table_name = 'student_tutor_messages' AND column_name = 'result_cards_json'
		)`,
		schemaName,
	).Scan(&resultCardsColExists); err != nil || !resultCardsColExists {
		t.Fatalf("expected student_tutor_messages.result_cards_json column to exist after migration 0077 (exists=%v, err=%v)", resultCardsColExists, err)
	}

	// Verify 0078 added lesson_plan_id and handover_note columns to timetable_date_overrides.
	for _, colName := range []string{"lesson_plan_id", "handover_note"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'timetable_date_overrides' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected timetable_date_overrides.%s column to exist after migration 0078 (exists=%v, err=%v)", colName, colExists, err)
		}
	}

	// Verify 0079 added voice transcript columns to submissions and home_school_messages.
	for _, tc := range []struct {
		table string
		col   string
	}{
		{"submissions", "voice_feedback_transcript"},
		{"submissions", "voice_feedback_transcript_status"},
		{"submissions", "voice_feedback_transcript_error"},
		{"submissions", "voice_feedback_transcribed_at"},
		{"home_school_messages", "audio_transcript"},
		{"home_school_messages", "audio_transcript_status"},
		{"home_school_messages", "audio_transcript_error"},
		{"home_school_messages", "audio_transcribed_at"},
	} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = $2 AND column_name = $3
			)`,
			schemaName,
			tc.table,
			tc.col,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected %s.%s column to exist after migration 0079 (exists=%v, err=%v)", tc.table, tc.col, colExists, err)
		}
	}

	// Verify 0080 added multi-page attachment and photo annotation columns to submissions and submission_versions.
	for _, tc := range []struct {
		table string
		col   string
	}{
		{"submissions", "attachment_keys_json"},
		{"submissions", "annotated_attachment_key"},
		{"submissions", "annotations_json"},
		{"submission_versions", "attachment_keys_json"},
	} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = $2 AND column_name = $3
			)`,
			schemaName,
			tc.table,
			tc.col,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected %s.%s column to exist after migration 0080 (exists=%v, err=%v)", tc.table, tc.col, colExists, err)
		}
	}

	// Verify 0082 added sharing visibility, source_plan_id, and pacing columns to lesson_plans.
	for _, colName := range []string{"visibility", "source_plan_id", "scheduled_date", "pacing_week", "pacing_status"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'lesson_plans' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected lesson_plans.%s column to exist after migration 0082 (exists=%v, err=%v)", colName, colExists, err)
		}
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO lesson_plans (id, school_id, class_id, teacher_user_id, stage, grade_level, subject, topic, visibility, scheduled_date, pacing_week, pacing_status)
		VALUES ('lp_mig82_1', 'sch_triedu_01', $1, 'usr_teacher_01', 'middle', 8, '数学', '0082 迁移验证教案', 'school', '2026-09-07', 2, 'ready')
	`, seededClassID); err != nil {
		t.Fatalf("expected valid lesson_plans insert with 0082 columns to succeed: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE lesson_plans SET visibility = 'invalid_vis' WHERE id = 'lp_mig82_1'
	`); err == nil {
		t.Fatalf("expected invalid lesson_plans.visibility to fail CHECK constraint after migration 0082")
	}
	if _, err := pool.Exec(ctx, `
		UPDATE lesson_plans SET pacing_status = 'invalid_status' WHERE id = 'lp_mig82_1'
	`); err == nil {
		t.Fatalf("expected invalid lesson_plans.pacing_status to fail CHECK constraint after migration 0082")
	}

	// Verify 0088 added scheduled message delivery columns and CHECK constraint to home_school_messages.
	for _, colName := range []string{"scheduled_at", "delivery_status", "delivered_at", "cancelled_at"} {
		var colExists bool
		if err := pool.QueryRow(
			ctx,
			`SELECT EXISTS (
				SELECT 1 FROM information_schema.columns
				WHERE table_schema = $1 AND table_name = 'home_school_messages' AND column_name = $2
			)`,
			schemaName,
			colName,
		).Scan(&colExists); err != nil || !colExists {
			t.Fatalf("expected home_school_messages.%s column to exist after migration 0088 (exists=%v, err=%v)", colName, colExists, err)
		}
	}
	if _, err := pool.Exec(ctx, `
		INSERT INTO home_school_messages (id, school_id, class_id, sender_user_id, recipient_user_id, student_user_id, subject, body, delivery_status, scheduled_at)
		VALUES ('msg_mig88_1', 'sch_triedu_01', $1, 'usr_parent_01', 'usr_teacher_01', 'usr_student_01', '', '定时测试', 'scheduled', NOW() + INTERVAL '1 hour')
	`, seededClassID); err != nil {
		t.Fatalf("expected valid scheduled home_school_messages insert to succeed after migration 0088: %v", err)
	}
	if _, err := pool.Exec(ctx, `
		UPDATE home_school_messages SET delivery_status = 'invalid_status' WHERE id = 'msg_mig88_1'
	`); err == nil {
		t.Fatalf("expected invalid home_school_messages.delivery_status to fail CHECK constraint after migration 0088")
	}

	// Verify 0089 added attachments_json column to user_feedback_tickets and user_feedback_attachments table.
	var fbAttColExists bool
	if err := pool.QueryRow(
		ctx,
		`SELECT EXISTS (
			SELECT 1 FROM information_schema.columns
			WHERE table_schema = $1 AND table_name = 'user_feedback_tickets' AND column_name = 'attachments_json'
		)`,
		schemaName,
	).Scan(&fbAttColExists); err != nil || !fbAttColExists {
		t.Fatalf("expected user_feedback_tickets.attachments_json column to exist after migration 0089 (exists=%v, err=%v)", fbAttColExists, err)
	}

	// Second run: must be completely idempotent (0 applied, all skipped).
	secondRes, err := RunMigrations(ctx, pool, migrationsDir)
	if err != nil {
		t.Fatalf("second RunMigrations failed: %v", err)
	}
	if len(secondRes.Applied) != 0 {
		t.Fatalf("expected 0 migrations applied on idempotent re-run, got %d: %v", len(secondRes.Applied), secondRes.Applied)
	}
	if len(secondRes.Skipped) != expectedMigrationCount {
		t.Fatalf("expected %d skipped migrations on re-run, got %d", expectedMigrationCount, len(secondRes.Skipped))
	}

	// Also verify embedded FS re-run is idempotent.
	embedRes, err := RunMigrationsFS(ctx, pool, embeddedmigrations.FS)
	if err != nil {
		t.Fatalf("RunMigrationsFS re-run failed: %v", err)
	}
	if len(embedRes.Applied) != 0 || len(embedRes.Skipped) != expectedMigrationCount {
		t.Fatalf("expected 0 applied and %d skipped via embed.FS, got applied=%d skipped=%d", expectedMigrationCount, len(embedRes.Applied), len(embedRes.Skipped))
	}

	// Verify CheckHealth works against the live PostgreSQL 16 pool.
	if err := CheckHealth(ctx, pool); err != nil {
		t.Fatalf("CheckHealth failed: %v", err)
	}
}

func TestWithSearchPath(t *testing.T) {
	t.Run("URL DSN preserves existing query params and sets search_path", func(t *testing.T) {
		got, err := WithSearchPath("postgres://trieduos:pw@127.0.0.1:5432/trieduos_test?sslmode=disable", "pkg_service_1")
		if err != nil {
			t.Fatalf("WithSearchPath failed: %v", err)
		}
		if !strings.Contains(got, "sslmode=disable") || !strings.Contains(got, "search_path=pkg_service_1") {
			t.Fatalf("unexpected scoped URL DSN: %q", got)
		}
		// Replacing existing search_path must not duplicate the query param.
		got2, err := WithSearchPath(got, "pkg_service_2")
		if err != nil {
			t.Fatalf("WithSearchPath replace failed: %v", err)
		}
		if strings.Contains(got2, "pkg_service_1") || !strings.Contains(got2, "search_path=pkg_service_2") {
			t.Fatalf("expected search_path replacement, got %q", got2)
		}
	})

	t.Run("keyword DSN sets or replaces search_path", func(t *testing.T) {
		got, err := WithSearchPath("host=127.0.0.1 port=5432 dbname=trieduos_test sslmode=disable", "pkg_repo_1")
		if err != nil {
			t.Fatalf("WithSearchPath failed: %v", err)
		}
		if !strings.Contains(got, "search_path=pkg_repo_1") {
			t.Fatalf("expected search_path in keyword DSN, got %q", got)
		}
		got2, err := WithSearchPath(got, "pkg_repo_2")
		if err != nil {
			t.Fatalf("WithSearchPath replace failed: %v", err)
		}
		if strings.Contains(got2, "pkg_repo_1") || !strings.Contains(got2, "search_path=pkg_repo_2") {
			t.Fatalf("expected replaced search_path in keyword DSN, got %q", got2)
		}
	})
}

func TestRunMigrationsFS_ConcurrentSameSchemaSafe(t *testing.T) {
	testDSN := strings.TrimSpace(os.Getenv("TEST_DATABASE_URL"))
	if testDSN == "" {
		t.Skip("TEST_DATABASE_URL is not set; skipping PostgreSQL 16 concurrent migration test")
	}

	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	adminPool, err := OpenPostgres(ctx, PoolConfig{URL: testDSN, MaxConns: 2, MinConns: 1})
	if err != nil {
		t.Fatalf("OpenPostgres(admin) failed: %v", err)
	}
	defer adminPool.Close()

	schemaName := fmt.Sprintf("test_mig_conc_%d", time.Now().UTC().UnixNano())
	if _, err := adminPool.Exec(ctx, fmt.Sprintf(`CREATE SCHEMA "%s"`, schemaName)); err != nil {
		t.Fatalf("create isolated test schema %s: %v", schemaName, err)
	}
	t.Cleanup(func() {
		cleanupCtx, cleanupCancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cleanupCancel()
		_, _ = adminPool.Exec(cleanupCtx, fmt.Sprintf(`DROP SCHEMA IF EXISTS "%s" CASCADE`, schemaName))
	})

	const workers = 8
	pool, err := OpenPostgres(ctx, PoolConfig{
		URL:        testDSN,
		MaxConns:   workers,
		MinConns:   2,
		SearchPath: schemaName,
	})
	if err != nil {
		t.Fatalf("OpenPostgres(schema=%s) failed: %v", schemaName, err)
	}
	defer pool.Close()

	startGate := make(chan struct{})
	results := make([]*MigrationResult, workers)
	errs := make([]error, workers)
	var wg sync.WaitGroup
	for i := range workers {
		wg.Add(1)
		go func(idx int) {
			defer wg.Done()
			<-startGate
			results[idx], errs[idx] = RunMigrationsFS(ctx, pool, embeddedmigrations.FS)
		}(i)
	}
	close(startGate)
	wg.Wait()

	appliedRunners := 0
	for i := range workers {
		if errs[i] != nil {
			t.Fatalf("worker %d RunMigrationsFS failed concurrently: %v", i, errs[i])
		}
		if results[i] == nil || results[i].Total != expectedMigrationCount {
			t.Fatalf("worker %d unexpected migration result: %+v", i, results[i])
		}
		if len(results[i].Applied) == expectedMigrationCount {
			appliedRunners++
		} else if len(results[i].Applied) != 0 || len(results[i].Skipped) != expectedMigrationCount {
			t.Fatalf("worker %d expected either full apply or full skip, got applied=%d skipped=%d",
				i, len(results[i].Applied), len(results[i].Skipped))
		}
	}
	if appliedRunners != 1 {
		t.Fatalf("expected exactly 1 worker to apply all migrations under advisory lock, got %d", appliedRunners)
	}
}
