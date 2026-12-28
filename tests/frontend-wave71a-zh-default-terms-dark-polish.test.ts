import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { detectInitialLocale } from "../src/client/i18n/context";
import { zhCN } from "../src/client/i18n/dictionaries/zh-CN";
import {
  coarserTicks,
  integerTicksIn,
  niceIntegerScale,
} from "../src/client/lib/ink/charts/chart-scale";
import { yScaleFor } from "../src/client/lib/ink/charts/chart-data";
import { buildXYRows } from "../src/client/lib/ink/charts/chart-build";
import { sealArt } from "../src/client/lib/ink/recipes/seal-ink";
import { stamp } from "../src/client/lib/ink/art/rubber-stamp";

const CLIENT_ROOT = path.resolve(__dirname, "../src/client");

function readClient(relPath: string): string {
  return fs.readFileSync(path.join(CLIENT_ROOT, relPath), "utf8");
}

function createMemoryStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(key: string) {
      return store.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(key: string) {
      store.delete(key);
    },
    setItem(key: string, value: string) {
      store.set(key, value);
    },
  };
}

describe("Wave 71A：简体中文默认语言、K12 术语治理与暗黑模式视觉打磨", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe("1. 默认简体中文与显式语言切换入口", () => {
    it("英文浏览器且无历史偏好时默认返回 zh-CN，已保存偏好时尊重 localStorage", () => {
      const storage = createMemoryStorage();
      vi.stubGlobal("window", { localStorage: storage });
      vi.stubGlobal("localStorage", storage);
      vi.stubGlobal("navigator", { language: "en-US" });

      expect(detectInitialLocale()).toBe("zh-CN");

      storage.setItem("trieduos.locale", "en");
      expect(detectInitialLocale()).toBe("en");

      storage.setItem("trieduos.locale", "zh-CN");
      expect(detectInitialLocale()).toBe("zh-CN");

      storage.setItem("trieduos.locale", "fr-FR");
      expect(detectInitialLocale()).toBe("zh-CN");
    });

    it("AuthScreen、AppShell 顶栏与 ShellCommandPalette 均提供显式简体中文/English (Beta) 切换入口", () => {
      const authSrc = readClient("features/auth/AuthScreen.tsx");
      expect(authSrc).toContain('data-testid="auth-locale-trigger"');
      expect(authSrc).toContain('data-testid="auth-locale-zh"');
      expect(authSrc).toContain('data-testid="auth-locale-en"');
      expect(authSrc).toContain("English（Beta 实验版）");

      const shellSrc = readClient("features/shell/AppShell.tsx");
      expect(shellSrc).toContain('data-testid="app-shell-locale-trigger"');
      expect(shellSrc).toContain('data-testid="app-shell-locale-zh"');
      expect(shellSrc).toContain('data-testid="app-shell-locale-en"');
      expect(shellSrc).toContain("English（Beta 实验版）");

      const paletteSrc = readClient("features/shell/ShellCommandPalette.tsx");
      expect(paletteSrc).toContain('data-testid="command-palette-locale-zh"');
      expect(paletteSrc).toContain('data-testid="command-palette-locale-en"');
      expect(paletteSrc).toContain("English（Beta 实验版）");
    });
  });

  describe("2. K12 术语治理、角色隔离与基础 UI 无障碍标签汉化", () => {
    it("中文词典与核心视图清除英文枚举后缀与工程术语，保留底层协议错误码", () => {
      expect(zhCN.staffOnboarding.statusActive).toBe("在职");
      expect(zhCN.staffOnboarding.statusUnclaimed).toBe("待激活");
      expect(zhCN.staffOnboarding.statusInactive).toBe("已离职停用");
      expect(zhCN.staffOnboarding.statusSuspended).toBe("已暂停");

      const authSrc = readClient("features/auth/AuthScreen.tsx");
      expect(authSrc).not.toContain('text="LOOSELEAF"');
      expect(authSrc).toContain("活页纸墨");
      expect(authSrc).not.toContain("SANDBOX_READ_ONLY");

      const shellSrc = readClient("features/shell/AppShell.tsx");
      expect(shellSrc).not.toContain("原版 Looseleaf");
      expect(shellSrc).not.toContain("role.toUpperCase()");
      expect(shellSrc).toContain("ROLE_LABELS[role]");
      expect(shellSrc).toContain("个人模型密钥与配额");

      const personalAiSrc = readClient("features/shell/PersonalAISettingsDialog.tsx");
      expect(personalAiSrc).not.toContain("BYOK LOCAL");
      expect(personalAiSrc).toContain("本地密钥");
      expect(personalAiSrc).not.toContain("SANDBOX_READ_ONLY");

      const textbookSrc = readClient("features/student/CustomTextbookWizardDialog.tsx");
      expect(textbookSrc).not.toContain("RAG 索引");
      expect(textbookSrc).toContain("章节知识检索");

      const assistantSrc = readClient("features/agent/GlobalPersonalAssistant.tsx");
      expect(assistantSrc).not.toContain('"EXAM LOCK"');
      expect(assistantSrc).toContain("测验锁定中");
      expect(assistantSrc).toContain("向助教提问，输入 / 调用模板...");
      // 底层协议码必须保留
      expect(assistantSrc).toContain('code: "SANDBOX_READ_ONLY"');
      expect(assistantSrc).toContain('code === "BYOK_REQUIRED"');

      const sseSrc = readClient("core/sse.ts");
      expect(sseSrc).toContain('headers["X-AI-BYOK"] = "1"');
    });

    it("ShellCommandPalette 对学生与家长彻底隐藏个人模型密钥入口", () => {
      const paletteSrc = readClient("features/shell/ShellCommandPalette.tsx");
      expect(paletteSrc).toContain("userRole?:");
      expect(paletteSrc).toContain("canConfigurePersonalModelKey");
      expect(paletteSrc).toContain('role === "teacher" || userRole === "admin"');
      expect(paletteSrc).toContain("个人模型密钥与配额");
      expect(paletteSrc).not.toContain("BYOK");
    });

    it("Dialog 与 PromptInput 基础组件通过 useI18n 汉化默认标签与 aria-label", () => {
      const dialogSrc = readClient("components/ui/dialog.tsx");
      expect(dialogSrc).toContain("useI18n");
      expect(dialogSrc).toContain("关闭");

      const promptInputSrc = readClient("components/ui/prompt-input.tsx");
      expect(promptInputSrc).toContain("useI18n");
      expect(promptInputSrc).toContain("发送消息");
      expect(promptInputSrc).toContain("停止生成");
      expect(promptInputSrc).toContain("快捷建议");
    });
  });

  describe("3. 暗黑模式语义 Token、印章对比度与图表/表单细节打磨", () => {
    it("清除硬编码 text-emerald-700 / text-amber-700，改用双主题语义 Token", () => {
      for (const file of [
        "features/agent/AgentHitlActionCard.tsx",
        "features/teacher/SchoolStaffManagementPanel.tsx",
        "features/shared/PrintableWorksheetDialog.tsx",
      ]) {
        const src = readClient(file);
        expect(src, `${file} 不应包含硬编码 text-emerald-700`).not.toContain("text-emerald-700");
        expect(src, `${file} 不应包含硬编码 text-amber-700`).not.toContain("text-amber-700");
      }
    });

    it("Seal 与 Stamp 支持中文 SVG 文本回退并在饱和底色下自动选用 paper 高对比度前景色", () => {
      const sealRes = sealArt(
        { variant: "scallop", tone: "ink-you", text: "答疑" },
        60,
        "wave71a-seal-test",
      );
      expect(sealRes.svg).toContain(">答疑</text>");
      expect(sealRes.svg).toContain("var(--ll-paper)");

      const waxRes = sealArt(
        { variant: "wax", tone: "red", text: "温暖" },
        60,
        "wave71a-wax-test",
      );
      expect(waxRes.svg).toContain(">温暖</text>");
      expect(waxRes.svg).toContain("var(--ll-paper)");

      const stampRes = stamp("活页纸墨", "rect", {
        w: 88,
        h: 26,
        ink: "ink-you",
        seed: "wave71a-stamp-test",
      });
      expect(stampRes.svg).toContain(">活页纸墨</text>");

      const tutorSrc = readClient("features/student/StudentTutorView.tsx");
      expect(tutorSrc).toContain('text="答疑"');
      expect(tutorSrc).not.toContain('text="Q&A"');

      const parentOverviewSrc = readClient("features/parent/ParentOverviewView.tsx");
      expect(parentOverviewSrc).toContain('text="温暖"');
      expect(parentOverviewSrc).not.toContain('text="WARM"');
      expect(parentOverviewSrc).not.toContain('text="WARM HUB"');
    });

    it("BarChart 支持 integerAxis，小样本人数分布 Y 轴刻度严格为整数（不出现 0.5）", () => {
      for (const maxVal of [0, 1, 2, 3, 4, 7, 15]) {
        const sc = niceIntegerScale(0, maxVal, 5);
        expect(Number.isInteger(sc.step) && sc.step >= 1).toBe(true);
        expect(sc.ticks.every((t) => Number.isInteger(t))).toBe(true);

        const ticks = integerTicksIn(0, Math.max(1, maxVal), 5);
        expect(ticks.every((t) => Number.isInteger(t))).toBe(true);

        const alt = coarserTicks(0, Math.max(1, maxVal), sc.ticks, true);
        for (const group of alt) {
          expect(group.every((t) => Number.isInteger(t))).toBe(true);
        }
      }

      const yScale = yScaleFor(
        [
          {
            key: "count",
            name: "人数",
            slot: 0,
            kind: "bar",
            pattern: "solid",
            marker: "circle",
            dash: "solid",
            values: [0, 1, 2, 1, 0],
          },
        ],
        { n: 5, stacked: false, zero: true, integerAxis: true },
      );
      expect(yScale.yTicks.every((t) => Number.isInteger(t.v))).toBe(true);
      expect(yScale.yTicks.some((t) => t.label.includes("."))).toBe(false);
      for (const alt of yScale.yTicksAlt) {
        expect(alt.every((t) => Number.isInteger(t.v))).toBe(true);
      }

      const built = buildXYRows({
        rows: [
          { band: "90-100", count: 2 },
          { band: "80-89", count: 1 },
          { band: "70-79", count: 0 },
        ],
        xKey: "band",
        series: [{ key: "count", name: "人数" }],
        kind: "bar",
        integerAxis: true,
      });
      expect(built.spec.yTicks.every((t) => Number.isInteger(t.v))).toBe(true);
      expect(built.spec.yTicks.map((t) => t.label)).not.toContain("0.5");

      const gradebookSrc = readClient("features/teacher/TeacherGradebookView.tsx");
      expect(gradebookSrc).toContain("integerAxis");
    });

    it("TeacherAssignmentsView 截止时间表单项占满两列避免 datetime-local 截断", () => {
      const assignmentsSrc = readClient("features/teacher/TeacherAssignmentsView.tsx");
      expect(assignmentsSrc).toContain('type="datetime-local"');
      expect(assignmentsSrc).toContain("sm:col-span-2");
    });
  });
});
