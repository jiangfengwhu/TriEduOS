/**
 * TriEduOS Headless API Client — Unified barrel export (Zero UI/CSS coupling).
 *
 * Re-exports all typed REST & SSE client functions from the headless lib modules
 * so that the brand-new Looseleaf UI layer never depends on legacy views/components.
 */
export * from "../lib/api";
export * from "../lib/ai-settings-api";
export * from "../lib/ai-custom-instructions-api";
export * from "../lib/ai-governance-api";
export * from "../lib/batch-messaging-api";
export * from "../lib/class-comments-api";
export * from "../lib/class-lifecycle-api";
export * from "../lib/recycle-bin-api";
export * from "../lib/search-api";
export * from "../lib/staff-api";
export * from "../lib/term-report-cards-api";
export * from "../lib/tutor-review-api";
export * from "../lib/errors";
export * from "../lib/ai-settings";
export * from "../lib/offline-queue";
export * from "../lib/diagnostics-context";
