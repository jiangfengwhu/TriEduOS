import type { ApiErrorCode } from "../../shared/error-codes";
import type {
  ActiveSessionsResponse,
  AuthUser,
  ClassInviteCodeInfo,
  K12Stage,
  LinkedChildSummary,
  Locale,
  ParentLinkCodeInfo,
  SchoolClassSummary,
  UpdateProfileRequest,
  UserRole,
  UserSessionSummary,
  WorkspaceRole,
} from "../../shared/types";
import { DEMO_CLASSES } from "../db/demo-data";
import {
  generateSessionToken,
  generateShareCode,
  hashPassword,
  hashSessionToken,
  verifyPassword,
} from "./crypto";

const DEFAULT_SCHOOL_ID = "sch_triedu_01";
const SESSION_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const PARENT_LINK_TTL_MS = 1000 * 60 * 60 * 24 * 7; // 7 days
const PASSWORD_RESET_TTL_MS = 1000 * 60 * 30; // 30 minutes
const PASSWORD_RESET_RATE_WINDOW_MS = 1000 * 60 * 15; // 15 minutes
const PASSWORD_RESET_MAX_REQUESTS = 5;

export const DEMO_USERS_BY_ROLE: Record<WorkspaceRole, AuthUser> = {
  teacher: {
    id: "usr_teacher_01",
    schoolId: DEFAULT_SCHOOL_ID,
    email: "lin.mei@trieduos.edu",
    displayName: "林梅老师",
    displayNameEn: "Ms. Mei Lin",
    role: "teacher",
    preferredLocale: "zh-CN",
    isDemo: true,
  },
  student: {
    id: "usr_student_01",
    schoolId: DEFAULT_SCHOOL_ID,
    email: "zhang.yuhan@trieduos.edu",
    displayName: "张宇涵",
    displayNameEn: "Yuhan Zhang",
    role: "student",
    preferredLocale: "zh-CN",
    isDemo: true,
  },
  parent: {
    id: "usr_parent_01",
    schoolId: DEFAULT_SCHOOL_ID,
    email: "zhang.wei@parent.trieduos.edu",
    displayName: "张伟（家长）",
    displayNameEn: "Wei Zhang (Parent)",
    role: "parent",
    preferredLocale: "zh-CN",
    isDemo: true,
  },
};

export const DEMO_USER_IDS = new Set([
  "usr_teacher_01",
  "usr_teacher_02",
  "usr_student_01",
  "usr_student_02",
  "usr_parent_01",
  "usr_admin_01",
]);

export class AuthServiceError extends Error {
  readonly status: number;
  readonly code: ApiErrorCode;

  constructor(status: number, code: ApiErrorCode, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export interface RegisterInput {
  email: string;
  password: string;
  displayName: string;
  displayNameEn?: string;
  role: WorkspaceRole;
  preferredLocale?: Locale;
}

export interface LoginInput {
  email: string;
  password: string;
}

export interface CreateClassInput {
  className: string;
  classNameEn?: string;
  gradeLevel: number;
  stage?: K12Stage;
  subject?: string;
  academicYear?: string;
}

interface MemoryUserRecord {
  user: AuthUser;
  passwordHash?: string;
  passwordSalt?: string;
  iterations?: number;
}

interface MemorySessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  createdAt?: string;
  revokedAt?: string;
}

interface MemoryPasswordResetRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  usedAt?: string;
}

interface MemoryClassRecord {
  id: string;
  schoolId: string;
  stage: K12Stage;
  gradeLevel: number;
  className: string;
  classNameEn: string;
  subject: string;
  academicYear: string;
  homeroomTeacherId: string;
}

interface MemoryEnrollmentRecord {
  classId: string;
  studentUserId: string;
  enrolledViaCode?: string;
}

interface MemoryParentLinkRecord {
  parentUserId: string;
  studentUserId: string;
  relationship: "mother" | "father" | "guardian";
}

// In-memory store used only when D1 is unavailable (e.g. unit tests without DB or local preview)
const memUsers = new Map<string, MemoryUserRecord>();
const memSessions = new Map<string, MemorySessionRecord>();
const memPasswordResetTokens = new Map<string, MemoryPasswordResetRecord>();
const resetRateLimits = new Map<string, number[]>();
const memClasses = new Map<string, MemoryClassRecord>();

export function resetPasswordResetRateLimits(): void {
  resetRateLimits.clear();
}

function checkAndRecordResetRateLimit(key: string): boolean {
  const now = Date.now();
  const cutoff = now - PASSWORD_RESET_RATE_WINDOW_MS;
  const recent = (resetRateLimits.get(key) ?? []).filter((ts) => ts > cutoff);
  if (recent.length >= PASSWORD_RESET_MAX_REQUESTS) {
    resetRateLimits.set(key, recent);
    return false;
  }
  recent.push(now);
  resetRateLimits.set(key, recent);
  return true;
}
const memInviteCodes = new Map<string, ClassInviteCodeInfo>();
const memEnrollments: MemoryEnrollmentRecord[] = [];
const memParentLinkCodes = new Map<string, ParentLinkCodeInfo>();
const memParentLinks: MemoryParentLinkRecord[] = [];
let memInitialized = false;

function ensureMemorySeeded(): void {
  if (memInitialized) return;
  memInitialized = true;

  for (const demoUser of Object.values(DEMO_USERS_BY_ROLE)) {
    memUsers.set(demoUser.id, { user: demoUser });
  }
  memUsers.set("usr_student_02", {
    user: {
      id: "usr_student_02",
      schoolId: DEFAULT_SCHOOL_ID,
      email: "li.xinyi@trieduos.edu",
      displayName: "李欣怡",
      displayNameEn: "Xinyi Li",
      role: "student",
      preferredLocale: "en",
      isDemo: true,
    },
  });

  for (const cls of DEMO_CLASSES) {
    memClasses.set(cls.id, {
      id: cls.id,
      schoolId: DEFAULT_SCHOOL_ID,
      stage: cls.stage,
      gradeLevel: cls.gradeLevel,
      className: cls.className,
      classNameEn: cls.classNameEn,
      subject: cls.id === "cls_mid_8a" ? "数学" : "",
      academicYear: cls.academicYear,
      homeroomTeacherId: cls.id === "cls_elem_5a" ? "usr_teacher_02" : "usr_teacher_01",
    });
  }

  memInviteCodes.set("CLS-MID8A1", {
    id: "inv_demo_mid8a",
    classId: "cls_mid_8a",
    code: "CLS-MID8A1",
    isActive: true,
    useCount: 2,
    createdAt: "2026-12-20T00:00:00.000Z",
  });
  memInviteCodes.set("CLS-H10A01", {
    id: "inv_demo_high10a",
    classId: "cls_high_10a",
    code: "CLS-H10A01",
    isActive: true,
    useCount: 0,
    createdAt: "2026-12-20T00:00:00.000Z",
  });

  memEnrollments.push(
    { classId: "cls_mid_8a", studentUserId: "usr_student_01", enrolledViaCode: "CLS-MID8A1" },
    { classId: "cls_mid_8a", studentUserId: "usr_student_02", enrolledViaCode: "CLS-MID8A1" },
  );

  memParentLinks.push({
    parentUserId: "usr_parent_01",
    studentUserId: "usr_student_01",
    relationship: "father",
  });
}

export function inferStageFromGrade(gradeLevel: number): K12Stage {
  if (gradeLevel <= 6) return "elementary";
  if (gradeLevel <= 9) return "middle";
  return "high";
}

export class AuthService {
  private readonly db?: D1Database;

  constructor(db?: D1Database) {
    this.db = db;
    if (!db) {
      ensureMemorySeeded();
    }
  }

  private async ensureDefaultSchool(): Promise<string> {
    if (!this.db) return DEFAULT_SCHOOL_ID;
    const row = await this.db
      .prepare("SELECT id FROM schools LIMIT 1")
      .first<{ id: string }>();
    if (row?.id) return row.id;

    await this.db
      .prepare(
        `INSERT OR IGNORE INTO schools (id, name, name_en, code, stage_range, timezone, default_locale)
         VALUES (?, '星辰实验学校（小初高十二年一贯制）', 'Starlight Experimental K12 School', 'STARLIGHT-K12', 'k12', 'Asia/Shanghai', 'zh-CN')`,
      )
      .bind(DEFAULT_SCHOOL_ID)
      .run();
    return DEFAULT_SCHOOL_ID;
  }

