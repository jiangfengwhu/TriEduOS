import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path, { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import {
  buildObservabilityGroupsQuery,
  buildObservabilityTroubleshootingContext,
  extractComponentStackFromEvents,
  formatObservabilitySourceLabel,
  formatObservabilityStatusLabel,
  getPaginationMeta,
  isSchoolScopeRequiredError,
  OBSERVABILITY_PAGE_SIZE,
  OBSERVABILITY_SEARCH_DEBOUNCE_MS,
  resolveObservabilityDisplayScope,
} from "../src/client/features/ops/AdminObservabilityWorkbench";

interface SymbolicateModule {
  decodeVLQ: (segment: string) => number[];
  parseMappings: (mappingsStr: string) => Array<Array<Record<string, number>>>;
  parseStackLine: (rawLine: string) => {
    fn: string | null;
    file: string;
    line: number;
    column: number;
  } | null;
  resolveSafeSourcePath: (repoRoot: string, sourcePath: string) => string | null;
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
      reason?: string;
      original?: { source: string; line: number; column: number; name: string | null };
      context?: Array<{ line: number; text: string; isTarget: boolean }> | null;
    }>;
  };
  formatSymbolicatedOutput: (result: unknown) => string;
}

const ROOT = resolve(process.cwd());
const OBSERVABILITY_WORKBENCH_PATH = resolve(
  ROOT,
  "src/client/features/ops/AdminObservabilityWorkbench.tsx",
);
const SETTINGS_VIEW_PATH = resolve(
  ROOT,
  "src/client/features/teacher/TeacherSystemSettingsView.tsx",
);
const APP_TSX_PATH = resolve(ROOT, "src/client/App.tsx");

