import {
  createInitialBktState,
  detectDagCycle,
  findWeakPrerequisites,
  updateBktMastery,
} from "../../shared/bkt-engine";
import { parseTalScq5kRecord, validateOerSourceLicense } from "../../shared/oer-license";
import type {
  AuthUser,
  ImportOerSourceRequest,
  K12Stage,
  KnowledgeGraphEdge,
  KnowledgeGraphNode,
  KnowledgeGraphResponse,
  Locale,
  MistakeDifficulty,
  OerQuestionItem,
  OerSourceItem,
} from "../../shared/types";
import { WorkbenchError } from "./teacher-workbench";

function safeParseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

interface KnowledgeNodeRow {
  id: string;
  subject_code: string;
  subject_zh: string;
  subject_en: string;
  name_zh: string;
  name_en: string;
  stage: K12Stage;
  grade_level: number;
  difficulty: MistakeDifficulty;
  description: string;
  p_know: number | null;
  attempts: number | null;
  correct_count: number | null;
}

interface KnowledgeEdgeRow {
  id: string;
  source_node_id: string;
  target_node_id: string;
  relation_type: "prerequisite" | "related";
  weight: number;
}

interface MasteryRow {
  id: string;
  node_id: string;
  p_know: number;
  p_init: number;
  p_transit: number;
  p_guess: number;
  p_slip: number;
  attempts: number;
  correct_count: number;
}

interface OerSourceRow {
  id: string;
  name: string;
  repo_url: string;
  code_license: string;
  content_license: string;
  status: "approved" | "rejected";
  rejection_reason: string;
  imported_count: number;
  created_at: string;
}

interface OerQuestionRow {
  id: string;
  source_id: string;
  source_name: string | null;
  external_id: string;
  subject_code: string;
  difficulty: MistakeDifficulty;
  question_text: string;
  options_json: string;
  answer_key: string;
  explanation: string;
  knowledge_point_routes_json: string;
  knowledge_node_id: string | null;
  locale: Locale;
}

function classifyMasteryBand(pKnow: number): "mastered" | "developing" | "weak" {
  if (pKnow >= 0.75) return "mastered";
  if (pKnow >= 0.5) return "developing";
  return "weak";
}

export class KnowledgeOerService {
  private readonly db?: D1Database;

  constructor(db?: D1Database) {
    this.db = db;
  }

  private requireDb(): D1Database {
    if (!this.db) {
      throw new WorkbenchError(503, "DB_UNAVAILABLE", "Database binding is not available");
    }
    return this.db;
  }

  /**
   * Matches a free-text knowledge point label against knowledge_nodes and updates
   * the student's 4-parameter BKT mastery state in D1.
   */
  async recordKnowledgeObservationByName(
    student: AuthUser,
    knowledgePointName: string,
    isCorrect: boolean,
  ): Promise<{ nodeId: string; pKnow: number } | null> {
    if (!this.db || !knowledgePointName.trim()) return null;
    const trimmed = knowledgePointName.trim();
    const node = await this.db
      .prepare(
        `SELECT id FROM knowledge_nodes
         WHERE name_zh = ? OR name_en = ? OR ? LIKE '%' || name_zh || '%' OR name_zh LIKE '%' || ? || '%'
         LIMIT 1`,
      )
      .bind(trimmed, trimmed, trimmed, trimmed)
      .first<{ id: string }>();

    if (!node) return null;
    return this.recordKnowledgeObservation(student, node.id, isCorrect);
  }

  async recordKnowledgeObservation(
    student: AuthUser,
    nodeId: string,
    isCorrect: boolean,
  ): Promise<{ nodeId: string; pKnow: number }> {
    const db = this.requireDb();
    const existing = await db
      .prepare(
        `SELECT id, node_id, p_know, p_init, p_transit, p_guess, p_slip, attempts, correct_count
         FROM student_knowledge_mastery
         WHERE student_user_id = ? AND node_id = ?
         LIMIT 1`,
      )
      .bind(student.id, nodeId)
      .first<MasteryRow>();

    const currentState = existing
      ? {
          pKnow: existing.p_know,
          pInit: existing.p_init,
          pTransit: existing.p_transit,
          pGuess: existing.p_guess,
          pSlip: existing.p_slip,
          attempts: existing.attempts,
          correctCount: existing.correct_count,
        }
      : createInitialBktState();

    const next = updateBktMastery(currentState, isCorrect);
    const now = new Date().toISOString();
    const id = existing?.id ?? `skm_${crypto.randomUUID().slice(0, 10)}`;

    await db
      .prepare(
        `INSERT INTO student_knowledge_mastery (
          id, school_id, student_user_id, node_id,
          p_know, p_init, p_transit, p_guess, p_slip,
          attempts, correct_count, last_event_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(student_user_id, node_id) DO UPDATE SET
          p_know = excluded.p_know,
          attempts = excluded.attempts,
          correct_count = excluded.correct_count,
          last_event_at = excluded.last_event_at,
          updated_at = excluded.updated_at`,
      )
      .bind(
        id,
        student.schoolId,
        student.id,
        nodeId,
        next.pKnow,
        next.pInit,
        next.pTransit,
        next.pGuess,
        next.pSlip,
        next.attempts,
        next.correctCount,
        now,
        now,
      )
      .run();

    return { nodeId, pKnow: next.pKnow };
  }

