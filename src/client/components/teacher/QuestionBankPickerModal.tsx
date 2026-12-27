import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  BookOpen,
  CheckSquare,
  Database,
  Globe,
  Plus,
  Search,
  Square,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import {
  createSchoolQuestionApi,
  deleteSchoolQuestionApi,
  fetchOerQuestions,
  fetchOerSources,
  importOerSourceApi,
  listSchoolQuestionsApi,
} from "../../lib/api";
import { Dialog } from "../ui/Dialog";
import { EmptyState } from "../ui/EmptyState";
import { resolveEffectiveFeatureRole, useFeatureFlags } from "../../lib/featureFlags";
import type {
  AssignmentQuestion,
  Locale,
  OerQuestionItem,
  OerSourceItem,
  SchoolQuestionItem,
} from "../../../shared/types";

export interface QuestionBankPrefillDraft {
  draftId: string;
  subjectCode?: string;
  difficulty?: SchoolQuestionItem["difficulty"];
  knowledgePoints?: string[];
  stem?: string;
  answerKey?: string;
  assignmentId?: string;
}

interface QuestionBankPickerModalProps {
  open: boolean;
  locale: Locale;
  defaultSubject?: string;
  currentUserId?: string;
  currentUserRole?: string;
  prefillDraft?: QuestionBankPrefillDraft | null;
  prefillBanner?: ReactNode;
  refreshKey?: number;
  onClose: () => void;
  onImportQuestions: (questions: AssignmentQuestion[]) => void;
}

const QUESTION_TYPE_LABELS: Record<string, { zh: string; en: string }> = {
  single_choice: { zh: "单选题", en: "Single Choice" },
  multiple_choice: { zh: "多选题", en: "Multiple Choice" },
  "multiple-choice": { zh: "选择题", en: "Multiple Choice" },
  true_false: { zh: "判断题", en: "True / False" },
  short_answer: { zh: "简答题", en: "Short Answer" },
  "short-answer": { zh: "简答题", en: "Short Answer" },
  essay: { zh: "论述题", en: "Essay" },
};

const DIFFICULTY_LABELS: Record<string, { zh: string; en: string }> = {
  easy: { zh: "基础", en: "Easy" },
  medium: { zh: "标准", en: "Medium" },
  hard: { zh: "挑战", en: "Hard" },
};

function mapBankTypeToAssignmentType(rawType: string): AssignmentQuestion["type"] {
  const t = (rawType || "").toLowerCase();
  if (t === "single_choice" || t === "multiple_choice" || t === "multiple-choice") {
    return "multiple-choice";
  }
  if (t === "true_false") return "true_false";
  if (t === "essay") return "essay";
  return "short-answer";
}

