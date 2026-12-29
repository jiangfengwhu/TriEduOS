import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
  AgentResultCard,
  AgentResultCardAction,
  TutorMessageItem,
  TutorSessionItem,
} from "@shared/types";

const {
  mockListTutorSessions,
  mockFetchTutorSessionDetail,
  mockCreateTutorSession,
  mockDeleteTutorSession,
  mockStreamTutorMessage,
  mockCreateStudentMistake,
  mockToastSuccess,
  mockToastError,
  mockToastWarning,
  mockGuardWrite,
} = vi.hoisted(() => ({
  mockListTutorSessions: vi.fn(),
  mockFetchTutorSessionDetail: vi.fn(),
  mockCreateTutorSession: vi.fn(),
  mockDeleteTutorSession: vi.fn(),
  mockStreamTutorMessage: vi.fn(),
  mockCreateStudentMistake: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
  mockToastWarning: vi.fn(),
  mockGuardWrite: vi.fn(() => true),
}));

vi.mock("@/api", () => ({
  listTutorSessions: mockListTutorSessions,
  fetchTutorSessionDetail: mockFetchTutorSessionDetail,
  createTutorSession: mockCreateTutorSession,
  deleteTutorSession: mockDeleteTutorSession,
  streamTutorMessage: mockStreamTutorMessage,
  createStudentMistake: mockCreateStudentMistake,
  joinClassByCode: vi.fn(),
  listAgentPendingActionsApi: vi.fn(),
  listAgentRunsApi: vi.fn(),
}));

vi.mock("@/components/ui/sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
    warning: mockToastWarning,
  },
}));

vi.mock("@/features/shared/workbench-primitives", async () => {
  const actual = await vi.importActual<typeof import("@/features/shared/workbench-primitives")>(
    "@/features/shared/workbench-primitives",
  );
  return {
    ...actual,
    useRoleSandboxWriteGuard: () => ({
      isSandbox: false,
      guardWrite: mockGuardWrite,
    }),
  };
});

import { shouldPersistCardActionLock } from "@/features/agent/AgentCardRegistry";
import {
  OPEN_GLOBAL_ASSISTANT_EVENT,
  type OpenGlobalAssistantOptions,
} from "@/features/agent/GlobalAssistantContext";
import { useStudentSocraticTutor } from "@/features/agent/useStudentSocraticTutor";
import { handleStudentAgentCardAction } from "@/features/student/shared";
import { hasWorkspaceActionContextPayload } from "@/lib/agent-store";

function makeCard(): AgentResultCard {
  return {
    cardId: "card_stu_test",
    title: "学生学习卡片",
    summary: "测试卡片",
  };
}

function makeSession(overrides: Partial<TutorSessionItem> = {}): TutorSessionItem {
  return {
    id: "sess_1",
    studentUserId: "stu_1",
    title: "二元一次方程组导学",
    subject: "数学",
    classId: null,
    assignmentId: null,
    mistakeId: null,
    knowledgePoint: "二元一次方程组",
    locale: "zh-CN",
    aiProvider: null,
    aiModel: null,
    messageCount: 2,
    createdAt: "2026-12-29T08:00:00Z",
    updatedAt: "2026-12-29T08:05:00Z",
    ...overrides,
  };
}

function makeMessage(overrides: Partial<TutorMessageItem> = {}): TutorMessageItem {
  return {
    id: "msg_1",
    sessionId: "sess_1",
    role: "assistant",
    content: "我们先来观察两个方程中未知数的系数，看看消去哪个未知数更方便？",
    hintLevel: 0,
    aiProvider: null,
    aiModel: null,
    createdAt: "2026-12-29T08:01:00Z",
    ...overrides,
  };
}

class MiniNode {
  nodeType: number;
  parentNode: MiniNode | null = null;
  childNodes: MiniNode[] = [];
  ownerDocument: MiniDocument;

  constructor(nodeType: number, ownerDocument: MiniDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
  }

  get firstChild(): MiniNode | null {
    return this.childNodes[0] ?? null;
  }

  appendChild<T extends MiniNode>(child: T): T {
    child.parentNode = this;
    this.childNodes.push(child);
    return child;
  }

  removeChild<T extends MiniNode>(child: T): T {
    const idx = this.childNodes.indexOf(child);
    if (idx >= 0) this.childNodes.splice(idx, 1);
    child.parentNode = null;
    return child;
  }

  insertBefore<T extends MiniNode>(child: T, ref: MiniNode | null): T {
    child.parentNode = this;
    const idx = ref ? this.childNodes.indexOf(ref) : -1;
    if (idx >= 0) {
      this.childNodes.splice(idx, 0, child);
    } else {
      this.childNodes.push(child);
    }
    return child;
  }
}

