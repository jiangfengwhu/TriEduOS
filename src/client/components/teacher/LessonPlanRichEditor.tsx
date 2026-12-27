import Placeholder from "@tiptap/extension-placeholder";
import Table from "@tiptap/extension-table";
import TableCell from "@tiptap/extension-table-cell";
import TableHeader from "@tiptap/extension-table-header";
import TableRow from "@tiptap/extension-table-row";
import TaskItem from "@tiptap/extension-task-item";
import TaskList from "@tiptap/extension-task-list";
import Underline from "@tiptap/extension-underline";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  AlertTriangle,
  Bold,
  Check,
  Columns3,
  Heading1,
  Heading2,
  Heading3,
  Italic,
  KeyRound,
  List,
  ListChecks,
  ListOrdered,
  Loader2,
  Minus,
  Plus,
  Quote,
  Redo2,
  RefreshCw,
  Rows3,
  SendHorizontal,
  Sparkles,
  Square,
  Strikethrough,
  Table as TableIcon,
  Trash2,
  Underline as UnderlineIcon,
  Undo2,
  Wand2,
  X,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import type { ClientAISettings } from "../../../shared/types";
import { useI18n } from "../../i18n/context";
import { getActiveProviderRequestConfig, loadClientAISettings } from "../../lib/ai-settings";
import { streamAIChat } from "../../lib/api";
import { openAISettingsModal } from "../../lib/errors";
import {
  buildLessonAIEditorMessages,
  classifyLessonAIError,
  filterSlashAICommands,
  LESSON_SELECTION_AI_ACTIONS,
  LESSON_SLASH_AI_COMMANDS,
  type LessonAIContextInfo,
  type LessonSelectionAIActionId,
  type LessonSlashAICommandId,
} from "../../lib/lesson-plan-ai";
import {
  editorHtmlToMarkdown,
  markdownToEditorHtml,
} from "../../lib/lesson-plan-document";
import { isAbortError } from "../../lib/useAsyncResource";

export interface LessonPlanRichEditorProps {
  /** 当前教案的 Markdown 内容（不含内部标记） */
  markdown: string;
  /** 仅当外部切换教案/新建空白/AI 生成整篇教案时递增，用于触发编辑器外部内容同步 */
  syncKey: number;
  /** 用户编辑或 AI 落盘后回传最新标准 Markdown */
  onChange: (nextMarkdown: string) => void;
  /** 教案上下文（学科、年级、课题、课时） */
  context: LessonAIContextInfo;
  /** 可选 AI 配置 */
  aiSettings?: ClientAISettings;
  /** 当前用户 ID，用于回退读取本地 AI 配置 */
  userId?: string;
  /** 禁用编辑 */
  disabled?: boolean;
}

export interface SlashMenuState {
  open: boolean;
  query: string;
  from: number;
  to: number;
  top: number;
  left: number;
  selectedIndex: number;
}

export interface SelectionBubbleState {
  open: boolean;
  from: number;
  to: number;
  text: string;
  top: number;
  left: number;
}

export interface AIPreviewState {
  open: boolean;
  title: string;
  mode: "selection" | "insert";
  selectionFrom: number | null;
  selectionTo: number | null;
  insertPos: number | null;
  sourceExcerpt: string;
  streamingMarkdown: string;
  loading: boolean;
  error: string | null;
  offerPersonalKey: boolean;
  fallbackNotice: string | null;
}

const INITIAL_PREVIEW_STATE: AIPreviewState = {
  open: false,
  title: "",
  mode: "insert",
  selectionFrom: null,
  selectionTo: null,
  insertPos: null,
  sourceExcerpt: "",
  streamingMarkdown: "",
  loading: false,
  error: null,
  offerPersonalKey: false,
  fallbackNotice: null,
};

const INITIAL_SLASH_STATE: SlashMenuState = {
  open: false,
  query: "",
  from: 0,
  to: 0,
  top: 0,
  left: 0,
  selectedIndex: 0,
};

const INITIAL_BUBBLE_STATE: SelectionBubbleState = {
  open: false,
  from: 0,
  to: 0,
  text: "",
  top: 0,
  left: 0,
};

/**
 * 纯函数辅助：对 Markdown 文本执行可控落盘（插入 / 替换选区 / 放弃），便于单元测试验证交互契约。
 */
export function applyLessonAIPreviewToMarkdown(params: {
  currentMarkdown: string;
  generatedMarkdown: string;
  decision: "insert" | "replace" | "discard";
  selectedText?: string;
}): string {
  const { currentMarkdown, generatedMarkdown, decision, selectedText } = params;
  if (decision === "discard") return currentMarkdown;
  const cleanGen = generatedMarkdown.trim();
  if (!cleanGen) return currentMarkdown;

  if (decision === "replace" && selectedText && selectedText.trim()) {
    const idx = currentMarkdown.indexOf(selectedText);
    if (idx !== -1) {
      return (
        currentMarkdown.slice(0, idx) +
        cleanGen +
        currentMarkdown.slice(idx + selectedText.length)
      );
    }
  }

  if (!currentMarkdown.trim()) {
    return cleanGen;
  }
  return `${currentMarkdown.trimEnd()}\n\n${cleanGen}`;
}