export function QuestionBankPickerModal({
  open,
  locale,
  defaultSubject,
  currentUserId,
  currentUserRole,
  prefillDraft,
  prefillBanner,
  refreshKey = 0,
  onClose,
  onImportQuestions,
}: QuestionBankPickerModalProps) {
  const zh = locale === "zh-CN";
  const featureFlags = useFeatureFlags(
    resolveEffectiveFeatureRole("teacher", currentUserRole),
    currentUserId,
  );
  // Panel focus & Escape handled by Radix Dialog
  const [sourceTab, setSourceTab] = useState<"school" | "oer">("school");

  // Filters
  const [subjectFilter, setSubjectFilter] = useState(defaultSubject || "");
  const [difficultyFilter, setDifficultyFilter] = useState("");
  const [kpFilter, setKpFilter] = useState("");
  const [keyword, setKeyword] = useState("");

  // School bank state
  const [schoolQuestions, setSchoolQuestions] = useState<SchoolQuestionItem[]>([]);
  const [schoolLoading, setSchoolLoading] = useState(false);
  const [showCreateSchoolForm, setShowCreateSchoolForm] = useState(false);
  const [newStem, setNewStem] = useState("");
  const [newSubject, setNewSubject] = useState(defaultSubject || "数学");
  const [newType, setNewType] = useState<SchoolQuestionItem["questionType"]>("single_choice");
  const [newDifficulty, setNewDifficulty] = useState<SchoolQuestionItem["difficulty"]>("medium");
  const [newOptionsText, setNewOptionsText] = useState("A. \nB. \nC. \nD. ");
  const [newAnswerKey, setNewAnswerKey] = useState("");
  const [newKnowledgePoints, setNewKnowledgePoints] = useState("");
  const [newPoints, setNewPoints] = useState(10);
  const [savingSchool, setSavingSchool] = useState(false);

  // OER state
  const [oerSources, setOerSources] = useState<OerSourceItem[]>([]);
  const [oerQuestions, setOerQuestions] = useState<OerQuestionItem[]>([]);
  const [oerLoading, setOerLoading] = useState(false);
  const [showOerImportForm, setShowOerImportForm] = useState(false);
  const [oerName, setOerName] = useState("");
  const [oerRepoUrl, setOerRepoUrl] = useState("");
  const [oerCodeLicense, setOerCodeLicense] = useState("MIT");
  const [oerContentLicense, setOerContentLicense] = useState("CC-BY-4.0");
  const [oerSubjectCode, setOerSubjectCode] = useState("math");
  const [oerRecordsJson, setOerRecordsJson] = useState(
    '[{"question":"求方程 x^2 - 5x + 6 = 0 的解","answer":"x=2 或 x=3","difficulty":"medium","knowledgePoint":"一元二次方程"}]',
  );
  const [importingOer, setImportingOer] = useState(false);

  // Batch selection & point overrides
  const [selectedMap, setSelectedMap] = useState<
    Record<string, { question: AssignmentQuestion; points: number }>
  >({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setErrorMsg(null);
    setStatusMsg(null);
    if (defaultSubject && !subjectFilter) {
      setSubjectFilter(defaultSubject);
      setNewSubject(defaultSubject);
    }
  }, [open, defaultSubject, subjectFilter]);

  const loadSchoolQuestions = async (signal?: AbortSignal) => {
    setSchoolLoading(true);
    setErrorMsg(null);
    try {
      const res = await listSchoolQuestionsApi(
        {
          subject: subjectFilter.trim() || undefined,
          difficulty: difficultyFilter || undefined,
          knowledgePoint: kpFilter.trim() || undefined,
          q: keyword.trim() || undefined,
        },
        signal,
      );
      setSchoolQuestions(res.questions || []);
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setErrorMsg((err as Error)?.message || (zh ? "加载校本题库失败" : "Failed to load school bank"));
      }
    } finally {
      setSchoolLoading(false);
    }
  };

  const loadOerData = async (signal?: AbortSignal) => {
    setOerLoading(true);
    setErrorMsg(null);
    try {
      const [srcRes, qRes] = await Promise.all([
        fetchOerSources(signal),
        fetchOerQuestions(
          {
            subjectCode: subjectFilter.trim() || undefined,
            difficulty: difficultyFilter || undefined,
          },
          signal,
        ),
      ]);
      setOerSources(srcRes.sources || []);
      setOerQuestions(qRes.questions || []);
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setErrorMsg((err as Error)?.message || (zh ? "加载 OER 开源题库失败" : "Failed to load OER bank"));
      }
    } finally {
      setOerLoading(false);
    }
  };

  useEffect(() => {
    if (!open || !prefillDraft) return;
    setSourceTab("school");
    setShowCreateSchoolForm(true);
    if (prefillDraft.subjectCode) {
      setNewSubject(prefillDraft.subjectCode);
      setSubjectFilter(prefillDraft.subjectCode);
    }
    if (
      prefillDraft.difficulty === "easy" ||
      prefillDraft.difficulty === "medium" ||
      prefillDraft.difficulty === "hard"
    ) {
      setNewDifficulty(prefillDraft.difficulty);
    }
    if (Array.isArray(prefillDraft.knowledgePoints) && prefillDraft.knowledgePoints.length > 0) {
      setNewKnowledgePoints(prefillDraft.knowledgePoints.join(", "));
    }
    if (prefillDraft.stem) {
      setNewStem(prefillDraft.stem);
    }
    if (prefillDraft.answerKey) {
      setNewAnswerKey(prefillDraft.answerKey);
    }
  }, [open, prefillDraft]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    if (sourceTab === "school") {
      void loadSchoolQuestions(controller.signal);
    } else {
      void loadOerData(controller.signal);
    }
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, sourceTab, difficultyFilter, refreshKey]);

  const filteredOerQuestions = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    const kp = kpFilter.trim().toLowerCase();
    return oerQuestions.filter((q) => {
      if (kw && !q.questionText.toLowerCase().includes(kw)) {
        return false;
      }
      if (
        kp &&
        !(q.knowledgeNodeId || "").toLowerCase().includes(kp) &&
        !(q.knowledgePointRoutes || []).some((r) => r.toLowerCase().includes(kp)) &&
        !q.questionText.toLowerCase().includes(kp)
      ) {
        return false;
      }
      return true;
    });
  }, [oerQuestions, keyword, kpFilter]);

  // Dialog handles open/closed presence with smooth enter/exit transitions

  const toggleSelectSchool = (item: SchoolQuestionItem) => {
    const key = `school_${item.id}`;
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (next[key]) {
        delete next[key];
      } else {
        const pts = Math.max(1, item.defaultPoints || 10);
        next[key] = {
          points: pts,
          question: {
            id: `qb_${item.id}_${Date.now().toString(36).slice(-4)}`,
            prompt: item.stem,
            points: pts,
            type: mapBankTypeToAssignmentType(item.questionType),
            options: item.options?.length ? item.options : undefined,
            allowMultiple: item.questionType === "multiple_choice",
            answerKey: item.answerKey || undefined,
          },
        };
      }
      return next;
    });
  };

  const toggleSelectOer = (item: OerQuestionItem) => {
    const key = `oer_${item.id}`;
    setSelectedMap((prev) => {
      const next = { ...prev };
      if (next[key]) {
        delete next[key];
      } else {
        const pts = 10;
        const inferredType = item.options?.length ? "single_choice" : "short_answer";
        next[key] = {
          points: pts,
          question: {
            id: `oer_${item.id}_${Date.now().toString(36).slice(-4)}`,
            prompt: item.questionText || "",
            points: pts,
            type: inferredType,
            options: item.options?.length ? item.options : undefined,
            answerKey: item.answerKey || undefined,
          },
        };
      }
      return next;
    });
  };

  const updateSelectedPoints = (key: string, points: number) => {
    const safePts = Math.max(1, Math.min(100, Number.isFinite(points) ? points : 10));
    setSelectedMap((prev) => {
      if (!prev[key]) return prev;
      return {
        ...prev,
        [key]: {
          points: safePts,
          question: { ...prev[key].question, points: safePts },
        },
      };
    });
  };

  const handleCreateSchoolQuestion = async () => {
    if (!newStem.trim()) {
      setErrorMsg(zh ? "请输入题干内容" : "Please enter question stem");
      return;
    }
    setSavingSchool(true);
    setErrorMsg(null);
    try {
      const options =
        newType === "single_choice" || newType === "multiple_choice"
          ? newOptionsText
              .split("\n")
              .map((line) => line.trim())
              .filter(Boolean)
          : [];
      const kps = newKnowledgePoints
        .split(/[,，、\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await createSchoolQuestionApi({
        subject: newSubject.trim() || "综合",
        questionType: newType,
        difficulty: newDifficulty,
        stem: newStem.trim(),
        options,
        answerKey: newAnswerKey.trim(),
        knowledgePoints: kps,
        defaultPoints: newPoints,
      });
      setSchoolQuestions((prev) => [res.question, ...prev]);
      setNewStem("");
      setNewAnswerKey("");
      setNewKnowledgePoints("");
      setShowCreateSchoolForm(false);
      setStatusMsg(zh ? "已新增校本题库题目" : "School question created");
    } catch (err) {
      setErrorMsg((err as Error)?.message || (zh ? "保存失败" : "Failed to save question"));
    } finally {
      setSavingSchool(false);
    }
  };

  const handleDeleteSchoolQuestion = async (id: string) => {
    try {
      await deleteSchoolQuestionApi(id);
      setSchoolQuestions((prev) => prev.filter((q) => q.id !== id));
      setSelectedMap((prev) => {
        const next = { ...prev };
        delete next[`school_${id}`];
        return next;
      });
    } catch (err) {
      setErrorMsg((err as Error)?.message || (zh ? "删除失败" : "Failed to delete"));
    }
  };

  const handleImportOer = async () => {
    if (!oerName.trim()) {
      setErrorMsg(zh ? "请输入开源题库来源名称" : "Please enter OER source name");
      return;
    }
    let parsedRecords: Array<Record<string, unknown>> = [];
    try {
      const parsed = JSON.parse(oerRecordsJson);
      if (!Array.isArray(parsed)) throw new Error("JSON must be an array");
      parsedRecords = parsed;
    } catch {
      setErrorMsg(zh ? "题目 JSON 格式无效，请填写合法 JSON 数组" : "Invalid JSON array for records");
      return;
    }
    setImportingOer(true);
    setErrorMsg(null);
    try {
      const enrichedRecords = parsedRecords.map((rec) =>
        rec && typeof rec === "object" && !("subjectCode" in rec)
          ? { ...(rec as Record<string, unknown>), subjectCode: oerSubjectCode }
          : (rec as Record<string, unknown>),
      );
      const res = await importOerSourceApi({
        name: oerName.trim(),
        repoUrl: oerRepoUrl.trim() || "https://example.org/oer",
        codeLicense: oerCodeLicense,
        contentLicense: oerContentLicense,
        records: enrichedRecords,
      });
      setStatusMsg(
        zh
          ? `已导入 OER 题源「${res.source.name}」，共 ${res.importedQuestions} 道题`
          : `Imported ${res.importedQuestions} OER questions from ${res.source.name}`,
      );
      setShowOerImportForm(false);
      setOerName("");
      await loadOerData();
    } catch (err) {
      setErrorMsg((err as Error)?.message || (zh ? "OER 导入失败（请检查开源协议是否合规）" : "OER import failed"));
    } finally {
      setImportingOer(false);
    }
  };

  const selectedEntries = Object.entries(selectedMap);
  const totalSelectedPoints = selectedEntries.reduce((sum, [, v]) => sum + v.points, 0);

  const handleConfirmImport = () => {
    if (selectedEntries.length === 0) return;
    onImportQuestions(selectedEntries.map(([, v]) => ({ ...v.question, points: v.points })));
    setSelectedMap({});
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      ariaLabel={zh ? "统一题库选题（校本题库 + OER 开源题库）" : "Question Bank Picker (School + OER)"}
      maxWidthClassName="max-w-5xl"
      panelClassName="flex max-h-[88vh] w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-[var(--surface-border)] bg-[var(--surface-elevated)] shadow-[var(--shadow-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-2"
    >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--surface-border)] bg-[var(--surface-muted)] px-5 py-3.5">
          <div className="flex items-center gap-2.5">
            <Database className="h-5 w-5 text-[var(--role-soft-ink)]" />
            <div>
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                {zh ? "统一题库选题（校本题库 + OER 开源题库）" : "Question Bank Picker (School + OER)"}
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">
                {zh
                  ? "按学科、难度与知识点筛选题目，批量勾选并自定义分值后一键插入当前作业"
                  : "Filter by subject, difficulty, or knowledge point and batch import with custom points"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
            aria-label={zh ? "关闭" : "Close"}
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs & Filter bar */}
        <div className="space-y-3 border-b border-[var(--surface-border)] bg-[var(--surface-card)] px-5 py-3">
          {prefillBanner}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="inline-flex rounded-xl bg-[var(--surface-muted)] p-1">
              <button
                type="button"
                onClick={() => setSourceTab("school")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium transition ${
                  sourceTab === "school"
                    ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <BookOpen className="h-3.5 w-3.5" />
                {zh ? "校本题库" : "School Bank"}
                <span className="rounded-full bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs text-[var(--ink-secondary)]">
                  {schoolQuestions.length}
                </span>
              </button>
              <button
                type="button"
                onClick={() => setSourceTab("oer")}
                className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-medium transition ${
                  sourceTab === "oer"
                    ? "bg-[var(--surface-card)] text-[var(--role-soft-ink)] shadow-xs"
                    : "text-[var(--ink-secondary)] hover:text-[var(--ink-primary)]"
                }`}
              >
                <Globe className="h-3.5 w-3.5" />
                {zh ? "OER 开源题库" : "OER Open Bank"}
                <span className="rounded-full bg-[var(--surface-muted)] px-1.5 py-0.5 text-xs text-[var(--ink-secondary)]">
                  {oerQuestions.length}
                </span>
              </button>
            </div>

            {sourceTab === "school" ? (
              <button
                type="button"
                onClick={() => setShowCreateSchoolForm((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--role-border)] bg-[var(--role-soft)] px-3 py-1.5 text-xs font-medium text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
              >
                <Plus className="h-3.5 w-3.5" />
                {zh ? "新建校本题目" : "New School Question"}
              </button>
            ) : featureFlags.enableOerJsonImport ? (
              <button
                type="button"
                data-testid="oer-json-import-toggle-btn"
                onClick={() => setShowOerImportForm((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-700 hover:bg-emerald-100"
              >
                <Upload className="h-3.5 w-3.5" />
                {zh ? "导入 OER 题源" : "Import OER Source"}
              </button>
            ) : null}
          </div>

          {/* Search & filters */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-4">
            <input
              type="text"
              value={subjectFilter}
              onChange={(e) => setSubjectFilter(e.target.value)}
              placeholder={zh ? "学科（如 数学 / math）" : "Subject"}
              className="rounded-lg border border-[var(--surface-border)] px-3 py-1.5 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
            <select
              value={difficultyFilter}
              onChange={(e) => setDifficultyFilter(e.target.value)}
              className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-1.5 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            >
              <option value="">{zh ? "全部难度" : "All Difficulties"}</option>
              <option value="easy">{zh ? "基础 (easy)" : "Easy"}</option>
              <option value="medium">{zh ? "标准 (medium)" : "Medium"}</option>
              <option value="hard">{zh ? "挑战 (hard)" : "Hard"}</option>
            </select>
            <input
              type="text"
              value={kpFilter}
              onChange={(e) => setKpFilter(e.target.value)}
              placeholder={zh ? "知识点筛选" : "Knowledge point"}
              className="rounded-lg border border-[var(--surface-border)] px-3 py-1.5 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
            />
            <div className="flex gap-1.5">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute top-2 left-2.5 h-3.5 w-3.5 text-[var(--ink-muted)]" />
                <input
                  type="text"
                  value={keyword}
                  onChange={(e) => setKeyword(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      if (sourceTab === "school") void loadSchoolQuestions();
                      else void loadOerData();
                    }
                  }}
                  placeholder={zh ? "搜索题干关键词..." : "Search stem..."}
                  className="w-full rounded-lg border border-[var(--surface-border)] py-1.5 pr-2.5 pl-8 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                />
              </div>
              <button
                type="button"
                onClick={() => {
                  if (sourceTab === "school") void loadSchoolQuestions();
                  else void loadOerData();
                }}
                className="rounded-lg bg-[var(--role-primary)] px-3 py-1.5 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)]"
              >
                {zh ? "筛选" : "Filter"}
              </button>
            </div>
          </div>

          {errorMsg && (
            <div className="rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
              {errorMsg}
            </div>
          )}
          {statusMsg && (
            <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
              {statusMsg}
            </div>
          )}
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {/* Create School Question Inline Form */}
          {sourceTab === "school" && showCreateSchoolForm && (
            <div className="mb-4 space-y-3 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 p-4">
              <div className="text-xs font-semibold text-[var(--role-soft-ink)]">
                {zh ? "新建校本题库题目（本校教师共享，仅创建者或管理员可删改）" : "Create School Question"}
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-4">
                <input
                  type="text"
                  value={newSubject}
                  onChange={(e) => setNewSubject(e.target.value)}
                  placeholder={zh ? "学科" : "Subject"}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                />
                <select
                  value={newType}
                  onChange={(e) => setNewType(e.target.value as SchoolQuestionItem["questionType"])}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                >
                  <option value="single_choice">{zh ? "单选题" : "Single Choice"}</option>
                  <option value="multiple_choice">{zh ? "多选题" : "Multiple Choice"}</option>
                  <option value="true_false">{zh ? "判断题" : "True / False"}</option>
                  <option value="short_answer">{zh ? "简答题" : "Short Answer"}</option>
                  <option value="essay">{zh ? "论述题" : "Essay"}</option>
                </select>
                <select
                  value={newDifficulty}
                  onChange={(e) => setNewDifficulty(e.target.value as SchoolQuestionItem["difficulty"])}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                >
                  <option value="easy">{zh ? "基础" : "Easy"}</option>
                  <option value="medium">{zh ? "标准" : "Medium"}</option>
                  <option value="hard">{zh ? "挑战" : "Hard"}</option>
                </select>
                <input
                  type="number"
                  min={1}
                  max={100}
                  value={newPoints}
                  onChange={(e) => setNewPoints(Number(e.target.value) || 10)}
                  placeholder={zh ? "默认分值" : "Default pts"}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                />
              </div>
              <textarea
                rows={2}
                value={newStem}
                onChange={(e) => setNewStem(e.target.value)}
                placeholder={zh ? "输入完整题干..." : "Question stem..."}
                className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs"
              />
              {(newType === "single_choice" || newType === "multiple_choice") && (
                <textarea
                  rows={3}
                  value={newOptionsText}
                  onChange={(e) => setNewOptionsText(e.target.value)}
                  placeholder={zh ? "每行一个选项，如：\nA. 选项一\nB. 选项二" : "One option per line"}
                  className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 text-xs font-mono"
                />
              )}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <input
                  type="text"
                  value={newAnswerKey}
                  onChange={(e) => setNewAnswerKey(e.target.value)}
                  placeholder={zh ? "参考答案（如 B 或 正确 或 要点）" : "Answer key"}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  value={newKnowledgePoints}
                  onChange={(e) => setNewKnowledgePoints(e.target.value)}
                  placeholder={zh ? "知识点标签（逗号分隔）" : "Knowledge points (comma-separated)"}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowCreateSchoolForm(false)}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
                >
                  {zh ? "取消" : "Cancel"}
                </button>
                <button
                  type="button"
                  disabled={savingSchool}
                  onClick={() => void handleCreateSchoolQuestion()}
                  className="rounded-lg bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-60"
                >
                  {savingSchool ? (zh ? "保存中..." : "Saving...") : zh ? "保存到校本题库" : "Save Question"}
                </button>
              </div>
            </div>
          )}

          {/* OER Source Import Inline Form (Gated by enableOerJsonImport) */}
          {featureFlags.enableOerJsonImport && sourceTab === "oer" && showOerImportForm && (
            <div
              data-testid="oer-json-import-form"
              className="mb-4 space-y-3 rounded-xl border border-emerald-200 bg-emerald-50/40 p-4"
            >
              <div className="text-xs font-semibold text-emerald-900">
                {zh ? "导入合规开源教育题库（OER License-Gated Import）" : "Import OER Source"}
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                <input
                  type="text"
                  value={oerName}
                  onChange={(e) => setOerName(e.target.value)}
                  placeholder={zh ? "题源名称（如 OpenStax Algebra）" : "Source name"}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  value={oerRepoUrl}
                  onChange={(e) => setOerRepoUrl(e.target.value)}
                  placeholder={zh ? "仓库 / 来源 URL" : "Repo URL"}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                />
                <input
                  type="text"
                  value={oerSubjectCode}
                  onChange={(e) => setOerSubjectCode(e.target.value)}
                  placeholder={zh ? "学科代码（如 math / physics）" : "Subject code"}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                />
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                <select
                  value={oerCodeLicense}
                  onChange={(e) => setOerCodeLicense(e.target.value)}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                >
                  <option value="MIT">Code License: MIT</option>
                  <option value="Apache-2.0">Code License: Apache-2.0</option>
                  <option value="BSD-3-Clause">Code License: BSD-3-Clause</option>
                </select>
                <select
                  value={oerContentLicense}
                  onChange={(e) => setOerContentLicense(e.target.value)}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1.5 text-xs"
                >
                  <option value="CC-BY-4.0">Content License: CC-BY-4.0</option>
                  <option value="CC-BY-SA-4.0">Content License: CC-BY-SA-4.0</option>
                  <option value="CC0-1.0">Content License: CC0-1.0</option>
                </select>
              </div>
              <textarea
                rows={3}
                value={oerRecordsJson}
                onChange={(e) => setOerRecordsJson(e.target.value)}
                className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-3 py-2 font-mono text-xs"
              />
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowOerImportForm(false)}
                  className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs text-[var(--ink-secondary)]"
                >
                  {zh ? "取消" : "Cancel"}
                </button>
                <button
                  type="button"
                  disabled={importingOer}
                  onClick={() => void handleImportOer()}
                  className="rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-medium text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {importingOer ? (zh ? "校验并导入中..." : "Importing...") : zh ? "校验协议并导入" : "Validate & Import"}
                </button>
              </div>
            </div>
          )}

          {/* Question List */}
          {sourceTab === "school" ? (
            schoolLoading ? (
              <div className="py-12 text-center text-sm text-[var(--ink-muted)]">
                {zh ? "正在加载校本题库..." : "Loading school question bank..."}
              </div>
            ) : schoolQuestions.length === 0 ? (
              <EmptyState
                illustration="assignments"
                title={zh ? "暂无匹配的校本题目" : "No matching school questions"}
                description={
                  zh
                    ? "可点击右上角「新建校本题目」，或在作业编辑器中点击「存入校本题库」沉淀题目"
                    : "Click 'New School Question' or collect questions from existing assignments"
                }
                compact
              />
            ) : (
              <div className="space-y-2.5">
                {schoolQuestions.map((item) => {
                  const key = `school_${item.id}`;
                  const sel = selectedMap[key];
                  const canDelete =
                    currentUserRole === "admin" || (currentUserId && item.creatorUserId === currentUserId);
                  return (
                    <div
                      key={item.id}
                      className={`rounded-xl border p-3.5 transition ${
                        sel
                          ? "border-[var(--role-primary)] bg-[var(--role-soft)]/50"
                          : "border-[var(--surface-border)] bg-[var(--surface-card)] hover:border-[var(--surface-border-focus)]"
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <button
                          type="button"
                          onClick={() => toggleSelectSchool(item)}
                          className="mt-0.5 text-[var(--role-soft-ink)]"
                          aria-label={zh ? "选择此题" : "Select question"}
                        >
                          {sel ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4 text-[var(--ink-muted)]" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="rounded bg-[var(--role-soft)] px-1.5 py-0.5 font-medium text-[var(--role-soft-ink)]">
                              {item.subject}
                            </span>
                            <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[var(--ink-secondary)]">
                              {zh
                                ? QUESTION_TYPE_LABELS[item.questionType]?.zh || item.questionType
                                : QUESTION_TYPE_LABELS[item.questionType]?.en || item.questionType}
                            </span>
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700">
                              {zh
                                ? DIFFICULTY_LABELS[item.difficulty]?.zh || item.difficulty
                                : DIFFICULTY_LABELS[item.difficulty]?.en || item.difficulty}
                            </span>
                            {item.knowledgePoints?.map((kp) => (
                              <span
                                key={kp}
                                className="rounded bg-emerald-50 px-1.5 py-0.5 text-emerald-700"
                              >
                                #{kp}
                              </span>
                            ))}
                            <span className="ml-auto text-[var(--ink-muted)]">
                              {zh ? `使用 ${item.usageCount} 次` : `Used ${item.usageCount}x`}
                            </span>
                          </div>
                          <p className="mt-1.5 text-sm font-medium text-[var(--ink-primary)] whitespace-pre-wrap">
                            {item.stem}
                          </p>
                          {item.options?.length > 0 && (
                            <div className="mt-1.5 grid grid-cols-1 gap-1 text-xs text-[var(--ink-secondary)] sm:grid-cols-2">
                              {item.options.map((opt, idx) => (
                                <div key={idx} className="truncate">
                                  {opt}
                                </div>
                              ))}
                            </div>
                          )}
                          {item.answerKey && (
                            <div className="mt-1.5 text-xs text-emerald-700">
                              {zh ? "参考答案：" : "Answer: "}
                              <span className="font-medium">{item.answerKey}</span>
                            </div>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {sel && (
                            <label className="flex items-center gap-1 text-xs text-[var(--ink-secondary)]">
                              <span>{zh ? "分值" : "Pts"}</span>
                              <input
                                type="number"
                                min={1}
                                max={100}
                                value={sel.points}
                                onChange={(e) => updateSelectedPoints(key, Number(e.target.value))}
                                className="w-14 rounded border border-[var(--role-border)] bg-[var(--surface-input)] px-1.5 py-1 text-center text-xs font-semibold text-[var(--role-soft-ink)]"
                              />
                            </label>
                          )}
                          {canDelete && (
                            <button
                              type="button"
                              onClick={() => void handleDeleteSchoolQuestion(item.id)}
                              className="rounded p-1 text-[var(--ink-muted)] hover:bg-rose-50 hover:text-rose-600"
                              title={zh ? "删除此校本题目" : "Delete question"}
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )
          ) : oerLoading ? (
            <div className="py-12 text-center text-sm text-[var(--ink-muted)]">
              {zh ? "正在加载 OER 开源题库..." : "Loading OER questions..."}
            </div>
          ) : (
            <div className="space-y-3">
              {oerSources.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5 rounded-lg bg-[var(--surface-muted)] px-3 py-2 text-xs text-[var(--ink-secondary)]">
                  <span className="font-medium text-[var(--ink-secondary)]">
                    {zh ? "已接入 OER 题源：" : "OER Sources:"}
                  </span>
                  {oerSources.slice(0, 6).map((src) => (
                    <span
                      key={src.id}
                      className="rounded-full border border-[var(--surface-border)] bg-[var(--surface-card)] px-2 py-0.5 text-[var(--ink-secondary)]"
                    >
                      {src.name} ({src.contentLicense})
                    </span>
                  ))}
                </div>
              )}
              {filteredOerQuestions.length === 0 ? (
                <EmptyState
                  illustration="assignments"
                  title={zh ? "暂无匹配的 OER 开源题目" : "No matching OER questions"}
                  description={
                    zh
                      ? "可点击右上角「导入 OER 题源」或调整筛选条件"
                      : "Click 'Import OER Source' above or adjust your filters"
                  }
                  compact
                />
              ) : (
                filteredOerQuestions.map((item) => {
                  const key = `oer_${item.id}`;
                  const sel = selectedMap[key];
                  return (
                    <div
                      key={item.id}
                      className={`rounded-xl border p-3.5 transition ${
                        sel
                          ? "border-[var(--role-primary)] bg-[var(--role-soft)]/50"
                          : "border-[var(--surface-border)] bg-[var(--surface-card)] hover:border-[var(--surface-border-focus)]"
                      }`}
                    >
                      <div className="flex items-start gap-3">
                        <button
                          type="button"
                          onClick={() => toggleSelectOer(item)}
                          className="mt-0.5 text-[var(--role-soft-ink)]"
                          aria-label={zh ? "选择此题" : "Select OER question"}
                        >
                          {sel ? <CheckSquare className="h-4 w-4" /> : <Square className="h-4 w-4 text-[var(--ink-muted)]" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5 text-xs">
                            <span className="rounded bg-emerald-100 px-1.5 py-0.5 font-medium text-emerald-800">
                              OER · {item.subjectCode}
                            </span>
                            <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[var(--ink-secondary)]">
                              {item.options?.length
                                ? zh
                                  ? "选择题"
                                  : "Choice"
                                : zh
                                  ? "简答题"
                                  : "Short Answer"}
                            </span>
                            <span className="rounded bg-amber-50 px-1.5 py-0.5 text-amber-700">
                              {item.difficulty}
                            </span>
                            {item.sourceName && (
                              <span className="text-[var(--ink-muted)]">{item.sourceName}</span>
                            )}
                          </div>
                          <p className="mt-1.5 text-sm font-medium text-[var(--ink-primary)] whitespace-pre-wrap">
                            {item.questionText}
                          </p>
                          {item.options?.length > 0 && (
                            <div className="mt-1.5 grid grid-cols-1 gap-1 text-xs text-[var(--ink-secondary)] sm:grid-cols-2">
                              {item.options.map((opt, idx) => (
                                <div key={idx} className="truncate">
                                  {opt}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                        {sel && (
                          <label className="flex items-center gap-1 text-xs text-[var(--ink-secondary)]">
                            <span>{zh ? "分值" : "Pts"}</span>
                            <input
                              type="number"
                              min={1}
                              max={100}
                              value={sel.points}
                              onChange={(e) => updateSelectedPoints(key, Number(e.target.value))}
                              className="w-14 rounded border border-[var(--role-border)] bg-[var(--surface-input)] px-1.5 py-1 text-center text-xs font-semibold text-[var(--role-soft-ink)]"
                            />
                          </label>
                        )}
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-[var(--surface-border)] bg-[var(--surface-muted)] px-5 py-3">
          <div className="text-xs text-[var(--ink-secondary)]">
            {zh
              ? `已选 ${selectedEntries.length} 道题，合计 ${totalSelectedPoints} 分`
              : `${selectedEntries.length} selected (${totalSelectedPoints} pts total)`}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-4 py-1.5 text-xs font-medium text-[var(--ink-secondary)] hover:bg-[var(--surface-hover)]"
            >
              {zh ? "取消" : "Cancel"}
            </button>
            <button
              type="button"
              disabled={selectedEntries.length === 0}
              onClick={handleConfirmImport}
              className="rounded-lg bg-[var(--role-primary)] px-4 py-1.5 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {zh ? `导入已选题目 (${selectedEntries.length})` : `Import Selected (${selectedEntries.length})`}
            </button>
          </div>
        </div>
    </Dialog>
  );
}