  async getStudentKnowledgeGraph(
    student: AuthUser,
    subjectCode?: string,
  ): Promise<KnowledgeGraphResponse> {
    const db = this.requireDb();
    const clauses: string[] = [];
    const params: unknown[] = [student.id];

    if (subjectCode?.trim() && subjectCode !== "all") {
      clauses.push("n.subject_code = ?");
      params.push(subjectCode.trim().toLowerCase());
    }
    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";

    const nodeRows = await db
      .prepare(
        `SELECT n.id, n.subject_code, n.subject_zh, n.subject_en, n.name_zh, n.name_en,
                n.stage, n.grade_level, n.difficulty, n.description,
                m.p_know, m.attempts, m.correct_count
         FROM knowledge_nodes n
         LEFT JOIN student_knowledge_mastery m
           ON m.node_id = n.id AND m.student_user_id = ?
         ${whereSql}
         ORDER BY n.subject_code ASC, n.grade_level ASC, n.id ASC
         LIMIT 300`,
      )
      .bind(...params)
      .all<KnowledgeNodeRow>();

    const rawNodes = nodeRows.results ?? [];
    const nodeIds = new Set(rawNodes.map((n) => n.id));

    // Fetch student mistakes once to compute mistakeCount per node
    const mistakeRows = await db
      .prepare("SELECT knowledge_point FROM student_mistakes WHERE student_user_id = ?")
      .bind(student.id)
      .all<{ knowledge_point: string }>();
    const mistakePoints = (mistakeRows.results ?? []).map((r) => r.knowledge_point);

    const edgeRows = await db
      .prepare("SELECT id, source_node_id, target_node_id, relation_type, weight FROM knowledge_edges")
      .all<KnowledgeEdgeRow>();

    const edges: KnowledgeGraphEdge[] = (edgeRows.results ?? [])
      .filter((e) => nodeIds.has(e.source_node_id) && nodeIds.has(e.target_node_id))
      .map((e) => ({
        id: e.id,
        sourceNodeId: e.source_node_id,
        targetNodeId: e.target_node_id,
        relationType: e.relation_type,
        weight: e.weight,
      }));

    const masteryMap = new Map<string, number>();
    const nodes: KnowledgeGraphNode[] = rawNodes.map((n) => {
      const pKnow = typeof n.p_know === "number" ? n.p_know : 0.25;
      masteryMap.set(n.id, pKnow);
      const mistakeCount = mistakePoints.filter(
        (kp) => kp.includes(n.name_zh) || n.name_zh.includes(kp),
      ).length;
      return {
        id: n.id,
        subjectCode: n.subject_code,
        subjectZh: n.subject_zh,
        subjectEn: n.subject_en,
        nameZh: n.name_zh,
        nameEn: n.name_en,
        stage: n.stage,
        gradeLevel: n.grade_level,
        difficulty: n.difficulty,
        description: n.description,
        pKnow: Math.round(pKnow * 1000) / 1000,
        attempts: n.attempts ?? 0,
        correctCount: n.correct_count ?? 0,
        mistakeCount,
        masteryBand: classifyMasteryBand(pKnow),
      };
    });

    const weakRootCauses: Record<string, string[]> = {};
    for (const node of nodes) {
      const weakPrereqs = findWeakPrerequisites(node.id, edges, masteryMap, 0.65);
      if (weakPrereqs.length > 0) {
        weakRootCauses[node.id] = weakPrereqs;
      }
    }

    return { nodes, edges, weakRootCauses };
  }