  private async createSession(userId: string): Promise<string> {
    const token = generateSessionToken();
    const tokenHash = await hashSessionToken(token);
    const id = `ses_${crypto.randomUUID().slice(0, 12)}`;
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

    if (!this.db) {
      memSessions.set(tokenHash, { id, userId, tokenHash, expiresAt });
      return token;
    }

    await this.db
      .prepare(
        `INSERT INTO user_sessions (id, user_id, token_hash, expires_at)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(id, userId, tokenHash, expiresAt)
      .run();

    return token;
  }

  async register(input: RegisterInput): Promise<{ user: AuthUser; token: string }> {
    const email = input.email.trim().toLowerCase();
    const displayName = input.displayName.trim();
    const displayNameEn = input.displayNameEn?.trim() || displayName;
    const locale: Locale = input.preferredLocale === "en" ? "en" : "zh-CN";

    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AuthServiceError(400, "INVALID_EMAIL", "Please provide a valid email address");
    }
    if (!input.password || input.password.length < 8) {
      throw new AuthServiceError(
        400,
        "WEAK_PASSWORD",
        "Password must be at least 8 characters long",
      );
    }
    if (!displayName) {
      throw new AuthServiceError(400, "INVALID_NAME", "Display name is required");
    }
    if (!(["teacher", "student", "parent"] as const).includes(input.role)) {
      throw new AuthServiceError(400, "INVALID_ROLE", "Role must be teacher, student, or parent");
    }

    const { hash, salt, iterations } = await hashPassword(input.password);
    const userId = `usr_${input.role}_${crypto.randomUUID().slice(0, 8)}`;

    if (!this.db) {
      for (const rec of memUsers.values()) {
        if (rec.user.email === email) {
          throw new AuthServiceError(409, "EMAIL_EXISTS", "An account with this email already exists");
        }
      }
      const user: AuthUser = {
        id: userId,
        schoolId: DEFAULT_SCHOOL_ID,
        email,
        displayName,
        displayNameEn,
        role: input.role,
        preferredLocale: locale,
        isDemo: false,
      };
      memUsers.set(userId, { user, passwordHash: hash, passwordSalt: salt, iterations });
      const token = await this.createSession(userId);
      return { user, token };
    }

    const existing = await this.db
      .prepare("SELECT id FROM users WHERE LOWER(email) = ? LIMIT 1")
      .bind(email)
      .first<{ id: string }>();
    if (existing) {
      throw new AuthServiceError(409, "EMAIL_EXISTS", "An account with this email already exists");
    }

    const schoolId = await this.ensureDefaultSchool();
    const profileId = `prf_${crypto.randomUUID().slice(0, 10)}`;

    await this.db
      .prepare(
        `INSERT INTO users (id, school_id, email, display_name, display_name_en, role, preferred_locale)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(userId, schoolId, email, displayName, displayNameEn, input.role, locale)
      .run();

    await this.db
      .prepare(
        `INSERT INTO role_profiles (id, user_id, role)
         VALUES (?, ?, ?)`,
      )
      .bind(profileId, userId, input.role)
      .run();

    await this.db
      .prepare(
        `INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations)
         VALUES (?, ?, ?, ?)`,
      )
      .bind(userId, hash, salt, iterations)
      .run();

    const token = await this.createSession(userId);
    const user: AuthUser = {
      id: userId,
      schoolId,
      email,
      displayName,
      displayNameEn,
      role: input.role,
      preferredLocale: locale,
      isDemo: false,
    };
    return { user, token };
  }

  async login(input: LoginInput): Promise<{ user: AuthUser; token: string }> {
    const email = input.email.trim().toLowerCase();
    if (!email || !input.password) {
      throw new AuthServiceError(400, "MISSING_CREDENTIALS", "Email and password are required");
    }

    if (!this.db) {
      const record = Array.from(memUsers.values()).find((r) => r.user.email === email);
      if (!record?.passwordHash || !record.passwordSalt) {
        throw new AuthServiceError(401, "INVALID_CREDENTIALS", "Invalid email or password");
      }
      const ok = await verifyPassword(
        input.password,
        record.passwordHash,
        record.passwordSalt,
        record.iterations,
      );
      if (!ok) {
        throw new AuthServiceError(401, "INVALID_CREDENTIALS", "Invalid email or password");
      }
      const token = await this.createSession(record.user.id);
      return { user: record.user, token };
    }

    const row = await this.db
      .prepare(
        `SELECT u.id, u.school_id, u.email, u.display_name, u.display_name_en, u.role, u.preferred_locale, u.status,
                c.password_hash, c.password_salt, c.iterations
         FROM users u
         JOIN user_credentials c ON c.user_id = u.id
         WHERE LOWER(u.email) = ?
         LIMIT 1`,
      )
      .bind(email)
      .first<{
        id: string;
        school_id: string;
        email: string;
        display_name: string;
        display_name_en: string;
        role: UserRole;
        preferred_locale: Locale;
        status: string;
        password_hash: string;
        password_salt: string;
        iterations: number;
      }>();

    if (!row || row.status !== "active") {
      throw new AuthServiceError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const valid = await verifyPassword(
      input.password,
      row.password_hash,
      row.password_salt,
      row.iterations,
    );
    if (!valid) {
      throw new AuthServiceError(401, "INVALID_CREDENTIALS", "Invalid email or password");
    }

    const token = await this.createSession(row.id);
    const user: AuthUser = {
      id: row.id,
      schoolId: row.school_id,
      email: row.email,
      displayName: row.display_name,
      displayNameEn: row.display_name_en,
      role: row.role,
      preferredLocale: row.preferred_locale,
      isDemo: DEMO_USER_IDS.has(row.id),
    };
    return { user, token };
  }

  async loginDemo(role: WorkspaceRole): Promise<{ user: AuthUser; token: string }> {
    const demoUser = DEMO_USERS_BY_ROLE[role];
    if (!demoUser) {
      throw new AuthServiceError(400, "INVALID_ROLE", "Demo role must be teacher, student, or parent");
    }

    if (!this.db) {
      const token = await this.createSession(demoUser.id);
      return { user: demoUser, token };
    }

    const row = await this.db
      .prepare(
        `SELECT id, school_id, email, display_name, display_name_en, role, preferred_locale
         FROM users WHERE id = ? LIMIT 1`,
      )
      .bind(demoUser.id)
      .first<{
        id: string;
        school_id: string;
        email: string;
        display_name: string;
        display_name_en: string;
        role: UserRole;
        preferred_locale: Locale;
      }>();

    if (!row) {
      const schoolId = await this.ensureDefaultSchool();
      await this.db
        .prepare(
          `INSERT OR IGNORE INTO users (id, school_id, email, display_name, display_name_en, role, preferred_locale)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          demoUser.id,
          schoolId,
          demoUser.email,
          demoUser.displayName,
          demoUser.displayNameEn,
          demoUser.role,
          demoUser.preferredLocale,
        )
        .run();
      await this.db
        .prepare(
          `INSERT OR IGNORE INTO role_profiles (id, user_id, role)
           VALUES (?, ?, ?)`,
        )
        .bind(`prf_${demoUser.id}`, demoUser.id, demoUser.role)
        .run();
    }

    const user: AuthUser = row
      ? {
          id: row.id,
          schoolId: row.school_id,
          email: row.email,
          displayName: row.display_name,
          displayNameEn: row.display_name_en,
          role: row.role,
          preferredLocale: row.preferred_locale,
          isDemo: true,
        }
      : demoUser;

    const token = await this.createSession(user.id);
    return { user, token };
  }

  async getUserBySessionToken(token: string): Promise<AuthUser | null> {
    const tokenHash = await hashSessionToken(token);
    const nowIso = new Date().toISOString();

    if (!this.db) {
      const session = memSessions.get(tokenHash);
      if (!session || session.revokedAt || session.expiresAt <= nowIso) {
        return null;
      }
      return memUsers.get(session.userId)?.user ?? null;
    }

    const row = await this.db
      .prepare(
        `SELECT u.id, u.school_id, u.email, u.phone, u.avatar_key, u.display_name, u.display_name_en, u.role, u.preferred_locale
         FROM user_sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ?
           AND s.revoked_at IS NULL
           AND s.expires_at > ?
           AND u.status = 'active'
         LIMIT 1`,
      )
      .bind(tokenHash, nowIso)
      .first<{
        id: string;
        school_id: string;
        email: string;
        phone: string | null;
        avatar_key: string | null;
        display_name: string;
        display_name_en: string;
        role: UserRole;
        preferred_locale: Locale;
      }>();

    if (!row) return null;

    return {
      id: row.id,
      schoolId: row.school_id,
      email: row.email,
      phone: row.phone,
      avatarKey: row.avatar_key,
      displayName: row.display_name,
      displayNameEn: row.display_name_en,
      role: row.role,
      preferredLocale: row.preferred_locale,
      isDemo: DEMO_USER_IDS.has(row.id),
    };
  }

  async updateUserProfile(user: AuthUser, input: UpdateProfileRequest): Promise<AuthUser> {
    if (user.isDemo || DEMO_USER_IDS.has(user.id)) {
      throw new AuthServiceError(
        403,
        "DEMO_ACCOUNT_READONLY",
        "Demo accounts are read-only and cannot modify profile settings",
      );
    }

    const nextDisplayName =
      input.displayName !== undefined ? input.displayName.trim() : user.displayName;
    if (!nextDisplayName || nextDisplayName.length > 80) {
      throw new AuthServiceError(
        400,
        "INVALID_NAME",
        "Display name must be between 1 and 80 characters",
      );
    }

    const nextDisplayNameEn =
      input.displayNameEn !== undefined
        ? input.displayNameEn.trim() || nextDisplayName
        : user.displayNameEn;
    if (nextDisplayNameEn.length > 80) {
      throw new AuthServiceError(
        400,
        "INVALID_NAME",
        "English display name must be at most 80 characters",
      );
    }

    let nextPhone: string | null = user.phone ?? null;
    if (input.phone !== undefined) {
      const trimmedPhone = input.phone === null ? "" : input.phone.trim();
      if (trimmedPhone.length > 0 && !/^[+\d][\d\s\-()]{5,24}$/.test(trimmedPhone)) {
        throw new AuthServiceError(
          400,
          "VALIDATION_ERROR",
          "Phone number must be 6-25 valid digits or phone characters",
        );
      }
      nextPhone = trimmedPhone || null;
    }

    let nextAvatarKey: string | null = user.avatarKey ?? null;
    if (input.avatarKey !== undefined) {
      const trimmedAvatar = input.avatarKey === null ? "" : input.avatarKey.trim();
      if (
        trimmedAvatar.length > 0 &&
        (!trimmedAvatar.startsWith(`schools/${user.schoolId}/avatars/`) ||
          trimmedAvatar.includes(".."))
      ) {
        throw new AuthServiceError(
          400,
          "VALIDATION_ERROR",
          "Avatar key must reference an uploaded avatar in your school",
        );
      }
      nextAvatarKey = trimmedAvatar || null;
    }

    const updatedUser: AuthUser = {
      ...user,
      displayName: nextDisplayName,
      displayNameEn: nextDisplayNameEn,
      phone: nextPhone,
      avatarKey: nextAvatarKey,
    };

    if (!this.db) {
      const rec = memUsers.get(user.id);
      if (rec) {
        rec.user = updatedUser;
      }
      return updatedUser;
    }

    const nowIso = new Date().toISOString();
    await this.db
      .prepare(
        `UPDATE users
         SET display_name = ?, display_name_en = ?, phone = ?, avatar_key = ?, updated_at = ?
         WHERE id = ?`,
      )
      .bind(nextDisplayName, nextDisplayNameEn, nextPhone, nextAvatarKey, nowIso, user.id)
      .run();

    return updatedUser;
  }

  async listActiveSessions(
    user: AuthUser,
    currentToken?: string | null,
  ): Promise<ActiveSessionsResponse> {
    const currentTokenHash = currentToken ? await hashSessionToken(currentToken) : null;
    const nowIso = new Date().toISOString();
    const isDemo = Boolean(user.isDemo || DEMO_USER_IDS.has(user.id));

    if (!this.db) {
      const sessions: UserSessionSummary[] = [];
      for (const s of memSessions.values()) {
        if (s.userId === user.id && !s.revokedAt && s.expiresAt > nowIso) {
          sessions.push({
            id: s.id,
            createdAt: s.createdAt ?? nowIso,
            expiresAt: s.expiresAt,
            isCurrent: Boolean(currentTokenHash && s.tokenHash === currentTokenHash),
          });
        }
      }
      sessions.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      return { sessions, isDemo };
    }

    const rows = await this.db
      .prepare(
        `SELECT id, token_hash, created_at, expires_at
         FROM user_sessions
         WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
         ORDER BY created_at DESC`,
      )
      .bind(user.id, nowIso)
      .all<{ id: string; token_hash: string; created_at: string; expires_at: string }>();

    // Never expose token_hash in the response
    const sessions: UserSessionSummary[] = (rows.results ?? []).map((row) => ({
      id: row.id,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      isCurrent: Boolean(currentTokenHash && row.token_hash === currentTokenHash),
    }));

    return { sessions, isDemo };
  }

  async revokeAllUserSessions(
    user: AuthUser,
    keepCurrent: boolean,
    currentToken?: string | null,
  ): Promise<{ ok: true; keepCurrent: boolean }> {
    if (user.isDemo || DEMO_USER_IDS.has(user.id)) {
      throw new AuthServiceError(
        403,
        "DEMO_ACCOUNT_READONLY",
        "Demo accounts are read-only and cannot revoke shared demo sessions",
      );
    }

    const currentTokenHash =
      keepCurrent && currentToken ? await hashSessionToken(currentToken) : undefined;
    await this.revokeUserSessions(user.id, currentTokenHash);
    return { ok: true, keepCurrent };
  }

  async updateParentChildRelationship(
    parent: AuthUser,
    studentId: string,
    relationship: "mother" | "father" | "guardian",
  ): Promise<{ studentId: string; relationship: "mother" | "father" | "guardian" }> {
    if (parent.role !== "parent") {
      throw new AuthServiceError(403, "FORBIDDEN", "Only parents can update child relationships");
    }
    if (!["mother", "father", "guardian"].includes(relationship)) {
      throw new AuthServiceError(
        400,
        "VALIDATION_ERROR",
        "Relationship must be mother, father, or guardian",
      );
    }

    const linked = await this.isParentLinkedToStudent(parent.id, studentId);
    if (!linked) {
      throw new AuthServiceError(403, "FORBIDDEN", "You are not linked to this student");
    }

    if (!this.db) {
      const link = memParentLinks.find(
        (l) => l.parentUserId === parent.id && l.studentUserId === studentId,
      );
      if (link) {
        link.relationship = relationship;
      }
      return { studentId, relationship };
    }

    await this.db
      .prepare(
        `UPDATE parent_student_links
         SET relationship = ?
         WHERE parent_user_id = ? AND student_user_id = ?`,
      )
      .bind(relationship, parent.id, studentId)
      .run();

    return { studentId, relationship };
  }

  async unlinkParentChild(parent: AuthUser, studentId: string): Promise<{ unlinked: true; studentId: string }> {
    if (parent.role !== "parent") {
      throw new AuthServiceError(403, "FORBIDDEN", "Only parents can unlink a child");
    }

    const linked = await this.isParentLinkedToStudent(parent.id, studentId);
    if (!linked) {
      throw new AuthServiceError(403, "FORBIDDEN", "You are not linked to this student");
    }

    if (!this.db) {
      const idx = memParentLinks.findIndex(
        (l) => l.parentUserId === parent.id && l.studentUserId === studentId,
      );
      if (idx >= 0) {
        memParentLinks.splice(idx, 1);
      }
      return { unlinked: true, studentId };
    }

    await this.db
      .prepare(
        `DELETE FROM parent_student_links
         WHERE parent_user_id = ? AND student_user_id = ?`,
      )
      .bind(parent.id, studentId)
      .run();

    return { unlinked: true, studentId };
  }

  async revokeSession(token: string): Promise<void> {
    const tokenHash = await hashSessionToken(token);
    const nowIso = new Date().toISOString();

    if (!this.db) {
      const session = memSessions.get(tokenHash);
      if (session) {
        session.revokedAt = nowIso;
      }
      return;
    }

    await this.db
      .prepare("UPDATE user_sessions SET revoked_at = ? WHERE token_hash = ?")
      .bind(nowIso, tokenHash)
      .run();
  }

  private async revokeUserSessions(userId: string, exceptTokenHash?: string): Promise<void> {
    const nowIso = new Date().toISOString();

    if (!this.db) {
      for (const session of memSessions.values()) {
        if (session.userId === userId && !session.revokedAt) {
          if (exceptTokenHash && session.tokenHash === exceptTokenHash) continue;
          session.revokedAt = nowIso;
        }
      }
      return;
    }

    if (exceptTokenHash) {
      await this.db
        .prepare(
          "UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL AND token_hash != ?",
        )
        .bind(nowIso, userId, exceptTokenHash)
        .run();
    } else {
      await this.db
        .prepare("UPDATE user_sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL")
        .bind(nowIso, userId)
        .run();
    }
  }

  async requestPasswordReset(
    rawEmail: string,
    clientIp?: string,
  ): Promise<{ issued: boolean; token?: string; email?: string; displayName?: string }> {
    const email = rawEmail.trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new AuthServiceError(400, "INVALID_EMAIL", "Please provide a valid email address");
    }

    const emailAllowed = checkAndRecordResetRateLimit(`email:${email}`);
    const ipAllowed = clientIp ? checkAndRecordResetRateLimit(`ip:${clientIp}`) : true;
    if (!emailAllowed || !ipAllowed) {
      throw new AuthServiceError(
        429,
        "RATE_LIMITED",
        "Too many password reset requests. Please try again later.",
      );
    }

    let targetUser: { id: string; email: string; displayName: string } | null = null;

    if (!this.db) {
      const record = Array.from(memUsers.values()).find((r) => r.user.email === email);
      if (record && !DEMO_USER_IDS.has(record.user.id)) {
        targetUser = {
          id: record.user.id,
          email: record.user.email,
          displayName: record.user.displayName,
        };
      }
    } else {
      const row = await this.db
        .prepare(
          `SELECT id, email, display_name
           FROM users
           WHERE LOWER(email) = ? AND status = 'active'
           LIMIT 1`,
        )
        .bind(email)
        .first<{ id: string; email: string; display_name: string }>();
      if (row && !DEMO_USER_IDS.has(row.id)) {
        targetUser = {
          id: row.id,
          email: row.email,
          displayName: row.display_name,
        };
      }
    }

    // Anti-enumeration: silently succeed without issuing token for unknown or demo accounts
    if (!targetUser) {
      return { issued: false };
    }

    const token = generateSessionToken();
    const tokenHash = await hashSessionToken(token);
    const id = `rst_${crypto.randomUUID().slice(0, 12)}`;
    const expiresAt = new Date(Date.now() + PASSWORD_RESET_TTL_MS).toISOString();

    if (!this.db) {
      memPasswordResetTokens.set(tokenHash, {
        id,
        userId: targetUser.id,
        tokenHash,
        expiresAt,
      });
    } else {
      await this.db
        .prepare(
          `INSERT INTO password_reset_tokens (id, user_id, token_hash, expires_at)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(id, targetUser.id, tokenHash, expiresAt)
        .run();
    }

    return {
      issued: true,
      token,
      email: targetUser.email,
      displayName: targetUser.displayName,
    };
  }

  async resetPassword(rawToken: string, newPassword: string): Promise<{ ok: boolean }> {
    const token = rawToken.trim();
    if (!token) {
      throw new AuthServiceError(400, "INVALID_RESET_TOKEN", "Reset token is required");
    }
    if (!newPassword || newPassword.length < 8) {
      throw new AuthServiceError(
        400,
        "WEAK_PASSWORD",
        "Password must be at least 8 characters long",
      );
    }

    const tokenHash = await hashSessionToken(token);
    const nowIso = new Date().toISOString();

    if (!this.db) {
      const record = memPasswordResetTokens.get(tokenHash);
      if (!record || record.usedAt) {
        throw new AuthServiceError(400, "INVALID_RESET_TOKEN", "Invalid or already used reset token");
      }
      if (record.expiresAt <= nowIso) {
        throw new AuthServiceError(410, "EXPIRED_RESET_TOKEN", "Password reset token has expired");
      }
      if (DEMO_USER_IDS.has(record.userId)) {
        throw new AuthServiceError(
          403,
          "DEMO_ACCOUNT_RESTRICTED",
          "Demo accounts cannot reset passwords",
        );
      }
      const userRec = memUsers.get(record.userId);
      if (!userRec) {
        throw new AuthServiceError(400, "INVALID_RESET_TOKEN", "Invalid reset token");
      }

      const { hash, salt, iterations } = await hashPassword(newPassword);
      userRec.passwordHash = hash;
      userRec.passwordSalt = salt;
      userRec.iterations = iterations;
      record.usedAt = nowIso;

      await this.revokeUserSessions(record.userId);
      return { ok: true };
    }

    const row = await this.db
      .prepare(
        `SELECT id, user_id, expires_at, used_at
         FROM password_reset_tokens
         WHERE token_hash = ?
         LIMIT 1`,
      )
      .bind(tokenHash)
      .first<{ id: string; user_id: string; expires_at: string; used_at: string | null }>();

    if (!row || row.used_at) {
      throw new AuthServiceError(400, "INVALID_RESET_TOKEN", "Invalid or already used reset token");
    }
    if (row.expires_at <= nowIso) {
      throw new AuthServiceError(410, "EXPIRED_RESET_TOKEN", "Password reset token has expired");
    }
    if (DEMO_USER_IDS.has(row.user_id)) {
      throw new AuthServiceError(
        403,
        "DEMO_ACCOUNT_RESTRICTED",
        "Demo accounts cannot reset passwords",
      );
    }

    const { hash, salt, iterations } = await hashPassword(newPassword);
    await this.db
      .prepare(
        `INSERT INTO user_credentials (user_id, password_hash, password_salt, iterations, updated_at)
         VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(user_id) DO UPDATE SET
           password_hash = excluded.password_hash,
           password_salt = excluded.password_salt,
           iterations = excluded.iterations,
           updated_at = excluded.updated_at`,
      )
      .bind(row.user_id, hash, salt, iterations, nowIso)
      .run();

    await this.db
      .prepare("UPDATE password_reset_tokens SET used_at = ? WHERE id = ?")
      .bind(nowIso, row.id)
      .run();

    await this.revokeUserSessions(row.user_id);
    return { ok: true };
  }

  async changePassword(
    user: AuthUser,
    currentPassword: string,
    newPassword: string,
    currentSessionToken?: string | null,
  ): Promise<{ ok: boolean }> {
    if (user.isDemo || DEMO_USER_IDS.has(user.id)) {
      throw new AuthServiceError(
        403,
        "DEMO_ACCOUNT_RESTRICTED",
        "Demo accounts cannot change passwords",
      );
    }
    if (!currentPassword) {
      throw new AuthServiceError(400, "MISSING_CREDENTIALS", "Current password is required");
    }
    if (!newPassword || newPassword.length < 8) {
      throw new AuthServiceError(
        400,
        "WEAK_PASSWORD",
        "Password must be at least 8 characters long",
      );
    }

    const nowIso = new Date().toISOString();
    const currentTokenHash = currentSessionToken
      ? await hashSessionToken(currentSessionToken)
      : undefined;

    if (!this.db) {
      const record = memUsers.get(user.id);
      if (!record?.passwordHash || !record.passwordSalt) {
        throw new AuthServiceError(400, "INVALID_CURRENT_PASSWORD", "Current password is incorrect");
      }
      const valid = await verifyPassword(
        currentPassword,
        record.passwordHash,
        record.passwordSalt,
        record.iterations,
      );
      if (!valid) {
        throw new AuthServiceError(400, "INVALID_CURRENT_PASSWORD", "Current password is incorrect");
      }

      const { hash, salt, iterations } = await hashPassword(newPassword);
      record.passwordHash = hash;
      record.passwordSalt = salt;
      record.iterations = iterations;
      await this.revokeUserSessions(user.id, currentTokenHash);
      return { ok: true };
    }

    const cred = await this.db
      .prepare(
        `SELECT password_hash, password_salt, iterations
         FROM user_credentials
         WHERE user_id = ?
         LIMIT 1`,
      )
      .bind(user.id)
      .first<{ password_hash: string; password_salt: string; iterations: number }>();

    if (!cred) {
      throw new AuthServiceError(400, "INVALID_CURRENT_PASSWORD", "Current password is incorrect");
    }

    const valid = await verifyPassword(
      currentPassword,
      cred.password_hash,
      cred.password_salt,
      cred.iterations,
    );
    if (!valid) {
      throw new AuthServiceError(400, "INVALID_CURRENT_PASSWORD", "Current password is incorrect");
    }

    const { hash, salt, iterations } = await hashPassword(newPassword);
    await this.db
      .prepare(
        `UPDATE user_credentials
         SET password_hash = ?, password_salt = ?, iterations = ?, updated_at = ?
         WHERE user_id = ?`,
      )
      .bind(hash, salt, iterations, nowIso, user.id)
      .run();

    await this.revokeUserSessions(user.id, currentTokenHash);
    return { ok: true };
  }

  // -------------------- Classes & Invite Codes --------------------

  async listClassesForUser(user: AuthUser): Promise<SchoolClassSummary[]> {
    if (!this.db) {
      if (user.role === "teacher" || user.role === "admin") {
        const list = Array.from(memClasses.values()).filter(
          (c) => user.role === "admin" || c.homeroomTeacherId === user.id,
        );
        return list.map((c) => {
          const activeCode = Array.from(memInviteCodes.values()).find(
            (inv) => inv.classId === c.id && inv.isActive,
          );
          const studentCount = memEnrollments.filter((e) => e.classId === c.id).length;
          return {
            id: c.id,
            stage: c.stage,
            gradeLevel: c.gradeLevel,
            className: c.className,
            classNameEn: c.classNameEn,
            subject: c.subject,
            academicYear: c.academicYear,
            homeroomTeacherId: c.homeroomTeacherId,
            inviteCode: activeCode?.code,
            studentCount,
          };
        });
      }

      if (user.role === "student") {
        const enrolledIds = new Set(
          memEnrollments.filter((e) => e.studentUserId === user.id).map((e) => e.classId),
        );
        return Array.from(memClasses.values())
          .filter((c) => enrolledIds.has(c.id))
          .map((c) => ({
            id: c.id,
            stage: c.stage,
            gradeLevel: c.gradeLevel,
            className: c.className,
            classNameEn: c.classNameEn,
            subject: c.subject,
            academicYear: c.academicYear,
            homeroomTeacherId: c.homeroomTeacherId,
            studentCount: memEnrollments.filter((e) => e.classId === c.id).length,
          }));
      }

      return [];
    }

    if (user.role === "teacher" || user.role === "admin") {
      const query =
        user.role === "admin"
          ? this.db
              .prepare(
                `SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en,
                        gc.subject, gc.academic_year, gc.homeroom_teacher_id,
                        (SELECT code FROM class_invite_codes ic WHERE ic.class_id = gc.id AND ic.is_active = 1 ORDER BY ic.created_at DESC LIMIT 1) AS invite_code,
                        (SELECT COUNT(DISTINCT student_user_id) FROM class_enrollments ce WHERE ce.class_id = gc.id) AS student_count
                 FROM grades_classes gc
                 WHERE gc.school_id = ?
                 ORDER BY gc.created_at DESC`,
              )
              .bind(user.schoolId)
          : this.db
              .prepare(
                `SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en,
                        gc.subject, gc.academic_year, gc.homeroom_teacher_id,
                        (SELECT code FROM class_invite_codes ic WHERE ic.class_id = gc.id AND ic.is_active = 1 ORDER BY ic.created_at DESC LIMIT 1) AS invite_code,
                        (SELECT COUNT(DISTINCT student_user_id) FROM class_enrollments ce WHERE ce.class_id = gc.id) AS student_count
                 FROM grades_classes gc
                 WHERE gc.homeroom_teacher_id = ?
                 ORDER BY gc.created_at DESC`,
              )
              .bind(user.id);

      const rows = await query.all<{
        id: string;
        stage: K12Stage;
        grade_level: number;
        class_name: string;
        class_name_en: string;
        subject: string | null;
        academic_year: string;
        homeroom_teacher_id: string | null;
        invite_code: string | null;
        student_count: number;
      }>();

      return (rows.results ?? []).map((row) => ({
        id: row.id,
        stage: row.stage,
        gradeLevel: row.grade_level,
        className: row.class_name,
        classNameEn: row.class_name_en,
        subject: row.subject ?? "",
        academicYear: row.academic_year,
        homeroomTeacherId: row.homeroom_teacher_id ?? undefined,
        inviteCode: row.invite_code ?? undefined,
        studentCount: row.student_count,
      }));
    }

    if (user.role === "student") {
      const rows = await this.db
        .prepare(
          `SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en,
                  gc.subject, gc.academic_year, gc.homeroom_teacher_id,
                  (SELECT COUNT(DISTINCT ce2.student_user_id) FROM class_enrollments ce2 WHERE ce2.class_id = gc.id) AS student_count
           FROM class_enrollments ce
           JOIN grades_classes gc ON gc.id = ce.class_id
           WHERE ce.student_user_id = ?
           ORDER BY ce.created_at DESC`,
        )
        .bind(user.id)
        .all<{
          id: string;
          stage: K12Stage;
          grade_level: number;
          class_name: string;
          class_name_en: string;
          subject: string | null;
          academic_year: string;
          homeroom_teacher_id: string | null;
          student_count: number;
        }>();

      return (rows.results ?? []).map((row) => ({
        id: row.id,
        stage: row.stage,
        gradeLevel: row.grade_level,
        className: row.class_name,
        classNameEn: row.class_name_en,
        subject: row.subject ?? "",
        academicYear: row.academic_year,
        homeroomTeacherId: row.homeroom_teacher_id ?? undefined,
        studentCount: row.student_count,
      }));
    }

    return [];
  }

  async createClass(
    teacher: AuthUser,
    input: CreateClassInput,
  ): Promise<{ schoolClass: SchoolClassSummary; inviteCode: ClassInviteCodeInfo }> {
    const className = input.className.trim();
    if (!className) {
      throw new AuthServiceError(400, "INVALID_CLASS_NAME", "Class name is required");
    }
    const gradeLevel = Number(input.gradeLevel);
    if (!Number.isInteger(gradeLevel) || gradeLevel < 1 || gradeLevel > 12) {
      throw new AuthServiceError(400, "INVALID_GRADE", "Grade level must be an integer between 1 and 12");
    }

    const stage = input.stage ?? inferStageFromGrade(gradeLevel);
    const classNameEn = input.classNameEn?.trim() || className;
    const subject = input.subject?.trim() || "";
    const academicYear = input.academicYear?.trim() || "2025-2026";
    const classId = `cls_${crypto.randomUUID().slice(0, 8)}`;
    const inviteId = `inv_${crypto.randomUUID().slice(0, 10)}`;
    const code = generateShareCode("CLS");
    const createdAt = new Date().toISOString();

    if (!this.db) {
      memClasses.set(classId, {
        id: classId,
        schoolId: teacher.schoolId,
        stage,
        gradeLevel,
        className,
        classNameEn,
        subject,
        academicYear,
        homeroomTeacherId: teacher.id,
      });
      const inviteCode: ClassInviteCodeInfo = {
        id: inviteId,
        classId,
        code,
        isActive: true,
        useCount: 0,
        createdAt,
      };
      memInviteCodes.set(code, inviteCode);
      return {
        schoolClass: {
          id: classId,
          stage,
          gradeLevel,
          className,
          classNameEn,
          subject,
          academicYear,
          homeroomTeacherId: teacher.id,
          inviteCode: code,
          studentCount: 0,
        },
        inviteCode,
      };
    }

    await this.db
      .prepare(
        `INSERT INTO grades_classes (id, school_id, stage, grade_level, class_name, class_name_en, subject, academic_year, homeroom_teacher_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        classId,
        teacher.schoolId,
        stage,
        gradeLevel,
        className,
        classNameEn,
        subject,
        academicYear,
        teacher.id,
      )
      .run();

    await this.db
      .prepare(
        `INSERT INTO class_invite_codes (id, class_id, code, created_by, is_active)
         VALUES (?, ?, ?, ?, 1)`,
      )
      .bind(inviteId, classId, code, teacher.id)
      .run();

    return {
      schoolClass: {
        id: classId,
        stage,
        gradeLevel,
        className,
        classNameEn,
        subject,
        academicYear,
        homeroomTeacherId: teacher.id,
        inviteCode: code,
        studentCount: 0,
      },
      inviteCode: {
        id: inviteId,
        classId,
        code,
        isActive: true,
        useCount: 0,
        createdAt,
      },
    };
  }

  async isTeacherOfClass(user: AuthUser, classId: string): Promise<boolean> {
    if (user.role === "admin") return true;
    if (user.role !== "teacher") return false;

    if (!this.db) {
      const cls = memClasses.get(classId);
      return cls?.homeroomTeacherId === user.id;
    }

    const row = await this.db
      .prepare("SELECT id FROM grades_classes WHERE id = ? AND homeroom_teacher_id = ? LIMIT 1")
      .bind(classId, user.id)
      .first<{ id: string }>();
    return Boolean(row);
  }

  async getOrCreateClassInviteCode(
    teacher: AuthUser,
    classId: string,
  ): Promise<ClassInviteCodeInfo> {
    const owns = await this.isTeacherOfClass(teacher, classId);
    if (!owns) {
      throw new AuthServiceError(403, "FORBIDDEN", "You do not manage this class");
    }

    if (!this.db) {
      const existing = Array.from(memInviteCodes.values())
        .filter((inv) => inv.classId === classId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      if (existing) return existing;
      const created: ClassInviteCodeInfo = {
        id: `inv_${crypto.randomUUID().slice(0, 10)}`,
        classId,
        code: generateShareCode("CLS"),
        isActive: true,
        useCount: 0,
        maxUses: null,
        expiresAt: null,
        createdAt: new Date().toISOString(),
      };
      memInviteCodes.set(created.code, created);
      return created;
    }

    const existing = await this.db
      .prepare(
        `SELECT id, class_id, code, is_active, use_count, max_uses, expires_at, created_at
         FROM class_invite_codes
         WHERE class_id = ?
         ORDER BY is_active DESC, created_at DESC
         LIMIT 1`,
      )
      .bind(classId)
      .first<{
        id: string;
        class_id: string;
        code: string;
        is_active: number;
        use_count: number;
        max_uses: number | null;
        expires_at: string | null;
        created_at: string;
      }>();

    if (existing) {
      return {
        id: existing.id,
        classId: existing.class_id,
        code: existing.code,
        isActive: existing.is_active === 1,
        useCount: existing.use_count,
        maxUses: existing.max_uses ?? null,
        expiresAt: existing.expires_at ?? null,
        createdAt: existing.created_at,
      };
    }

    return this.rotateClassInviteCode(teacher, classId);
  }

  async updateClassInviteCode(
    teacher: AuthUser,
    classId: string,
    input: { isActive?: boolean; maxUses?: number | null; expiresAt?: string | null },
  ): Promise<ClassInviteCodeInfo> {
    const owns = await this.isTeacherOfClass(teacher, classId);
    if (!owns) {
      throw new AuthServiceError(403, "FORBIDDEN", "You do not manage this class");
    }

    if (input.maxUses !== undefined && input.maxUses !== null) {
      if (!Number.isInteger(input.maxUses) || input.maxUses < 1 || input.maxUses > 10000) {
        throw new AuthServiceError(
          400,
          "VALIDATION_ERROR",
          "maxUses must be a positive integer (1..10000) or null",
        );
      }
    }

    let normalizedExpiresAt: string | null | undefined = undefined;
    if (input.expiresAt !== undefined) {
      if (input.expiresAt === null || input.expiresAt === "") {
        normalizedExpiresAt = null;
      } else {
        const parsed = Date.parse(input.expiresAt);
        if (Number.isNaN(parsed)) {
          throw new AuthServiceError(
            400,
            "VALIDATION_ERROR",
            "expiresAt must be a valid ISO-8601 timestamp or null",
          );
        }
        normalizedExpiresAt = new Date(parsed).toISOString();
      }
    }

    const current = await this.getOrCreateClassInviteCode(teacher, classId);
    const nextIsActive = input.isActive !== undefined ? Boolean(input.isActive) : current.isActive;
    const nextMaxUses = input.maxUses !== undefined ? input.maxUses : (current.maxUses ?? null);
    const nextExpiresAt =
      normalizedExpiresAt !== undefined ? normalizedExpiresAt : (current.expiresAt ?? null);

    if (!this.db) {
      const mem = memInviteCodes.get(current.code);
      if (mem) {
        mem.isActive = nextIsActive;
        mem.maxUses = nextMaxUses;
        mem.expiresAt = nextExpiresAt;
        return mem;
      }
      return {
        ...current,
        isActive: nextIsActive,
        maxUses: nextMaxUses,
        expiresAt: nextExpiresAt,
      };
    }

    await this.db
      .prepare(
        `UPDATE class_invite_codes
         SET is_active = ?, max_uses = ?, expires_at = ?
         WHERE id = ?`,
      )
      .bind(nextIsActive ? 1 : 0, nextMaxUses, nextExpiresAt, current.id)
      .run();

    try {
      await this.db
        .prepare(
          `INSERT INTO class_roster_audit_logs
             (id, school_id, class_id, actor_user_id, target_student_id, action, metadata_json)
           VALUES (?, ?, ?, ?, NULL, 'invite_updated', ?)`,
        )
        .bind(
          `cra_${crypto.randomUUID().slice(0, 10)}`,
          teacher.schoolId,
          classId,
          teacher.id,
          JSON.stringify({
            inviteId: current.id,
            code: current.code,
            isActive: nextIsActive,
            maxUses: nextMaxUses,
            expiresAt: nextExpiresAt,
          }),
        )
        .run();
    } catch {
      // Ignore if audit table unavailable
    }

    return {
      ...current,
      isActive: nextIsActive,
      maxUses: nextMaxUses,
      expiresAt: nextExpiresAt,
    };
  }

  async rotateClassInviteCode(
    teacher: AuthUser,
    classId: string,
  ): Promise<ClassInviteCodeInfo> {
    const owns = await this.isTeacherOfClass(teacher, classId);
    if (!owns) {
      throw new AuthServiceError(403, "FORBIDDEN", "You do not manage this class");
    }

    const id = `inv_${crypto.randomUUID().slice(0, 10)}`;
    const code = generateShareCode("CLS");
    const createdAt = new Date().toISOString();

    if (!this.db) {
      for (const inv of memInviteCodes.values()) {
        if (inv.classId === classId) {
          inv.isActive = false;
        }
      }
      const created: ClassInviteCodeInfo = {
        id,
        classId,
        code,
        isActive: true,
        useCount: 0,
        createdAt,
      };
      memInviteCodes.set(code, created);
      return created;
    }

    await this.db
      .prepare("UPDATE class_invite_codes SET is_active = 0 WHERE class_id = ?")
      .bind(classId)
      .run();

    await this.db
      .prepare(
        `INSERT INTO class_invite_codes (id, class_id, code, created_by, is_active)
         VALUES (?, ?, ?, ?, 1)`,
      )
      .bind(id, classId, code, teacher.id)
      .run();

    return {
      id,
      classId,
      code,
      isActive: true,
      useCount: 0,
      createdAt,
    };
  }

  async joinClassByCode(
    student: AuthUser,
    rawCode: string,
  ): Promise<{ schoolClass: SchoolClassSummary; alreadyEnrolled: boolean }> {
    const code = rawCode.trim().toUpperCase();
    if (!code) {
      throw new AuthServiceError(400, "INVALID_CODE", "Invite code is required");
    }

    if (!this.db) {
      const invite = memInviteCodes.get(code);
      if (!invite || !invite.isActive) {
        throw new AuthServiceError(404, "INVALID_INVITE_CODE", "Invite code is invalid or expired");
      }
      const cls = memClasses.get(invite.classId);
      if (!cls) {
        throw new AuthServiceError(404, "CLASS_NOT_FOUND", "Class not found");
      }
      const existing = memEnrollments.some(
        (e) => e.classId === cls.id && e.studentUserId === student.id,
      );
      if (!existing) {
        memEnrollments.push({
          classId: cls.id,
          studentUserId: student.id,
          enrolledViaCode: code,
        });
        invite.useCount += 1;
      }
      return {
        alreadyEnrolled: existing,
        schoolClass: {
          id: cls.id,
          stage: cls.stage,
          gradeLevel: cls.gradeLevel,
          className: cls.className,
          classNameEn: cls.classNameEn,
          subject: cls.subject,
          academicYear: cls.academicYear,
          homeroomTeacherId: cls.homeroomTeacherId,
          studentCount: memEnrollments.filter((e) => e.classId === cls.id).length,
        },
      };
    }

    const invite = await this.db
      .prepare(
        `SELECT id, class_id, max_uses, use_count, expires_at
         FROM class_invite_codes
         WHERE UPPER(code) = ? AND is_active = 1
         LIMIT 1`,
      )
      .bind(code)
      .first<{
        id: string;
        class_id: string;
        max_uses: number | null;
        use_count: number;
        expires_at: string | null;
      }>();

    if (!invite) {
      throw new AuthServiceError(404, "INVALID_INVITE_CODE", "Invite code is invalid or expired");
    }
    if (invite.expires_at && invite.expires_at <= new Date().toISOString()) {
      throw new AuthServiceError(400, "INVITE_EXPIRED", "Invite code has expired");
    }
    if (invite.max_uses !== null && invite.use_count >= invite.max_uses) {
      throw new AuthServiceError(400, "INVITE_LIMIT_REACHED", "Invite code usage limit reached");
    }

    const existing = await this.db
      .prepare(
        "SELECT id FROM class_enrollments WHERE class_id = ? AND student_user_id = ? LIMIT 1",
      )
      .bind(invite.class_id, student.id)
      .first<{ id: string }>();

    if (!existing) {
      await this.db
        .prepare(
          `INSERT INTO class_enrollments (id, class_id, student_user_id, enrolled_via_code)
           VALUES (?, ?, ?, ?)`,
        )
        .bind(`enr_${crypto.randomUUID().slice(0, 10)}`, invite.class_id, student.id, code)
        .run();

      await this.db
        .prepare("UPDATE class_invite_codes SET use_count = use_count + 1 WHERE id = ?")
        .bind(invite.id)
        .run();

      await this.db
        .prepare(
          "UPDATE role_profiles SET class_id = COALESCE(class_id, ?) WHERE user_id = ?",
        )
        .bind(invite.class_id, student.id)
        .run();
    }

    const clsRow = await this.db
      .prepare(
        `SELECT gc.id, gc.stage, gc.grade_level, gc.class_name, gc.class_name_en,
                gc.subject, gc.academic_year, gc.homeroom_teacher_id,
                (SELECT COUNT(DISTINCT ce.student_user_id) FROM class_enrollments ce WHERE ce.class_id = gc.id) AS student_count
         FROM grades_classes gc
         WHERE gc.id = ?
         LIMIT 1`,
      )
      .bind(invite.class_id)
      .first<{
        id: string;
        stage: K12Stage;
        grade_level: number;
        class_name: string;
        class_name_en: string;
        subject: string | null;
        academic_year: string;
        homeroom_teacher_id: string | null;
        student_count: number;
      }>();

    if (!clsRow) {
      throw new AuthServiceError(404, "CLASS_NOT_FOUND", "Class not found");
    }

    return {
      alreadyEnrolled: Boolean(existing),
      schoolClass: {
        id: clsRow.id,
        stage: clsRow.stage,
        gradeLevel: clsRow.grade_level,
        className: clsRow.class_name,
        classNameEn: clsRow.class_name_en,
        subject: clsRow.subject ?? "",
        academicYear: clsRow.academic_year,
        homeroomTeacherId: clsRow.homeroom_teacher_id ?? undefined,
        studentCount: clsRow.student_count,
      },
    };
  }

  // -------------------- Parent-Student Link Codes --------------------

  async isTeacherOfStudent(teacher: AuthUser, studentId: string): Promise<boolean> {
    if (teacher.role === "admin") return true;
    if (teacher.role !== "teacher") return false;

    if (!this.db) {
      const teacherClassIds = new Set(
        Array.from(memClasses.values())
          .filter((c) => c.homeroomTeacherId === teacher.id)
          .map((c) => c.id),
      );
      return memEnrollments.some(
        (e) => e.studentUserId === studentId && teacherClassIds.has(e.classId),
      );
    }

    const row = await this.db
      .prepare(
        `SELECT ce.id
         FROM class_enrollments ce
         JOIN grades_classes gc ON gc.id = ce.class_id
         WHERE ce.student_user_id = ? AND gc.homeroom_teacher_id = ?
         LIMIT 1`,
      )
      .bind(studentId, teacher.id)
      .first<{ id: string }>();

    return Boolean(row);
  }

  async createParentLinkCode(
    actor: AuthUser,
    requestedStudentId?: string,
  ): Promise<ParentLinkCodeInfo> {
    let targetStudentId: string;

    if (actor.role === "student") {
      if (requestedStudentId && requestedStudentId !== actor.id) {
        throw new AuthServiceError(
          403,
          "FORBIDDEN",
          "Students can only generate parent link codes for themselves",
        );
      }
      targetStudentId = actor.id;
    } else if (actor.role === "teacher" || actor.role === "admin") {
      if (!requestedStudentId) {
        throw new AuthServiceError(400, "MISSING_STUDENT_ID", "studentId is required");
      }
      const allowed = await this.isTeacherOfStudent(actor, requestedStudentId);
      if (!allowed) {
        throw new AuthServiceError(
          403,
          "FORBIDDEN",
          "You can only generate parent link codes for students in your classes",
        );
      }
      targetStudentId = requestedStudentId;
    } else {
      throw new AuthServiceError(403, "FORBIDDEN", "Parents cannot generate link codes");
    }

    const id = `plc_${crypto.randomUUID().slice(0, 10)}`;
    const code = generateShareCode("LNK");
    const now = new Date();
    const createdAt = now.toISOString();
    const expiresAt = new Date(now.getTime() + PARENT_LINK_TTL_MS).toISOString();

    if (!this.db) {
      const info: ParentLinkCodeInfo = {
        id,
        studentUserId: targetStudentId,
        code,
        isUsed: false,
        expiresAt,
        createdAt,
      };
      memParentLinkCodes.set(code, info);
      return info;
    }

    await this.db
      .prepare(
        `INSERT INTO parent_link_codes (id, student_user_id, code, created_by, is_used, expires_at)
         VALUES (?, ?, ?, ?, 0, ?)`,
      )
      .bind(id, targetStudentId, code, actor.id, expiresAt)
      .run();

    return {
      id,
      studentUserId: targetStudentId,
      code,
      isUsed: false,
      expiresAt,
      createdAt,
    };
  }

  async listParentLinkCodes(
    actor: AuthUser,
    requestedStudentId?: string,
  ): Promise<ParentLinkCodeInfo[]> {
    let targetStudentId: string;
    if (actor.role === "student") {
      if (requestedStudentId && requestedStudentId !== actor.id) {
        throw new AuthServiceError(403, "FORBIDDEN", "Cannot view another student's link codes");
      }
      targetStudentId = actor.id;
    } else if (actor.role === "teacher" || actor.role === "admin") {
      if (!requestedStudentId) {
        throw new AuthServiceError(400, "MISSING_STUDENT_ID", "studentId is required");
      }
      const allowed = await this.isTeacherOfStudent(actor, requestedStudentId);
      if (!allowed) {
        throw new AuthServiceError(403, "FORBIDDEN", "Not authorized for this student");
      }
      targetStudentId = requestedStudentId;
    } else {
      throw new AuthServiceError(403, "FORBIDDEN", "Not authorized");
    }

    const nowIso = new Date().toISOString();
    if (!this.db) {
      return Array.from(memParentLinkCodes.values()).filter(
        (c) => c.studentUserId === targetStudentId && !c.isUsed && c.expiresAt > nowIso,
      );
    }

    const rows = await this.db
      .prepare(
        `SELECT id, student_user_id, code, is_used, expires_at, created_at
         FROM parent_link_codes
         WHERE student_user_id = ? AND is_used = 0 AND expires_at > ?
         ORDER BY created_at DESC
         LIMIT 5`,
      )
      .bind(targetStudentId, nowIso)
      .all<{
        id: string;
        student_user_id: string;
        code: string;
        is_used: number;
        expires_at: string;
        created_at: string;
      }>();

    return (rows.results ?? []).map((row) => ({
      id: row.id,
      studentUserId: row.student_user_id,
      code: row.code,
      isUsed: row.is_used === 1,
      expiresAt: row.expires_at,
      createdAt: row.created_at,
    }));
  }

  async redeemParentLinkCode(
    parent: AuthUser,
    rawCode: string,
    relationship: "mother" | "father" | "guardian" = "guardian",
  ): Promise<{ child: LinkedChildSummary }> {
    const code = rawCode.trim().toUpperCase();
    if (!code) {
      throw new AuthServiceError(400, "INVALID_CODE", "Parent link code is required");
    }

    const validRel = (["mother", "father", "guardian"] as const).includes(relationship)
      ? relationship
      : "guardian";
    const nowIso = new Date().toISOString();

    if (!this.db) {
      const record = memParentLinkCodes.get(code);
      if (!record || record.isUsed || record.expiresAt <= nowIso) {
        throw new AuthServiceError(404, "INVALID_LINK_CODE", "Link code is invalid, used, or expired");
      }
      record.isUsed = true;
      const alreadyLinked = memParentLinks.some(
        (l) => l.parentUserId === parent.id && l.studentUserId === record.studentUserId,
      );
      if (!alreadyLinked) {
        memParentLinks.push({
          parentUserId: parent.id,
          studentUserId: record.studentUserId,
          relationship: validRel,
        });
      }
      const children = await this.listLinkedChildren(parent);
      const child = children.find((c) => c.studentId === record.studentUserId);
      if (!child) {
        throw new AuthServiceError(404, "STUDENT_NOT_FOUND", "Linked student not found");
      }
      return { child };
    }

    const codeRow = await this.db
      .prepare(
        `SELECT id, student_user_id, is_used, expires_at
         FROM parent_link_codes
         WHERE UPPER(code) = ?
         LIMIT 1`,
      )
      .bind(code)
      .first<{
        id: string;
        student_user_id: string;
        is_used: number;
        expires_at: string;
      }>();

    if (!codeRow || codeRow.is_used === 1 || codeRow.expires_at <= nowIso) {
      throw new AuthServiceError(404, "INVALID_LINK_CODE", "Link code is invalid, used, or expired");
    }

    await this.db
      .prepare(
        `INSERT OR IGNORE INTO parent_student_links (id, parent_user_id, student_user_id, relationship, is_primary)
         VALUES (?, ?, ?, ?, 1)`,
      )
      .bind(`psl_${crypto.randomUUID().slice(0, 10)}`, parent.id, codeRow.student_user_id, validRel)
      .run();

    await this.db
      .prepare(
        `UPDATE parent_link_codes
         SET is_used = 1, used_by_parent_id = ?, used_at = ?
         WHERE id = ?`,
      )
      .bind(parent.id, nowIso, codeRow.id)
      .run();

    const children = await this.listLinkedChildren(parent);
    const child = children.find((c) => c.studentId === codeRow.student_user_id);
    if (!child) {
      throw new AuthServiceError(404, "STUDENT_NOT_FOUND", "Linked student not found");
    }
    return { child };
  }

  async isParentLinkedToStudent(parentUserId: string, studentUserId: string): Promise<boolean> {
    if (!this.db) {
      return memParentLinks.some(
        (l) => l.parentUserId === parentUserId && l.studentUserId === studentUserId,
      );
    }

    const row = await this.db
      .prepare(
        `SELECT id FROM parent_student_links
         WHERE parent_user_id = ? AND student_user_id = ?
         LIMIT 1`,
      )
      .bind(parentUserId, studentUserId)
      .first<{ id: string }>();

    return Boolean(row);
  }

  async listLinkedChildren(parent: AuthUser): Promise<LinkedChildSummary[]> {
    if (!this.db) {
      const links = memParentLinks.filter((l) => l.parentUserId === parent.id);
      return links
        .map((link): LinkedChildSummary | null => {
          const studentRec = memUsers.get(link.studentUserId);
          if (!studentRec) return null;
          const enrollment = memEnrollments.find((e) => e.studentUserId === link.studentUserId);
          const cls = enrollment ? memClasses.get(enrollment.classId) : undefined;
          return {
            studentId: studentRec.user.id,
            displayName: studentRec.user.displayName,
            displayNameEn: studentRec.user.displayNameEn,
            relationship: link.relationship,
            className: cls?.className ?? "未加入班级",
            classNameEn: cls?.classNameEn ?? "Not enrolled yet",
            attendanceRate: 96.7,
            averageScore: 94,
            completedAssignments: 2,
            totalAssignments: 3,
          };
        })
        .filter((item): item is LinkedChildSummary => item !== null);
    }

    const rows = await this.db
      .prepare(
        `SELECT u.id AS student_id, u.display_name, u.display_name_en, psl.relationship,
                COALESCE(gc.class_name, '未加入班级') AS class_name,
                COALESCE(gc.class_name_en, 'Not enrolled yet') AS class_name_en
         FROM parent_student_links psl
         JOIN users u ON u.id = psl.student_user_id
         LEFT JOIN role_profiles rp ON rp.user_id = u.id
         LEFT JOIN grades_classes gc ON gc.id = rp.class_id
         WHERE psl.parent_user_id = ?
         ORDER BY psl.is_primary DESC, psl.created_at ASC`,
      )
      .bind(parent.id)
      .all<{
        student_id: string;
        display_name: string;
        display_name_en: string;
        relationship: "mother" | "father" | "guardian";
        class_name: string;
        class_name_en: string;
      }>();

    const results: LinkedChildSummary[] = [];
    for (const row of rows.results ?? []) {
      const stats = await this.db
        .prepare(
          `SELECT
             (SELECT AVG(score) FROM submissions WHERE student_user_id = ? AND score IS NOT NULL) AS avg_score,
             (SELECT COUNT(*) FROM submissions WHERE student_user_id = ? AND status IN ('submitted', 'graded')) AS completed_cnt,
             (SELECT COUNT(*) FROM attendance_records WHERE student_user_id = ?) AS total_att,
             (SELECT COUNT(*) FROM attendance_records WHERE student_user_id = ? AND status = 'present') AS present_att`,
        )
        .bind(row.student_id, row.student_id, row.student_id, row.student_id)
        .first<{
          avg_score: number | null;
          completed_cnt: number;
          total_att: number;
          present_att: number;
        }>();

      const totalAtt = stats?.total_att ?? 0;
      const presentAtt = stats?.present_att ?? 0;
      const attendanceRate =
        totalAtt > 0 ? Math.round((presentAtt / totalAtt) * 1000) / 10 : 100;

      results.push({
        studentId: row.student_id,
        displayName: row.display_name,
        displayNameEn: row.display_name_en,
        relationship: row.relationship,
        className: row.class_name,
        classNameEn: row.class_name_en,
        attendanceRate,
        averageScore: stats?.avg_score !== null && stats?.avg_score !== undefined
          ? Math.round(stats.avg_score)
          : 0,
        completedAssignments: stats?.completed_cnt ?? 0,
        totalAssignments: Math.max(stats?.completed_cnt ?? 0, 0),
      });
    }

    return results;
  }
}
