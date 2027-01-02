import { useCallback, useEffect, useMemo, useState, type ChangeEvent } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  Building2,
  CheckCircle2,
  ChevronDown,
  Copy,
  Download,
  FileSpreadsheet,
  Link2,
  Mail,
  RefreshCw,
  Search,
  Shield,
  ShieldOff,
  Upload,
  UserMinus,
  UserPlus,
  Users,
  X,
  XCircle,
} from "lucide-react";
import type { UserRole } from "@shared/types";
import {
  batchImportTeachersCsv,
  buildTeacherImportCsvTemplate,
  extractSeatLimitErrorDetails,
  getLocalizedErrorInfo,
  getTeacherHandoverPreview,
  listAdminStaff,
  offboardTeacher,
  openSchoolBillingCenter,
  provisionTeacher,
  reissueTeacherInvite,
  revokeTeacherInvite,
  triggerCsvDownload,
  updateStaffRole,
  type BatchImportTeachersResult,
  type InviteDeliveryInfo,
  type SeatLimitErrorDetails,
  type StaffMemberSummary,
  type StaffStatus,
  type TeacherHandoverPreview,
} from "@/api";
import { SeatLimitUpgradeDialog } from "./SeatLimitUpgradeDialog";
import {
  MAX_IMPORT_FILE_BYTES,
  MAX_TEACHER_CSV_IMPORT_ROWS,
  buildTeacherCsvFromSheet,
  buildTeacherImportErrorsCsv,
  countCsvDataRows,
  decodeTextBufferAuto,
  inferTeacherHeaderAndMapping,
  isLegacyXlsFile,
  parseWorkbookFromXlsxBuffer,
  type ParsedWorkbook,
  type ParsedWorkbookSheet,
  type TeacherColumnMapping,
} from "@/lib/roster-import";
import { useI18n } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Textarea } from "@/components/ui/textarea";

export interface SchoolStaffManagementPanelProps {
  currentUserId: string;
  userRole?: UserRole;
  guardWrite: (actionLabel: string) => boolean;
  onOpenSchoolBilling?: () => void;
}

interface SchoolStaffSummaryCounts {
  total: number;
  active: number;
  unclaimed: number;
  deactivated: number;
  activeAdmin: number;
}

type StaffListResponseWithSummary = Awaited<ReturnType<typeof listAdminStaff>> & {
  summary?: SchoolStaffSummaryCounts;
};

function computeStaffSummary(members: StaffMemberSummary[]): SchoolStaffSummaryCounts {
  let active = 0;
  let unclaimed = 0;
  let deactivated = 0;
  let activeAdmin = 0;
  for (const m of members) {
    if (m.status === "active") {
      active++;
      if (m.role === "admin") activeAdmin++;
    } else if (m.status === "unclaimed") {
      unclaimed++;
    } else {
      deactivated++;
    }
  }
  return { total: members.length, active, unclaimed, deactivated, activeAdmin };
}

function renderStatusBadge(status: StaffStatus, t: ReturnType<typeof useI18n>["t"]) {
  switch (status) {
    case "active":
      return <Badge variant="secondary">{t.staffOnboarding.statusActive}</Badge>;
    case "unclaimed":
      return <Badge variant="outline">{t.staffOnboarding.statusUnclaimed}</Badge>;
    case "suspended":
      return <Badge variant="destructive">{t.staffOnboarding.statusSuspended}</Badge>;
    case "inactive":
    default:
      return <Badge variant="outline">{t.staffOnboarding.statusInactive}</Badge>;
  }
}

function parseCsvPreviewRows(csvText: string, maxRows = 5): { headers: string[]; rows: string[][] } {
  const lines = csvText
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
  if (lines.length === 0) return { headers: [], rows: [] };
  const splitLine = (line: string): string[] => {
    const cells: string[] = [];
    let current = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          current += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === "," && !inQuotes) {
        cells.push(current.trim());
        current = "";
      } else {
        current += ch;
      }
    }
    cells.push(current.trim());
    return cells;
  };
  const headers = splitLine(lines[0]);
  const rows = lines.slice(1, 1 + maxRows).map(splitLine);
  return { headers, rows };
}