  async createKnowledgeEdge(
    user: AuthUser,
    input: { sourceNodeId: string; targetNodeId: string; relationType?: "prerequisite" | "related"; weight?: number },
  ): Promise<KnowledgeGraphEdge> {
    if (user.role !== "teacher" && user.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only teachers or admins can modify knowledge graph edges");
    }
    const sourceNodeId = input.sourceNodeId?.trim();
    const targetNodeId = input.targetNodeId?.trim();
    if (!sourceNodeId || !targetNodeId) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "sourceNodeId and targetNodeId are required");
    }

    const db = this.requireDb();
    const existingRows = await db
      .prepare("SELECT source_node_id, target_node_id FROM knowledge_edges")
      .all<{ source_node_id: string; target_node_id: string }>();

    const existingEdges = (existingRows.results ?? []).map((r) => ({
      sourceNodeId: r.source_node_id,
      targetNodeId: r.target_node_id,
    }));

    if (detectDagCycle(existingEdges, sourceNodeId, targetNodeId)) {
      throw new WorkbenchError(
        400,
        "DAG_CYCLE_DETECTED",
        `Adding edge ${sourceNodeId} -> ${targetNodeId} would create a cycle in the knowledge graph DAG`,
      );
    }

    const id = `ke_${crypto.randomUUID().slice(0, 10)}`;
    const relationType = input.relationType === "related" ? "related" : "prerequisite";
    const weight = Number.isFinite(input.weight) ? Number(input.weight) : 1.0;

    await db
      .prepare(
        `INSERT INTO knowledge_edges (id, source_node_id, target_node_id, relation_type, weight)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(id, sourceNodeId, targetNodeId, relationType, weight)
      .run();

    return { id, sourceNodeId, targetNodeId, relationType, weight };
  }

  // ==================== License-Gated OER Bank ====================

  async listOerSources(): Promise<OerSourceItem[]> {
    const db = this.requireDb();
    const rows = await db
      .prepare("SELECT * FROM oer_sources ORDER BY created_at DESC")
      .all<OerSourceRow>();
    return (rows.results ?? []).map((r) => ({
      id: r.id,
      name: r.name,
      repoUrl: r.repo_url,
      codeLicense: r.code_license,
      contentLicense: r.content_license,
      status: r.status,
      rejectionReason: r.rejection_reason,
      importedCount: r.imported_count,
      createdAt: r.created_at,
    }));
  }

  async listOerQuestions(filters?: {
    subjectCode?: string;
    difficulty?: string;
    knowledgeNodeId?: string;
  }): Promise<OerQuestionItem[]> {
    const db = this.requireDb();
    const clauses: string[] = ["s.status = 'approved'"];
    const params: unknown[] = [];

    if (filters?.subjectCode?.trim() && filters.subjectCode !== "all") {
      clauses.push("q.subject_code = ?");
      params.push(filters.subjectCode.trim().toLowerCase());
    }
    if (filters?.difficulty && ["easy", "medium", "hard"].includes(filters.difficulty)) {
      clauses.push("q.difficulty = ?");
      params.push(filters.difficulty);
    }
    if (filters?.knowledgeNodeId?.trim()) {
      clauses.push("q.knowledge_node_id = ?");
      params.push(filters.knowledgeNodeId.trim());
    }

    const rows = await db
      .prepare(
        `SELECT q.*, s.name AS source_name
         FROM oer_questions q
         JOIN oer_sources s ON s.id = q.source_id
         WHERE ${clauses.join(" AND ")}
         ORDER BY q.created_at DESC
         LIMIT 100`,
      )
      .bind(...params)
      .all<OerQuestionRow>();

    return (rows.results ?? []).map((r) => ({
      id: r.id,
      sourceId: r.source_id,
      sourceName: r.source_name ?? undefined,
      externalId: r.external_id,
      subjectCode: r.subject_code,
      difficulty: r.difficulty,
      questionText: r.question_text,
      options: safeParseJson<string[]>(r.options_json, []),
      answerKey: r.answer_key,
      explanation: r.explanation,
      knowledgePointRoutes: safeParseJson<string[]>(r.knowledge_point_routes_json, []),
      knowledgeNodeId: r.knowledge_node_id,
      locale: r.locale,
    }));
  }

  async importOerSource(
    user: AuthUser,
    input: ImportOerSourceRequest,
  ): Promise<{ source: OerSourceItem; importedQuestions: number; createdNodes: number }> {
    if (user.role !== "teacher" && user.role !== "admin") {
      throw new WorkbenchError(403, "FORBIDDEN", "Only teachers or admins can import OER sources");
    }

    const name = input.name?.trim();
    if (!name) {
      throw new WorkbenchError(400, "VALIDATION_ERROR", "OER source name is required");
    }

    const check = validateOerSourceLicense({
      name,
      repoUrl: input.repoUrl,
      codeLicense: input.codeLicense,
      contentLicense: input.contentLicense,
    });

    const db = this.requireDb();
    const sourceId = `oer_${crypto.randomUUID().slice(0, 10)}`;
    const now = new Date().toISOString();

    if (!check.allowed) {
      // Persist audit record of rejected non-compliant dataset
      await db
        .prepare(
          `INSERT INTO oer_sources (
            id, name, repo_url, code_license, content_license, status, rejection_reason, imported_count, imported_by_user_id, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, 'rejected', ?, 0, ?, ?, ?)`,
        )
        .bind(
          sourceId,
          name,
          input.repoUrl?.trim() ?? "",
          input.codeLicense?.trim() || "UNKNOWN",
          check.normalizedContentLicense,
          check.reason,
          user.id,
          now,
          now,
        )
        .run();

      throw new WorkbenchError(403, "LICENSE_COMPLIANCE_REJECTED", check.reason);
    }

    await db
      .prepare(
        `INSERT INTO oer_sources (
          id, name, repo_url, code_license, content_license, status, rejection_reason, imported_count, imported_by_user_id, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, 'approved', '', 0, ?, ?, ?)`,
      )
      .bind(
        sourceId,
        name,
        input.repoUrl?.trim() ?? "",
        input.codeLicense?.trim() || check.normalizedContentLicense,
        check.normalizedContentLicense,
        user.id,
        now,
        now,
      )
      .run();

    const records = Array.isArray(input.records) ? input.records : [];
    let importedQuestions = 0;
    let createdNodes = 0;

    for (let i = 0; i < records.length; i++) {
      const parsed = parseTalScq5kRecord(records[i], i);
      if (!parsed) continue;

      let matchedNodeId: string | null = null;
      if (parsed.knowledgePointRoutes.length > 0) {
        const leafLabel = parsed.knowledgePointRoutes[0]
          .split(/->|>|\//)
          .map((s) => s.trim())
          .filter(Boolean)
          .pop();
        if (leafLabel) {
          const existingNode = await db
            .prepare("SELECT id FROM knowledge_nodes WHERE name_zh = ? OR name_en = ? LIMIT 1")
            .bind(leafLabel, leafLabel)
            .first<{ id: string }>();
          if (existingNode) {
            matchedNodeId = existingNode.id;
          } else {
            const newNodeId = `kn_oer_${crypto.randomUUID().slice(0, 8)}`;
            await db
              .prepare(
                `INSERT INTO knowledge_nodes (
                  id, subject_code, subject_zh, subject_en, name_zh, name_en, stage, grade_level, difficulty, description
                ) VALUES (?, ?, ?, ?, ?, ?, 'middle', 8, ?, ?)`,
              )
              .bind(
                newNodeId,
                parsed.subjectCode,
                parsed.subjectCode === "math" ? "数学" : parsed.subjectCode,
                parsed.subjectCode === "math" ? "Mathematics" : parsed.subjectCode,
                leafLabel,
                leafLabel,
                parsed.difficulty,
                `Auto-mounted from OER source ${name}`,
              )
              .run();
            matchedNodeId = newNodeId;
            createdNodes += 1;
          }
        }
      }

      const qId = `oerq_${crypto.randomUUID().slice(0, 10)}`;
      await db
        .prepare(
          `INSERT INTO oer_questions (
            id, source_id, external_id, subject_code, difficulty, question_text,
            options_json, answer_key, explanation, knowledge_point_routes_json, knowledge_node_id, locale, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          qId,
          sourceId,
          parsed.externalId,
          parsed.subjectCode,
          parsed.difficulty,
          parsed.questionText,
          JSON.stringify(parsed.options),
          parsed.answerKey,
          parsed.explanation,
          JSON.stringify(parsed.knowledgePointRoutes),
          matchedNodeId,
          parsed.locale,
          now,
        )
        .run();
      importedQuestions += 1;
    }

    await db
      .prepare("UPDATE oer_sources SET imported_count = ?, updated_at = ? WHERE id = ?")
      .bind(importedQuestions, now, sourceId)
      .run();

    return {
      source: {
        id: sourceId,
        name,
        repoUrl: input.repoUrl?.trim() ?? "",
        codeLicense: input.codeLicense?.trim() || check.normalizedContentLicense,
        contentLicense: check.normalizedContentLicense,
        status: "approved",
        rejectionReason: "",
        importedCount: importedQuestions,
        createdAt: now,
      },
      importedQuestions,
      createdNodes,
    };
  }
}
