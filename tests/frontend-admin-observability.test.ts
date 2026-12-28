import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildObservabilityGroupsQuery,
  extractComponentStackFromEvents,
  formatObservabilitySourceLabel,
  formatObservabilityStatusLabel,
  getPaginationMeta,
  OBSERVABILITY_PAGE_SIZE,
} from "../src/client/features/teacher/TeacherSystemSettingsView";

interface SymbolicateModule {
  decodeVLQ: (segment: string) => number[];
  parseMappings: (mappingsStr: string) => Array<Array<Record<string, number>>>;
  parseStackLine: (rawLine: string) => {
    fn: string | null;
    file: string;
    line: number;
    column: number;
  } | null;
  symbolicateStack: (opts: {
    stack: string;
    mapsDir: string;
    release?: string;
    repoRoot?: string;
    contextLines?: number;
  }) => {
    mapsDir: string;
    mapFilesCount: number;
    frames: Array<{
      raw: string;
      symbolicated: boolean;
      original?: { source: string; line: number; column: number; name: string | null };
      context?: Array<{ line: number; text: string; isTarget: boolean }> | null;
    }>;
  };
  formatSymbolicatedOutput: (result: unknown) => string;
}

const ROOT = resolve(process.cwd());
const SETTINGS_VIEW_PATH = resolve(
  ROOT,
  "src/client/features/teacher/TeacherSystemSettingsView.tsx",
);

describe("管理员可观测性处置工作台（TeacherSystemSettingsView）", () => {
  it("移除 limit: 10 与 slice(0, 5) 截断及 errorGroups.length 失真，完整接入全部 4 个后端诊断 API", () => {
    const src = readFileSync(SETTINGS_VIEW_PATH, "utf8");

    // 禁止残留旧版截断与计数失真
    expect(src).not.toContain("errorGroups.slice(0, 5)");
    expect(src).not.toContain("errorGroups.length");
    expect(src).not.toMatch(/limit:\s*10\b/);

    // 全部 4 个后端可观测性诊断 API 均已接入调用
    expect(src).toContain("fetchObservabilityErrorGroupsApi");
    expect(src).toContain("fetchObservabilityErrorGroupDetailApi");
    expect(src).toContain("updateObservabilityErrorGroupStatusApi");
    expect(src).toContain("fetchObservabilityErrorEventsApi");

    // 真实聚合统计 KPI（total + summary 全字段）
    expect(src).toContain("res.total");
    expect(src).toContain("summary?.totalGroups");
    expect(src).toContain("summary?.totalOccurrences");
    expect(src).toContain("summary?.frontendGroups");
    expect(src).toContain("summary?.backendGroups");
    expect(src).toContain("summary?.latestRelease");

    // 多维筛选 + 300ms 防抖 + 分页 + scope 权限显隐
    expect(src).toContain("canAccessSystemScope");
    expect(src).toContain("300");
    expect(src).toContain("PaginationPrevious");
    expect(src).toContain("PaginationNext");

    // 详情 Sheet 抽屉 + sampleStack / componentStack + CodeBlock + ScrollArea
    expect(src).toContain("<Sheet");
    expect(src).toContain("<SheetContent");
    expect(src).toContain("<ScrollArea");
    expect(src).toContain("<CodeBlock");
    expect(src).toContain("sampleStack");
    expect(src).toContain("componentStack");

    // 状态流转与只读沙盒守卫 + 按 requestId / eventId 反查
    expect(src).toContain("resolvedInRelease");
    expect(src).toContain("guardWrite");
    expect(src).toContain("requestId");
    expect(src).toContain("eventId");

    // 全局隐藏滚动条规范
    expect(src).not.toMatch(/scrollbar-width:\s*(?:thin|auto)/i);
  });

  it("buildObservabilityGroupsQuery 正确组装筛选参数与分页偏移量", () => {
    const query = buildObservabilityGroupsQuery(
      {
        scope: "all",
        status: "open",
        source: "backend",
        role: "teacher",
        releaseVersion: "  v2.1.0  ",
        route: " /api/classes ",
        from: "2026-12-26T08:00:00Z",
        to: "2026-12-27T08:00:00Z",
        sortBy: "count",
      },
      3,
      20,
    );

    expect(query).toEqual({
      scope: "all",
      status: "open",
      source: "backend",
      role: "teacher",
      releaseVersion: "v2.1.0",
      route: "/api/classes",
      from: "2026-12-26T08:00:00.000Z",
      to: "2026-12-27T08:00:00.000Z",
      sortBy: "count",
      limit: 20,
      offset: 40,
    });

    const defaultQuery = buildObservabilityGroupsQuery(
      {
        status: "open",
        source: "all",
        role: "all",
        releaseVersion: "",
        route: "",
        from: "",
        to: "",
        sortBy: "last_seen",
      },
      1,
    );
    expect(defaultQuery.limit).toBe(OBSERVABILITY_PAGE_SIZE);
    expect(defaultQuery.offset).toBe(0);
    expect(defaultQuery.source).toBeUndefined();
    expect(defaultQuery.role).toBeUndefined();
    expect(defaultQuery.route).toBeUndefined();
  });

  it("getPaginationMeta 正确处理超过 10/20 条记录的分页边界与空集", () => {
    expect(getPaginationMeta(0, 1, 20)).toEqual({
      totalPages: 1,
      currentPage: 1,
      startItem: 0,
      endItem: 0,
      hasPrev: false,
      hasNext: false,
    });

    expect(getPaginationMeta(45, 2, 20)).toEqual({
      totalPages: 3,
      currentPage: 2,
      startItem: 21,
      endItem: 40,
      hasPrev: true,
      hasNext: true,
    });

    expect(getPaginationMeta(45, 3, 20)).toEqual({
      totalPages: 3,
      currentPage: 3,
      startItem: 41,
      endItem: 45,
      hasPrev: true,
      hasNext: false,
    });
  });

  it("extractComponentStackFromEvents 与状态/来源标签格式化正确工作", () => {
    const stack = extractComponentStackFromEvents([
      {
        id: "ev1",
        groupId: "g1",
        source: "frontend",
        errorType: "TypeError",
        message: "boom",
        route: "/teacher",
        releaseVersion: "v1.0.0",
        role: "teacher",
        createdAt: "2026-12-27T00:00:00Z",
      },
      {
        id: "ev2",
        groupId: "g1",
        source: "frontend",
        errorType: "TypeError",
        message: "boom",
        route: "/teacher",
        releaseVersion: "v1.0.0",
        role: "teacher",
        metadata: { componentStack: "    at TeacherSystemSettingsView\n    at Tabs" },
        createdAt: "2026-12-27T00:01:00Z",
      },
    ]);
    expect(stack).toBe("at TeacherSystemSettingsView\n    at Tabs");
    expect(formatObservabilityStatusLabel("open")).toBe("待处理");
    expect(formatObservabilityStatusLabel("resolved")).toBe("已解决");
    expect(formatObservabilityStatusLabel("ignored")).toBe("已忽略");
    expect(formatObservabilitySourceLabel("frontend")).toBe("前端");
    expect(formatObservabilitySourceLabel("backend")).toBe("后端");
  });
});