class MiniTextNode extends MiniNode {
  nodeValue: string;
  constructor(text: string, ownerDocument: MiniDocument) {
    super(3, ownerDocument);
    this.nodeValue = text;
  }
}

class MiniElement extends MiniNode {
  tagName: string;
  namespaceURI = "http://www.w3.org/1999/xhtml";
  style: Record<string, string> = {};
  attributes = new Map<string, string>();

  constructor(tagName: string, ownerDocument: MiniDocument) {
    super(1, ownerDocument);
    this.tagName = tagName.toUpperCase();
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, String(value));
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

class MiniDocument {
  nodeType = 9;
  documentElement: MiniElement;
  body: MiniElement;
  defaultView: unknown = null;

  constructor() {
    this.documentElement = new MiniElement("html", this);
    this.body = new MiniElement("body", this);
    this.documentElement.appendChild(this.body);
  }

  createElement(tag: string): MiniElement {
    return new MiniElement(tag, this);
  }

  createTextNode(text: string): MiniTextNode {
    return new MiniTextNode(text, this);
  }

  addEventListener(): void {}
  removeEventListener(): void {}
}

describe("学生端卡片导航别名、实体透传、苏格拉底会话恢复与可重复工具锁豁免", () => {
  describe("1. handleStudentAgentCardAction 与 CONTEXTUAL_NAV_PAYLOAD_KEYS", () => {
    it("兼容历史持久化 tab: 'homework' 别名跳转与 assignmentId 快捷直达", () => {
      const onNavigateTab = vi.fn();
      const onOpenAssignment = vi.fn();

      const navHomework: AgentResultCardAction = {
        id: "open-student-homework",
        label: "前往我的作业本",
        kind: "navigate",
        payload: { tab: "homework" },
      };
      expect(
        handleStudentAgentCardAction(makeCard(), navHomework, onNavigateTab, onOpenAssignment),
      ).toBe(true);
      expect(onNavigateTab).toHaveBeenCalledWith("assignments");
      expect(onOpenAssignment).not.toHaveBeenCalled();

      onNavigateTab.mockClear();
      const openLegacyHomeworkAsg: AgentResultCardAction = {
        id: "open-stu-asg-legacy",
        label: "去作答",
        kind: "navigate",
        payload: { tab: "homework", assignmentId: "asg_99" },
      };
      expect(
        handleStudentAgentCardAction(
          makeCard(),
          openLegacyHomeworkAsg,
          onNavigateTab,
          onOpenAssignment,
        ),
      ).toBe(true);
      expect(onOpenAssignment).toHaveBeenCalledWith("asg_99");
      expect(onNavigateTab).not.toHaveBeenCalled();
    });

    it("hasWorkspaceActionContextPayload 识别 mistakeId、practiceId、documentId、sessionId 并放行至统一桥接层", () => {
      expect(hasWorkspaceActionContextPayload({ tab: "mistakes", mistakeId: "mst_1" })).toBe(true);
      expect(hasWorkspaceActionContextPayload({ tab: "mistakes", practiceId: "prc_1" })).toBe(true);
      expect(hasWorkspaceActionContextPayload({ tab: "textbooks", documentId: "doc_1" })).toBe(true);
      expect(hasWorkspaceActionContextPayload({ tab: "ai-tutor", sessionId: "sess_1" })).toBe(true);

      const onNavigateTab = vi.fn();
      const onOpenAssignment = vi.fn();

      for (const payload of [
        { tab: "mistakes", mistakeId: "mst_1" },
        { tab: "mistakes", practiceId: "prc_1" },
        { tab: "textbooks", documentId: "doc_1" },
      ]) {
        const handled = handleStudentAgentCardAction(
          makeCard(),
          { id: "act_entity", label: "查看详情", kind: "navigate", payload },
          onNavigateTab,
          onOpenAssignment,
        );
        expect(handled).toBe(false);
      }
      expect(onNavigateTab).not.toHaveBeenCalled();
      expect(onOpenAssignment).not.toHaveBeenCalled();
    });

    it("拦截 tutor / ai-tutor 导航时透传 payload.sessionId 至 openGlobalAssistant", () => {
      const target = new EventTarget();
      vi.stubGlobal("window", target);
      const received: OpenGlobalAssistantOptions[] = [];
      target.addEventListener(OPEN_GLOBAL_ASSISTANT_EVENT, (ev: Event) => {
        received.push((ev as CustomEvent<OpenGlobalAssistantOptions>).detail);
      });

      const onNavigateTab = vi.fn();
      const handled = handleStudentAgentCardAction(
        makeCard(),
        {
          id: "open-socratic-session",
          label: "继续苏格拉底导学",
          kind: "navigate",
          payload: {
            tab: "ai-tutor",
            sessionId: "sess_resume_42",
            subject: "数学",
            knowledgePoint: "二元一次方程组",
          },
        },
        onNavigateTab,
      );

      vi.unstubAllGlobals();

      expect(handled).toBe(true);
      expect(onNavigateTab).not.toHaveBeenCalled();
      expect(received).toHaveLength(1);
      expect(received[0]?.mode).toBe("socratic");
      expect(received[0]?.sessionId).toBe("sess_resume_42");
      expect(received[0]?.tutorContext?.subject).toBe("数学");
      expect(received[0]?.tutorContext?.knowledgePoint).toBe("二元一次方程组");
    });
  });

  describe("2. shouldPersistCardActionLock 可重复教学工具豁免与写操作保护", () => {
    it("对 generate_weak_point_practice 与 start_or_resume_socratic_tutor 以及显式 repeatable 标记豁免持久锁", () => {
      const practiceAction: AgentResultCardAction = {
        id: "kg-drill-practice",
        label: "一键练题",
        kind: "invoke_tool",
        payload: { toolName: "generate_weak_point_practice", args: { questionCount: 3 } },
      };
      const tutorAction: AgentResultCardAction = {
        id: "kg-drill-tutor",
        label: "苏格拉底辅导",
        kind: "invoke_tool",
        payload: { toolName: "start_or_resume_socratic_tutor", args: { subject: "数学" } },
      };
      const explicitLockPolicy: AgentResultCardAction = {
        id: "custom-repeatable-1",
        label: "再生成一次",
        kind: "invoke_tool",
        payload: { toolName: "custom_student_helper", lockPolicy: "repeatable" },
      };
      const explicitRepeatableBool: AgentResultCardAction = {
        id: "custom-repeatable-2",
        label: "重新生成",
        kind: "invoke_tool",
        payload: { toolName: "custom_student_helper", repeatable: true },
      };

      expect(shouldPersistCardActionLock(practiceAction)).toBe(false);
      expect(shouldPersistCardActionLock(tutorAction)).toBe(false);
      expect(shouldPersistCardActionLock(explicitLockPolicy)).toBe(false);
      expect(shouldPersistCardActionLock(explicitRepeatableBool)).toBe(false);
    });

    it("写操作与审批类工具继续保持持久化防重复锁定", () => {
      const writeActions: AgentResultCardAction[] = [
        {
          id: "approve-leave",
          label: "批准请假",
          kind: "invoke_tool",
          payload: { toolName: "review_leave_request" },
        },
        {
          id: "rate-mistake",
          label: "良好",
          kind: "invoke_tool",
          payload: { toolName: "schedule_mistake_review" },
        },
        {
          id: "create-asg",
          label: "布置作业",
          kind: "invoke_tool",
          payload: { toolName: "create_assignment" },
        },
      ];
      for (const action of writeActions) {
        expect(shouldPersistCardActionLock(action)).toBe(true);
      }
    });
  });

  describe("3. useStudentSocraticTutor 按 sessionId 恢复历史会话", () => {
    let container: MiniElement;
    let root: Root | null = null;

    beforeEach(() => {
      vi.clearAllMocks();
      const doc = new MiniDocument();
      class MiniIFrameElement extends MiniElement {}
      class MiniSVGElement extends MiniElement {}
      const win = new EventTarget() as EventTarget & Record<string, unknown>;
      win.document = doc;
      win.navigator = { userAgent: "vitest" };
      win.HTMLElement = MiniElement;
      win.Element = MiniElement;
      win.Node = MiniNode;
      win.HTMLIFrameElement = MiniIFrameElement;
      win.SVGElement = MiniSVGElement;
      doc.defaultView = win;
      vi.stubGlobal("window", win);
      vi.stubGlobal("document", doc);
      vi.stubGlobal("HTMLElement", MiniElement);
      vi.stubGlobal("Element", MiniElement);
      vi.stubGlobal("Node", MiniNode);
      vi.stubGlobal("HTMLIFrameElement", MiniIFrameElement);
      vi.stubGlobal("SVGElement", MiniSVGElement);
      vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
      container = doc.createElement("div");
      doc.body.appendChild(container);
      root = createRoot(container as unknown as Element);
    });

    afterEach(async () => {
      if (root) {
        await act(async () => {
          root?.unmount();
        });
        root = null;
      }
      vi.unstubAllGlobals();
    });

    it("applyLaunchContext 传入 sessionId 时优先恢复目标历史会话与消息，即使同时携带学科与知识点也不会清空 activeSession", async () => {
      const sessionA = makeSession({ id: "sess_a", title: "会话 A", subject: "物理", knowledgePoint: "欧姆定律" });
      const sessionB = makeSession({ id: "sess_b", title: "会话 B", subject: "数学", knowledgePoint: "二元一次方程组" });
      const messagesB = [
        makeMessage({ id: "m_b_1", sessionId: "sess_b", role: "user", content: "这题怎么消元？" }),
        makeMessage({ id: "m_b_2", sessionId: "sess_b", role: "assistant", content: "先比较 x 的系数。" }),
      ];

      mockListTutorSessions.mockResolvedValue({ sessions: [sessionA, sessionB] });
      mockFetchTutorSessionDetail.mockImplementation(async (id: string) => {
        if (id === "sess_b") {
          return { session: sessionB, messages: messagesB, scaffoldStage: "derive" };
        }
        return {
          session: sessionA,
          messages: [makeMessage({ id: "m_a_1", sessionId: "sess_a", content: "欧姆定律引导" })],
          scaffoldStage: "understand",
        };
      });

      const hookRef: { current: ReturnType<typeof useStudentSocraticTutor> | null } = {
        current: null,
      };
      function Harness() {
        hookRef.current = useStudentSocraticTutor({ enabled: true, examLocked: false });
        return createElement("div", null, hookRef.current.activeSession?.id ?? "none");
      }

      await act(async () => {
        root?.render(createElement(Harness));
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(hookRef.current?.activeSession?.id).toBe("sess_a");

      // 携带 sessionId + subject + knowledgePoint 恢复 sess_b
      await act(async () => {
        hookRef.current?.applyLaunchContext({
          sessionId: "sess_b",
          subject: "数学",
          knowledgePoint: "二元一次方程组",
        });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(mockFetchTutorSessionDetail).toHaveBeenCalledWith("sess_b");
      expect(hookRef.current?.activeSession?.id).toBe("sess_b");
      expect(hookRef.current?.messages).toHaveLength(2);
      expect(hookRef.current?.messages[1]?.content).toBe("先比较 x 的系数。");
      expect(hookRef.current?.scaffoldStage).toBe("derive");

      // 不带 sessionId 的显式上下文依然正常隔离清空 activeSession
      await act(async () => {
        hookRef.current?.applyLaunchContext({
          subject: "英语",
          knowledgePoint: "定语从句",
        });
        await Promise.resolve();
      });

      expect(hookRef.current?.activeSession).toBeNull();
      expect(hookRef.current?.messages).toHaveLength(0);
    });

    it("冷启动时先触发 sessionId 恢复再完成列表加载，不会被 list[0] 覆盖目标会话", async () => {
      const sessionLatest = makeSession({ id: "sess_latest", title: "最新会话" });
      const sessionTarget = makeSession({
        id: "sess_target",
        title: "目标续接会话",
        subject: "化学",
        knowledgePoint: "氧化还原反应",
      });
      const targetMessages = [
        makeMessage({ id: "m_t_1", sessionId: "sess_target", content: "标出各元素化合价变化。" }),
      ];

      let resolveList!: (val: { sessions: TutorSessionItem[] }) => void;
      mockListTutorSessions.mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveList = resolve;
          }),
      );
      mockFetchTutorSessionDetail.mockResolvedValueOnce({
        session: sessionTarget,
        messages: targetMessages,
        scaffoldStage: "plan",
      });

      const hookRef: { current: ReturnType<typeof useStudentSocraticTutor> | null } = {
        current: null,
      };
      function Harness() {
        hookRef.current = useStudentSocraticTutor({ enabled: true, examLocked: false });
        return createElement("div", null, hookRef.current.activeSession?.id ?? "none");
      }

      await act(async () => {
        root?.render(createElement(Harness));
        await Promise.resolve();
      });

      // 列表尚未返回时即调用 applyLaunchContext({ sessionId })
      await act(async () => {
        hookRef.current?.applyLaunchContext({ sessionId: "sess_target" });
        resolveList({ sessions: [sessionLatest, sessionTarget] });
        await Promise.resolve();
        await Promise.resolve();
      });

      expect(hookRef.current?.activeSession?.id).toBe("sess_target");
      expect(hookRef.current?.messages).toHaveLength(1);
      expect(hookRef.current?.messages[0]?.content).toBe("标出各元素化合价变化。");
      expect(hookRef.current?.scaffoldStage).toBe("plan");
    });
  });
});
