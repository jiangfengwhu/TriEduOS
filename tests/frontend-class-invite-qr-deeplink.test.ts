import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildClassInviteUrl,
  clearPendingCodeFromBrowser,
  PENDING_JOIN_CODE_KEY,
  readPendingJoinCodeFromStorage,
} from "../src/client/lib/invite-codes";
import { resolveAuthEntryDeepLink } from "../src/client/features/auth/auth-deeplinks";
import { generateQrSvgData } from "../src/client/lib/qrcode";

const {
  mockJoinClassByCode,
  mockToastSuccess,
  mockToastError,
  sandboxState,
  mockGuardWrite,
} = vi.hoisted(() => ({
  mockJoinClassByCode: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
  sandboxState: { isSandbox: false },
  mockGuardWrite: vi.fn(() => true),
}));

vi.mock("@/api", async () => {
  const actual = await vi.importActual<typeof import("@/api")>("@/api");
  return {
    ...actual,
    joinClassByCode: (...args: unknown[]) => mockJoinClassByCode(...args),
  };
});

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
    warning: vi.fn(),
    info: vi.fn(),
  },
}));

vi.mock("@/features/shared/workbench-primitives", async () => {
  const actual = await vi.importActual<typeof import("@/features/shared/workbench-primitives")>(
    "@/features/shared/workbench-primitives",
  );
  return {
    ...actual,
    useRoleSandboxWriteGuard: () => ({
      isSandbox: sandboxState.isSandbox,
      guardWrite: mockGuardWrite,
    }),
  };
});

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children?: ReactNode }) =>
    open ? createElement("div", { "data-testid": "mock-dialog-root" }, children) : null,
  DialogContent: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) =>
    createElement("div", props, children),
  DialogHeader: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
  DialogTitle: ({ children }: { children?: ReactNode }) => createElement("h2", null, children),
  DialogDescription: ({ children }: { children?: ReactNode }) => createElement("p", null, children),
  DialogFooter: ({ children }: { children?: ReactNode }) => createElement("div", null, children),
}));

vi.mock("@/components/ui/button", () => ({
  Button: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) =>
    createElement("button", props, children),
}));

vi.mock("@/components/ui/input", () => ({
  Input: (props: Record<string, unknown>) => createElement("input", props),
}));

vi.mock("@/components/ui/label", () => ({
  Label: ({ children, ...props }: { children?: ReactNode; [key: string]: unknown }) =>
    createElement("label", props, children),
}));

import { JoinClassDialog } from "../src/client/features/student/shared";

const ROOT = process.cwd();

function readClientFile(rel: string): string {
  return readFileSync(resolve(ROOT, "src/client", rel), "utf8");
}

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => (map.has(key) ? map.get(key)! : null),
    key: (index: number) => Array.from(map.keys())[index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, String(value));
    },
  };
}