export function LessonPlanRichEditor({
  markdown,
  syncKey,
  onChange,
  context,
  aiSettings,
  userId,
  disabled = false,
}: LessonPlanRichEditorProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";

  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const customInputRef = useRef<HTMLInputElement | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const applyingExternalRef = useRef(false);
  const lastSyncKeyRef = useRef<number>(syncKey);
  const slashStateRef = useRef<SlashMenuState>(INITIAL_SLASH_STATE);
  const lastRequestRef = useRef<{
    title: string;
    mode: "selection" | "insert";
    selectionActionId?: LessonSelectionAIActionId;
    slashCommandId?: LessonSlashAICommandId;
    customInstruction?: string;
    selectedText?: string;
    selectionFrom?: number | null;
    selectionTo?: number | null;
    insertPos?: number | null;
  } | null>(null);

  const [slashMenu, setSlashMenu] = useState<SlashMenuState>(INITIAL_SLASH_STATE);
  const [selectionBubble, setSelectionBubble] = useState<SelectionBubbleState>(INITIAL_BUBBLE_STATE);
  const [aiPreview, setAiPreview] = useState<AIPreviewState>(INITIAL_PREVIEW_STATE);
  const [customPrompt, setCustomPrompt] = useState("");
  const [slashCommandRunner, setSlashCommandRunner] = useState<
    ((cmdId: LessonSlashAICommandId) => void) | null
  >(null);

  slashStateRef.current = slashMenu;

  const filteredSlashCommands = useMemo(
    () => filterSlashAICommands(slashMenu.query, locale),
    [slashMenu.query, locale],
  );
  const filteredSlashCommandsRef = useRef(filteredSlashCommands);
  filteredSlashCommandsRef.current = filteredSlashCommands;

  const computeRelativeCoords = useCallback((pos: number): { top: number; left: number } => {
    const wrap = canvasWrapRef.current;
    if (!wrap || !editorRef.current) return { top: 8, left: 12 };
    try {
      const coords = editorRef.current.view.coordsAtPos(pos);
      const rect = wrap.getBoundingClientRect();
      const top = Math.max(8, coords.top - rect.top);
      const left = Math.max(8, Math.min(rect.width - 260, coords.left - rect.left));
      return { top, left };
    } catch {
      return { top: 8, left: 12 };
    }
  }, []);

  const editorRef = useRef<ReturnType<typeof useEditor>>(null);

  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    extensions: [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
      }),
      Underline,
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      Placeholder.configure({
        placeholder: isEn
          ? "Write your lesson plan here, or type '/' for AI outlines, lead-ins, and layered homework..."
          : "在此编写富文本教案；输入 / 呼出 AI 教案大纲、导入环节、重难点突破、板书或分层作业，选中段落可划词润色…",
      }),
    ],
    content: markdownToEditorHtml(markdown),
    editorProps: {
      attributes: {
        class: "lesson-rich-prose focus-visible:outline-none min-h-[300px] px-4 py-3.5 text-sm",
        "data-testid": "lesson-rich-editor-content",
      },
      handleKeyDown: (_view, event) => {
        const currentSlash = slashStateRef.current;
        if (!currentSlash.open) return false;
        const items = filteredSlashCommandsRef.current;
        if (event.key === "Escape") {
          event.preventDefault();
          setSlashMenu(INITIAL_SLASH_STATE);
          return true;
        }
        if (event.key === "ArrowDown" && items.length > 0) {
          event.preventDefault();
          setSlashMenu((prev) => ({
            ...prev,
            selectedIndex: (prev.selectedIndex + 1) % items.length,
          }));
          return true;
        }
        if (event.key === "ArrowUp" && items.length > 0) {
          event.preventDefault();
          setSlashMenu((prev) => ({
            ...prev,
            selectedIndex: (prev.selectedIndex - 1 + items.length) % items.length,
          }));
          return true;
        }
        if (event.key === "Enter" && items.length > 0) {
          event.preventDefault();
          const chosen = items[currentSlash.selectedIndex] ?? items[0];
          if (chosen && slashCommandRunner) {
            slashCommandRunner(chosen.id);
          }
          return true;
        }
        return false;
      },
    },
    onUpdate: ({ editor: ed }) => {
      if (applyingExternalRef.current) return;
      const md = editorHtmlToMarkdown(ed.getHTML());
      onChange(md);

      // 检测斜杠命令触发（仅在行首或空白符后输入 / 时触发，避免 URL 误触）
      const { from, empty } = ed.state.selection;
      if (!empty) {
        setSlashMenu(INITIAL_SLASH_STATE);
        return;
      }
      const $from = ed.state.selection.$from;
      const textBefore = $from.parent.textBetween(0, $from.parentOffset, "\n", "\0");
      const slashMatch = textBefore.match(/(?:^|\s)\/([^\s/]*)$/);
      if (slashMatch) {
        const query = slashMatch[1] ?? "";
        const triggerStart = from - query.length - 1;
        const coords = computeRelativeCoords(from);
        setSlashMenu((prev) => ({
          open: true,
          query,
          from: triggerStart,
          to: from,
          top: coords.top + 24,
          left: coords.left,
          selectedIndex: prev.query === query ? prev.selectedIndex : 0,
        }));
      } else if (slashStateRef.current.open) {
        setSlashMenu(INITIAL_SLASH_STATE);
      }
    },
    onSelectionUpdate: ({ editor: ed }) => {
      const { from, to, empty } = ed.state.selection;
      if (empty || to <= from) {
        setSelectionBubble(INITIAL_BUBBLE_STATE);
        return;
      }
      const text = ed.state.doc.textBetween(from, to, "\n").trim();
      if (!text) {
        setSelectionBubble(INITIAL_BUBBLE_STATE);
        return;
      }
      setSlashMenu(INITIAL_SLASH_STATE);
      const coords = computeRelativeCoords(from);
      setSelectionBubble({
        open: true,
        from,
        to,
        text,
        top: Math.max(4, coords.top - 44),
        left: coords.left,
      });
    },
  });

  editorRef.current = editor;

  useEffect(() => {
    if (!editor) return;
    editor.setEditable(!disabled);
  }, [editor, disabled]);

  // 仅当外部 syncKey 变化时将外部教案内容灌入编辑器，避免输入抖动与光标重置
  useEffect(() => {
    if (!editor) return;
    if (lastSyncKeyRef.current === syncKey) return;
    lastSyncKeyRef.current = syncKey;
    applyingExternalRef.current = true;
    editor.commands.setContent(markdownToEditorHtml(markdown), false);
    applyingExternalRef.current = false;
    setSlashMenu(INITIAL_SLASH_STATE);
    setSelectionBubble(INITIAL_BUBBLE_STATE);
  }, [editor, markdown, syncKey]);

  useEffect(() => {
    return () => {
      abortRef.current?.abort();
    };
  }, []);

  const runAIRequest = useCallback(
    async (req: {
      title: string;
      mode: "selection" | "insert";
      selectionActionId?: LessonSelectionAIActionId;
      slashCommandId?: LessonSlashAICommandId;
      customInstruction?: string;
      selectedText?: string;
      selectionFrom?: number | null;
      selectionTo?: number | null;
      insertPos?: number | null;
    }) => {
      if (disabled) return;
      lastRequestRef.current = req;
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setSelectionBubble(INITIAL_BUBBLE_STATE);
      setSlashMenu(INITIAL_SLASH_STATE);
      setAiPreview({
        open: true,
        title: req.title,
        mode: req.mode,
        selectionFrom: req.selectionFrom ?? null,
        selectionTo: req.selectionTo ?? null,
        insertPos: req.insertPos ?? null,
        sourceExcerpt: req.selectedText ?? "",
        streamingMarkdown: "",
        loading: true,
        error: null,
        offerPersonalKey: false,
        fallbackNotice: null,
      });

      try {
        const resolvedSettings = aiSettings ?? loadClientAISettings(userId);
        const providerCfg = getActiveProviderRequestConfig(resolvedSettings);
        const currentDocExcerpt = editor ? editorHtmlToMarkdown(editor.getHTML()) : markdown;
        const messages = buildLessonAIEditorMessages({
          locale,
          context: { ...context, documentExcerpt: currentDocExcerpt },
          selectionActionId: req.selectionActionId,
          slashCommandId: req.slashCommandId,
          customInstruction: req.customInstruction,
          selectedText: req.selectedText,
        });

        let accumulated = "";
        const response = await streamAIChat(
          {
            provider: providerCfg.provider,
            model: providerCfg.model,
            apiKey: providerCfg.apiKey,
            baseUrl: providerCfg.baseUrl,
            role: "teacher",
            locale,
            allowFallback: true,
            messages,
          },
          {
            signal: controller.signal,
            onDelta: (delta) => {
              if (controller.signal.aborted) return;
              accumulated += delta;
              setAiPreview((prev) => ({ ...prev, streamingMarkdown: accumulated }));
            },
          },
        );

        if (controller.signal.aborted) return;

        const finalText = (response.reply || accumulated).trim();
        let fallbackNotice: string | null = null;
        if (response.usedFallback || response.degraded) {
          const reason = response.fallbackReason || response.degradeReason;
          fallbackNotice = reason
            ? isEn
              ? `Model fallback active: ${reason}`
              : `当前处于模型降级模式：${reason}`
            : isEn
              ? "Model fallback active. Please review before inserting."
              : "当前处于模型降级模式，请核对预览内容后再插入或替换。";
        }

        if (!finalText) {
          setAiPreview((prev) => ({
            ...prev,
            loading: false,
            fallbackNotice,
            error: isEn
              ? "AI returned empty content. Your lesson plan was not modified."
              : "AI 未返回有效内容，已完整保留您的原有教案。",
          }));
        } else {
          setAiPreview((prev) => ({
            ...prev,
            loading: false,
            streamingMarkdown: finalText,
            fallbackNotice,
          }));
        }
      } catch (err) {
        if (isAbortError(err) || controller.signal.aborted) return;
        const classified = classifyLessonAIError(err, locale);
        setAiPreview((prev) => ({
          ...prev,
          loading: false,
          error: classified.message,
          offerPersonalKey: classified.offerPersonalKey,
        }));
      } finally {
        if (abortRef.current === controller) {
          abortRef.current = null;
          setAiPreview((prev) => (prev.loading ? { ...prev, loading: false } : prev));
        }
      }
    },
    [aiSettings, context, disabled, editor, isEn, locale, markdown, userId],
  );

  const handleSelectSlashCommand = useCallback(
    (cmdId: LessonSlashAICommandId) => {
      const spec =
        LESSON_SLASH_AI_COMMANDS.find((c) => c.id === cmdId) ?? LESSON_SLASH_AI_COMMANDS[0];
      const currentSlash = slashStateRef.current;
      let insertPos: number | null = null;

      if (editor && currentSlash.open && currentSlash.to >= currentSlash.from) {
        editor
          .chain()
          .focus()
          .deleteRange({ from: currentSlash.from, to: currentSlash.to })
          .run();
        insertPos = currentSlash.from;
      } else if (editor) {
        insertPos = editor.state.selection.to;
      }

      void runAIRequest({
        title: isEn ? spec.labelEn : spec.labelZh,
        mode: "insert",
        slashCommandId: cmdId,
        insertPos,
      });
    },
    [editor, isEn, runAIRequest],
  );

  useEffect(() => {
    setSlashCommandRunner(() => handleSelectSlashCommand);
  }, [handleSelectSlashCommand]);

  function handleSelectionAIAction(actionId: LessonSelectionAIActionId) {
    const spec =
      LESSON_SELECTION_AI_ACTIONS.find((a) => a.id === actionId) ??
      LESSON_SELECTION_AI_ACTIONS[0];
    if (!selectionBubble.text.trim()) return;
    void runAIRequest({
      title: isEn ? spec.labelEn : spec.labelZh,
      mode: "selection",
      selectionActionId: actionId,
      selectedText: selectionBubble.text,
      selectionFrom: selectionBubble.from,
      selectionTo: selectionBubble.to,
      insertPos: selectionBubble.to,
    });
  }

  function handleInlinePresetCommand(cmdId: LessonSlashAICommandId) {
    const spec =
      LESSON_SLASH_AI_COMMANDS.find((c) => c.id === cmdId) ?? LESSON_SLASH_AI_COMMANDS[0];
    const insertPos = editor ? editor.state.selection.to : null;
    void runAIRequest({
      title: isEn ? spec.labelEn : spec.labelZh,
      mode: "insert",
      slashCommandId: cmdId,
      insertPos,
    });
  }

  function handleCustomPromptSubmit() {
    const prompt = customPrompt.trim();
    if (!prompt || aiPreview.loading) return;
    const insertPos = editor ? editor.state.selection.to : null;
    setCustomPrompt("");
    void runAIRequest({
      title: isEn ? "Custom AI Draft" : `AI 指令：${prompt.slice(0, 18)}${prompt.length > 18 ? "…" : ""}`,
      mode: "insert",
      customInstruction: prompt,
      insertPos,
    });
  }

  function handleCustomPromptKeyDown(e: ReactKeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleCustomPromptSubmit();
    }
  }

  function handleStopAI() {
    abortRef.current?.abort();
    abortRef.current = null;
    setAiPreview((prev) => ({ ...prev, loading: false }));
  }

  function handleDiscardPreview() {
    abortRef.current?.abort();
    abortRef.current = null;
    setAiPreview(INITIAL_PREVIEW_STATE);
  }

  function handleCommitPreview(decision: "replace" | "insert") {
    const contentMd = aiPreview.streamingMarkdown.trim();
    if (!contentMd) return;

    if (editor) {
      const html = markdownToEditorHtml(contentMd);
      const docMax = editor.state.doc.content.size;
      if (
        decision === "replace" &&
        aiPreview.selectionFrom !== null &&
        aiPreview.selectionTo !== null &&
        aiPreview.selectionTo > aiPreview.selectionFrom
      ) {
        const from = Math.max(0, Math.min(aiPreview.selectionFrom, docMax));
        const to = Math.max(from, Math.min(aiPreview.selectionTo, docMax));
        editor.chain().focus().insertContentAt({ from, to }, html).run();
      } else {
        const pos =
          aiPreview.insertPos !== null
            ? Math.max(0, Math.min(aiPreview.insertPos, docMax))
            : docMax;
        editor.chain().focus().insertContentAt(pos, html).run();
      }
      onChange(editorHtmlToMarkdown(editor.getHTML()));
    } else {
      const nextMd = applyLessonAIPreviewToMarkdown({
        currentMarkdown: markdown,
        generatedMarkdown: contentMd,
        decision,
        selectedText: aiPreview.sourceExcerpt,
      });
      onChange(nextMd);
    }

    handleDiscardPreview();
  }

  const previewHtml = useMemo(
    () => (aiPreview.streamingMarkdown ? markdownToEditorHtml(aiPreview.streamingMarkdown) : ""),
    [aiPreview.streamingMarkdown],
  );

  const isInTable = Boolean(editor?.isActive("table"));

  const toolbarBtnClass = (active = false) =>
    `inline-flex h-7 items-center justify-center gap-1 rounded-lg border px-1.5 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-40 ${
      active
        ? "border-[var(--role-border)] bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
        : "border-transparent bg-transparent text-[var(--ink-secondary)] hover:border-[var(--surface-border)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
    }`;

  return (
    <div
      data-testid="lesson-rich-editor-wrapper"
      className="ll-paper overflow-hidden"
    >
      {/* 顶部克制格式化工具栏（活页纸垫栏） */}
      <div
        role="toolbar"
        aria-label={isEn ? "Lesson plan formatting toolbar" : "教案富文本排版工具栏"}
        data-testid="lesson-rich-editor-toolbar"
        className="ll-paper-pad flex flex-wrap items-center gap-0.5 border-b px-2.5 py-1.5"
      >
        {/* 标题层级 H1 / H2 / H3 */}
        <button
          type="button"
          data-testid="lesson-toolbar-h1"
          aria-label={isEn ? "Heading 1" : "一级标题 H1"}
          title={isEn ? "Heading 1" : "一级标题 H1"}
          aria-pressed={Boolean(editor?.isActive("heading", { level: 1 }))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 1 }).run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("heading", { level: 1 })))}
        >
          <Heading1 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="lesson-toolbar-h2"
          aria-label={isEn ? "Heading 2" : "二级标题 H2"}
          title={isEn ? "Heading 2" : "二级标题 H2"}
          aria-pressed={Boolean(editor?.isActive("heading", { level: 2 }))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 2 }).run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("heading", { level: 2 })))}
        >
          <Heading2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="lesson-toolbar-h3"
          aria-label={isEn ? "Heading 3" : "三级标题 H3"}
          title={isEn ? "Heading 3" : "三级标题 H3"}
          aria-pressed={Boolean(editor?.isActive("heading", { level: 3 }))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleHeading({ level: 3 }).run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("heading", { level: 3 })))}
        >
          <Heading3 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <span className="mx-1 h-4 w-px bg-[var(--surface-border)]" aria-hidden="true" />

        {/* 行内样式：加粗 / 斜体 / 下划线 / 删除线 */}
        <button
          type="button"
          data-testid="lesson-toolbar-bold"
          aria-label={isEn ? "Bold" : "加粗"}
          title={isEn ? "Bold (Ctrl+B)" : "加粗 (Ctrl+B)"}
          aria-pressed={Boolean(editor?.isActive("bold"))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleBold().run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("bold")))}
        >
          <Bold className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="lesson-toolbar-italic"
          aria-label={isEn ? "Italic" : "斜体"}
          title={isEn ? "Italic (Ctrl+I)" : "斜体 (Ctrl+I)"}
          aria-pressed={Boolean(editor?.isActive("italic"))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("italic")))}
        >
          <Italic className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="lesson-toolbar-underline"
          aria-label={isEn ? "Underline" : "下划线"}
          title={isEn ? "Underline (Ctrl+U)" : "下划线 (Ctrl+U)"}
          aria-pressed={Boolean(editor?.isActive("underline"))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("underline")))}
        >
          <UnderlineIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="lesson-toolbar-strike"
          aria-label={isEn ? "Strikethrough" : "删除线"}
          title={isEn ? "Strikethrough" : "删除线"}
          aria-pressed={Boolean(editor?.isActive("strike"))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleStrike().run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("strike")))}
        >
          <Strikethrough className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <span className="mx-1 h-4 w-px bg-[var(--surface-border)]" aria-hidden="true" />

        {/* 列表与任务清单 */}
        <button
          type="button"
          data-testid="lesson-toolbar-bullet-list"
          aria-label={isEn ? "Bullet list" : "无序列表"}
          title={isEn ? "Bullet list" : "无序列表"}
          aria-pressed={Boolean(editor?.isActive("bulletList"))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("bulletList")))}
        >
          <List className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="lesson-toolbar-ordered-list"
          aria-label={isEn ? "Ordered list" : "有序列表"}
          title={isEn ? "Ordered list" : "有序列表"}
          aria-pressed={Boolean(editor?.isActive("orderedList"))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("orderedList")))}
        >
          <ListOrdered className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="lesson-toolbar-task-list"
          aria-label={isEn ? "Task checklist" : "任务清单（教学目标/环节检查）"}
          title={isEn ? "Task checklist" : "任务清单（教学目标/环节检查）"}
          aria-pressed={Boolean(editor?.isActive("taskList"))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleTaskList().run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("taskList")))}
        >
          <ListChecks className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <span className="mx-1 h-4 w-px bg-[var(--surface-border)]" aria-hidden="true" />

        {/* 引用块 / 表格 / 分割线 */}
        <button
          type="button"
          data-testid="lesson-toolbar-blockquote"
          aria-label={isEn ? "Blockquote (Teaching tip)" : "引用块（教学提示/重难点高亮）"}
          title={isEn ? "Blockquote (Teaching tip)" : "引用块（教学提示/重难点高亮）"}
          aria-pressed={Boolean(editor?.isActive("blockquote"))}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().toggleBlockquote().run()}
          className={toolbarBtnClass(Boolean(editor?.isActive("blockquote")))}
        >
          <Quote className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="lesson-toolbar-table"
          aria-label={isEn ? "Insert table" : "插入表格"}
          title={isEn ? "Insert 3x3 table" : "插入 3×3 教学表格"}
          aria-pressed={isInTable}
          disabled={disabled || !editor}
          onClick={() =>
            editor
              ?.chain()
              .focus()
              .insertTable({ rows: 3, cols: 3, withHeaderRow: true })
              .run()
          }
          className={toolbarBtnClass(isInTable)}
        >
          <TableIcon className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        {isInTable && (
          <>
            <button
              type="button"
              data-testid="lesson-toolbar-table-add-row"
              aria-label={isEn ? "Add table row" : "表格加一行"}
              title={isEn ? "Add row" : "表格加一行"}
              onClick={() => editor?.chain().focus().addRowAfter().run()}
              className={toolbarBtnClass(false)}
            >
              <Rows3 className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="text-xs">+</span>
            </button>
            <button
              type="button"
              data-testid="lesson-toolbar-table-add-col"
              aria-label={isEn ? "Add table column" : "表格加一列"}
              title={isEn ? "Add column" : "表格加一列"}
              onClick={() => editor?.chain().focus().addColumnAfter().run()}
              className={toolbarBtnClass(false)}
            >
              <Columns3 className="h-3.5 w-3.5" aria-hidden="true" />
              <span className="text-xs">+</span>
            </button>
            <button
              type="button"
              data-testid="lesson-toolbar-table-delete"
              aria-label={isEn ? "Delete table" : "删除当前表格"}
              title={isEn ? "Delete table" : "删除表格"}
              onClick={() => editor?.chain().focus().deleteTable().run()}
              className="inline-flex h-7 items-center justify-center rounded-lg border border-transparent px-1.5 text-xs text-[var(--tone-danger-ink)] transition hover:bg-[var(--tone-danger-bg)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
            >
              <Trash2 className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </>
        )}
        <button
          type="button"
          data-testid="lesson-toolbar-hr"
          aria-label={isEn ? "Horizontal rule" : "分割线"}
          title={isEn ? "Horizontal rule" : "分割线"}
          disabled={disabled || !editor}
          onClick={() => editor?.chain().focus().setHorizontalRule().run()}
          className={toolbarBtnClass(false)}
        >
          <Minus className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <span className="mx-1 h-4 w-px bg-[var(--surface-border)]" aria-hidden="true" />

        {/* 撤销 / 重做 */}
        <button
          type="button"
          data-testid="lesson-toolbar-undo"
          aria-label={isEn ? "Undo" : "撤销"}
          title={isEn ? "Undo (Ctrl+Z)" : "撤销 (Ctrl+Z)"}
          disabled={disabled || !editor || !editor.can().undo()}
          onClick={() => editor?.chain().focus().undo().run()}
          className={toolbarBtnClass(false)}
        >
          <Undo2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
        <button
          type="button"
          data-testid="lesson-toolbar-redo"
          aria-label={isEn ? "Redo" : "重做"}
          title={isEn ? "Redo (Ctrl+Shift+Z)" : "重做 (Ctrl+Shift+Z)"}
          disabled={disabled || !editor || !editor.can().redo()}
          onClick={() => editor?.chain().focus().redo().run()}
          className={toolbarBtnClass(false)}
        >
          <Redo2 className="h-3.5 w-3.5" aria-hidden="true" />
        </button>

        <div className="ml-auto flex items-center gap-1.5">
          <button
            type="button"
            data-testid="lesson-toolbar-ai-focus"
            onClick={() => customInputRef.current?.focus()}
            className="inline-flex h-7 items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
          >
            <Sparkles className="h-3 w-3" aria-hidden="true" />
            <span>{isEn ? "AI Assistant (/)" : "AI 助手 ( / )"}</span>
          </button>
        </div>
      </div>

      {/* 活页教案纸画布区域（打孔红线装订边 + 居中舒适行宽 + 划词气泡与斜杠命令浮层） */}
      <div
        ref={canvasWrapRef}
        className="ll-punched-margin relative bg-[var(--ll-paper-note)] pl-3 sm:pl-12"
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-6 left-2.5 hidden flex-col justify-between sm:flex"
        >
          <span className="h-3 w-3 rounded-full border border-[var(--ll-punch-rim)] bg-[var(--ll-punch-hole)]" />
          <span className="h-3 w-3 rounded-full border border-[var(--ll-punch-rim)] bg-[var(--ll-punch-hole)]" />
          <span className="h-3 w-3 rounded-full border border-[var(--ll-punch-rim)] bg-[var(--ll-punch-hole)]" />
        </span>
        {/* 划词气泡 / 选区 AI 工具栏 */}
        {selectionBubble.open && !aiPreview.open && !disabled && (
          <div
            role="toolbar"
            aria-label={isEn ? "Selection AI toolbar" : "划词选区 AI 工具栏"}
            data-testid="lesson-ai-selection-bubble"
            style={{ top: `${selectionBubble.top}px`, left: `${selectionBubble.left}px` }}
            className="absolute z-30 flex max-w-[calc(100%-16px)] flex-wrap items-center gap-1 rounded-xl border border-[var(--role-border)] bg-[var(--surface-elevated)] px-2 py-1.5 shadow-lg"
          >
            <span className="inline-flex items-center gap-1 pr-1 text-xs font-semibold text-[var(--role-accent-fg)]">
              <Wand2 className="h-3 w-3 shrink-0" aria-hidden="true" />
              <span>{isEn ? "AI" : "划词 AI"}</span>
            </span>
            {LESSON_SELECTION_AI_ACTIONS.map((action) => (
              <button
                key={action.id}
                type="button"
                data-testid={`lesson-selection-ai-${action.id}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => handleSelectionAIAction(action.id)}
                className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-primary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)]"
              >
                {isEn ? action.labelEn : action.labelZh}
              </button>
            ))}
          </div>
        )}

        {/* 斜杠命令 / 浮层 */}
        {slashMenu.open && !disabled && (
          <div
            role="listbox"
            aria-label={isEn ? "Slash AI commands" : "斜杠 AI 命令菜单"}
            data-testid="lesson-ai-slash-menu"
            style={{ top: `${slashMenu.top}px`, left: `${slashMenu.left}px` }}
            className="absolute z-30 w-72 overflow-hidden rounded-xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] p-1.5 shadow-xl"
          >
            <div className="flex items-center justify-between px-2 py-1 text-xs font-semibold text-[var(--ink-muted)]">
              <span className="inline-flex items-center gap-1">
                <Sparkles className="h-3 w-3 text-[var(--role-accent-fg)]" aria-hidden="true" />
                <span>{isEn ? "AI Lesson Commands" : "斜杠 AI 教案生成"}</span>
              </span>
              <span>↑↓ Enter</span>
            </div>
            {filteredSlashCommands.length === 0 ? (
              <p className="px-2 py-2 text-xs text-[var(--ink-muted)]">
                {isEn ? "No matching command" : "无匹配命令，按 Esc 关闭"}
              </p>
            ) : (
              <div className="space-y-0.5">
                {filteredSlashCommands.map((cmd, idx) => {
                  const active = idx === slashMenu.selectedIndex;
                  return (
                    <button
                      key={cmd.id}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-testid={`lesson-slash-cmd-${cmd.id}`}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() =>
                        setSlashMenu((prev) => ({ ...prev, selectedIndex: idx }))
                      }
                      onClick={() => handleSelectSlashCommand(cmd.id)}
                      className={`flex w-full flex-col items-start rounded-lg px-2.5 py-1.5 text-left transition ${
                        active
                          ? "bg-[var(--role-soft)] text-[var(--role-soft-ink)]"
                          : "text-[var(--ink-primary)] hover:bg-[var(--surface-hover)]"
                      }`}
                    >
                      <span className="text-xs font-semibold">
                        {isEn ? cmd.labelEn : cmd.labelZh}
                      </span>
                      <span className="line-clamp-1 text-xs text-[var(--ink-muted)]">
                        {isEn ? cmd.descriptionEn : cmd.descriptionZh}
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}

        <div className="mx-auto max-w-3xl">
          <EditorContent editor={editor} />
        </div>
      </div>

      {/* 原位流式 AI 预览与可控落盘面板 */}
      {aiPreview.open && (
        <div
          data-testid="lesson-ai-preview-panel"
          className="border-t border-[var(--role-border)] bg-[var(--surface-elevated)]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--surface-border)] bg-[var(--role-soft)]/55 px-3 py-2">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--role-soft-ink)]">
              <Sparkles className="h-3.5 w-3.5 text-[var(--role-accent-fg)]" aria-hidden="true" />
              <span>{aiPreview.title || (isEn ? "AI Preview" : "AI 生成预览")}</span>
              {aiPreview.loading && (
                <Loader2
                  className="h-3.5 w-3.5 animate-spin text-[var(--role-accent-fg)] motion-reduce:animate-none"
                  aria-hidden="true"
                />
              )}
            </div>
            <div className="flex items-center gap-1.5">
              {aiPreview.loading && (
                <button
                  type="button"
                  data-testid="lesson-ai-stop-btn"
                  onClick={handleStopAI}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-2 py-0.5 text-xs font-semibold text-[var(--tone-danger-ink)] transition hover:opacity-90"
                >
                  <Square className="h-2.5 w-2.5 fill-current" aria-hidden="true" />
                  <span>{isEn ? "Stop" : "停止"}</span>
                </button>
              )}
              <button
                type="button"
                aria-label={isEn ? "Close AI preview" : "关闭 AI 预览"}
                onClick={handleDiscardPreview}
                className="rounded-md p-1 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-3.5 w-3.5" aria-hidden="true" />
              </button>
            </div>
          </div>

          <div className="space-y-2.5 p-3">
            {aiPreview.fallbackNotice && (
              <div
                role="status"
                className="flex items-start gap-1.5 rounded-lg border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] px-2.5 py-1.5 text-xs text-[var(--tone-warning-ink)]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{aiPreview.fallbackNotice}</span>
              </div>
            )}

            {aiPreview.error ? (
              <div
                role="alert"
                data-testid="lesson-ai-error-alert"
                className="flex items-start gap-2 rounded-lg border border-[var(--tone-danger-border)] bg-[var(--tone-danger-bg)] px-3 py-2 text-xs text-[var(--tone-danger-ink)]"
              >
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                <span>{aiPreview.error}</span>
              </div>
            ) : (
              <div
                data-testid="lesson-ai-preview-body"
                className="lesson-rich-prose max-h-64 overflow-y-auto rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] px-3.5 py-2.5 text-xs"
              >
                {previewHtml ? (
                  <div dangerouslySetInnerHTML={{ __html: previewHtml }} />
                ) : (
                  <p className="text-[var(--ink-muted)]">
                    {isEn ? "Generating lesson content…" : "正在流式生成教案内容…"}
                  </p>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs text-[var(--ink-muted)]">
                {isEn
                  ? "Preview only — existing content will not be overwritten unless you confirm."
                  : "预览态展示：确认「插入」或「替换选区」前不会改动原有教案。"}
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  data-testid="lesson-ai-discard"
                  onClick={handleDiscardPreview}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2.5 py-1 text-xs font-medium text-[var(--ink-secondary)] transition hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
                >
                  {isEn ? "Discard" : "放弃"}
                </button>

                {aiPreview.error ? (
                  <>
                    {aiPreview.offerPersonalKey && (
                      <button
                        type="button"
                        data-testid="lesson-ai-open-key-btn"
                        onClick={() => openAISettingsModal("personal")}
                        className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90"
                      >
                        <KeyRound className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{isEn ? "Configure AI Key" : "配置个人 AI Key"}</span>
                      </button>
                    )}
                    {lastRequestRef.current && (
                      <button
                        type="button"
                        data-testid="lesson-ai-retry-btn"
                        onClick={() => {
                          if (lastRequestRef.current) void runAIRequest(lastRequestRef.current);
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)]"
                      >
                        <RefreshCw className="h-3 w-3" aria-hidden="true" />
                        <span>{isEn ? "Retry" : "重试"}</span>
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      data-testid="lesson-ai-apply-insert"
                      disabled={aiPreview.loading || !aiPreview.streamingMarkdown.trim()}
                      onClick={() => handleCommitPreview("insert")}
                      className="inline-flex items-center gap-1 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-2.5 py-1 text-xs font-semibold text-[var(--role-soft-ink)] transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                      <span>{isEn ? "Insert" : "插入"}</span>
                    </button>
                    {aiPreview.mode === "selection" && (
                      <button
                        type="button"
                        data-testid="lesson-ai-apply-replace"
                        disabled={aiPreview.loading || !aiPreview.streamingMarkdown.trim()}
                        onClick={() => handleCommitPreview("replace")}
                        className="inline-flex items-center gap-1 rounded-lg bg-[var(--role-primary)] px-2.5 py-1 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        <Check className="h-3.5 w-3.5" aria-hidden="true" />
                        <span>{isEn ? "Replace Selection" : "替换选区"}</span>
                      </button>
                    )}
                  </>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 底部内嵌行内 AI 助手条 */}
      <div
        data-testid="lesson-ai-inline-bar"
        className="border-t border-[var(--surface-border)] bg-[var(--surface-muted)]/60 px-3 py-2.5"
      >
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--ink-secondary)]">
            <Sparkles className="h-3 w-3 text-[var(--role-accent-fg)]" aria-hidden="true" />
            <span>{isEn ? "Quick AI Insert:" : "AI 一键生成："}</span>
          </span>
          {LESSON_SLASH_AI_COMMANDS.map((cmd) => (
            <button
              key={cmd.id}
              type="button"
              data-testid={`lesson-inline-ai-${cmd.id}`}
              disabled={disabled || aiPreview.loading}
              onClick={() => handleInlinePresetCommand(cmd.id)}
              className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-xs font-medium text-[var(--ink-primary)] transition hover:border-[var(--role-border)] hover:bg-[var(--role-soft)] hover:text-[var(--role-soft-ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isEn ? cmd.labelEn : cmd.labelZh}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <input
            ref={customInputRef}
            type="text"
            data-testid="lesson-ai-custom-input"
            value={customPrompt}
            disabled={disabled || aiPreview.loading}
            onChange={(e) => setCustomPrompt(e.target.value)}
            onKeyDown={handleCustomPromptKeyDown}
            placeholder={
              isEn
                ? "Ask AI to draft a section, activity, or board layout (Enter to generate)..."
                : "输入自定义 AI 备课指令（如：补充一个 5 分钟小组探究活动），按回车流式生成预览…"
            }
            className="min-w-0 flex-1 rounded-xl border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] focus:border-[var(--surface-border-focus)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)] disabled:opacity-50"
          />
          <button
            type="button"
            data-testid="lesson-ai-custom-submit"
            disabled={disabled || aiPreview.loading || !customPrompt.trim()}
            onClick={handleCustomPromptSubmit}
            className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-[var(--role-primary)] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[var(--role-primary-hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {aiPreview.loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin motion-reduce:animate-none" aria-hidden="true" />
            ) : (
              <SendHorizontal className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{isEn ? "Generate" : "生成"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
