import type { AuthUser, UserRole } from "../../../shared/types";
import type { AgentToolExecutionContext } from "./types";

export class AgentGuardError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "AgentGuardError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

/**
 * Pure RBAC role assertion decoupled from Hono Context.
 * Always validates the server-verified AuthUser rather than any model-supplied arguments.
 */
export function assertToolRole(
  user: AuthUser | null | undefined,
  allowedRoles: readonly UserRole[],
): AuthUser {
  if (!user || !user.id || !user.role) {
    throw new AgentGuardError(401, "UNAUTHORIZED", "Authentication required to invoke agent tools");
  }
  if (allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
    throw new AgentGuardError(
      403,
      "FORBIDDEN",
      `Role "${user.role}" is not authorized to invoke this tool`,
      { role: user.role, allowedRoles: [...allowedRoles] },
    );
  }
  return user;
}

/**
 * Enforces strict multi-tenant schoolId isolation across all roles.
 */
export function assertSameSchool(
  user: AuthUser,
  targetSchoolId: string | null | undefined,
  resourceLabel = "resource",
): void {
  if (!targetSchoolId) return;
  if (targetSchoolId !== user.schoolId) {
    throw new AgentGuardError(
      403,
      "FORBIDDEN",
      `Cross-school access denied for ${resourceLabel}`,
      { userSchoolId: user.schoolId },
    );
  }
}

export async function assertClassInSchool(
  ctx: AgentToolExecutionContext,
  classId: string,
): Promise<{
  id: string;
  schoolId: string;
  className: string;
  homeroomTeacherId: string | null;
}> {
  if (!ctx.db) {
    throw new AgentGuardError(503, "DB_UNAVAILABLE", "Database binding is not available");
  }

  const row = await ctx.db
    .prepare(
      `SELECT id, school_id, class_name, homeroom_teacher_id
       FROM grades_classes
       WHERE id = ?
       LIMIT 1`,
    )
    .bind(classId)
    .first<{
      id: string;
      school_id: string;
      class_name: string;
      homeroom_teacher_id: string | null;
    }>();

  if (!row) {
    throw new AgentGuardError(404, "CLASS_NOT_FOUND", `Class "${classId}" was not found`);
  }

  assertSameSchool(ctx.user, row.school_id, `class "${classId}"`);

  return {
    id: row.id,
    schoolId: row.school_id,
    className: row.class_name,
    homeroomTeacherId: row.homeroom_teacher_id,
  };
}

export async function assertTeacherOwnsClass(
  ctx: AgentToolExecutionContext,
  classId: string,
): Promise<void> {
  assertToolRole(ctx.user, ["teacher", "admin"]);
  await assertClassInSchool(ctx, classId);

  if (ctx.user.role === "admin") {
    return;
  }

  const owns = await ctx.services.authService.isTeacherOfClass(ctx.user, classId);
  if (!owns) {
    throw new AgentGuardError(403, "FORBIDDEN", "You do not manage this class", { classId });
  }
  await ctx.services.teacherWorkbench.ensureTeacherOwnsClass(ctx.user, classId);
}

export async function assertCanReadClass(
  ctx: AgentToolExecutionContext,
  classId: string,
): Promise<void> {
  await assertClassInSchool(ctx, classId);
  const allowed = await ctx.services.teacherWorkbench.canReadClass(ctx.user, classId);
  if (!allowed) {
    throw new AgentGuardError(403, "FORBIDDEN", "You are not authorized to access this class", {
      classId,
    });
  }
}

export async function assertStudentEnrolledInClass(
  ctx: AgentToolExecutionContext,
  classId: string,
  studentId?: string,
): Promise<void> {
  await assertClassInSchool(ctx, classId);
  const resolvedStudentId = studentId ?? ctx.user.id;
  const enrolled = await ctx.services.studentLearningHub.isEnrolledInClass(
    resolvedStudentId,
    classId,
  );
  if (!enrolled) {
    throw new AgentGuardError(403, "FORBIDDEN", "Student is not enrolled in this class", {
      classId,
    });
  }
}

export async function assertParentLinkedToChild(
  ctx: AgentToolExecutionContext,
  studentId: string,
): Promise<{
  studentId: string;
  displayName: string;
  displayNameEn: string;
  relationship: "mother" | "father" | "guardian";
  schoolId: string;
}> {
  assertToolRole(ctx.user, ["parent"]);
  const linked = await ctx.services.authService.isParentLinkedToStudent(ctx.user.id, studentId);
  if (!linked) {
    throw new AgentGuardError(403, "FORBIDDEN", "You are not linked to this student", {
      studentId,
    });
  }
  const childLink = await ctx.services.parentCompanionHub.ensureParentLinkedToChild(
    ctx.user,
    studentId,
  );
  assertSameSchool(ctx.user, childLink.schoolId, `student "${studentId}"`);
  return childLink;
}