export function SchoolStaffManagementPanel({
  currentUserId,
  userRole = "admin",
  guardWrite,
  onOpenSchoolBilling,
}: SchoolStaffManagementPanelProps) {
  const { t, locale } = useI18n();
  const [seatLimitPrompt, setSeatLimitPrompt] = useState<{
    details: SeatLimitErrorDetails;
    actionContext: string;
  } | null>(null);
  const [activeView, setActiveView] = useState<"directory" | "batch-import" | "offboard">("directory");
  const [importStep, setImportStep] = useState<1 | 2 | 3>(1);
  const [offboardStep, setOffboardStep] = useState<1 | 2 | 3>(1);

  const [staff, setStaff] = useState<StaffMemberSummary[]>([]);
  const [schoolSummary, setSchoolSummary] = useState<SchoolStaffSummaryCounts | null>(null);
  const [mailConfigured, setMailConfigured] = useState(false);
  const [loading, setLoading] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<StaffStatus | "all">("all");
  const [busyActionId, setBusyActionId] = useState<string | null>(null);

  // Single teacher provision dialog state
  const [provisionOpen, setProvisionOpen] = useState(false);
  const [provOptionalOpen, setProvOptionalOpen] = useState(false);
  const [provName, setProvName] = useState("");
  const [provNameEn, setProvNameEn] = useState("");
  const [provEmail, setProvEmail] = useState("");
  const [provEmployeeNo, setProvEmployeeNo] = useState("");
  const [provPhone, setProvPhone] = useState("");
  const [provSubjects, setProvSubjects] = useState("");
  const [provSubmitting, setProvSubmitting] = useState(false);
  const [lastIssuedInvite, setLastIssuedInvite] = useState<{
    displayName: string;
    email: string;
    invite: InviteDeliveryInfo;
  } | null>(null);

  // CSV / Excel batch import in-page wizard state
  const [csvText, setCsvText] = useState("");
  const [csvBusy, setCsvBusy] = useState(false);
  const [csvResult, setCsvResult] = useState<BatchImportTeachersResult | null>(null);
  const [staffFileName, setStaffFileName] = useState("");
  const [staffEncoding, setStaffEncoding] = useState<"utf-8" | "gb18030" | undefined>(undefined);
  const [staffWorkbook, setStaffWorkbook] = useState<ParsedWorkbook | null>(null);
  const [staffSheetIndex, setStaffSheetIndex] = useState(0);
  const [staffHeaderRowIndex, setStaffHeaderRowIndex] = useState<number>(-1);
  const [staffMapping, setStaffMapping] = useState<TeacherColumnMapping>({
    nameCol: -1,
    emailCol: -1,
    employeeNoCol: -1,
    subjectsCol: -1,
    phoneCol: -1,
    nameEnCol: -1,
  });

  // Offboard & handover in-page wizard state
  const [offboardTarget, setOffboardTarget] = useState<StaffMemberSummary | null>(null);
  const [handoverPreview, setHandoverPreview] = useState<TeacherHandoverPreview | null>(null);
  const [handoverLoading, setHandoverLoading] = useState(false);
  const [handoverError, setHandoverError] = useState<string | null>(null);
  const [successorCandidates, setSuccessorCandidates] = useState<StaffMemberSummary[]>([]);
  const [successorCandidatesLoading, setSuccessorCandidatesLoading] = useState(false);
  const [offboardStatus, setOffboardStatus] = useState<"inactive" | "suspended">("inactive");
  const [offboardSuccessorId, setOffboardSuccessorId] = useState<string>("");
  const [offboardReason, setOffboardReason] = useState("");
  const [offboardSubmitting, setOffboardSubmitting] = useState(false);

  const loadStaff = useCallback(async () => {
    setLoading(true);
    try {
      const trimmedQuery = searchQuery.trim();
      const res = (await listAdminStaff({
        q: trimmedQuery || undefined,
        status: statusFilter,
        limit: 200,
      })) as StaffListResponseWithSummary;
      const items = res.staff ?? [];
      setStaff(items);
      setMailConfigured(Boolean(res.mailConfigured));
      if (res.summary) {
        setSchoolSummary(res.summary);
      } else if (!trimmedQuery && statusFilter === "all") {
        setSchoolSummary(computeStaffSummary(items));
      }
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, "加载教职工列表失败");
      toast.error(info.message);
    } finally {
      setLoading(false);
    }
  }, [searchQuery, statusFilter, t]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void loadStaff();
    }, 180);
    return () => window.clearTimeout(timer);
  }, [loadStaff]);

  const fallbackSummary = useMemo(() => computeStaffSummary(staff), [staff]);
  const counts = schoolSummary ?? fallbackSummary;
  const activeAdminCount = counts.activeAdmin;

  const activeSuccessorCandidates = useMemo(() => {
    if (!offboardTarget) return [];
    return successorCandidates.filter((m) => m.status === "active" && m.id !== offboardTarget.id);
  }, [offboardTarget, successorCandidates]);

  async function copyToClipboard(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(t.staffOnboarding.copiedLinkToast);
    } catch {
      toast.error("复制失败，请手动选中链接复制。");
    }
  }

  function handleDownloadTemplate() {
    const content = buildTeacherImportCsvTemplate();
    const blob = new Blob([content], { type: "text/csv;charset=utf-8;" });
    triggerCsvDownload(blob, "trieduos-teachers-template.csv");
  }

  const activeStaffSheet = staffWorkbook
    ? (staffWorkbook.sheets[staffSheetIndex] ?? staffWorkbook.sheets[0] ?? null)
    : null;

  const staffColumnOptions = useMemo(() => {
    if (!activeStaffSheet || activeStaffSheet.rows.length === 0) return [];
    const headerRow =
      staffHeaderRowIndex >= 0
        ? (activeStaffSheet.rows[staffHeaderRowIndex] ?? [])
        : (activeStaffSheet.rows[0] ?? []);
    const maxCols = activeStaffSheet.rows
      .slice(0, 20)
      .reduce((acc, r) => Math.max(acc, r.length), headerRow.length);
    return Array.from({ length: maxCols }, (_, idx) => {
      const sample = (headerRow[idx] ?? "").trim();
      const colLetter = String.fromCharCode(65 + (idx % 26));
      return {
        index: idx,
        label: sample ? `列 ${colLetter}：${sample}` : `列 ${colLetter}`,
      };
    });
  }, [activeStaffSheet, staffHeaderRowIndex]);

  const staffDataRowCount = useMemo(() => countCsvDataRows(csvText), [csvText]);
  const staffExceedsRowLimit = staffDataRowCount > MAX_TEACHER_CSV_IMPORT_ROWS;
  const csvPreview = useMemo(() => parseCsvPreviewRows(csvText, 5), [csvText]);

  function resetStaffFileState() {
    setStaffFileName("");
    setStaffEncoding(undefined);
    setStaffWorkbook(null);
    setStaffSheetIndex(0);
    setStaffHeaderRowIndex(-1);
    setStaffMapping({
      nameCol: -1,
      emailCol: -1,
      employeeNoCol: -1,
      subjectsCol: -1,
      phoneCol: -1,
      nameEnCol: -1,
    });
  }

  function applyStaffSheetSelection(
    sheet: ParsedWorkbookSheet,
    headerRowIdx: number,
    mapping: TeacherColumnMapping,
  ) {
    const { csvText: generated } = buildTeacherCsvFromSheet(sheet.rows, {
      headerRowIndex: headerRowIdx,
      mapping,
    });
    setCsvText(generated);
    setCsvResult(null);
  }

  function handleSelectStaffSheet(nextSheetIdx: number) {
    if (!staffWorkbook) return;
    const sheet = staffWorkbook.sheets[nextSheetIdx] ?? staffWorkbook.sheets[0];
    if (!sheet) return;
    const inferred = inferTeacherHeaderAndMapping(sheet.rows, sheet.mergeRanges);
    setStaffSheetIndex(nextSheetIdx);
    setStaffHeaderRowIndex(inferred.headerRowIndex);
    setStaffMapping(inferred.mapping);
    applyStaffSheetSelection(sheet, inferred.headerRowIndex, inferred.mapping);
  }

  function handleChangeStaffHeaderRow(nextHeaderRowIdx: number) {
    if (!activeStaffSheet) return;
    const nextMapping =
      nextHeaderRowIdx >= 0 && nextHeaderRowIdx < activeStaffSheet.rows.length
        ? inferTeacherHeaderAndMapping([activeStaffSheet.rows[nextHeaderRowIdx]], []).mapping
        : staffMapping;
    setStaffHeaderRowIndex(nextHeaderRowIdx);
    setStaffMapping(nextMapping);
    applyStaffSheetSelection(activeStaffSheet, nextHeaderRowIdx, nextMapping);
  }

  function handleChangeStaffMapping(field: keyof TeacherColumnMapping, colIdx: number) {
    if (!activeStaffSheet) return;
    const nextMapping: TeacherColumnMapping = {
      ...staffMapping,
      [field]: colIdx,
    };
    setStaffMapping(nextMapping);
    applyStaffSheetSelection(activeStaffSheet, staffHeaderRowIndex, nextMapping);
  }

  async function handleCsvFileUpload(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;
    if (isLegacyXlsFile(file.name)) {
      toast.error("暂不支持旧版 .xls 二进制格式，请先在 Excel 中另存为 .xlsx 或 .csv 后上传");
      return;
    }
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      toast.error(
        `导入文件超过 ${Math.round(MAX_IMPORT_FILE_BYTES / (1024 * 1024))} MB 上限，请拆分或精简后上传`,
      );
      return;
    }
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      if (file.name.toLowerCase().endsWith(".xlsx")) {
        const workbook = parseWorkbookFromXlsxBuffer(buf);
        const firstSheet = workbook.sheets[0];
        if (!firstSheet) {
          toast.error("Excel 文件中未读取到有效工作表");
          return;
        }
        const inferred = inferTeacherHeaderAndMapping(firstSheet.rows, firstSheet.mergeRanges);
        setStaffWorkbook(workbook);
        setStaffSheetIndex(0);
        setStaffFileName(file.name);
        setStaffEncoding("utf-8");
        setStaffHeaderRowIndex(inferred.headerRowIndex);
        setStaffMapping(inferred.mapping);
        applyStaffSheetSelection(firstSheet, inferred.headerRowIndex, inferred.mapping);
        setImportStep(2);
        toast.success(`已解析 Excel 文件「${file.name}」（共 ${workbook.sheets.length} 个工作表）`);
      } else {
        const decoded = decodeTextBufferAuto(buf);
        resetStaffFileState();
        setStaffFileName(file.name);
        setStaffEncoding(decoded.encoding);
        setCsvText(decoded.text);
        setCsvResult(null);
        setImportStep(2);
        toast.success(
          `已载入文件「${file.name}」${decoded.encoding === "gb18030" ? "（自动识别 GB18030 编码）" : ""}`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解析教职工表格文件失败");
    }
  }

  function handleExportStaffImportErrors() {
    if (!csvResult) return;
    const csv = buildTeacherImportErrorsCsv(csvResult.rows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    triggerCsvDownload(blob, "trieduos-staff-import-errors.csv");
  }

  async function handleProvisionSubmit() {
    if (!guardWrite("开通教师账号")) return;
    if (!provName.trim() || !provEmail.trim()) {
      toast.error("请填写教师姓名与有效电子邮箱。");
      return;
    }
    setProvSubmitting(true);
    try {
      const subjects = provSubjects
        .split(/[,，、;；]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await provisionTeacher({
        displayName: provName.trim(),
        displayNameEn: provNameEn.trim() || undefined,
        email: provEmail.trim(),
        employeeNo: provEmployeeNo.trim() || undefined,
        phone: provPhone.trim() || undefined,
        subjects,
        preferredLocale: locale === "en" ? "en" : "zh-CN",
      });
      setLastIssuedInvite({
        displayName: res.staff.displayName,
        email: res.staff.email,
        invite: res.invite,
      });
      setProvName("");
      setProvNameEn("");
      setProvEmail("");
      setProvEmployeeNo("");
      setProvPhone("");
      setProvSubjects("");
      setProvisionOpen(false);
      toast.success(
        res.invite.mailSent
          ? `已开通 ${res.staff.displayName} 并发送激活邮件。`
          : `已开通 ${res.staff.displayName}，请复制下方一次性激活链接发送给教师。`,
      );
      void loadStaff();
    } catch (err) {
      const seatDetails = extractSeatLimitErrorDetails(err, t);
      if (seatDetails) {
        setSeatLimitPrompt({
          details: seatDetails,
          actionContext: provName.trim()
            ? `单条开通教职工账号（${provName.trim()}）`
            : "单条开通教职工账号",
        });
        return;
      }
      const info = getLocalizedErrorInfo(err, t, "开通教师账号失败");
      toast.error(info.message);
    } finally {
      setProvSubmitting(false);
    }
  }

  async function handleCsvImport(dryRun: boolean) {
    if (!dryRun && !guardWrite("批量导入教师")) return;
    if (!csvText.trim()) {
      toast.error("请先上传 CSV 文件或粘贴 CSV 内容。");
      return;
    }
    setCsvBusy(true);
    try {
      const res = await batchImportTeachersCsv({ csvText, dryRun });
      setCsvResult(res);
      setImportStep(3);
      if (dryRun) {
        toast.success(`预校验完成：可导入 ${res.validCount} 条，重复 ${res.duplicateCount} 条，异常 ${res.invalidCount} 条。`);
      } else {
        toast.success(`批量导入完成：成功开通 ${res.createdCount} 名教师。`);
        void loadStaff();
      }
    } catch (err) {
      const seatDetails = extractSeatLimitErrorDetails(err, t);
      if (seatDetails) {
        setSeatLimitPrompt({
          details: seatDetails,
          actionContext: "教职工 CSV 批量导入",
        });
        return;
      }
      const info = getLocalizedErrorInfo(err, t, "CSV 导入校验失败");
      toast.error(info.message);
    } finally {
      setCsvBusy(false);
    }
  }

  async function handleReissueInvite(member: StaffMemberSummary) {
    if (!guardWrite("重发激活链接")) return;
    setBusyActionId(`reissue:${member.id}`);
    try {
      const res = await reissueTeacherInvite(member.id);
      setLastIssuedInvite({
        displayName: res.staff.displayName,
        email: res.staff.email,
        invite: res.invite,
      });
      toast.success(
        res.invite.mailSent
          ? `已向 ${res.staff.email} 重新发送激活邮件。`
          : `已重新生成 ${res.staff.displayName} 的一次性激活链接。`,
      );
      void loadStaff();
    } catch (err) {
      toast.error(getLocalizedErrorInfo(err, t, "重发激活邀请失败").message);
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleRevokeInvite(member: StaffMemberSummary) {
    if (!guardWrite("撤销激活邀请")) return;
    setBusyActionId(`revoke:${member.id}`);
    try {
      await revokeTeacherInvite(member.id);
      toast.success(`已撤销 ${member.displayName} 的待激活链接。`);
      void loadStaff();
    } catch (err) {
      toast.error(getLocalizedErrorInfo(err, t, "撤销激活邀请失败").message);
    } finally {
      setBusyActionId(null);
    }
  }

  async function handleToggleAdminRole(member: StaffMemberSummary) {
    if (!guardWrite("变更管理员权限")) return;
    if (member.role === "admin" && member.status === "active" && activeAdminCount <= 1) {
      toast.error(
        locale === "en"
          ? "At least one active school administrator must remain."
          : "全校至少需保留一名在职管理员，无法撤销当前唯一管理员权限。",
      );
      return;
    }
    const nextRole = member.role === "admin" ? "teacher" : "admin";
    setBusyActionId(`role:${member.id}`);
    try {
      await updateStaffRole(member.id, nextRole);
      toast.success(
        nextRole === "admin"
          ? `已授予 ${member.displayName} 学校管理员权限。`
          : `已收回 ${member.displayName} 的学校管理员权限。`,
      );
      void loadStaff();
    } catch (err) {
      toast.error(getLocalizedErrorInfo(err, t, "角色变更失败").message);
    } finally {
      setBusyActionId(null);
    }
  }

  const loadHandoverPreview = useCallback(
    async (member: StaffMemberSummary) => {
      setHandoverPreview(null);
      setHandoverError(null);
      setHandoverLoading(true);
      try {
        const preview = await getTeacherHandoverPreview(member.id);
        setHandoverPreview(preview);
      } catch (err) {
        const info = getLocalizedErrorInfo(err, t, "加载班级与课程交接清单失败");
        setHandoverError(info.message);
        toast.error(info.message);
      } finally {
        setHandoverLoading(false);
      }
    },
    [t],
  );

  const loadSuccessorCandidates = useCallback(async () => {
    setSuccessorCandidatesLoading(true);
    try {
      const res = await listAdminStaff({ status: "active", limit: 200 });
      setSuccessorCandidates(res.staff ?? []);
    } catch {
      // 回退到当前已加载列表中的在职教职工
      setSuccessorCandidates(staff.filter((m) => m.status === "active"));
    } finally {
      setSuccessorCandidatesLoading(false);
    }
  }, [staff]);

  function openBatchImportWizard() {
    setCsvResult(null);
    setImportStep(1);
    setActiveView("batch-import");
  }

  function exitBatchImportWizard() {
    resetStaffFileState();
    setCsvResult(null);
    setImportStep(1);
    setActiveView("directory");
  }

  async function openOffboardWizard(member: StaffMemberSummary) {
    setOffboardTarget(member);
    setOffboardStatus("inactive");
    setOffboardSuccessorId("");
    setOffboardReason("");
    setHandoverPreview(null);
    setHandoverError(null);
    setOffboardStep(1);
    setActiveView("offboard");
    await Promise.all([loadHandoverPreview(member), loadSuccessorCandidates()]);
  }

  function exitOffboardWizard() {
    setOffboardTarget(null);
    setHandoverPreview(null);
    setHandoverError(null);
    setOffboardStep(1);
    setActiveView("directory");
  }

  async function handleConfirmOffboard() {
    if (!offboardTarget || !handoverPreview || handoverError) return;
    if (!guardWrite("离职停用与班级交接")) return;
    if (handoverPreview.requiresSuccessor && !offboardSuccessorId) {
      toast.error(t.staffOnboarding.offboardSuccessorRequiredWarning);
      return;
    }
    setOffboardSubmitting(true);
    try {
      const res = await offboardTeacher(offboardTarget.id, {
        status: offboardStatus,
        successorId: offboardSuccessorId || undefined,
        reason: offboardReason.trim() || undefined,
      });
      toast.success(
        `已完成停用与交接：吊销 ${res.revokedSessions} 个会话，移交 ${res.transferredHomeroomClasses} 个班主任班级与 ${res.transferredCourses} 门课程。`,
      );
      setOffboardTarget(null);
      setHandoverPreview(null);
      setHandoverError(null);
      setOffboardStep(1);
      setActiveView("directory");
      void loadStaff();
    } catch (err) {
      toast.error(getLocalizedErrorInfo(err, t, "离职停用与交接失败").message);
    } finally {
      setOffboardSubmitting(false);
    }
  }

  const selectedSuccessor = useMemo(
    () => activeSuccessorCandidates.find((c) => c.id === offboardSuccessorId) ?? null,
    [activeSuccessorCandidates, offboardSuccessorId],
  );

  if (activeView === "batch-import") {
    const importSteps = [
      { step: 1 as const, label: locale === "en" ? "1. Upload or Paste" : "1. 上传表格或粘贴" },
      { step: 2 as const, label: locale === "en" ? "2. Column Mapping & Preview" : "2. 列映射与实时预览" },
      { step: 3 as const, label: locale === "en" ? "3. Validation & Result" : "3. 预校验与导入结果" },
    ];

    return (
      <div className="space-y-5" data-testid="school-staff-management-panel">
        <Paper
          stock="paper"
          rules="none"
          seed="staff-batch-import-wizard"
          className="space-y-5 p-5"
          data-testid="staff-batch-import-wizard"
        >
          {/* Wizard Header & Back Navigation */}
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1">
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="-ml-2 text-ink-muted hover:text-ink"
                data-testid="staff-wizard-back-btn"
                onClick={exitBatchImportWizard}
              >
                <ArrowLeft className="size-4" />
                <span>{locale === "en" ? "Back to Staff Directory" : "返回教职工花名册"}</span>
              </Button>
              <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
                <FileSpreadsheet className="size-5 text-ink-you" />
                <span>{t.staffOnboarding.batchImportBtn}</span>
              </h3>
              <p className="text-xs text-ink-muted">
                支持上传 Excel（.xlsx）或 CSV 文件（自动识别 UTF-8 / GB18030）并全宽调整 6 列映射，也可下载标准 CSV 模板填写后先预校验再批量开通（单批最多 {MAX_TEACHER_CSV_IMPORT_ROWS} 人）。
              </p>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={handleDownloadTemplate}>
              <Download className="size-3.5" />
              <span>{t.staffOnboarding.downloadTemplateBtn}</span>
            </Button>
          </div>

          {/* 3-Step Indicator */}
          <div
            className="grid grid-cols-1 gap-2 sm:grid-cols-3"
            data-testid="staff-import-stepper"
          >
            {importSteps.map(({ step, label }) => {
              const isCurrent = importStep === step;
              const isDone = importStep > step;
              const canJump =
                step === 1 ||
                (step === 2 && (Boolean(csvText.trim()) || Boolean(activeStaffSheet))) ||
                (step === 3 && Boolean(csvResult));
              return (
                <button
                  key={step}
                  type="button"
                  disabled={!canJump}
                  aria-current={isCurrent ? "step" : undefined}
                  data-testid={`staff-import-step-${step}`}
                  onClick={() => setImportStep(step)}
                  className={`flex items-center justify-between rounded-sm border px-3 py-2 text-left text-xs transition-[background-color,border-color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                    isCurrent
                      ? "border-ink bg-paper font-medium text-ink shadow-xs"
                      : isDone
                        ? "border-line-soft bg-paper-shade/60 text-ink hover:bg-paper-shade"
                        : "border-line-soft bg-paper-shade/25 text-ink-muted disabled:opacity-60"
                  }`}
                >
                  <span>{label}</span>
                  {isDone ? <CheckCircle2 className="size-3.5 text-check-ink" /> : null}
                </button>
              );
            })}
          </div>

          <Separator />

          {/* Step 1: Upload File or Paste CSV */}
          {importStep === 1 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center gap-3 rounded-sm border border-dashed border-line-soft bg-paper-shade/30 p-5">
                <label className="inline-flex cursor-pointer items-center gap-2 rounded-sm border border-line-soft bg-paper px-4 py-2 text-sm font-medium text-ink hover:bg-paper-shade">
                  <Upload className="size-4 text-ink-you" />
                  <span>选择 Excel（.xlsx）或 CSV 文件</span>
                  <input
                    type="file"
                    accept=".xlsx,.csv,.tsv,.txt"
                    className="hidden"
                    data-testid="staff-import-file-input"
                    onChange={(e) => void handleCsvFileUpload(e)}
                  />
                </label>
                <div className="text-xs text-ink-muted">
                  自动识别 UTF-8 / GB18030 编码与多工作表表头；上传后将自动进入全宽列映射预览。
                </div>
                {staffFileName ? (
                  <div className="flex items-center gap-1.5 rounded-sm border border-line-soft bg-paper px-2.5 py-1 text-xs text-ink">
                    <span className="max-w-[240px] truncate font-medium">{staffFileName}</span>
                    {staffEncoding === "gb18030" ? (
                      <Badge variant="outline" className="text-xs">
                        GB18030
                      </Badge>
                    ) : null}
                    <button
                      type="button"
                      aria-label="清除已选文件"
                      className="rounded-sm text-ink-muted transition-[color,transform] hover:text-ink active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                      onClick={() => {
                        resetStaffFileState();
                        setCsvText("");
                        setCsvResult(null);
                      }}
                    >
                      <X className="size-3.5" />
                    </button>
                  </div>
                ) : null}
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="csv-textarea-step1">
                  或直接粘贴 CSV 内容（首行为表头：姓名,邮箱,工号,任教学科,手机号,英文名）
                </Label>
                <Textarea
                  id="csv-textarea-step1"
                  rows={8}
                  className="font-mono text-xs"
                  value={csvText}
                  onChange={(e) => {
                    setCsvText(e.target.value);
                    setCsvResult(null);
                  }}
                  placeholder={"姓名,邮箱,工号,任教学科\n张敏,zhang.min@school.edu.cn,T2026001,数学;物理"}
                  data-testid="csv-import-textarea"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <Button type="button" variant="outline" onClick={exitBatchImportWizard}>
                  取消并返回
                </Button>
                <Button
                  type="button"
                  disabled={!csvText.trim() && !activeStaffSheet}
                  data-testid="staff-import-next-to-mapping"
                  onClick={() => setImportStep(2)}
                >
                  <span>下一步：列映射与实时预览</span>
                  <ArrowRight className="size-4" />
                </Button>
              </div>
            </div>
          ) : null}

          {/* Step 2: Column Mapping & Live Preview */}
          {importStep === 2 ? (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-line-soft px-3 py-1.5 text-xs font-medium text-ink hover:bg-paper-shade">
                    <Upload className="size-3.5" />
                    <span>重新选择文件</span>
                    <input
                      type="file"
                      accept=".xlsx,.csv,.tsv,.txt"
                      className="hidden"
                      data-testid="staff-import-file-input"
                      onChange={(e) => void handleCsvFileUpload(e)}
                    />
                  </label>
                  {staffFileName ? (
                    <Badge variant="outline" className="gap-1.5 text-xs">
                      <span className="max-w-[220px] truncate">{staffFileName}</span>
                      {staffEncoding === "gb18030" ? <span>· GB18030</span> : null}
                    </Badge>
                  ) : null}
                </div>
                <Badge variant="secondary" className="text-xs">
                  当前共 {staffDataRowCount} 条待导入教师记录
                </Badge>
              </div>

              {activeStaffSheet ? (
                <Paper stock="slip" seed="staff-column-mapping" className="space-y-3 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-medium text-ink">
                      工作表与 6 列字段映射（共 {activeStaffSheet.rows.length} 行，已映射 {staffDataRowCount} 条教师记录）
                    </span>
                    <div className="flex flex-wrap items-center gap-2">
                      {staffWorkbook && staffWorkbook.sheets.length > 1 ? (
                        <div className="flex items-center gap-1.5">
                          <Label className="text-xs text-ink-muted">工作表</Label>
                          <Select
                            value={String(staffSheetIndex)}
                            onValueChange={(v) => handleSelectStaffSheet(Number(v))}
                          >
                            <SelectTrigger
                              className="h-7 w-40 text-xs"
                              data-testid="staff-sheet-select"
                            >
                              <SelectValue />
                            </SelectTrigger>
                            <SelectContent>
                              {staffWorkbook.sheets.map((s, idx) => (
                                <SelectItem key={`${s.path}-${idx}`} value={String(idx)}>
                                  {s.name}
                                </SelectItem>
                              ))}
                            </SelectContent>
                          </Select>
                        </div>
                      ) : null}
                      <div className="flex items-center gap-1.5">
                        <Label className="text-xs text-ink-muted">表头行</Label>
                        <Select
                          value={String(staffHeaderRowIndex)}
                          onValueChange={(v) => handleChangeStaffHeaderRow(Number(v))}
                        >
                          <SelectTrigger
                            className="h-7 w-28 text-xs"
                            data-testid="staff-header-row-select"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="-1">无表头</SelectItem>
                            {activeStaffSheet.rows.slice(0, 10).map((_, idx) => (
                              <SelectItem key={idx} value={String(idx)}>
                                第 {idx + 1} 行
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
                    {(
                      [
                        { key: "nameCol", label: "姓名列 *" },
                        { key: "emailCol", label: "邮箱列 *" },
                        { key: "employeeNoCol", label: "工号列" },
                        { key: "subjectsCol", label: "任教学科列" },
                        { key: "phoneCol", label: "手机号列" },
                        { key: "nameEnCol", label: "英文名列" },
                      ] as const
                    ).map(({ key, label }) => (
                      <div key={key} className="space-y-1">
                        <Label className="text-xs text-ink-muted">{label}</Label>
                        <Select
                          value={String(staffMapping[key])}
                          onValueChange={(v) => handleChangeStaffMapping(key, Number(v))}
                        >
                          <SelectTrigger
                            className="h-8 text-xs"
                            data-testid={`staff-map-${key}`}
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            <SelectItem value="-1">未映射</SelectItem>
                            {staffColumnOptions.map((col) => (
                              <SelectItem key={col.index} value={String(col.index)}>
                                {col.label}
                              </SelectItem>
                            ))}
                          </SelectContent>
                        </Select>
                      </div>
                    ))}
                  </div>
                </Paper>
              ) : null}

              {staffExceedsRowLimit ? (
                <Alert variant="destructive" data-testid="staff-import-row-limit-alert">
                  <AlertTriangle className="size-4" />
                  <AlertTitle>
                    当前共 {staffDataRowCount} 行数据，超过单批 {MAX_TEACHER_CSV_IMPORT_ROWS} 行上限
                  </AlertTitle>
                  <AlertDescription className="text-xs">
                    后端单次最多导入 {MAX_TEACHER_CSV_IMPORT_ROWS} 名教职工，请拆分表格或分批粘贴后再执行预校验与批量开通。
                  </AlertDescription>
                </Alert>
              ) : null}

              {/* Live 5-Row Mapped Preview Table */}
              {csvPreview.headers.length > 0 ? (
                <div className="space-y-1.5" data-testid="staff-import-preview-table">
                  <div className="flex items-center justify-between text-xs text-ink-muted">
                    <span>实时映射预览（前 {Math.min(csvPreview.rows.length, 5)} 条数据）</span>
                    <span>全宽展示，无水平裁切</span>
                  </div>
                  <ScrollCueContainer
                    direction="horizontal"
                    className="rounded-sm border border-line-soft"
                  >
                    <Table>
                      <TableHeader>
                        <TableRow>
                          {csvPreview.headers.map((header, idx) => (
                            <TableHead key={`${header}-${idx}`} className="text-xs">
                              {header || `列 ${idx + 1}`}
                            </TableHead>
                          ))}
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {csvPreview.rows.length === 0 ? (
                          <TableRow>
                            <TableCell
                              colSpan={csvPreview.headers.length}
                              className="py-4 text-center text-xs text-ink-muted"
                            >
                              暂无数据行，请在下方补充 CSV 内容。
                            </TableCell>
                          </TableRow>
                        ) : (
                          csvPreview.rows.map((row, rowIdx) => (
                            <TableRow key={rowIdx}>
                              {csvPreview.headers.map((_, colIdx) => (
                                <TableCell key={colIdx} className="font-mono text-xs">
                                  {row[colIdx] || "—"}
                                </TableCell>
                              ))}
                            </TableRow>
                          ))
                        )}
                      </TableBody>
                    </Table>
                  </ScrollCueContainer>
                </div>
              ) : null}

              <div className="grid gap-1.5">
                <Label htmlFor="csv-textarea-step2">
                  标准 CSV 内容（支持直接微调）
                </Label>
                <Textarea
                  id="csv-textarea-step2"
                  rows={6}
                  className="font-mono text-xs"
                  value={csvText}
                  onChange={(e) => {
                    setCsvText(e.target.value);
                    setCsvResult(null);
                  }}
                  placeholder={"姓名,邮箱,工号,任教学科\n张敏,zhang.min@school.edu.cn,T2026001,数学;物理"}
                  data-testid="csv-import-textarea"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setImportStep(1)}>
                  <ArrowLeft className="size-4" />
                  <span>上一步：重新上传</span>
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    disabled={csvBusy || !csvText.trim() || staffExceedsRowLimit}
                    data-testid="csv-import-dryrun-btn"
                    onClick={() => void handleCsvImport(true)}
                  >
                    {csvBusy ? "校验中..." : "逐行预校验"}
                  </Button>
                  <Button
                    type="button"
                    disabled={csvBusy || !csvText.trim() || staffExceedsRowLimit}
                    data-testid="csv-import-commit-btn"
                    onClick={() => void handleCsvImport(false)}
                  >
                    {csvBusy ? "导入中..." : "确认批量开通"}
                  </Button>
                </div>
              </div>
            </div>
          ) : null}

          {/* Step 3: Validation & Import Results */}
          {importStep === 3 ? (
            <div className="space-y-4">
              {csvResult ? (
                <div className="space-y-3 rounded-sm border border-line-soft bg-paper-shade/40 p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge variant="secondary">总行数：{csvResult.totalRows}</Badge>
                      <Badge variant="secondary">
                        {csvResult.dryRun ? `可导入：${csvResult.validCount}` : `已开通：${csvResult.createdCount}`}
                      </Badge>
                      <Badge variant="outline">重复：{csvResult.duplicateCount}</Badge>
                      <Badge variant={csvResult.invalidCount > 0 ? "destructive" : "outline"}>
                        异常：{csvResult.invalidCount}
                      </Badge>
                    </div>
                    {csvResult.invalidCount > 0 || csvResult.duplicateCount > 0 ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="staff-export-errors-btn"
                        onClick={handleExportStaffImportErrors}
                      >
                        <Download className="size-3.5" />
                        <span>导出异常/重复行 CSV</span>
                      </Button>
                    ) : null}
                  </div>

                  <ScrollCueContainer
                    direction="vertical"
                    showScrollButtons={false}
                    className="max-h-[420px]"
                  >
                    <Table>
                      <TableHeader>
                        <TableRow>
                          <TableHead>行号</TableHead>
                          <TableHead>姓名</TableHead>
                          <TableHead>邮箱</TableHead>
                          <TableHead>校验/导入结果</TableHead>
                          <TableHead className="text-right">激活链接</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {csvResult.rows.map((row) => (
                          <TableRow key={`${row.rowNumber}-${row.email}`}>
                            <TableCell className="font-mono text-xs">{row.rowNumber}</TableCell>
                            <TableCell className="text-xs font-medium">{row.displayName || "—"}</TableCell>
                            <TableCell className="font-mono text-xs">{row.email || "—"}</TableCell>
                            <TableCell className="text-xs">
                              {row.status === "created" ? (
                                <span className="inline-flex items-center gap-1 text-check-ink">
                                  <CheckCircle2 className="size-3.5" />
                                  {row.mailSent ? "已开通并发送邮件" : "已开通待激活"}
                                </span>
                              ) : row.status === "valid" ? (
                                <span className="text-check-ink">校验通过（可导入）</span>
                              ) : row.status === "duplicate" ? (
                                <span className="text-orange-text">重复跳过（{row.reason}）</span>
                              ) : (
                                <span className="text-red">格式异常（{row.reason}）</span>
                              )}
                            </TableCell>
                            <TableCell className="text-right">
                              {row.activationUrl ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => void copyToClipboard(row.activationUrl!)}
                                >
                                  <Copy className="size-3.5" />
                                  <span>复制</span>
                                </Button>
                              ) : (
                                <span className="text-xs text-ink-muted">—</span>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </ScrollCueContainer>
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setImportStep(2)}>
                  <ArrowLeft className="size-4" />
                  <span>返回调整映射与数据</span>
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  {csvResult?.dryRun && csvResult.validCount > 0 ? (
                    <Button
                      type="button"
                      disabled={csvBusy || staffExceedsRowLimit}
                      data-testid="csv-import-commit-btn"
                      onClick={() => void handleCsvImport(false)}
                    >
                      {csvBusy ? "导入中..." : `确认批量开通（${csvResult.validCount} 人）`}
                    </Button>
                  ) : null}
                  <Button type="button" variant="outline" onClick={exitBatchImportWizard}>
                    完成并返回教职工花名册
                  </Button>
                </div>
              </div>
            </div>
          ) : null}
        </Paper>
      </div>
    );
  }

  if (activeView === "offboard" && offboardTarget) {
    const offboardSteps = [
      { step: 1 as const, label: locale === "en" ? "1. Asset Inventory" : "1. 教学资产盘点" },
      { step: 2 as const, label: locale === "en" ? "2. Status & Successor" : "2. 停用方式与接任教师" },
      { step: 3 as const, label: locale === "en" ? "3. Confirm Handover" : "3. 最终确认与执行" },
    ];

    return (
      <div className="space-y-5" data-testid="school-staff-management-panel">
        <Paper
          stock="paper"
          rules="none"
          seed="staff-offboard-wizard"
          className="space-y-5 p-5"
          data-testid="staff-offboard-wizard"
        >
          {/* Wizard Header & Back Navigation */}
          <div className="space-y-1">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="-ml-2 text-ink-muted hover:text-ink"
              data-testid="staff-wizard-back-btn"
              onClick={exitOffboardWizard}
            >
              <ArrowLeft className="size-4" />
              <span>{locale === "en" ? "Back to Staff Directory" : "返回教职工花名册"}</span>
            </Button>
            <h3 className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
              <Building2 className="size-5 text-red" />
              <span>{t.staffOnboarding.offboardTitle}</span>
            </h3>
            <p className="text-xs text-ink-muted">{t.staffOnboarding.offboardDesc}</p>
          </div>

          {/* Target Staff Banner */}
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-shade/40 p-3.5 text-xs">
            <div>
              <div className="font-hand text-base font-bold text-ink">
                目标教职工：{offboardTarget.displayName}（{offboardTarget.email}）
              </div>
              <div className="mt-0.5 text-ink-muted">
                角色：{offboardTarget.role === "admin" ? "学校管理员" : "任课教师"} · 当前状态：{offboardTarget.status}
              </div>
            </div>
            {renderStatusBadge(offboardTarget.status, t)}
          </div>

          {/* 3-Step Indicator */}
          <div
            className="grid grid-cols-1 gap-2 sm:grid-cols-3"
            data-testid="staff-offboard-stepper"
          >
            {offboardSteps.map(({ step, label }) => {
              const isCurrent = offboardStep === step;
              const isDone = offboardStep > step;
              const canJump =
                step === 1 ||
                (step === 2 && Boolean(handoverPreview) && !handoverError) ||
                (step === 3 &&
                  Boolean(handoverPreview) &&
                  !handoverError &&
                  (!handoverPreview?.requiresSuccessor || Boolean(offboardSuccessorId)));
              return (
                <button
                  key={step}
                  type="button"
                  disabled={!canJump}
                  aria-current={isCurrent ? "step" : undefined}
                  data-testid={`staff-offboard-step-${step}`}
                  onClick={() => setOffboardStep(step)}
                  className={`flex items-center justify-between rounded-sm border px-3 py-2 text-left text-xs transition-[background-color,border-color,transform] active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                    isCurrent
                      ? "border-ink bg-paper font-medium text-ink shadow-xs"
                      : isDone
                        ? "border-line-soft bg-paper-shade/60 text-ink hover:bg-paper-shade"
                        : "border-line-soft bg-paper-shade/25 text-ink-muted disabled:opacity-60"
                  }`}
                >
                  <span>{label}</span>
                  {isDone ? <CheckCircle2 className="size-3.5 text-check-ink" /> : null}
                </button>
              );
            })}
          </div>

          <Separator />

          {/* Step 1: Asset Inventory */}
          {offboardStep === 1 ? (
            <div className="space-y-4">
              {handoverLoading ? (
                <div className="py-8 text-center text-xs text-ink-muted">
                  正在盘点该教师名下的班主任班级、协作班级与任教课程...
                </div>
              ) : handoverError ? (
                <Alert variant="destructive" data-testid="offboard-handover-error">
                  <AlertTriangle className="size-4" />
                  <AlertTitle>
                    {locale === "en"
                      ? "Failed to load handover inventory"
                      : "交接清单盘点失败，暂不可确认停用"}
                  </AlertTitle>
                  <AlertDescription className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span>{handoverError}</span>
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      data-testid="offboard-handover-retry-btn"
                      onClick={() => void loadHandoverPreview(offboardTarget)}
                    >
                      <RefreshCw className="size-3.5" />
                      <span>{locale === "en" ? "Retry inventory" : "重新盘点"}</span>
                    </Button>
                  </AlertDescription>
                </Alert>
              ) : handoverPreview ? (
                <div className="space-y-4">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                    <div className="rounded-sm border border-line-soft bg-paper p-3 text-center">
                      <div className="text-xs text-ink-muted">班主任班级</div>
                      <div className="mt-1 font-hand text-2xl font-bold tabular-nums text-ink">
                        {handoverPreview.homeroomClasses.length}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper p-3 text-center">
                      <div className="text-xs text-ink-muted">协作班级</div>
                      <div className="mt-1 font-hand text-2xl font-bold tabular-nums text-ink">
                        {handoverPreview.collaboratorClasses.length}
                      </div>
                    </div>
                    <div className="rounded-sm border border-line-soft bg-paper p-3 text-center">
                      <div className="text-xs text-ink-muted">任教课程</div>
                      <div className="mt-1 font-hand text-2xl font-bold tabular-nums text-ink">
                        {handoverPreview.courses.length}
                      </div>
                    </div>
                  </div>

                  {handoverPreview.requiresSuccessor ? (
                    <Alert variant="destructive">
                      <AlertTriangle className="size-4" />
                      <AlertTitle>需要指定接任教师</AlertTitle>
                      <AlertDescription>
                        {t.staffOnboarding.offboardSuccessorRequiredWarning}
                      </AlertDescription>
                    </Alert>
                  ) : null}

                  {handoverPreview.homeroomClasses.length > 0 ? (
                    <div className="text-xs">
                      <div className="mb-1.5 font-medium text-ink">待移交班主任班级：</div>
                      <div className="flex flex-wrap gap-1.5">
                        {handoverPreview.homeroomClasses.map((c) => (
                          <Badge key={c.classId} variant="outline">
                            {c.className} ({c.academicYear})
                          </Badge>
                        ))}
                      </div>
                    </div>
                  ) : null}

                  {handoverPreview.courses.length > 0 ? (
                    <div className="text-xs">
                      <div className="mb-1.5 font-medium text-ink">待移交任教课程：</div>
                      <div className="flex flex-wrap gap-1.5">
                        {handoverPreview.courses.map((crs) => (
                          <Badge key={crs.courseId} variant="outline">
                            {crs.nameZh} ({crs.code})
                          </Badge>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <Button type="button" variant="outline" onClick={exitOffboardWizard}>
                  取消并返回
                </Button>
                <Button
                  type="button"
                  disabled={handoverLoading || !handoverPreview || Boolean(handoverError)}
                  data-testid="offboard-next-to-successor"
                  onClick={() => setOffboardStep(2)}
                >
                  <span>下一步：停用方式与接任教师</span>
                  <ArrowRight className="size-4" />
                </Button>
              </div>
            </div>
          ) : null}

          {/* Step 2: Status & Successor Selection */}
          {offboardStep === 2 ? (
            <div className="space-y-4">
              <div className="grid gap-4 md:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label>{t.staffOnboarding.offboardStatusLabel}</Label>
                  <Select
                    value={offboardStatus}
                    onValueChange={(v) => setOffboardStatus(v as "inactive" | "suspended")}
                  >
                    <SelectTrigger data-testid="offboard-status-select">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="inactive">离职停用 (inactive)</SelectItem>
                      <SelectItem value="suspended">暂停账号 (suspended)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="grid gap-1.5">
                  <Label>
                    {t.staffOnboarding.offboardSuccessorLabel}
                    {handoverPreview?.requiresSuccessor ? " *" : "（选填）"}
                  </Label>
                  <Select
                    value={offboardSuccessorId || "__none__"}
                    onValueChange={(v) => setOffboardSuccessorId(v === "__none__" ? "" : v)}
                  >
                    <SelectTrigger
                      data-testid="offboard-successor-select"
                      disabled={successorCandidatesLoading}
                    >
                      <SelectValue
                        placeholder={
                          successorCandidatesLoading
                            ? locale === "en"
                              ? "Loading active teachers..."
                              : "正在加载全校在职接任教师..."
                            : "选择同校在职接任教师..."
                        }
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {!handoverPreview?.requiresSuccessor ? (
                        <SelectItem value="__none__">不指定接任人（名下无待交接课程/班主任班级）</SelectItem>
                      ) : null}
                      {activeSuccessorCandidates.map((cand) => (
                        <SelectItem key={cand.id} value={cand.id}>
                          {cand.displayName}（{cand.email}）
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="offboard-reason">停用/交接备注（写入安全审计日志，选填）</Label>
                <Input
                  id="offboard-reason"
                  value={offboardReason}
                  onChange={(e) => setOffboardReason(e.target.value)}
                  placeholder="例如：学期末调岗离任"
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setOffboardStep(1)}>
                  <ArrowLeft className="size-4" />
                  <span>上一步：查看盘点清单</span>
                </Button>
                <Button
                  type="button"
                  disabled={Boolean(handoverPreview?.requiresSuccessor && !offboardSuccessorId)}
                  data-testid="offboard-next-to-confirm"
                  onClick={() => setOffboardStep(3)}
                >
                  <span>下一步：最终确认</span>
                  <ArrowRight className="size-4" />
                </Button>
              </div>
            </div>
          ) : null}

          {/* Step 3: Final Confirmation */}
          {offboardStep === 3 ? (
            <div className="space-y-4">
              <Alert variant="destructive">
                <AlertTriangle className="size-4" />
                <AlertTitle>请核对以下事务性停用与资产交接清单</AlertTitle>
                <AlertDescription className="mt-1 text-xs">
                  确认后将立即吊销该账号的全部登录会话，并在同一数据库事务内完成班主任班级与任教课程的接任移交。
                </AlertDescription>
              </Alert>

              <div className="grid gap-3 rounded-sm border border-line-soft bg-paper-shade/40 p-4 text-xs sm:grid-cols-2">
                <div>
                  <span className="text-ink-muted">目标账号：</span>
                  <span className="font-medium text-ink">
                    {offboardTarget.displayName}（{offboardTarget.email}）
                  </span>
                </div>
                <div>
                  <span className="text-ink-muted">变更后状态：</span>
                  <span className="font-medium text-ink">
                    {offboardStatus === "inactive" ? "离职停用 (inactive)" : "暂停账号 (suspended)"}
                  </span>
                </div>
                <div>
                  <span className="text-ink-muted">接任教师：</span>
                  <span className="font-medium text-ink">
                    {selectedSuccessor
                      ? `${selectedSuccessor.displayName}（${selectedSuccessor.email}）`
                      : "不指定接任人"}
                  </span>
                </div>
                <div>
                  <span className="text-ink-muted">交接范围：</span>
                  <span className="font-medium text-ink">
                    {handoverPreview?.homeroomClasses.length ?? 0} 个班主任班级 ·{" "}
                    {handoverPreview?.courses.length ?? 0} 门任教课程
                  </span>
                </div>
                {offboardReason.trim() ? (
                  <div className="sm:col-span-2">
                    <span className="text-ink-muted">审计备注：</span>
                    <span className="text-ink">{offboardReason.trim()}</span>
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setOffboardStep(2)}>
                  <ArrowLeft className="size-4" />
                  <span>上一步：修改交接设置</span>
                </Button>
                <Button
                  type="button"
                  variant="destructive"
                  disabled={
                    offboardSubmitting ||
                    handoverLoading ||
                    !handoverPreview ||
                    Boolean(handoverError) ||
                    Boolean(handoverPreview?.requiresSuccessor && !offboardSuccessorId)
                  }
                  data-testid="offboard-confirm-submit"
                  onClick={() => void handleConfirmOffboard()}
                >
                  {offboardSubmitting ? "正在执行事务交接..." : t.staffOnboarding.offboardConfirmBtn}
                </Button>
              </div>
            </div>
          ) : null}
        </Paper>
      </div>
    );
  }

  return (
    <div className="space-y-5" data-testid="school-staff-management-panel">
      {/* KPI Summary Cards */}
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <IndexCard seed="staff-kpi-total" hole>
          <IndexCardHeader>
            <IndexCardTitle className="text-xs text-ink-muted">{t.staffOnboarding.kpiTotal}</IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
            {counts.total}
          </IndexCardContent>
        </IndexCard>
        <IndexCard seed="staff-kpi-active" hole>
          <IndexCardHeader>
            <IndexCardTitle className="text-xs text-ink-muted">{t.staffOnboarding.kpiActive}</IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink">
            {counts.active}
          </IndexCardContent>
        </IndexCard>
        <IndexCard seed="staff-kpi-unclaimed" hole>
          <IndexCardHeader>
            <IndexCardTitle className="text-xs text-ink-muted">{t.staffOnboarding.kpiUnclaimed}</IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink-you">
            {counts.unclaimed}
          </IndexCardContent>
        </IndexCard>
        <IndexCard seed="staff-kpi-offboarded" hole>
          <IndexCardHeader>
            <IndexCardTitle className="text-xs text-ink-muted">{t.staffOnboarding.kpiDeactivated}</IndexCardTitle>
          </IndexCardHeader>
          <IndexCardContent className="font-hand text-3xl font-bold tabular-nums text-ink-muted">
            {counts.deactivated}
          </IndexCardContent>
        </IndexCard>
      </div>

      {/* Latest Issued Activation Link Banner */}
      {lastIssuedInvite?.invite.activationUrl ? (
        <Alert data-testid="staff-issued-activation-banner">
          <Link2 className="size-4" />
          <AlertTitle>
            一次性激活链接已签发 · {lastIssuedInvite.displayName}（{lastIssuedInvite.email}）
          </AlertTitle>
          <AlertDescription className="mt-2 space-y-2">
            <p className="text-xs text-ink-muted">
              {lastIssuedInvite.invite.mailSent
                ? "系统已同步发送激活邮件；您也可以直接复制下方链接转发给教师（有效期 72 小时，仅限单次激活）。"
                : lastIssuedInvite.invite.mailWarning ||
                  "当前未配置邮件服务，请复制下方一次性激活链接发送给教师（有效期 72 小时，仅限单次激活）。"}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <Input
                readOnly
                value={lastIssuedInvite.invite.activationUrl}
                className="flex-1 font-mono text-xs"
                data-testid="staff-issued-activation-url"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void copyToClipboard(lastIssuedInvite.invite.activationUrl!)}
              >
                <Copy className="size-3.5" />
                <span>{t.staffOnboarding.copyLinkBtn}</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setLastIssuedInvite(null)}
              >
                关闭
              </Button>
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {/* Main Directory Paper */}
      <Paper stock="paper" rules="none" seed="staff-directory-paper" className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="flex items-center gap-1.5 font-hand text-xl font-bold text-ink">
                <Users className="size-5 text-ink-you" />
                <span>{t.staffOnboarding.panelTitle}</span>
              </h3>
              <Badge variant={mailConfigured ? "secondary" : "outline"} className="gap-1">
                <Mail className="size-3" />
                <span>
                  {mailConfigured
                    ? t.staffOnboarding.mailConfiguredBadge
                    : t.staffOnboarding.mailUnconfiguredBadge}
                </span>
              </Badge>
            </div>
            <p className="mt-1 text-xs text-ink-muted">{t.staffOnboarding.panelSubtitle}</p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={provisionOpen ? "secondary" : "default"}
              data-testid="staff-open-provision-btn"
              onClick={() => setProvisionOpen((prev) => !prev)}
            >
              <UserPlus className="size-4" />
              <span>{provisionOpen ? "收起开通表单" : t.staffOnboarding.provisionSingleBtn}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="staff-open-csv-btn"
              onClick={openBatchImportWizard}
            >
              <FileSpreadsheet className="size-4" />
              <span>{t.staffOnboarding.batchImportBtn}</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={loading}
              onClick={() => void loadStaff()}
            >
              <RefreshCw className={`size-4 ${loading ? "animate-spin" : ""}`} />
            </Button>
          </div>
        </div>

        <Separator className="my-4" />

        {/* Single Teacher Inline Provisioning Form */}
        {provisionOpen ? (
          <div
            data-testid="staff-provision-inline-form"
            className="mb-4 space-y-3 rounded-sm border border-line bg-paper-soft/70 p-4"
          >
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h4 className="flex items-center gap-1.5 font-hand text-base font-bold text-ink">
                  <UserPlus className="size-4 text-ink-you" />
                  <span>{t.staffOnboarding.provisionSingleBtn}</span>
                </h4>
                <p className="mt-0.5 text-xs text-ink-muted">
                  创建待激活（unclaimed）教师档案并签发 72 小时一次性激活令牌；仅姓名与电子邮箱为必填项。
                </p>
              </div>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                aria-label="收起单人开通表单"
                onClick={() => setProvisionOpen(false)}
              >
                <X className="size-3.5" />
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="grid gap-1.5">
                <Label htmlFor="prov-name" className="text-xs">
                  教师姓名 *
                </Label>
                <Input
                  id="prov-name"
                  value={provName}
                  onChange={(e) => setProvName(e.target.value)}
                  placeholder="例如：张敏"
                  data-testid="provision-teacher-name"
                  className="h-9 text-xs"
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="prov-email" className="text-xs">
                  电子邮箱 *
                </Label>
                <Input
                  id="prov-email"
                  type="email"
                  value={provEmail}
                  onChange={(e) => setProvEmail(e.target.value)}
                  placeholder="teacher@school.edu.cn"
                  data-testid="provision-teacher-email"
                  className="h-9 text-xs"
                />
              </div>
            </div>

            <Collapsible open={provOptionalOpen} onOpenChange={setProvOptionalOpen}>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <CollapsibleTrigger asChild>
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    data-testid="provision-optional-fields-toggle"
                    className="gap-1 px-1 text-xs text-ink-muted hover:text-ink"
                  >
                    <ChevronDown
                      className={`size-3.5 transition-transform ${provOptionalOpen ? "rotate-180" : ""}`}
                    />
                    <span>
                      {provOptionalOpen
                        ? "收起选填信息"
                        : "展开选填信息（英文名、工号、手机号、任教学科）"}
                    </span>
                  </Button>
                </CollapsibleTrigger>

                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => setProvisionOpen(false)}
                  >
                    取消
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    disabled={provSubmitting}
                    data-testid="provision-teacher-submit"
                    onClick={() => void handleProvisionSubmit()}
                  >
                    {provSubmitting ? "开通中..." : "确认开通并生成激活链接"}
                  </Button>
                </div>
              </div>

              <CollapsibleContent className="mt-3 border-t border-line-soft pt-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                  <div className="grid gap-1.5">
                    <Label htmlFor="prov-name-en" className="text-xs">
                      英文名（选填）
                    </Label>
                    <Input
                      id="prov-name-en"
                      value={provNameEn}
                      onChange={(e) => setProvNameEn(e.target.value)}
                      placeholder="Min Zhang"
                      className="h-9 text-xs"
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="prov-emp" className="text-xs">
                      工号（选填）
                    </Label>
                    <Input
                      id="prov-emp"
                      value={provEmployeeNo}
                      onChange={(e) => setProvEmployeeNo(e.target.value)}
                      placeholder="T2026001"
                      className="h-9 text-xs"
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="prov-phone" className="text-xs">
                      手机号（选填）
                    </Label>
                    <Input
                      id="prov-phone"
                      value={provPhone}
                      onChange={(e) => setProvPhone(e.target.value)}
                      placeholder="13800138000"
                      className="h-9 text-xs"
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="prov-subjects" className="text-xs">
                      任教学科（逗号分隔，选填）
                    </Label>
                    <Input
                      id="prov-subjects"
                      value={provSubjects}
                      onChange={(e) => setProvSubjects(e.target.value)}
                      placeholder="数学, 物理"
                      className="h-9 text-xs"
                    />
                  </div>
                </div>
              </CollapsibleContent>
            </Collapsible>
          </div>
        ) : null}

        {/* Search & Status Filter Bar */}
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="relative min-w-[220px] flex-1">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-ink-muted" />
            <Input
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={t.staffOnboarding.searchPlaceholder}
              className="pl-8"
              data-testid="staff-search-input"
            />
          </div>
          <Select
            value={statusFilter}
            onValueChange={(v) => setStatusFilter(v as StaffStatus | "all")}
          >
            <SelectTrigger className="w-[180px]" data-testid="staff-status-filter">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t.staffOnboarding.statusAll}</SelectItem>
              <SelectItem value="active">{t.staffOnboarding.statusActive}</SelectItem>
              <SelectItem value="unclaimed">{t.staffOnboarding.statusUnclaimed}</SelectItem>
              <SelectItem value="inactive">{t.staffOnboarding.statusInactive}</SelectItem>
              <SelectItem value="suspended">{t.staffOnboarding.statusSuspended}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {loading && staff.length === 0 ? (
          <div className="py-10 text-center text-sm text-ink-muted">正在加载本校教职工花名册...</div>
        ) : staff.length === 0 ? (
          <Empty seed="staff-empty">
            <EmptyHeader>
              <EmptyMedia doodle="book" size={56} />
              <EmptyTitle>暂无匹配的教职工记录</EmptyTitle>
              <EmptyDescription>
                可点击右上角「开通教师账号」或「CSV 批量导入」为本校教师开通账号。
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <ScrollCueContainer direction="horizontal">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>教职工 / 邮箱</TableHead>
                  <TableHead>工号 / 学科</TableHead>
                  <TableHead>角色</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>名下班级与课程</TableHead>
                  <TableHead className="text-right">操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {staff.map((member) => {
                  const isSelf = member.id === currentUserId;
                  return (
                    <TableRow key={member.id} data-testid={`staff-row-${member.id}`}>
                      <TableCell>
                        <div className="font-hand font-bold text-ink">
                          {member.displayName}
                          {isSelf ? (
                            <span className="ml-1.5 text-xs font-normal text-ink-muted">(当前账号)</span>
                          ) : null}
                        </div>
                        <div className="font-mono text-xs text-ink-muted">{member.email}</div>
                      </TableCell>
                      <TableCell className="text-xs">
                        <div className="font-mono text-ink">{member.employeeNo || "—"}</div>
                        {member.subjects.length > 0 ? (
                          <div className="mt-0.5 text-ink-muted">{member.subjects.join(" / ")}</div>
                        ) : null}
                      </TableCell>
                      <TableCell>
                        <Badge variant={member.role === "admin" ? "default" : "outline"}>
                          {member.role === "admin" ? "学校管理员" : "任课教师"}
                        </Badge>
                      </TableCell>
                      <TableCell>{renderStatusBadge(member.status, t)}</TableCell>
                      <TableCell className="text-xs text-ink-muted">
                        <div>班主任 {member.homeroomClassCount} · 协作 {member.collaboratorClassCount}</div>
                        <div>任教课程 {member.courseCount}</div>
                      </TableCell>
                      <TableCell className="text-right">
                        <div className="flex flex-wrap items-center justify-end gap-1.5">
                          {member.status === "unclaimed" ? (
                            <>
                              <Button
                                type="button"
                                size="sm"
                                variant="outline"
                                disabled={busyActionId !== null}
                                onClick={() => void handleReissueInvite(member)}
                              >
                                <Link2 className="size-3.5" />
                                <span>{t.staffOnboarding.reissueInviteBtn}</span>
                              </Button>
                              {member.hasPendingInvite ? (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="ghost"
                                  disabled={busyActionId !== null}
                                  onClick={() => void handleRevokeInvite(member)}
                                >
                                  <XCircle className="size-3.5" />
                                  <span>{t.staffOnboarding.revokeInviteBtn}</span>
                                </Button>
                              ) : null}
                            </>
                          ) : null}

                          {member.status === "active" ? (
                            (() => {
                              const isLastActiveAdmin =
                                member.role === "admin" && activeAdminCount <= 1;
                              return (
                                <Button
                                  type="button"
                                  size="sm"
                                  variant="outline"
                                  disabled={busyActionId !== null || isLastActiveAdmin}
                                  title={
                                    isLastActiveAdmin
                                      ? locale === "en"
                                        ? "At least one active school administrator is required"
                                        : "全校至少需保留一名在职管理员，无法撤销"
                                      : undefined
                                  }
                                  data-testid={`staff-toggle-admin-btn-${member.id}`}
                                  onClick={() => void handleToggleAdminRole(member)}
                                >
                                  {member.role === "admin" ? (
                                    <>
                                      <ShieldOff className="size-3.5" />
                                      <span>{t.staffOnboarding.revokeAdminBtn}</span>
                                    </>
                                  ) : (
                                    <>
                                      <Shield className="size-3.5" />
                                      <span>{t.staffOnboarding.grantAdminBtn}</span>
                                    </>
                                  )}
                                </Button>
                              );
                            })()
                          ) : null}

                          {member.status === "active" || member.status === "unclaimed" ? (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="text-red"
                              disabled={busyActionId !== null}
                              data-testid={`staff-offboard-btn-${member.id}`}
                              onClick={() => void openOffboardWizard(member)}
                            >
                              <UserMinus className="size-3.5" />
                              <span>{t.staffOnboarding.offboardBtn}</span>
                            </Button>
                          ) : null}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </ScrollCueContainer>
        )}
      </Paper>

      <SeatLimitUpgradeDialog
        open={seatLimitPrompt !== null}
        onOpenChange={(open) => {
          if (!open) setSeatLimitPrompt(null);
        }}
        details={seatLimitPrompt?.details ?? null}
        userRole={userRole}
        actionContext={seatLimitPrompt?.actionContext}
        onNavigateToBilling={() => {
          setProvisionOpen(false);
          if (onOpenSchoolBilling) {
            onOpenSchoolBilling();
          } else {
            openSchoolBillingCenter("plans");
          }
        }}
      />
    </div>
  );
}