describe("班级邀请二维码深链与自动弹窗入班", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    vi.clearAllMocks();
    sandboxState.isSandbox = false;
    mockGuardWrite.mockReturnValue(true);
  });

  afterEach(() => {
    if (originalWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  describe("1. invite-codes 统一入班链接与浏览器暂存工具", () => {
    it("buildClassInviteUrl 规范化域名与大写邀请码，仅编码公开班级邀请码", () => {
      expect(buildClassInviteUrl("https://eduos.297782.xyz/", " math9a ")).toBe(
        "https://eduos.297782.xyz/?joinCode=MATH9A",
      );
      expect(buildClassInviteUrl("https://eduos.297782.xyz///", "8f2k9p")).toBe(
        "https://eduos.297782.xyz/?joinCode=8F2K9P",
      );
      expect(buildClassInviteUrl("https://eduos.297782.xyz/", "   ")).toBe(
        "https://eduos.297782.xyz",
      );
      expect(buildClassInviteUrl("", "")).toBe("/");

      // 二维码编码完整入班链接可正常生成矢量路径，且与裸邀请码矩阵不同
      const url = buildClassInviteUrl("https://eduos.297782.xyz", "MATH9A");
      const urlQr = generateQrSvgData(url, 2);
      const rawQr = generateQrSvgData("MATH9A", 2);
      expect(urlQr.size).toBeGreaterThan(rawQr.size);
      expect(urlQr.pathD.length).toBeGreaterThan(0);
    });

    it("readPendingJoinCodeFromStorage 从纯 ?joinCode 写入 sessionStorage，且不破坏 ?tab=claim 新生认领", () => {
      const storage = createMemoryStorage();
      let currentHref = "https://eduos.297782.xyz/?joinCode=math9a";
      const replaceState = vi.fn((_state: unknown, _title: string, nextUrl?: string | URL | null) => {
        if (typeof nextUrl === "string") {
          currentHref = nextUrl;
        }
      });

      Object.defineProperty(globalThis, "window", {
        value: {
          get location() {
            const u = new URL(currentHref);
            return {
              href: u.href,
              origin: u.origin,
              pathname: u.pathname,
              search: u.search,
              hash: u.hash,
            };
          },
          sessionStorage: storage,
          history: { replaceState },
        },
        configurable: true,
        writable: true,
      });

      // 1) 从 URL 读取并持久化到 sessionStorage
      expect(readPendingJoinCodeFromStorage()).toBe("MATH9A");
      expect(storage.getItem(PENDING_JOIN_CODE_KEY)).toBe("MATH9A");

      // 2) 地址栏无参数时可从 sessionStorage 恢复
      currentHref = "https://eduos.297782.xyz/#/student/overview";
      expect(readPendingJoinCodeFromStorage()).toBe("MATH9A");

      // 3) 清理后同时移除 sessionStorage 与 URL 中的 joinCode
      currentHref = "https://eduos.297782.xyz/?joinCode=MATH9A&keep=1#/student/overview";
      clearPendingCodeFromBrowser("join");
      expect(storage.getItem(PENDING_JOIN_CODE_KEY)).toBeNull();
      expect(replaceState).toHaveBeenCalledTimes(1);
      expect(currentHref).not.toContain("joinCode=");
      expect(currentHref).toContain("keep=1");

      // 4) 新生认领深链 (?tab=claim&joinCode=CLS1&studentNo=202501) 不写入 PENDING_JOIN_CODE_KEY
      currentHref = "https://eduos.297782.xyz/?tab=claim&joinCode=CLS1&studentNo=202501";
      expect(readPendingJoinCodeFromStorage()).toBeNull();
      expect(storage.getItem(PENDING_JOIN_CODE_KEY)).toBeNull();
    });
  });

  describe("2. auth-deeplinks 优先级与未登录暂存衔接", () => {
    it("严格保持 activate > reset > claim > class-join > parent-link 优先级", () => {
      // 纯 ?joinCode=... 解析为 class-join
      const directJoin = resolveAuthEntryDeepLink({
        href: "https://eduos.297782.xyz/?joinCode=math9a",
        search: "?joinCode=math9a",
        hash: "",
      });
      expect(directJoin).toEqual({
        kind: "class-join",
        joinCode: "MATH9A",
      });

      // 从 sessionStorage 恢复 class-join
      const storedJoin = resolveAuthEntryDeepLink(
        {
          href: "https://eduos.297782.xyz/",
          search: "",
          hash: "",
        },
        null,
        "cls-888",
      );
      expect(storedJoin).toEqual({
        kind: "class-join",
        joinCode: "CLS-888",
      });

      // ?tab=claim&joinCode=... 仍严格优先走新生认领 claim
      const claimWins = resolveAuthEntryDeepLink(
        {
          href: "https://eduos.297782.xyz/?tab=claim&joinCode=CLS-01&studentNo=202501",
          search: "?tab=claim&joinCode=CLS-01&studentNo=202501",
          hash: "",
        },
        null,
        "OTHER-CODE",
      );
      expect(claimWins).toEqual({
        kind: "claim",
        joinCode: "CLS-01",
        studentNo: "202501",
      });

      // 无 joinCode 时家长绑定码仍正常生效
      const parentWins = resolveAuthEntryDeepLink(
        {
          href: "https://eduos.297782.xyz/",
          search: "",
          hash: "",
        },
        "fam-999",
        null,
      );
      expect(parentWins).toEqual({
        kind: "parent-link",
        linkCode: "FAM-999",
      });
    });
  });

  describe("3. JoinClassDialog 支持 initialCode 预填与沙盒保护", () => {
    it("传入 initialCode 时自动大写预填邀请码，手动模式保持空白且沙盒只读提示生效", () => {
      const prefilledHtml = renderToStaticMarkup(
        createElement(JoinClassDialog, {
          open: true,
          onOpenChange: () => {},
          initialCode: " math9a ",
        }),
      );
      expect(prefilledHtml).toContain('data-testid="student-join-class-dialog"');
      expect(prefilledHtml).toContain('value="MATH9A"');

      const manualHtml = renderToStaticMarkup(
        createElement(JoinClassDialog, {
          open: true,
          onOpenChange: () => {},
        }),
      );
      expect(manualHtml).toContain('value=""');

      sandboxState.isSandbox = true;
      const sandboxHtml = renderToStaticMarkup(
        createElement(JoinClassDialog, {
          open: true,
          onOpenChange: () => {},
          initialCode: "MATH9A",
        }),
      );
      expect(sandboxHtml).toContain("只读沙盒模式");
      expect(sandboxHtml).toContain('value="MATH9A"');
    });
  });

  describe("4. 教师端、学生端与非学生角色工作台集成护栏", () => {
    it("TeacherClassesView 将完整邀请链接编码进二维码，提供复制邀请链接按钮与居中放大投影弹窗", () => {
      const src = readClientFile("features/teacher/TeacherClassesView.tsx");
      expect(src).toContain("buildClassInviteUrl");
      expect(src).toContain("generateQrSvgData(inviteShareUrl, 2)");
      expect(src).toContain('data-testid="copy-class-invite-link-btn"');
      expect(src).toContain("复制邀请链接");
      expect(src).toContain('data-testid="expand-class-invite-qr-btn"');
      expect(src).toContain('data-testid="class-invite-qr-dialog"');
      // 保留原有按钮
      expect(src).toContain("复制邀请码");
      expect(src).toContain("重置新码");
    });

    it("StudentWorkbench 挂载读取暂存/地址栏邀请码，examLocked 时暂缓，确认/取消后清理", () => {
      const src = readClientFile("features/workspaces/StudentWorkbench.tsx");
      expect(src).toContain("readPendingJoinCodeFromStorage");
      expect(src).toContain("clearPendingCodeFromBrowser(\"join\")");
      expect(src).toContain("if (!pendingJoinCode || examLocked) return;");
      expect(src).toContain("initialCode={pendingJoinCode}");
    });

    it("AuthScreen 暂存纯 joinCode 并展示提示条，App.tsx 对非学生角色给出顶部温和提示并清理参数", () => {
      const authSrc = readClientFile("features/auth/AuthScreen.tsx");
      expect(authSrc).toContain("readPendingJoinCodeFromStorage");
      expect(authSrc).toContain('entry.kind === "class-join"');
      expect(authSrc).toContain('data-testid="auth-class-join-banner"');

      const appSrc = readClientFile("App.tsx");
      expect(appSrc).toContain("readPendingJoinCodeFromStorage");
      expect(appSrc).toContain('clearPendingCodeFromBrowser("join")');
      expect(appSrc).toContain('data-testid="non-student-join-link-notice"');
    });
  });
});