export async function assertCanAccessDocument(
  ctx: AgentToolExecutionContext,
  documentId: string,
): Promise<void> {
  if (!ctx.db) {
    throw new AgentGuardError(503, "DB_UNAVAILABLE", "Database binding is not available");
  }

  const row = await ctx.db
    .prepare("SELECT * FROM textbook_documents WHERE id = ? LIMIT 1")
    .bind(documentId)
    .first<{
      id: string;
      school_id: string;
      uploader_user_id: string;
      class_id: string | null;
      textbook_id: string | null;
      chapter_id: string | null;
      r2_key: string;
      filename: string;
      mime_type: string;
      file_size: number;
      source_type: "textbook" | "courseware";
      parse_status: "pending" | "ready" | "needs_ocr" | "failed";
      page_count: number;
      is_scanned: number;
      scanned_pages_json: string;
      outline_json: string;
      summary_text: string;
      word_count: number;
      parse_error: string | null;
      created_at: string;
      updated_at: string;
    }>();

  if (!row) {
    throw new AgentGuardError(404, "NOT_FOUND", `Document "${documentId}" was not found`);
  }

  assertSameSchool(ctx.user, row.school_id, `document "${documentId}"`);

  const allowed = await ctx.services.documentLibrary.canUserAccessDocument(ctx.user, row);
  if (!allowed) {
    throw new AgentGuardError(403, "FORBIDDEN", "You do not have permission to access this document", {
      documentId,
    });
  }
}

/**
 * Resolves and authorizes a target student AuthUser for cross-role read tools
 * such as student knowledge graph queries.
 */
export async function assertStudentTargetAccess(
  ctx: AgentToolExecutionContext,
  targetStudentId?: string,
): Promise<AuthUser> {
  if (ctx.user.role === "student") {
    if (targetStudentId && targetStudentId !== ctx.user.id) {
      throw new AgentGuardError(
        403,
        "FORBIDDEN",
        "Students can only access their own learning records",
      );
    }
    return ctx.user;
  }

  if (!targetStudentId?.trim()) {
    throw new AgentGuardError(
      400,
      "VALIDATION_ERROR",
      "studentId is required when invoking this tool as a parent, teacher, or admin",
    );
  }

  const studentId = targetStudentId.trim();
  if (!ctx.db) {
    throw new AgentGuardError(503, "DB_UNAVAILABLE", "Database binding is not available");
  }

  const studentRow = await ctx.db
    .prepare(
      `SELECT id, school_id, email, display_name, display_name_en, role, preferred_locale
       FROM users
       WHERE id = ? AND role = 'student'
       LIMIT 1`,
    )
    .bind(studentId)
    .first<{
      id: string;
      school_id: string;
      email: string;
      display_name: string;
      display_name_en: string;
      role: "student";
      preferred_locale: "zh-CN" | "en";
    }>();

  if (!studentRow) {
    throw new AgentGuardError(404, "NOT_FOUND", `Student "${studentId}" was not found`);
  }

  assertSameSchool(ctx.user, studentRow.school_id, `student "${studentId}"`);

  if (ctx.user.role === "parent") {
    await assertParentLinkedToChild(ctx, studentId);
  } else if (ctx.user.role === "teacher") {
    const enrolledInTeacherClass = await ctx.db
      .prepare(
        `SELECT ce.id
         FROM class_enrollments ce
         JOIN grades_classes gc ON gc.id = ce.class_id
         WHERE ce.student_user_id = ? AND gc.homeroom_teacher_id = ? AND gc.school_id = ?
         LIMIT 1`,
      )
      .bind(studentId, ctx.user.id, ctx.user.schoolId)
      .first<{ id: string }>();
    if (!enrolledInTeacherClass) {
      throw new AgentGuardError(
        403,
        "FORBIDDEN",
        "You can only view knowledge graphs of students enrolled in your classes",
      );
    }
  }

  return {
    id: studentRow.id,
    schoolId: studentRow.school_id,
    email: studentRow.email,
    displayName: studentRow.display_name,
    displayNameEn: studentRow.display_name_en,
    role: "student",
    preferredLocale: studentRow.preferred_locale,
  };
}