describe("离线 SourceMap 堆栈还原脚本（scripts/symbolicate-stack.mjs）", () => {
  it("准确解码 Base64 VLQ、解析多浏览器堆栈帧并还原源码路径、行列号与上下文", async () => {
    const mod = (await import(
      pathToFileURL(resolve(ROOT, "scripts/symbolicate-stack.mjs")).href
    )) as SymbolicateModule;
    const { decodeVLQ, formatSymbolicatedOutput, parseMappings, parseStackLine, symbolicateStack } =
      mod;

    // VLQ: A=0, C=1, D=-1, E=2
    expect(decodeVLQ("ACDE")).toEqual([0, 1, -1, 2]);
    expect(parseMappings("AAAA,KAAK").length).toBe(1);

    expect(
      parseStackLine("    at e (https://edu.example.com/assets/index-abc123.js:1:12)"),
    ).toEqual({
      fn: "e",
      file: "https://edu.example.com/assets/index-abc123.js",
      line: 1,
      column: 12,
    });
    expect(parseStackLine("render@https://edu.example.com/assets/app-999.js:2:5")).toEqual({
      fn: "render",
      file: "https://edu.example.com/assets/app-999.js",
      line: 2,
      column: 5,
    });

    const tmpRoot = mkdtempSync(path.join(tmpdir(), "trieduos-sym-"));
    try {
      const release = "rel_2026_50d";
      const mapsDir = path.join(tmpRoot, "dist", "sourcemaps");
      const assetsMapDir = path.join(mapsDir, release, "assets");
      const srcDir = path.join(tmpRoot, "src", "client", "features", "teacher");
      mkdirSync(assetsMapDir, { recursive: true });
      mkdirSync(srcDir, { recursive: true });

      writeFileSync(
        path.join(srcDir, "DemoView.tsx"),
        [
          "export function DemoView() {",
          "  const items = [];",
          "  if (items.length === 0) {",
          "    throw new Error('broken demo');",
          "  }",
          "  return null;",
          "}",
        ].join("\n"),
        "utf8",
      );

      // SourceMap v3 mapping:
      // generated line 1, col 0 -> source 0, origLine 3 (1-based line 4), origCol 4 (1-based col 5), name 0 ("DemoView")
      // VLQ for [0, 0, 3, 4, 0] => A (0), A (0), G (3), I (4), A (0) => "AAGIA"
      const sourceMap = {
        version: 3,
        file: "index-abc123.js",
        sources: ["../../../src/client/features/teacher/DemoView.tsx"],
        names: ["DemoView"],
        mappings: "AAGIA",
      };
      writeFileSync(
        path.join(assetsMapDir, "index-abc123.js.map"),
        JSON.stringify(sourceMap),
        "utf8",
      );

      const minifiedStack = [
        "Error: broken demo",
        "    at t (https://trieduos.example.com/assets/index-abc123.js:1:1)",
      ].join("\n");

      const result = symbolicateStack({
        stack: minifiedStack,
        mapsDir,
        release,
        repoRoot: tmpRoot,
        contextLines: 1,
      });

      expect(result.mapFilesCount).toBe(1);
      expect(result.frames).toHaveLength(2);
      expect(result.frames[0].symbolicated).toBe(false);
      expect(result.frames[1].symbolicated).toBe(true);
      expect(result.frames[1].original).toEqual({
        source: "src/client/features/teacher/DemoView.tsx",
        line: 4,
        column: 5,
        name: "DemoView",
      });
      expect(result.frames[1].context).toEqual([
        { line: 3, text: "  if (items.length === 0) {", isTarget: false },
        { line: 4, text: "    throw new Error('broken demo');", isTarget: true },
        { line: 5, text: "  }", isTarget: false },
      ]);

      const formatted = formatSymbolicatedOutput(result);
      expect(formatted).toContain(
        "at DemoView (src/client/features/teacher/DemoView.tsx:4:5)",
      );
      expect(formatted).toContain(">     4 |     throw new Error('broken demo');");
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
