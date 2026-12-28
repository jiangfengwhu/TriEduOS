import { requestJson } from "./api";

/**
 * 后端 GET /api/search 返回的跨实体类型枚举。
 */
export type GlobalSearchEntityType =
  | "class"
  | "assignment"
  | "announcement"
  | "student"
  | "textbook"
  | "lesson_plan"
  | "mistake"
  | "course"
  | "class_qa";

/**
 * 单条全局搜索命中项及跳转上下文元数据。
 */
export interface GlobalSearchItem {
  entityType: GlobalSearchEntityType;
  id: string;
  title: string;
  titleEn?: string;
  subtitle?: string;
  subtitleEn?: string;
  snippet?: string;
  targetTab: string;
  classId?: string;
  childStudentId?: string;
  meta?: Record<string, string>;
}

/**
 * 按实体类型分组的搜索结果。
 */
export interface GlobalSearchGroup {
  entityType: GlobalSearchEntityType;
  items: GlobalSearchItem[];
}

/**
 * GET /api/search 的标准响应结构。
 */
export interface GlobalSearchResponse {
  query: string;
  limit: number;
  total: number;
  groups: GlobalSearchGroup[];
  items: GlobalSearchItem[];
  durationMs: number;
}

export interface GlobalSearchOptions {
  /** 每类实体返回条数上限（后端兜底区间 1~20，默认 5） */
  limit?: number;
  /** 可选实体类型白名单筛选 */
  types?: GlobalSearchEntityType[];
  /** 可选子女学生 ID（家长在助手作用域内收窄至当前子女） */
  studentId?: string;
  /** 用于取消过期请求，防止输入竞态 */
  signal?: AbortSignal;
}

/**
 * 调用受鉴权保护的 GET /api/search 接口进行角色隔离的跨实体实时搜索。
 * 复用 api.ts 的 requestJson（自动附带 Cookie 会话凭据与 401 处理），且禁用重试以确保键入响应及时。
 */
export async function searchGlobalEntities(
  query: string,
  options?: GlobalSearchOptions,
): Promise<GlobalSearchResponse> {
  const trimmed = query.trim();
  const limit = options?.limit ?? 5;

  if (!trimmed) {
    return {
      query: "",
      limit,
      total: 0,
      groups: [],
      items: [],
      durationMs: 0,
    };
  }

  const params = new URLSearchParams();
  params.set("q", trimmed);
  if (typeof options?.limit === "number" && Number.isFinite(options.limit)) {
    params.set("limit", String(Math.max(1, Math.min(20, Math.floor(options.limit)))));
  }
  if (options?.types && options.types.length > 0) {
    params.set("types", options.types.join(","));
  }
  const studentId = options?.studentId?.trim();
  if (studentId) {
    params.set("studentId", studentId);
  }

  return requestJson<GlobalSearchResponse>(`/search?${params.toString()}`, {
    method: "GET",
    signal: options?.signal,
    maxRetries: 0,
    timeoutMs: 8_000,
  });
}