describe("平台运维可观测性工作台（AdminObservabilityWorkbench）", () => {
  it("从校级系统设置彻底剥离至独立 /ops/observability 懒加载路由，并保留全部诊断与用户反馈治理 API", () => {
    const src = readFileSync(OBSERVABILITY_WORKBENCH_PATH, "utf8");
    const settingsSrc = readFileSync(SETTINGS_VIEW_PATH, "utf8");
    const appSrc = readFileSync(APP_TSX_PATH, "utf8");

    // 校级系统设置不再耦合运维台与异常 KPI
    expect(settingsSrc).not.toContain("AdminObservabilityWorkbench");
    expect(settingsSrc).not.toContain("fetchObservabilityErrorGroupsApi");
    expect(settingsSrc).not.toContain("admin-kpi-open-errors");

    // 独立平台运维路由通过 React.lazy 按需加载
    expect(appSrc).toContain("isPlatformObservabilityPath");
    expect(appSrc).toContain("/ops/observability");
    expect(appSrc).toContain('import("@/features/ops/PlatformObservabilityPage")');

    // 保留 PR #456 用户反馈工单治理子视图
    expect(src).toContain("fetchObservabilityFeedbackApi");
    expect(src).toContain("updateObservabilityFeedbackStatusApi");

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

    // 详情主工作区二级视图 WorkspacePageView + sampleStack / componentStack + CodeBlock + ScrollCueContainer
    expect(src).toContain("<WorkspacePageView");
    expect(src).not.toContain("onInteractOutside");
    expect(src).not.toContain("onEscapeKeyDown");
    expect(src).toContain("<ScrollCueContainer");
    expect(src).toContain("<CodeBlock");
    expect(src).toContain("sampleStack");
    expect(src).toContain("componentStack");

    // 状态流转与只读沙盒守卫 + 按 requestId / eventId 反查
    expect(src).toContain("resolvedInRelease");
    expect(src).toContain("guardWrite");
    expect(src).toContain("requestId");
    expect(src).toContain("eventId");

    // 事件反查 300ms 防抖与 403 SCHOOL_SCOPE_REQUIRED 自动回退至 system
    expect(src).toContain("debouncedEventFilters");
    expect(src).toContain("OBSERVABILITY_SEARCH_DEBOUNCE_MS");
    expect(src).toContain("isSchoolScopeRequiredError");
    expect(src).toContain("resolveObservabilityDisplayScope");

    // 全局隐藏滚动条规范
    expect(src).not.toMatch(/scrollbar-width:\s*(?:thin|auto)/i);

    // 严守无错位横线纸规范、清除恒为 0 条的 quotasCount 与旧「抽屉」称呼
    expect(src).not.toContain('rules="ledger"');
    expect(src).toContain('stock="paper" rules="none"');
    expect(src).not.toContain("quotasCount");
    expect(src).not.toContain("堆栈抽屉");

    // 范围选择器收敛、obs-feedback 深链接自动切子视图与一键复制排障上下文
    expect(src).toContain("hasBoundSchool");
    expect(src).toContain('setSubView("feedback")');
    expect(src).toContain("buildObservabilityTroubleshootingContext");
    expect(src).toContain("一键复制排障上下文");
    expect(src).toContain("handleTraceRequestId");
  });

  it("buildObservabilityTroubleshootingContext 生成包含关键诊断字段与还原命令的排障上下文", () => {
    const ctx = buildObservabilityTroubleshootingContext({
      group: {
        id: "grp_123",
        fingerprint: "fp_abc987",
        source: "frontend",
        errorType: "TypeError",
        normalizedMessage: "Cannot read properties of undefined",
        sampleMessage: "Cannot read properties of undefined (reading 'id')",
        sampleStack: "TypeError: boom\n    at e (https://edu.example.com/assets/index-1.js:1:10)",
        route: "/teacher/classes",
        releaseVersion: "rel_2026_99",
        affectedRoles: ["teacher", "admin"],
        status: "open",
        occurrenceCount: 14,
        firstSeenAt: "2026-12-30T08:00:00Z",
        lastSeenAt: "2026-12-31T09:00:00Z",
      },
      events: [
        {
          id: "ev_row_1",
          groupId: "grp_123",
          eventId: "evt_001",
          requestId: "req_xyz_789",
          source: "frontend",
          errorType: "TypeError",
          message: "Cannot read properties of undefined (reading 'id')",
          route: "/teacher/classes",
          releaseVersion: "rel_2026_99",
          role: "teacher",
          metadata: { componentStack: "at ClassList\n    at Workspace" },
          createdAt: "2026-12-31T09:00:00Z",
        },
      ],
      eventsTotal: 1,
    });

    expect(ctx).toContain("Group ID: grp_123");
    expect(ctx).toContain("Fingerprint: fp_abc987");
    expect(ctx).toContain("发布版本: rel_2026_99");
    expect(ctx).toContain("路由: /teacher/classes");
    expect(ctx).toContain("最新 Request ID: req_xyz_789");
    expect(ctx).toContain("最新 Event ID: evt_001");
    expect(ctx).toContain(
      "node scripts/symbolicate-stack.mjs --maps dist/sourcemaps --release rel_2026_99 --repo-root . < stack.txt",
    );
    expect(ctx).toContain("TypeError: boom");
    expect(ctx).toContain("at ClassList");
  });

  it("纯平台超管首屏默认展示 system 视图，且可准确识别 403 SCHOOL_SCOPE_REQUIRED", () => {
    expect(OBSERVABILITY_SEARCH_DEBOUNCE_MS).toBe(300);

    // 显式选择 scope 时直接采用用户选择
    expect(resolveObservabilityDisplayScope("all", "system", [], false)).toBe("all");

    // 纯平台超管（无绑定学校）首屏未显式选择时默认展示 system
    expect(resolveObservabilityDisplayScope(undefined, undefined, [], false)).toBe("system");

    // 后端返回生效 scope 时优先同步后端 scope
    expect(resolveObservabilityDisplayScope(undefined, "system", [], true)).toBe("system");

    // 后端未返回 scope 但全部错误组均无 schoolId 时推断为 system
    expect(
      resolveObservabilityDisplayScope(
        undefined,
        undefined,
        [
          {
            id: "g1",
            fingerprint: "fp1",
            source: "backend",
            errorType: "AuthError",
            normalizedMessage: "pre-auth",
            sampleMessage: "pre-auth",
            route: "/api/auth/login",
            releaseVersion: "v1.0.0",
            affectedRoles: ["anonymous"],
            status: "open",
            occurrenceCount: 1,
            firstSeenAt: "2026-12-27T00:00:00Z",
            lastSeenAt: "2026-12-27T00:00:00Z",
          },
        ],
        true,
      ),
    ).toBe("system");

    // 有绑定学校的管理员默认展示 school
    expect(resolveObservabilityDisplayScope(undefined, undefined, [], true)).toBe("school");

    // 403 SCHOOL_SCOPE_REQUIRED 判定
    expect(isSchoolScopeRequiredError(new Error("SCHOOL_SCOPE_REQUIRED"))).toBe(true);
    expect(isSchoolScopeRequiredError(new Error("当前账号未绑定所属学校"))).toBe(true);
    expect(isSchoolScopeRequiredError(new Error("network timeout"))).toBe(false);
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

  it("拦截恶意 sources 路径遍历（../ 与绝对路径），绝不读取 repoRoot 外文件", async () => {
    const mod = (await import(
      pathToFileURL(resolve(ROOT, "scripts/symbolicate-stack.mjs")).href
    )) as SymbolicateModule;
    const { resolveSafeSourcePath, symbolicateStack } = mod;

    const tmpRoot = mkdtempSync(path.join(tmpdir(), "trieduos-sym-traversal-"));
    try {
      const repoRoot = path.join(tmpRoot, "repo");
      const release = "rel_sec_1";
      const mapsDir = path.join(repoRoot, "dist", "sourcemaps");
      const assetsMapDir = path.join(mapsDir, release, "assets");
      mkdirSync(assetsMapDir, { recursive: true });

      // 在 repoRoot 外部创建敏感文件，验证无法通过 ../ 或绝对路径读取
      const outsideSecret = path.join(tmpRoot, "outside-secret.txt");
      writeFileSync(outsideSecret, "TOP_SECRET_LINE_1\nTOP_SECRET_LINE_2\n", "utf8");

      expect(resolveSafeSourcePath(repoRoot, "src/../../../../etc/passwd")).toBeNull();
      expect(resolveSafeSourcePath(repoRoot, "/etc/passwd")).toBeNull();
      expect(resolveSafeSourcePath(repoRoot, "../outside-secret.txt")).toBeNull();
      expect(resolveSafeSourcePath(repoRoot, outsideSecret)).toBeNull();

      const maliciousMap = {
        version: 3,
        file: "evil-1.js",
        sources: ["src/../../../../etc/passwd", "/etc/passwd", "../outside-secret.txt"],
        names: ["leak"],
        // line 1 col 0 -> source 0, origLine 0, origCol 0, name 0 (AAAAA)
        // line 2 col 0 -> source +1 (1), origLine 0, origCol 0, name 0 (ACAAA)
        // line 3 col 0 -> source +1 (2), origLine 0, origCol 0, name 0 (ACAAA)
        mappings: "AAAAA;ACAAA;ACAAA",
      };
      writeFileSync(
        path.join(assetsMapDir, "evil-1.js.map"),
        JSON.stringify(maliciousMap),
        "utf8",
      );

      const result = symbolicateStack({
        stack: [
          "Error: traversal probe",
          "    at a (https://trieduos.example.com/assets/evil-1.js:1:1)",
          "    at b (https://trieduos.example.com/assets/evil-1.js:2:1)",
          "    at c (https://trieduos.example.com/assets/evil-1.js:3:1)",
        ].join("\n"),
        mapsDir,
        release,
        repoRoot,
        contextLines: 2,
      });

      expect(result.frames).toHaveLength(4);
      for (const frame of result.frames.slice(1)) {
        expect(frame.symbolicated).toBe(true);
        expect(frame.context).toBeNull();
      }
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("单个损坏 .map 文件触发单帧优雅降级，不阻断同一堆栈中其余有效帧的还原", async () => {
    const mod = (await import(
      pathToFileURL(resolve(ROOT, "scripts/symbolicate-stack.mjs")).href
    )) as SymbolicateModule;
    const { symbolicateStack } = mod;

    const tmpRoot = mkdtempSync(path.join(tmpdir(), "trieduos-sym-corrupt-"));
    try {
      const release = "rel_corrupt_1";
      const mapsDir = path.join(tmpRoot, "dist", "sourcemaps");
      const assetsMapDir = path.join(mapsDir, release, "assets");
      const srcDir = path.join(tmpRoot, "src", "client");
      mkdirSync(assetsMapDir, { recursive: true });
      mkdirSync(srcDir, { recursive: true });

      writeFileSync(path.join(srcDir, "Healthy.tsx"), "export const ok = true;\n", "utf8");

      // 写入损坏 JSON 的 .map 文件
      writeFileSync(path.join(assetsMapDir, "broken-1.js.map"), "{not-valid-json", "utf8");
      // 写入合法的 .map 文件
      writeFileSync(
        path.join(assetsMapDir, "healthy-2.js.map"),
        JSON.stringify({
          version: 3,
          file: "healthy-2.js",
          sources: ["../../../src/client/Healthy.tsx"],
          names: ["ok"],
          mappings: "AAAAA",
        }),
        "utf8",
      );

      const result = symbolicateStack({
        stack: [
          "Error: mixed stack",
          "    at x (https://trieduos.example.com/assets/broken-1.js:1:1)",
          "    at y (https://trieduos.example.com/assets/healthy-2.js:1:1)",
        ].join("\n"),
        mapsDir,
        release,
        repoRoot: tmpRoot,
        contextLines: 1,
      });

      expect(result.frames).toHaveLength(3);
      expect(result.frames[1].symbolicated).toBe(false);
      expect(result.frames[1].reason).toBe("sourcemap_parse_error");
      expect(result.frames[2].symbolicated).toBe(true);
      expect(result.frames[2].original).toEqual({
        source: "src/client/Healthy.tsx",
        line: 1,
        column: 1,
        name: "ok",
      });
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it("拒绝 --release 路径穿越、绝对路径、驱动器前缀、空字节及越界符号链接，并安全跳过符号链接逃逸与环路", async () => {
    const mod = (await import(
      pathToFileURL(resolve(ROOT, "scripts/symbolicate-stack.mjs")).href
    )) as SymbolicateModule & {
      indexSourceMaps: (rootDir: string) => {
        byRelPath: Map<string, string>;
        byBaseName: Map<string, string>;
      };
    };
    const { indexSourceMaps, symbolicateStack } = mod;

    const tmpRoot = mkdtempSync(path.join(tmpdir(), "trieduos-sym-boundary-"));
    try {
      const mapsDir = path.join(tmpRoot, "dist", "sourcemaps");
      const releaseDir = path.join(mapsDir, "v1.0.0");
      const assetsDir = path.join(releaseDir, "assets");
      const outsideDir = path.join(tmpRoot, "outside");
      mkdirSync(assetsDir, { recursive: true });
      mkdirSync(outsideDir, { recursive: true });

      writeFileSync(
        path.join(outsideDir, "secret.js.map"),
        JSON.stringify({ version: 3, file: "secret.js", sources: ["secret.ts"], names: [], mappings: "AAAA" }),
        "utf8",
      );
      writeFileSync(
        path.join(assetsDir, "safe.js.map"),
        JSON.stringify({ version: 3, file: "safe.js", sources: ["safe.ts"], names: [], mappings: "AAAA" }),
        "utf8",
      );

      // 1. 拒绝 --release 目录穿越、绝对路径、Windows 驱动器前缀与空字节
      for (const badRelease of ["../../etc", "../outside", "/tmp/x", "C:\\Windows", "v1.0.0\0evil"]) {
        expect(() =>
          symbolicateStack({
            stack: "Error: probe\n    at a (https://edu.example.com/assets/safe.js:1:1)",
            mapsDir,
            release: badRelease,
          }),
        ).toThrow(/Invalid --release/);
      }

      // 2. 拒绝指向 mapsDir 外部的符号链接 release 目录
      const escapedReleaseLink = path.join(mapsDir, "rel_escaped");
      symlinkSync(outsideDir, escapedReleaseLink);
      expect(() =>
        symbolicateStack({
          stack: "Error: probe\n    at a (https://edu.example.com/assets/secret.js:1:1)",
          mapsDir,
          release: "rel_escaped",
        }),
      ).toThrow(/escapes mapsDir/);

      // 3. indexSourceMaps 安全跳过指向 rootDir 外部的符号链接文件/目录与目录符号链接环路
      symlinkSync(path.join(outsideDir, "secret.js.map"), path.join(assetsDir, "escape-file.js.map"));
      symlinkSync(outsideDir, path.join(assetsDir, "escape-dir"));
      symlinkSync(releaseDir, path.join(assetsDir, "loop-back"));

      const indexed = indexSourceMaps(releaseDir);
      expect(indexed.byBaseName.has("safe.js.map")).toBe(true);
      expect(indexed.byBaseName.has("escape-file.js.map")).toBe(false);
      expect(indexed.byBaseName.has("secret.js.map")).toBe(false);
      expect(indexed.byRelPath.size).toBe(1);
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
