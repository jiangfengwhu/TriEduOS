import {
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
} from "react";
import {
  AlertTriangle,
  Archive,
  BookOpenCheck,
  ChevronDown,
  ClipboardCheck,
  Copy,
  Download,
  FileSpreadsheet,
  HeartHandshake,
  IdCard,
  KeyRound,
  Link2,
  Loader2,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Pencil,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Upload,
  UserPlus,
  UserSearch,
  Users,
  X,
} from "lucide-react";
import type {
  AssignmentQuestion,
  BatchParentLinkItem,
  BatchParentLinksResponse,
  ClassStudentSummary,
  ClassStudyGroup,
  K12Stage,
  LessonPlanToAssignmentDraft,
  ResetClassStudentPasswordResponse,
  SchoolClassSummary,
  SchoolTeacherOption,
  StudentProfile360Response,
  StudentProfile360ScoreItem,
  UserRole,
} from "@shared/types";
import { useI18n } from "@/i18n/context";
import {
  addClassTeacher,
  archiveClass,
  batchGenerateClassParentLinks,
  batchIssueClassClaimCodes,
  createClass,
  createClassStudyGroup,
  exportClassStudentsCsv,
  extractSeatLimitErrorDetails,
  fetchClassInviteCode,
  fetchStudentProfile360Api,
  importClassStudents,
  issueStudentPasswordResetToken,
  listClassesByStatus,
  listClassStudents,
  listClassStudyGroups,
  listClassTeachers,
  listSchoolTeachers,
  openSchoolBillingCenter,
  removeClassStudent,
  removeClassTeacher,
  resetClassStudentPassword,
  restoreClass,
  rotateClassInviteCode,
  rotateStudentClaimCode,
  triggerCsvDownload,
  updateClassInfo,
  updateClassInviteCode,
  type ClassLifecycleSummary,
  type ClassStatusFilter,
  type ClassStudentClaimCodeItem,
  type ClassTeacherRole,
  type ClassTeacherSummary,
  type SeatLimitErrorDetails,
} from "@/api";
import { generateQrSvgData } from "@/lib/qrcode";
import {
  buildClassInviteUrl,
  buildParentBindUrl,
  buildParentLinksCsv,
  buildStudentClaimUrl,
} from "@/lib/invite-codes";
import {
  MAX_IMPORT_FILE_BYTES,
  assignTemporaryStudentNos,
  buildStudentImportErrorsCsv,
  buildStudentRosterCsvTemplate,
  decodeTextBufferAuto,
  formatRosterRowErrorReason,
  isLegacyXlsFile,
  parseCsvMatrix,
  parseCsvRosterText,
  parseRosterSheet,
  parseWorkbookFromXlsxBuffer,
  type ParsedWorkbook,
  type RosterColumnMapping,
} from "@/lib/roster-import";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { IndexCard, IndexCardContent, IndexCardFooter, IndexCardHeader, IndexCardTitle } from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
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
import { Stamp } from "@/components/ui/stamp";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import {
  useRoleSandboxWriteGuard,
  WorkbenchErrorState,
  WorkbenchSectionSkeleton,
} from "@/features/shared/workbench-primitives";
import {
  getAsyncErrorMessage,
  isAbortLikeError,
  useLatestAsyncRequest,
} from "@/lib/use-latest-async-request";
import type { TeacherTabId } from "./shared";
import {
  useTeacherViewAssistantContext,
  type TeacherViewAssistantContextInput,
} from "./useTeacherViewAssistantContext";
import {
  BehaviorLogEncouragementBadge,
  StudentProfile360LoopbackCard,
} from "./StudentProfile360LoopbackCard";
import { SeatLimitUpgradeDialog } from "./SeatLimitUpgradeDialog";
import { TermReportCardDrawer } from "./TermReportCardDrawer";
import {
  useWorkspaceUrlSubView,
  WorkspacePageView,
} from "@/features/shell/WorkspaceRouteContext";

export function getCurrentAcademicYear(now: Date = new Date()): string {
  const year = now.getFullYear();
  return now.getMonth() >= 8 ? `${year}-${year + 1}` : `${year - 1}-${year}`;
}

export interface InferredClassMeta {
  stage?: K12Stage;
  gradeLevel?: number;
  academicYear: string;
}

const CHINESE_GRADE_MAP: Record<string, number> = {
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
  十: 10,
  十一: 11,
  十二: 12,
};

export function inferClassMetaFromName(
  className: string,
  now: Date = new Date(),
): InferredClassMeta {
  const academicYear = getCurrentAcademicYear(now);
  const text = className.trim();
  if (!text) {
    return { academicYear };
  }

  // 高一/高二/高三
  const highMatch = text.match(/高([一二三123])/);
  if (highMatch) {
    const token = highMatch[1];
    const offset =
      token === "一" || token === "1" ? 10 : token === "二" || token === "2" ? 11 : 12;
    return { stage: "high", gradeLevel: offset, academicYear };
  }

  // 初一/初二/初三
  const middleMatch = text.match(/初([一二三123])/);
  if (middleMatch) {
    const token = middleMatch[1];
    const offset =
      token === "一" || token === "1" ? 7 : token === "二" || token === "2" ? 8 : 9;
    return { stage: "middle", gradeLevel: offset, academicYear };
  }

  // 小一..小六
  const elemShortMatch = text.match(/小([一二三四五六1-6])/);
  if (elemShortMatch) {
    const token = elemShortMatch[1];
    const grade = CHINESE_GRADE_MAP[token] ?? Number(token);
    if (grade >= 1 && grade <= 6) {
      return { stage: "elementary", gradeLevel: grade, academicYear };
    }
  }

  // 一年级..十二年级 / 1年级..12年级
  const cnGradeMatch = text.match(/(十二|十一|[一二三四五六七八九十])年级/);
  if (cnGradeMatch) {
    const grade = CHINESE_GRADE_MAP[cnGradeMatch[1]];
    if (grade) {
      const stage: K12Stage = grade <= 6 ? "elementary" : grade <= 9 ? "middle" : "high";
      return { stage, gradeLevel: grade, academicYear };
    }
  }

  const numGradeMatch = text.match(/(1[0-2]|[1-9])\s*年级/);
  if (numGradeMatch) {
    const grade = Number(numGradeMatch[1]);
    if (grade >= 1 && grade <= 12) {
      const stage: K12Stage = grade <= 6 ? "elementary" : grade <= 9 ? "middle" : "high";
      return { stage, gradeLevel: grade, academicYear };
    }
  }

  return { academicYear };
}

import type { PendingEntityFocus } from "@/lib/agent-store";
import { useAgentWorkspaceRefresh } from "@/lib/use-agent-workspace-refresh";

export interface TeacherClassesViewProps {
  initialClasses: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  currentUserId?: string;
  currentUserRole?: UserRole;
  onNavigateTab?: (tab: TeacherTabId) => void;
  onOpenSchoolBilling?: () => void;
  onCreateTargetedAssignment?: (draft: LessonPlanToAssignmentDraft) => void;
  onMessageStudent?: (studentId: string, classId?: string, parentId?: string) => void;
  onRefreshWorkspace?: () => void;
  initialSearchQuery?: string | null;
  initialAction?: "create-study-group" | null;
  onClearInitialAction?: () => void;
  pendingEntityFocus?: PendingEntityFocus | null;
  onClearEntityFocus?: (nonce?: number) => void;
}

const STAGE_LABELS: Record<K12Stage, string> = {
  elementary: "小学",
  middle: "初中",
  high: "高中",
};

const TEACHER_ROLE_LABELS: Record<ClassTeacherRole, string> = {
  homeroom: "班主任",
  subject_teacher: "任课教师",
  assistant: "助教",
};

const EMPTY_ROSTER_GROUPS: readonly string[] = [];

function formatParentRelationshipLabel(rel?: string): string {
  return rel === "mother" ? "妈妈" : rel === "father" ? "爸爸" : "监护人";
}

export function filterRosterStudents(
  students: readonly ClassStudentSummary[],
  query: string,
): ClassStudentSummary[] {
  const q = query.trim().toLowerCase();
  if (!q) return students as ClassStudentSummary[];
  return students.filter(
    (s) =>
      s.displayName.toLowerCase().includes(q) ||
      (s.email && s.email.toLowerCase().includes(q)) ||
      (s.studentNo && s.studentNo.toLowerCase().includes(q)),
  );
}

export function toggleFilteredStudentSelectionIds(
  prevSelectedIds: readonly string[],
  filteredStudents: readonly ClassStudentSummary[],
  checked: boolean,
): string[] {
  const filteredIds = filteredStudents.map((s) => s.studentId);
  if (checked) {
    return Array.from(new Set([...prevSelectedIds, ...filteredIds]));
  }
  const removeSet = new Set(filteredIds);
  return prevSelectedIds.filter((id) => !removeSet.has(id));
}

export function getRosterTierGroupBadgeClassName(groupName: string): string {
  const normalized = groupName.trim();
  const base = "text-xs font-medium whitespace-nowrap";
  if (/冲刺|提高|拔高|竞赛|培优/.test(normalized)) {
    return `${base} border-ink-you/45 bg-ink-you/10 text-ink-you dark:border-ink-you/55 dark:bg-ink-you/15 dark:text-ink-you`;
  }
  if (/基础|巩固|夯实|补差/.test(normalized)) {
    return `${base} border-orange-text/45 bg-orange-text/10 text-orange-text dark:border-orange-text/55 dark:bg-orange-text/15 dark:text-orange-text`;
  }
  if (/进阶|拓展|实验|探究/.test(normalized)) {
    return `${base} border-check-ink/45 bg-green/10 text-check-ink dark:border-green/55 dark:bg-green/15 dark:text-green`;
  }
  return `${base} border-ink-you/40 bg-ink-you/10 text-ink dark:border-ink-you/50 dark:bg-ink-you/20 dark:text-ink`;
}

export interface RosterResetPopoverState {
  activeClassInviteCode: string;
  directResetResult: ResetClassStudentPasswordResponse | null;
  resetTokenInfo: { token: string; expiresAt: string } | null;
  issuingReset: boolean;
  customResetPassword: string;
  resetAdvancedOpen: boolean;
  onDirectResetPassword: () => void;
  onIssuePasswordReset: (student: ClassStudentSummary) => void;
  onCustomResetPasswordChange: (value: string) => void;
  onResetAdvancedOpenChange: (open: boolean) => void;
}

export interface RosterStudentRowProps {
  stu: ClassStudentSummary;
  rowIndex: number;
  groups: readonly string[];
  isSelected: boolean;
  canMessageStudent: boolean;
  isResetOpen: boolean;
  resetPopoverState: RosterResetPopoverState | null;
  onToggleSelect: (studentId: string, checked: boolean) => void;
  onOpenProfile360: (student: ClassStudentSummary) => void;
  onMessageParent: (studentId: string, parentId: string) => void;
  onOpenResetPassword: (student: ClassStudentSummary) => void;
  onCloseResetPassword: (studentId: string) => void;
  onRequestRemoveStudent: (student: ClassStudentSummary) => void;
}

export const RosterStudentRow = memo(function RosterStudentRow({
  stu,
  rowIndex,
  groups,
  isSelected,
  canMessageStudent,
  isResetOpen,
  resetPopoverState,
  onToggleSelect,
  onOpenProfile360,
  onMessageParent,
  onOpenResetPassword,
  onCloseResetPassword,
  onRequestRemoveStudent,
}: RosterStudentRowProps) {
  const linkedParents = stu.linkedParents ?? [];
  const isParentBound = Boolean(stu.parentBound && linkedParents.length > 0);
  const fullParentsTooltip = isParentBound
    ? `已绑定家长（${linkedParents
        .map((p) => `${p.displayName}·${formatParentRelationshipLabel(p.relationship)}`)
        .join("、")}）`
    : undefined;
  const compactParentLabel = isParentBound
    ? linkedParents.length === 1
      ? `已绑定 · ${linkedParents[0].displayName}`
      : `已绑定 · ${linkedParents[0].displayName} 等${linkedParents.length}人`
    : "未绑定";

  return (
    <TableRow data-state={isSelected ? "selected" : undefined}>
      <TableCell className="w-10">
        <Checkbox
          disableInk
          checked={isSelected}
          aria-label={`勾选学生 ${stu.displayName}`}
          data-testid={`roster-select-${stu.studentId}`}
          onCheckedChange={(checked) => onToggleSelect(stu.studentId, checked === true)}
        />
      </TableCell>
      <TableCell className="font-mono text-xs tabular-nums text-ink-muted">
        {stu.studentNo || String(rowIndex + 1).padStart(2, "0")}
      </TableCell>
      <TableCell className="font-hand font-bold text-ink">
        <button
          type="button"
          data-testid={`roster-student-profile360-name-${stu.studentId}`}
          onClick={() => void onOpenProfile360(stu)}
          className="rounded-sm text-left underline-offset-4 transition-[color,transform] hover:text-ink-you hover:underline active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
        >
          {stu.displayName}
        </button>
      </TableCell>
      <TableCell
        className="max-w-[180px] truncate text-xs text-ink-muted"
        title={stu.email || undefined}
      >
        {stu.email || "预邀未认领"}
      </TableCell>
      <TableCell
        data-testid={`roster-parent-status-${stu.studentId}`}
        className="max-w-[160px]"
      >
        {isParentBound ? (
          <Badge
            disableInk
            variant="outline"
            title={fullParentsTooltip}
            className="h-auto min-h-6 max-w-full whitespace-nowrap border-check-ink/45 bg-green/10 px-2 py-0.5 text-xs leading-snug text-check-ink dark:border-green/50 dark:bg-green/15 dark:text-green"
          >
            <span className="truncate">{compactParentLabel}</span>
          </Badge>
        ) : (
          <Badge disableInk variant="outline" className="h-auto min-h-6 py-0.5 text-xs text-ink-muted">
            未绑定
          </Badge>
        )}
      </TableCell>
      <TableCell>
        {groups.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {groups.map((g) => (
              <Badge
                key={g}
                disableInk
                variant="outline"
                data-testid={`roster-group-badge-${stu.studentId}`}
                title={g}
                className={getRosterTierGroupBadgeClassName(g)}
              >
                {g}
              </Badge>
            ))}
          </div>
        ) : (
          <Badge disableInk variant="outline" className="text-xs text-ink-muted">
            标准组
          </Badge>
        )}
      </TableCell>
      <TableCell className="text-right">
        <div className="flex items-center justify-end gap-1">
          {isParentBound && canMessageStudent ? (
            linkedParents.length === 1 ? (
              <Button
                disableInk
                type="button"
                size="sm"
                variant="outline"
                className="px-2"
                data-testid={`roster-contact-parent-${stu.studentId}`}
                onClick={() => onMessageParent(stu.studentId, linkedParents[0].parentId)}
              >
                <MessageSquare className="size-3.5 text-ink-you" />
                <span className="hidden sm:inline">联系家长</span>
              </Button>
            ) : (
              <Popover>
                <PopoverTrigger asChild>
                  <Button
                    disableInk
                    type="button"
                    size="sm"
                    variant="outline"
                    className="px-2"
                    data-testid={`roster-contact-parent-${stu.studentId}`}
                  >
                    <MessageSquare className="size-3.5 text-ink-you" />
                    <span className="hidden sm:inline">联系家长</span>
                  </Button>
                </PopoverTrigger>
                <PopoverContent align="end" className="w-56 space-y-1.5 p-2.5 text-left">
                  <p className="text-xs font-medium text-ink-muted">
                    选择要私信的家长（{stu.displayName}）
                  </p>
                  {linkedParents.map((p) => (
                    <Button
                      disableInk
                      key={p.parentId}
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="w-full justify-start text-xs"
                      data-testid={`roster-contact-parent-option-${stu.studentId}-${p.parentId}`}
                      onClick={() => onMessageParent(stu.studentId, p.parentId)}
                    >
                      <MessageSquare className="size-3.5 text-ink-you" />
                      <span>
                        {p.displayName}（{formatParentRelationshipLabel(p.relationship)}）
                      </span>
                    </Button>
                  ))}
                </PopoverContent>
              </Popover>
            )
          ) : null}
          <Button
            disableInk
            type="button"
            size="sm"
            variant="ghost"
            className="px-2"
            data-testid={`roster-profile360-${stu.studentId}`}
            onClick={() => void onOpenProfile360(stu)}
          >
            <UserSearch className="size-3.5" />
            <span className="hidden sm:inline">360° 画像</span>
          </Button>
          <Popover
            open={isResetOpen}
            onOpenChange={(open) => {
              if (!open && isResetOpen) {
                onCloseResetPassword(stu.studentId);
              }
            }}
          >
            <DropdownMenu>
              <PopoverAnchor asChild>
                <DropdownMenuTrigger asChild>
                  <Button
                    disableInk
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="min-h-9 px-2 sm:min-h-0"
                    data-testid={`roster-more-actions-${stu.studentId}`}
                    aria-label={`更多教务操作 · ${stu.displayName}`}
                  >
                    <MoreHorizontal className="size-4" />
                    <span className="sr-only">更多操作</span>
                  </Button>
                </DropdownMenuTrigger>
              </PopoverAnchor>
              <DropdownMenuContent
                align="end"
                className="w-40"
                onCloseAutoFocus={(e) => {
                  if (isResetOpen) e.preventDefault();
                }}
              >
                <DropdownMenuItem
                  data-testid={`roster-reset-password-${stu.studentId}`}
                  onSelect={() => onOpenResetPassword(stu)}
                >
                  <KeyRound className="size-3.5" />
                  <span>重置密码</span>
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  data-testid={`roster-remove-student-${stu.studentId}`}
                  className="text-check-no focus:text-red dark:text-red"
                  onSelect={() => onRequestRemoveStudent(stu)}
                >
                  <Trash2 className="size-3.5" />
                  <span>移除学生</span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
            {isResetOpen && resetPopoverState ? (
              <PopoverContent
                align="end"
                className="w-80 space-y-3 p-3.5 text-left"
                data-testid="student-password-reset-popover"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-hand text-sm font-bold text-ink">
                      重置登录密码 · {stu.displayName}
                    </p>
                    <p className="text-xs text-ink-muted">
                      学号：{stu.studentNo || "未分配"} · 班级码：
                      {resetPopoverState.activeClassInviteCode || "见凭证中心"}
                    </p>
                  </div>
                  <Button
                    disableInk
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-6 w-6 p-0"
                    aria-label="关闭重置密码浮层"
                    onClick={() => onCloseResetPassword(stu.studentId)}
                  >
                    <X className="size-3.5" />
                  </Button>
                </div>

                {!resetPopoverState.directResetResult && !resetPopoverState.resetTokenInfo ? (
                  <div className="space-y-2.5">
                    <Button
                      disableInk
                      type="button"
                      size="sm"
                      className="w-full"
                      data-testid="confirm-direct-reset-password-btn"
                      disabled={resetPopoverState.issuingReset}
                      onClick={resetPopoverState.onDirectResetPassword}
                    >
                      <KeyRound className="size-3.5" />
                      <span>
                        {resetPopoverState.issuingReset
                          ? "签发中..."
                          : resetPopoverState.customResetPassword.trim()
                            ? "使用自定义密码重置"
                            : "一键生成 8 位临时密码"}
                      </span>
                    </Button>

                    <Collapsible
                      open={resetPopoverState.resetAdvancedOpen}
                      onOpenChange={resetPopoverState.onResetAdvancedOpenChange}
                    >
                      <CollapsibleTrigger asChild>
                        <Button
                          disableInk
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="h-7 w-full justify-between px-2 text-xs text-ink-muted"
                          data-testid="student-reset-advanced-toggle"
                        >
                          <span>高级选项（自定义密码 / 重置令牌）</span>
                          <ChevronDown
                            className={`size-3.5 transition-transform ${resetPopoverState.resetAdvancedOpen ? "rotate-180" : ""}`}
                          />
                        </Button>
                      </CollapsibleTrigger>
                      <CollapsibleContent className="mt-2 space-y-2 border-t border-line-soft pt-2">
                        <div className="grid gap-1">
                          <Label htmlFor={`teacher-reset-pw-${stu.studentId}`} className="text-xs">
                            自定义新密码（至少 8 位）
                          </Label>
                          <Input
                            id={`teacher-reset-pw-${stu.studentId}`}
                            data-testid="teacher-reset-custom-password-input"
                            type="text"
                            value={resetPopoverState.customResetPassword}
                            onChange={(e) =>
                              resetPopoverState.onCustomResetPasswordChange(e.target.value)
                            }
                            placeholder="留空则自动生成 8 位易读密码"
                            disabled={resetPopoverState.issuingReset}
                            className="h-8 text-xs"
                          />
                        </div>
                        <Button
                          disableInk
                          type="button"
                          variant="outline"
                          size="sm"
                          className="w-full"
                          disabled={resetPopoverState.issuingReset}
                          onClick={() => resetPopoverState.onIssuePasswordReset(stu)}
                        >
                          签发一次性重置令牌
                        </Button>
                      </CollapsibleContent>
                    </Collapsible>
                  </div>
                ) : null}

                {resetPopoverState.directResetResult ? (
                  <Paper
                    stock="slip"
                    edge="cut"
                    tilt={false}
                    seed="direct-reset-slip"
                    className="space-y-2 p-3"
                    data-testid="direct-reset-result-card"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-ink-muted">一次性临时密码</span>
                      {resetPopoverState.directResetResult.accountActivated ? (
                        <Badge disableInk variant="secondary" className="text-xs">
                          已激活
                        </Badge>
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <p className="font-mono text-xl font-bold tracking-wider text-ink">
                        {resetPopoverState.directResetResult.temporaryPassword}
                      </p>
                      <Button
                        disableInk
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const res = resetPopoverState.directResetResult;
                          if (!res) return;
                          const summary = `学生：${res.displayName}\n学号：${res.studentNo || "见花名册"}\n班级码：${resetPopoverState.activeClassInviteCode || ""}\n临时密码：${res.temporaryPassword}`;
                          if (navigator.clipboard) {
                            void navigator.clipboard.writeText(summary);
                            toast.success("已复制学生登录凭据");
                          }
                        }}
                      >
                        <Copy className="size-3.5" />
                        <span>复制凭据</span>
                      </Button>
                    </div>
                    <p className="text-xs leading-relaxed text-ink-muted">
                      学生使用「学号 + 班级码 + 临时密码」即可直接登录。
                    </p>
                  </Paper>
                ) : null}

                {resetPopoverState.resetTokenInfo ? (
                  <Paper
                    stock="slip"
                    edge="cut"
                    tilt={false}
                    seed="reset-token-slip"
                    className="space-y-1.5 p-3"
                  >
                    <p className="text-xs text-ink-muted">一次性重置令牌</p>
                    <p className="break-all font-mono text-sm font-bold text-ink">
                      {resetPopoverState.resetTokenInfo.token}
                    </p>
                    <p className="text-xs text-ink-muted">
                      有效期至：{resetPopoverState.resetTokenInfo.expiresAt}
                    </p>
                  </Paper>
                ) : null}
              </PopoverContent>
            ) : null}
          </Popover>
        </div>
      </TableCell>
    </TableRow>
  );
});

export interface Profile360ScoreDisplay {
  scoreText: string;
  hasScore: boolean;
  classAvgText: string;
  hasClassAvg: boolean;
}

/**
 * 将后端 360° 学生画像近期成绩项安全格式化为展示文案，
 * 兼容后端标准字段（studentScore / classAvgPercent / classAvgScore）与历史别名，
 * 严禁向界面输出 undefined 或 NaN。
 */
export function formatProfile360ScoreDisplay(
  item: StudentProfile360ScoreItem,
): Profile360ScoreDisplay {
  const maxScore =
    typeof item.maxScore === "number" && Number.isFinite(item.maxScore) && item.maxScore > 0
      ? item.maxScore
      : 100;

  const rawScore = item.studentScore ?? item.score ?? null;
  const hasScore = typeof rawScore === "number" && Number.isFinite(rawScore);

  let scoreText: string;
  if (hasScore) {
    const formattedScore = Number.isInteger(rawScore)
      ? String(rawScore)
      : String(Math.round(rawScore * 10) / 10);
    scoreText = `${formattedScore}/${maxScore}`;
  } else if (item.status === "submitted" || item.status === "graded") {
    scoreText = "待批改";
  } else {
    scoreText = "未提交";
  }

  let rawClassAvgPercent = item.classAvgPercent ?? item.classAveragePercent ?? null;
  if (
    (typeof rawClassAvgPercent !== "number" || !Number.isFinite(rawClassAvgPercent)) &&
    typeof item.classAvgScore === "number" &&
    Number.isFinite(item.classAvgScore)
  ) {
    rawClassAvgPercent = (item.classAvgScore / maxScore) * 100;
  }

  const classAvgPercent =
    typeof rawClassAvgPercent === "number" && Number.isFinite(rawClassAvgPercent)
      ? rawClassAvgPercent
      : null;
  const hasClassAvg = classAvgPercent !== null;
  const classAvgText =
    classAvgPercent !== null ? `班均 ${Math.round(classAvgPercent)}%` : "班均 —";

  return { scoreText, hasScore, classAvgText, hasClassAvg };
}

/**
 * 班级档案卡右上角印章文案：简体中文界面显示「当前选中 / 已归档 / N人」，英文界面保留「SELECTED / ARCHIVED」。
 */
export function getClassCardStatusStampText(
  isArchived: boolean,
  isSelected: boolean,
  studentCount: number,
  locale?: string | null,
): string {
  const isZh = !locale || locale.toLowerCase().startsWith("zh");
  if (isZh) {
    if (isArchived) return "已归档";
    if (isSelected) return "当前选中";
    return `${studentCount}人`;
  }
  if (isArchived) return "ARCHIVED";
  if (isSelected) return "SELECTED";
  return `${studentCount} students`;
}

export function TeacherClassesView({
  initialClasses,
  selectedClassId,
  onSelectClassId,
  currentUserId,
  currentUserRole,
  onNavigateTab,
  onOpenSchoolBilling,
  onCreateTargetedAssignment,
  onMessageStudent,
  onRefreshWorkspace,
  initialSearchQuery,
  initialAction,
  onClearInitialAction,
  pendingEntityFocus,
  onClearEntityFocus,
}: TeacherClassesViewProps) {
  const { t, locale } = useI18n();
  const { guardWrite } = useRoleSandboxWriteGuard("教师");
  const [seatLimitPrompt, setSeatLimitPrompt] = useState<{
    details: SeatLimitErrorDetails;
    actionContext: string;
  } | null>(null);
  const [statusFilter, setStatusFilter] = useState<ClassStatusFilter>("active");
  const [classes, setClasses] = useState<ClassLifecycleSummary[]>(
    initialClasses.map((c) => ({ ...c })),
  );
  const [loadingClasses, setLoadingClasses] = useState(false);

  const [students, setStudents] = useState<ClassStudentSummary[]>([]);
  const [studyGroups, setStudyGroups] = useState<ClassStudyGroup[]>([]);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Inline Create / Edit Class Form
  const [classFormOpen, setClassFormOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<ClassLifecycleSummary | null>(null);
  const [formName, setFormName] = useState("");
  const [formSubject, setFormSubject] = useState("数学");
  const [formGrade, setFormGrade] = useState("9");
  const [formStage, setFormStage] = useState<K12Stage>("middle");
  const [formYear, setFormYear] = useState(() => getCurrentAcademicYear());
  const [formStageTouched, setFormStageTouched] = useState(false);
  const [formGradeTouched, setFormGradeTouched] = useState(false);
  const [formYearTouched, setFormYearTouched] = useState(false);
  const [classFormDetailsOpen, setClassFormDetailsOpen] = useState(false);
  const [submittingClass, setSubmittingClass] = useState(false);

  // Archive / Restore AlertDialog
  const [archiveTarget, setArchiveTarget] = useState<ClassLifecycleSummary | null>(null);

  // Unified Credentials Center (Invite Code + Printable Cards + Parent Binding Codes)
  const [credentialsOpen, setCredentialsOpen] = useState(false);
  const [credentialsTab, setCredentialsTab] = useState<"invite" | "cards" | "parent-links">("invite");
  const [inviteCode, setInviteCode] = useState("");
  const [inviteEnabled, setInviteEnabled] = useState(true);
  const [inviteQrDialogOpen, setInviteQrDialogOpen] = useState(false);
  const [loadingInvite, setLoadingInvite] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const inviteRequest = useLatestAsyncRequest();

  // Student Import / Add Dialog
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importFileName, setImportFileName] = useState("");
  const [importEncoding, setImportEncoding] = useState<"utf-8" | "gb18030" | undefined>(undefined);
  const [importWorkbook, setImportWorkbook] = useState<ParsedWorkbook | null>(null);
  const [importSheetIndex, setImportSheetIndex] = useState(0);
  const [importRawRows, setImportRawRows] = useState<string[][] | null>(null);
  const [importHeaderRowOverride, setImportHeaderRowOverride] = useState<number | null>(null);
  const [importMappingOverride, setImportMappingOverride] =
    useState<Partial<RosterColumnMapping> | null>(null);
  const [importingStudents, setImportingStudents] = useState(false);

  // Remove Student AlertDialog
  const [removeStudentTarget, setRemoveStudentTarget] = useState<ClassStudentSummary | null>(null);

  // Inline Reset Password Popover (direct temp password for email-less students + optional reset token)
  const [resetTarget, setResetTarget] = useState<ClassStudentSummary | null>(null);
  const [customResetPassword, setCustomResetPassword] = useState("");
  const [resetAdvancedOpen, setResetAdvancedOpen] = useState(false);
  const [directResetResult, setDirectResetResult] = useState<ResetClassStudentPasswordResponse | null>(null);
  const [resetTokenInfo, setResetTokenInfo] = useState<{ token: string; expiresAt: string } | null>(null);
  const [issuingReset, setIssuingReset] = useState(false);

  // Printable Student Account Login Cards State
  const [accountCardsMode, setAccountCardsMode] = useState<"combined" | "student" | "parent">("combined");
  const [accountCardsInviteCode, setAccountCardsInviteCode] = useState("");
  const [claimCodeMap, setClaimCodeMap] = useState<Record<string, ClassStudentClaimCodeItem>>({});
  const [loadingClaimCodes, setLoadingClaimCodes] = useState(false);
  const [rotatingClaimStudentId, setRotatingClaimStudentId] = useState<string | null>(null);

  // Batch Parent Link Codes State
  const [parentLinksBatch, setParentLinksBatch] = useState<BatchParentLinksResponse | null>(null);
  const [parentLinkMap, setParentLinkMap] = useState<Record<string, BatchParentLinkItem>>({});
  const [loadingParentLinks, setLoadingParentLinks] = useState(false);

  // Co-teachers Sheet
  const [teachersSheetOpen, setTeachersSheetOpen] = useState(false);
  const [coTeachers, setCoTeachers] = useState<ClassTeacherSummary[]>([]);

  // Student 360° Learning Profile Sheet
  const [profile360Open, setProfile360Open] = useState(false);
  const [profile360Student, setProfile360Student] = useState<ClassStudentSummary | null>(null);
  const [profile360Data, setProfile360Data] = useState<StudentProfile360Response | null>(null);
  const [profile360ReportCardOpen, setProfile360ReportCardOpen] = useState(false);
  const [loadingProfile360, setLoadingProfile360] = useState(false);
  const [profile360Error, setProfile360Error] = useState<string | null>(null);
  const profile360Request = useLatestAsyncRequest();

  const openStudentProfile360 = useCallback(
    async (stu: ClassStudentSummary) => {
      if (!selectedClassId) return;
      const req = profile360Request.begin();
      setProfile360Student(stu);
      setProfile360Open(true);
      setLoadingProfile360(true);
      setProfile360Data(null);
      setProfile360Error(null);
      try {
        const res = await fetchStudentProfile360Api(selectedClassId, stu.studentId);
        if (!req.isCurrent()) return;
        setProfile360Data(res);
      } catch (err) {
        if (isAbortLikeError(err) || !req.isCurrent()) return;
        const message = getAsyncErrorMessage(err, "加载学生 360° 学情画像失败，请稍后重试");
        setProfile360Error(message);
        toast.error(message);
      } finally {
        if (req.isCurrent()) {
          setLoadingProfile360(false);
        }
      }
    },
    [profile360Request, selectedClassId],
  );

  const urlSubView = useWorkspaceUrlSubView();

  useEffect(() => {
    if (
      urlSubView?.subview === "student-360" &&
      urlSubView.entityId &&
      (!profile360Open || profile360Student?.studentId !== urlSubView.entityId)
    ) {
      const matched = students.find((s) => s.studentId === urlSubView.entityId);
      if (matched) {
        void openStudentProfile360(matched);
      }
    }
  }, [openStudentProfile360, profile360Open, profile360Student?.studentId, students, urlSubView]);

  useEffect(() => {
    if (urlSubView?.subview === "roster-import" && !importOpen) {
      setImportOpen(true);
    }
  }, [importOpen, urlSubView?.subview]);

  const handleInterveneAssignmentFrom360 = useCallback(() => {
    if (!profile360Student) return;
    const weakKps = (profile360Data?.knowledgeGraph?.weakNodes ?? [])
      .map((n) => n.titleZh || n.nameZh || "")
      .filter(Boolean)
      .slice(0, 5);
    const mistakeQuestions: AssignmentQuestion[] = (profile360Data?.mistakes ?? [])
      .slice(0, 5)
      .map((m, idx) => ({
        id: `q_p360_${idx + 1}_${m.id.slice(-4) || idx}`,
        type: "short-answer",
        prompt: `${m.knowledgePoint ? `[${m.knowledgePoint}] ` : ""}${m.questionText}`,
        points: 20,
      }));
    const draft: LessonPlanToAssignmentDraft = {
      titleZh: `${profile360Student.displayName} · 定向巩固练习`,
      titleEn: `${profile360Student.displayName} Targeted Practice`,
      descriptionZh:
        weakKps.length > 0
          ? `围绕近期薄弱知识点（${weakKps.join("、")}）生成的定向巩固练习，请认真完成并写出关键步骤。`
          : `针对 ${profile360Student.displayName} 近期学情生成的定向巩固练习。`,
      subject: profile360Data?.classSubject || undefined,
      knowledgePoints: weakKps,
      questions: mistakeQuestions,
      targetClassId: selectedClassId,
      targetStudentIds: [profile360Student.studentId],
      lockedTargetStudent: {
        id: profile360Student.studentId,
        name: profile360Student.displayName,
      },
    };
    setProfile360Open(false);
    if (onCreateTargetedAssignment) {
      onCreateTargetedAssignment(draft);
    } else {
      onNavigateTab?.("assignments");
    }
  }, [
    onCreateTargetedAssignment,
    onNavigateTab,
    profile360Data,
    profile360Student,
    selectedClassId,
  ]);

  const handleInterveneMessageFrom360 = useCallback(() => {
    if (!profile360Student) return;
    setProfile360Open(false);
    if (onMessageStudent) {
      onMessageStudent(profile360Student.studentId, selectedClassId);
    } else {
      onNavigateTab?.("messages");
    }
  }, [onMessageStudent, onNavigateTab, profile360Student, selectedClassId]);
  const [loadingTeachers, setLoadingTeachers] = useState(false);
  const [coTeachersError, setCoTeachersError] = useState<string | null>(null);
  const [schoolTeachers, setSchoolTeachers] = useState<SchoolTeacherOption[]>([]);
  const [loadingSchoolTeachers, setLoadingSchoolTeachers] = useState(false);
  const [schoolTeachersError, setSchoolTeachersError] = useState<string | null>(null);
  const teachersRequest = useLatestAsyncRequest();
  const [teacherSearchQuery, setTeacherSearchQuery] = useState("");
  const [selectedSchoolTeacherId, setSelectedSchoolTeacherId] = useState("");
  const [newTeacherRole, setNewTeacherRole] = useState<ClassTeacherRole>("subject_teacher");
  const [newTeacherSubject, setNewTeacherSubject] = useState("");

  // Study Group inline panel + explicit member selection (no hardcoded slice)
  const [selectedStudentIds, setSelectedStudentIds] = useState<string[]>([]);
  const [groupPanelOpen, setGroupPanelOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupTier, setNewGroupTier] = useState("基础夯实");
  const [groupMemberIds, setGroupMemberIds] = useState<string[]>([]);
  const [groupMemberSearch, setGroupMemberSearch] = useState("");

  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const classesAssistantInput = useMemo<TeacherViewAssistantContextInput>(() => {
    const selectedSet = new Set(selectedStudentIds);
    const selectedStudents =
      selectedSet.size > 0
        ? students
            .filter((s) => selectedSet.has(s.studentId))
            .map((s) => ({
              id: s.studentId,
              name: s.displayName,
              studentNo: s.studentNo,
            }))
        : [];
    return {
      view: "classes",
      activeClass: activeClass
        ? {
            id: activeClass.id,
            className: activeClass.className,
            subject: activeClass.subject,
            studentCount: activeClass.studentCount,
          }
        : null,
      statusFilter,
      studentCount: students.length,
      studyGroupCount: studyGroups.length,
      searchQuery,
      selectedStudents,
      profileStudent:
        profile360Open && profile360Student
          ? {
              id: profile360Student.studentId,
              name: profile360Student.displayName,
              studentNo: profile360Student.studentNo,
            }
          : null,
    };
  }, [
    activeClass,
    profile360Open,
    profile360Student,
    searchQuery,
    selectedStudentIds,
    statusFilter,
    students,
    studyGroups.length,
  ]);
  useTeacherViewAssistantContext(classesAssistantInput);

  const siteOrigin =
    typeof window !== "undefined" && window.location?.origin
      ? window.location.origin
      : "https://eduos.297782.xyz";

  const studentNoById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const stu of students) {
      if (stu.studentNo) {
        map[stu.studentId] = stu.studentNo;
      }
    }
    return map;
  }, [students]);

  const loadClasses = useCallback(async (filter: ClassStatusFilter) => {
    setLoadingClasses(true);
    try {
      const res = await listClassesByStatus(filter);
      setClasses(res.classes ?? []);
    } catch {
      if (filter === "active") {
        setClasses(initialClasses.map((c) => ({ ...c })));
      }
    } finally {
      setLoadingClasses(false);
    }
  }, [initialClasses]);

  useEffect(() => {
    void loadClasses(statusFilter);
  }, [statusFilter, loadClasses]);

  const loadRoster = useCallback(async (classId: string) => {
    if (!classId) {
      setStudents([]);
      setStudyGroups([]);
      return;
    }
    setLoadingStudents(true);
    try {
      const [stuRes, grpRes] = await Promise.allSettled([
        listClassStudents(classId),
        listClassStudyGroups(classId),
      ]);
      if (stuRes.status === "fulfilled") {
        setStudents(stuRes.value.students ?? []);
      }
      if (grpRes.status === "fulfilled") {
        setStudyGroups(grpRes.value.studyGroups ?? []);
      }
    } finally {
      setLoadingStudents(false);
    }
  }, []);

  useEffect(() => {
    inviteRequest.cancel();
    profile360Request.cancel();
    teachersRequest.cancel();
    setInviteCode("");
    setInviteError(null);
    setLoadingInvite(false);
    setProfile360Error(null);
    setCoTeachersError(null);
    setSchoolTeachersError(null);
    setSelectedStudentIds([]);
    setGroupMemberIds([]);
    setGroupPanelOpen(false);
    setCredentialsOpen(false);
    setClaimCodeMap({});
    setParentLinksBatch(null);
    setParentLinkMap({});
    if (activeClass?.id) {
      void loadRoster(activeClass.id);
    }
  }, [activeClass?.id, inviteRequest, loadRoster, profile360Request, teachersRequest]);

  useAgentWorkspaceRefresh(
    ["classes"],
    () => {
      void loadClasses(statusFilter);
      onRefreshWorkspace?.();
    },
  );

  useAgentWorkspaceRefresh(
    ["behavior", "attendance"],
    () => {
      if (activeClass?.id) {
        void loadRoster(activeClass.id);
      }
    },
    { enabled: Boolean(activeClass?.id) },
  );

  const consumedFocusNonceRef = useRef<number>(0);

  useEffect(() => {
    if (!pendingEntityFocus || consumedFocusNonceRef.current === pendingEntityFocus.nonce) {
      return;
    }
    if (pendingEntityFocus.classId && activeClass?.id !== pendingEntityFocus.classId) {
      return;
    }
    consumedFocusNonceRef.current = pendingEntityFocus.nonce;
    const targetStudentId =
      pendingEntityFocus.entityType === "student"
        ? pendingEntityFocus.entityId || pendingEntityFocus.studentId
        : pendingEntityFocus.studentId;
    if (targetStudentId) {
      const matched = students.find((s) => s.studentId === targetStudentId);
      if (matched) {
        setSearchQuery(matched.displayName);
      } else if (pendingEntityFocus.entityLabel) {
        setSearchQuery(pendingEntityFocus.entityLabel);
      }
    } else if (pendingEntityFocus.entityLabel) {
      setSearchQuery(pendingEntityFocus.entityLabel);
    }
    onClearEntityFocus?.(pendingEntityFocus.nonce);
  }, [activeClass?.id, onClearEntityFocus, pendingEntityFocus, students]);

  useEffect(() => {
    if (!initialSearchQuery && !initialAction) return;
    if (initialSearchQuery) {
      setSearchQuery(initialSearchQuery);
    }
    if (initialAction === "create-study-group") {
      setGroupMemberIds(selectedStudentIds);
      setGroupMemberSearch("");
      setGroupPanelOpen(true);
    }
    onClearInitialAction?.();
  }, [initialAction, initialSearchQuery, onClearInitialAction, selectedStudentIds]);

  const deferredSearchQuery = useDeferredValue(searchQuery);

  const filteredStudents = useMemo(
    () => filterRosterStudents(students, deferredSearchQuery),
    [students, deferredSearchQuery],
  );

  const filteredGroupCandidates = useMemo(() => {
    const q = groupMemberSearch.trim().toLowerCase();
    if (!q) return students;
    return students.filter(
      (s) =>
        s.displayName.toLowerCase().includes(q) ||
        (s.studentNo && s.studentNo.toLowerCase().includes(q)),
    );
  }, [students, groupMemberSearch]);

  const selectedStudentIdSet = useMemo(() => new Set(selectedStudentIds), [selectedStudentIds]);

  const allFilteredSelected = useMemo(
    () =>
      filteredStudents.length > 0 &&
      filteredStudents.every((s) => selectedStudentIdSet.has(s.studentId)),
    [filteredStudents, selectedStudentIdSet],
  );

  const toggleSelectAllFiltered = useCallback(
    (checked: boolean) => {
      setSelectedStudentIds((prev) =>
        toggleFilteredStudentSelectionIds(prev, filteredStudents, checked),
      );
    },
    [filteredStudents],
  );

  const toggleRowStudentSelection = useCallback((studentId: string, checked: boolean) => {
    setSelectedStudentIds((prev) =>
      checked
        ? prev.includes(studentId)
          ? prev
          : [...prev, studentId]
        : prev.filter((id) => id !== studentId),
    );
  }, []);

  const handleMessageStudentParent = useCallback(
    (studentId: string, parentId: string) => {
      onMessageStudent?.(studentId, selectedClassId, parentId);
    },
    [onMessageStudent, selectedClassId],
  );

  const handleRequestRemoveStudent = useCallback((student: ClassStudentSummary) => {
    setRemoveStudentTarget(student);
  }, []);

  const closeResetPasswordDialog = useCallback((studentId: string) => {
    setResetTarget((prev) => (prev?.studentId === studentId ? null : prev));
  }, []);

  const toggleGroupMemberSelection = (studentId: string, checked: boolean) => {
    setGroupMemberIds((prev) =>
      checked ? (prev.includes(studentId) ? prev : [...prev, studentId]) : prev.filter((id) => id !== studentId),
    );
  };

  const openStudyGroupPanel = (preselectedIds?: string[]) => {
    setGroupMemberIds(preselectedIds ? [...preselectedIds] : [...selectedStudentIds]);
    setGroupMemberSearch("");
    setGroupPanelOpen(true);
  };

  const studentGroupMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const grp of studyGroups) {
      const ids = grp.studentIds ?? [];
      for (const sid of ids) {
        const list = map.get(sid) ?? [];
        list.push(grp.name);
        map.set(sid, list);
      }
    }
    return map;
  }, [studyGroups]);

  const defaultTeacherMeta = useMemo(() => {
    const first = activeClass ?? classes[0];
    return {
      subject: first?.subject || "数学",
      stage: (first?.stage || "middle") as K12Stage,
      grade: String(first?.gradeLevel || 9),
      year: getCurrentAcademicYear(),
    };
  }, [activeClass, classes]);

  const openCreateClassDialog = () => {
    setEditingClass(null);
    setFormName("");
    setFormSubject(defaultTeacherMeta.subject);
    setFormGrade(defaultTeacherMeta.grade);
    setFormStage(defaultTeacherMeta.stage);
    setFormYear(defaultTeacherMeta.year);
    setFormStageTouched(false);
    setFormGradeTouched(false);
    setFormYearTouched(false);
    setClassFormDetailsOpen(false);
    setClassFormOpen(true);
  };

  const openEditClassDialog = (cls: ClassLifecycleSummary) => {
    setEditingClass(cls);
    setFormName(cls.className);
    setFormSubject(cls.subject || defaultTeacherMeta.subject);
    setFormGrade(String(cls.gradeLevel || 9));
    setFormStage(cls.stage || "middle");
    setFormYear(cls.academicYear || getCurrentAcademicYear());
    setFormStageTouched(true);
    setFormGradeTouched(true);
    setFormYearTouched(true);
    setClassFormDetailsOpen(true);
    setClassFormOpen(true);
  };

  const handleClassNameChange = (nextName: string) => {
    setFormName(nextName);
    if (!editingClass) {
      const inferred = inferClassMetaFromName(nextName);
      if (!formStageTouched && inferred.stage) {
        setFormStage(inferred.stage);
      }
      if (!formGradeTouched && inferred.gradeLevel) {
        setFormGrade(String(inferred.gradeLevel));
      }
      if (!formYearTouched) {
        setFormYear(inferred.academicYear);
      }
    }
  };

  const handleSaveClass = async () => {
    if (!guardWrite(editingClass ? "编辑班级信息" : "创建新班级")) return;
    if (!formName.trim()) {
      toast.error("请填写班级名称");
      return;
    }
    setSubmittingClass(true);
    try {
      const gradeNum = Math.max(1, Math.min(12, Number(formGrade) || 9));
      if (editingClass) {
        await updateClassInfo(editingClass.id, {
          className: formName.trim(),
          subject: formSubject.trim(),
          gradeLevel: gradeNum,
          stage: formStage,
          academicYear: formYear.trim(),
        });
        toast.success(`已更新班级「${formName.trim()}」`);
      } else {
        const res = await createClass({
          className: formName.trim(),
          subject: formSubject.trim(),
          gradeLevel: gradeNum,
          stage: formStage,
          academicYear: formYear.trim(),
        });
        onSelectClassId(res.class.id);
        toast.success(`已创建新班级「${res.class.className}」`);
      }
      setClassFormOpen(false);
      await loadClasses(statusFilter);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存班级失败");
    } finally {
      setSubmittingClass(false);
    }
  };

  const handleArchiveOrRestore = async () => {
    if (!archiveTarget) return;
    const isArchived = Boolean(archiveTarget.archivedAt);
    if (!guardWrite(isArchived ? "恢复归档班级" : "归档班级")) return;
    try {
      if (isArchived) {
        await restoreClass(archiveTarget.id);
        toast.success(`已恢复班级「${archiveTarget.className}」`);
      } else {
        await archiveClass(archiveTarget.id);
        toast.success(`已归档班级「${archiveTarget.className}」`);
      }
      setArchiveTarget(null);
      await loadClasses(statusFilter);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "操作失败");
    }
  };

  const loadInviteCodeData = async (cls: ClassLifecycleSummary) => {
    const req = inviteRequest.begin();
    setLoadingInvite(true);
    setInviteError(null);
    setInviteCode(cls.inviteCode || "");
    try {
      const res = await fetchClassInviteCode(cls.id);
      if (!req.isCurrent()) return;
      setInviteCode(res.inviteCode?.code || "");
      setInviteEnabled(res.inviteCode?.isActive ?? true);
    } catch (err) {
      if (isAbortLikeError(err) || !req.isCurrent()) return;
      setInviteCode(cls.inviteCode || "");
      setInviteError(getAsyncErrorMessage(err, "获取班级邀请码失败，请检查网络后重试"));
    } finally {
      if (req.isCurrent()) {
        setLoadingInvite(false);
      }
    }
  };

  const handleRotateInvite = async () => {
    if (!activeClass || !guardWrite("刷新班级邀请码")) return;
    setLoadingInvite(true);
    try {
      const res = await rotateClassInviteCode(activeClass.id);
      setInviteCode(res.inviteCode?.code || "");
      toast.success("已生成全新班级邀请码");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "刷新邀请码失败");
    } finally {
      setLoadingInvite(false);
    }
  };

  const handleToggleInviteEnabled = async (checked: boolean) => {
    if (!activeClass || !guardWrite("切换邀请码开关")) return;
    setInviteEnabled(checked);
    try {
      await updateClassInviteCode(activeClass.id, { isActive: checked });
      toast.success(checked ? "已开启班级邀请码加入" : "已暂停班级邀请码加入");
    } catch (err) {
      setInviteEnabled(!checked);
      toast.error(err instanceof Error ? err.message : "更新邀请码状态失败");
    }
  };

  const handleBatchParentCodes = async (options?: { switchToListTab?: boolean; silent?: boolean }) => {
    if (!activeClass) return;
    const switchToListTab = options?.switchToListTab === true;
    const silent = options?.silent === true;
    if (!silent && !guardWrite("批量生成家长绑定码")) return;
    setLoadingParentLinks(true);
    try {
      const res = await batchGenerateClassParentLinks(activeClass.id);
      const items = Array.isArray(res.items) ? res.items : [];
      const nextMap: Record<string, BatchParentLinkItem> = {};
      for (const item of items) {
        nextMap[item.studentId] = item;
      }
      setParentLinksBatch({ ...res, items });
      setParentLinkMap(nextMap);
      if (switchToListTab) {
        setCredentialsOpen(true);
        setCredentialsTab("parent-links");
      }
      if (!silent) {
        toast.success(`已为全班生成 ${items.length} 份家长绑定码`);
      }
    } catch (err) {
      if (!silent) {
        toast.error(err instanceof Error ? err.message : "批量生成失败");
      }
    } finally {
      setLoadingParentLinks(false);
    }
  };

  const handleCopyAllParentLinks = () => {
    const items = parentLinksBatch?.items ?? [];
    if (items.length === 0) return;
    const lines = items.map((item) => {
      const studentNo = studentNoById[item.studentId] || "未分配";
      const directUrl = buildParentBindUrl(siteOrigin, item.code);
      return `${item.displayName}\t学号:${studentNo}\t家长绑定码:${item.code}\t剩余次数:${item.remainingUses}/${item.maxUses}\t直达链接:${directUrl}`;
    });
    if (typeof navigator !== "undefined" && navigator.clipboard) {
      void navigator.clipboard.writeText(lines.join("\n"));
      toast.success(`已复制 ${lines.length} 名学生的家长绑定清单`);
    }
  };

  const handleExportParentLinksCsv = () => {
    if (!activeClass) return;
    const items = parentLinksBatch?.items ?? [];
    if (items.length === 0) return;
    const csv = buildParentLinksCsv(items, studentNoById, siteOrigin);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    triggerCsvDownload(blob, `${activeClass.className}-家长绑定码.csv`);
    toast.success(`已导出 ${items.length} 条家长绑定码 CSV`);
  };

  const resetStudentImportState = () => {
    setImportText("");
    setImportFileName("");
    setImportEncoding(undefined);
    setImportWorkbook(null);
    setImportSheetIndex(0);
    setImportRawRows(null);
    setImportHeaderRowOverride(null);
    setImportMappingOverride(null);
  };

  const activeImportSheet = importWorkbook
    ? (importWorkbook.sheets[importSheetIndex] ?? importWorkbook.sheets[0] ?? null)
    : null;
  const activeImportRows = activeImportSheet ? activeImportSheet.rows : importRawRows;
  const activeImportMerges = activeImportSheet ? activeImportSheet.mergeRanges : undefined;

  const parsedImport = useMemo(() => {
    if (activeImportRows && activeImportRows.length > 0) {
      return parseRosterSheet(activeImportRows, {
        headerRowIndex: importHeaderRowOverride,
        mapping: importMappingOverride ?? undefined,
        mergeRanges: activeImportMerges,
        encoding: importEncoding,
      });
    }
    if (!importText.trim()) {
      return {
        items: [],
        invalidRows: [],
        duplicateNameWarnings: [],
        missingStudentNoRows: [],
        totalRows: 0,
        headerRowIndex: -1,
        mapping: { nameCol: -1, studentNoCol: -1, parentPhoneCol: -1, emailCol: -1 },
        headers: [],
      };
    }
    return parseCsvRosterText(importText);
  }, [
    activeImportRows,
    activeImportMerges,
    importHeaderRowOverride,
    importMappingOverride,
    importEncoding,
    importText,
  ]);

  const importColumnOptions = useMemo(() => {
    if (!activeImportRows || activeImportRows.length === 0) return [];
    const headerRow =
      parsedImport.headerRowIndex >= 0
        ? (activeImportRows[parsedImport.headerRowIndex] ?? [])
        : (activeImportRows[0] ?? []);
    const maxCols = activeImportRows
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
  }, [activeImportRows, parsedImport.headerRowIndex]);

  const handleDownloadStudentTemplate = () => {
    const csv = buildStudentRosterCsvTemplate();
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    triggerCsvDownload(blob, "trieduos-students-template.csv");
  };

  const handleStudentImportFileChange = async (event: ChangeEvent<HTMLInputElement>) => {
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
        if (workbook.sheets.length === 0) {
          toast.error("Excel 文件中未读取到有效工作表");
          return;
        }
        setImportFileName(file.name);
        setImportEncoding("utf-8");
        setImportWorkbook(workbook);
        setImportSheetIndex(0);
        setImportRawRows(null);
        setImportHeaderRowOverride(null);
        setImportMappingOverride(null);
        toast.success(`已解析 Excel 文件「${file.name}」（共 ${workbook.sheets.length} 个工作表）`);
      } else {
        const decoded = decodeTextBufferAuto(buf);
        const matrix = parseCsvMatrix(decoded.text);
        setImportFileName(file.name);
        setImportEncoding(decoded.encoding);
        setImportWorkbook(null);
        setImportSheetIndex(0);
        setImportText(decoded.text);
        setImportRawRows(matrix.length > 0 ? matrix : null);
        setImportHeaderRowOverride(null);
        setImportMappingOverride(null);
        toast.success(
          `已载入文件「${file.name}」${decoded.encoding === "gb18030" ? "（自动识别 GB18030 编码）" : ""}`,
        );
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "解析花名册文件失败");
    }
  };

  const handleExportInvalidStudentRows = () => {
    if (parsedImport.invalidRows.length === 0) return;
    const csv = buildStudentImportErrorsCsv(parsedImport.invalidRows);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const prefix = activeClass?.className ? `${activeClass.className}-` : "";
    triggerCsvDownload(blob, `${prefix}导入异常行.csv`);
  };

  const handleGenerateTemporaryStudentNos = () => {
    if (parsedImport.items.length === 0) return;
    const yearPrefix = `TMP${new Date().getFullYear()}`;
    const existingNos = students.map((s) => s.studentNo ?? "").filter(Boolean);
    const { items: nextItems, generatedCount } = assignTemporaryStudentNos(parsedImport.items, {
      prefix: yearPrefix,
      existingStudentNos: existingNos,
    });
    if (generatedCount === 0) {
      toast.info("当前列表中所有免邮箱学生均已有学号。");
      return;
    }
    const formattedLines = nextItems.map((item) => {
      if (item.email) {
        return item.displayName ? `${item.displayName},${item.email}` : item.email;
      }
      const cols = [item.displayName ?? "", item.studentNo ?? ""];
      if (item.parentPhone) {
        cols.push(item.parentPhone);
      }
      return cols.join(",");
    });
    setImportWorkbook(null);
    setImportRawRows(null);
    setImportFileName("");
    setImportHeaderRowOverride(null);
    setImportMappingOverride(null);
    setImportText(formattedLines.join("\n"));
    toast.success(`已为 ${generatedCount} 名无学号学生一键生成临时学号`);
  };

  const handleImportStudents = async () => {
    if (!activeClass || !guardWrite("批量添加学生")) return;
    if (parsedImport.items.length === 0) {
      toast.error("请先上传 Excel/CSV 文件或输入至少一名学生（格式为「姓名,学号」或「姓名,邮箱」）");
      return;
    }
    setImportingStudents(true);
    try {
      await importClassStudents(activeClass.id, { items: parsedImport.items });
      toast.success(`已导入 ${parsedImport.items.length} 名学生花名册记录`);
      resetStudentImportState();
      setImportOpen(false);
      await loadRoster(activeClass.id);
      onRefreshWorkspace?.();
    } catch (err) {
      const seatDetails = extractSeatLimitErrorDetails(err, t);
      if (seatDetails) {
        setSeatLimitPrompt({
          details: seatDetails,
          actionContext: activeClass
            ? `班级「${activeClass.className}」学生花名册批量导入（本次 ${parsedImport.items.length} 人）`
            : `班级学生花名册批量导入（本次 ${parsedImport.items.length} 人）`,
        });
        return;
      }
      toast.error(err instanceof Error ? err.message : "导入学生失败");
    } finally {
      setImportingStudents(false);
    }
  };

  const handleRemoveStudent = async () => {
    if (!activeClass || !removeStudentTarget) return;
    if (!guardWrite("从花名册移除学生")) return;
    try {
      await removeClassStudent(activeClass.id, removeStudentTarget.studentId);
      toast.success(`已将「${removeStudentTarget.displayName}」移出花名册`);
      setRemoveStudentTarget(null);
      await loadRoster(activeClass.id);
      onRefreshWorkspace?.();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "移除学生失败");
    }
  };

  const openResetPasswordDialog = useCallback((student: ClassStudentSummary) => {
    setResetTarget(student);
    setCustomResetPassword("");
    setResetAdvancedOpen(false);
    setDirectResetResult(null);
    setResetTokenInfo(null);
  }, []);

  const handleDirectResetStudentPassword = async () => {
    if (!activeClass || !resetTarget || !guardWrite("重置学生登录密码")) return;
    const trimmedCustom = customResetPassword.trim();
    if (trimmedCustom && trimmedCustom.length < 8) {
      toast.error("自定义密码长度至少需要 8 位字符");
      return;
    }
    setIssuingReset(true);
    setResetTokenInfo(null);
    try {
      const res = await resetClassStudentPassword(activeClass.id, resetTarget.studentId, {
        newPassword: trimmedCustom || undefined,
      });
      setDirectResetResult(res);
      toast.success(`已为「${res.displayName}」重置登录密码`);
      await loadRoster(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "重置学生密码失败");
    } finally {
      setIssuingReset(false);
    }
  };

  const handleIssuePasswordReset = async (student: ClassStudentSummary) => {
    if (!guardWrite("签发学生重置密码令牌")) return;
    setDirectResetResult(null);
    setResetTokenInfo(null);
    setIssuingReset(true);
    try {
      const res = await issueStudentPasswordResetToken(student.studentId);
      setResetTokenInfo({
        token: res.token,
        expiresAt: res.expiresAt,
      });
      toast.success("已签发一次性重置链接令牌");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "签发重置令牌失败");
    } finally {
      setIssuingReset(false);
    }
  };

  const handleBatchIssueClaimCodes = async (regenerate = false, silent = false) => {
    if (!activeClass) return;
    setLoadingClaimCodes(true);
    try {
      const res = await batchIssueClassClaimCodes(activeClass.id, { regenerate });
      const nextMap: Record<string, ClassStudentClaimCodeItem> = {};
      for (const item of res.items) {
        nextMap[item.studentId] = item;
      }
      setClaimCodeMap(nextMap);
      if (!silent) {
        if (res.items.length === 0) {
          toast.info("当前班级没有待首次认领的未激活学生");
        } else if (regenerate) {
          toast.success(`已为全班 ${res.issuedCount} 名未激活学生重新签发专属认领码`);
        } else if (res.issuedCount > 0) {
          toast.success(`已补发 ${res.issuedCount} 份新认领码，复用 ${res.reusedCount} 份有效认领码`);
        } else {
          toast.success(`已加载 ${res.reusedCount} 份有效专属认领码`);
        }
      }
    } catch (err) {
      if (!silent) {
        toast.error(err instanceof Error ? err.message : "加载或补发学生专属认领码失败");
      }
    } finally {
      setLoadingClaimCodes(false);
    }
  };

  const handleRotateStudentClaimCode = async (stu: ClassStudentSummary) => {
    if (!activeClass) return;
    setRotatingClaimStudentId(stu.studentId);
    try {
      const res = await rotateStudentClaimCode(activeClass.id, stu.studentId);
      setClaimCodeMap((prev) => ({
        ...prev,
        [stu.studentId]: {
          studentId: res.studentId,
          displayName: res.displayName,
          displayNameEn: res.displayNameEn,
          studentNo: res.studentNo,
          accountStatus: "unclaimed",
          claimCode: res.claimCode,
          expiresAt: res.expiresAt,
          failedAttempts: 0,
          maxAttempts: res.maxAttempts,
          status: res.status,
          reused: false,
        },
      }));
      toast.success(`已为 ${stu.displayName} 轮换专属认领码，旧码已立即失效`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "重置专属认领码失败");
    } finally {
      setRotatingClaimStudentId(null);
    }
  };

  const openCredentialsCenter = async (tab: "invite" | "cards" | "parent-links" = "invite") => {
    if (!activeClass) return;
    setCredentialsOpen(true);
    setCredentialsTab(tab);
    if (tab === "invite") {
      void loadInviteCodeData(activeClass);
    } else if (tab === "cards") {
      setAccountCardsInviteCode(activeClass.inviteCode || inviteCode || "");
      if (!activeClass.inviteCode && !inviteCode) {
        try {
          const res = await fetchClassInviteCode(activeClass.id);
          const code = res.inviteCode?.code || "";
          setAccountCardsInviteCode(code);
          if (code) setInviteCode(code);
        } catch {
          setAccountCardsInviteCode(activeClass.inviteCode || "");
        }
      }
      void handleBatchIssueClaimCodes(false, true);
      if (Object.keys(parentLinkMap).length === 0) {
        void handleBatchParentCodes({ switchToListTab: false, silent: true });
      }
    } else if (tab === "parent-links") {
      if ((parentLinksBatch?.items?.length ?? 0) === 0 && students.length > 0) {
        void handleBatchParentCodes({ switchToListTab: false, silent: true });
      }
    }
  };

  const handleExportCsv = async () => {
    if (!activeClass) return;
    try {
      const { blob, filename } = await exportClassStudentsCsv(activeClass.id);
      triggerCsvDownload(blob, filename || `${activeClass.className}-花名册.csv`);
      toast.success("已导出班级花名册 CSV");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "导出失败");
    }
  };

  const availableSchoolTeachers = useMemo(() => {
    const existingIds = new Set(coTeachers.map((ct) => ct.teacherUserId));
    if (currentUserId) {
      existingIds.add(currentUserId);
    }
    const q = teacherSearchQuery.trim().toLowerCase();
    return schoolTeachers.filter((teacher) => {
      if (existingIds.has(teacher.id)) return false;
      if (!q) return true;
      return (
        teacher.displayName.toLowerCase().includes(q) ||
        teacher.displayNameEn.toLowerCase().includes(q) ||
        teacher.email.toLowerCase().includes(q)
      );
    });
  }, [coTeachers, currentUserId, schoolTeachers, teacherSearchQuery]);

  const selectedSchoolTeacher = useMemo(
    () => schoolTeachers.find((t) => t.id === selectedSchoolTeacherId) ?? null,
    [schoolTeachers, selectedSchoolTeacherId],
  );

  const openTeachersSheet = async () => {
    if (!activeClass) return;
    const req = teachersRequest.begin();
    setTeachersSheetOpen(true);
    setLoadingTeachers(true);
    setLoadingSchoolTeachers(true);
    setCoTeachersError(null);
    setSchoolTeachersError(null);
    setTeacherSearchQuery("");
    setSelectedSchoolTeacherId("");
    try {
      const [coRes, schoolRes] = await Promise.allSettled([
        listClassTeachers(activeClass.id),
        listSchoolTeachers(),
      ]);
      if (!req.isCurrent()) return;
      if (coRes.status === "fulfilled") {
        setCoTeachers(coRes.value.teachers ?? []);
      } else if (!isAbortLikeError(coRes.reason)) {
        setCoTeachers([]);
        setCoTeachersError(getAsyncErrorMessage(coRes.reason, "加载当前协管教师名单失败，请重试"));
      }
      if (schoolRes.status === "fulfilled") {
        setSchoolTeachers(schoolRes.value.teachers ?? []);
      } else if (!isAbortLikeError(schoolRes.reason)) {
        setSchoolTeachers([]);
        setSchoolTeachersError(getAsyncErrorMessage(schoolRes.reason, "加载校内教师名录失败，请重试"));
      }
    } finally {
      if (req.isCurrent()) {
        setLoadingTeachers(false);
        setLoadingSchoolTeachers(false);
      }
    }
  };

  const handleAddCoTeacher = async () => {
    if (!activeClass || !guardWrite("添加协管教师")) return;
    if (!selectedSchoolTeacherId) {
      toast.error("请先从校内教师名录中选择一位同事");
      return;
    }
    try {
      await addClassTeacher(activeClass.id, {
        teacherUserId: selectedSchoolTeacherId,
        role: newTeacherRole === "homeroom" ? "subject_teacher" : newTeacherRole,
        subjectLabel: newTeacherSubject.trim() || undefined,
      });
      toast.success(
        selectedSchoolTeacher
          ? `已添加「${selectedSchoolTeacher.displayName}」为协管教师`
          : "已添加协管教师",
      );
      setSelectedSchoolTeacherId("");
      setTeacherSearchQuery("");
      setNewTeacherSubject("");
      const res = await listClassTeachers(activeClass.id);
      setCoTeachers(res.teachers ?? []);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "添加协管教师失败");
    }
  };

  const handleRemoveCoTeacher = async (teacherUserId: string) => {
    if (!activeClass || !guardWrite("移除协管教师")) return;
    try {
      await removeClassTeacher(activeClass.id, teacherUserId);
      toast.success("已移除协管教师");
      setCoTeachers((prev) => prev.filter((t) => t.teacherUserId !== teacherUserId));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "移除失败");
    }
  };

  const handleCreateStudyGroup = async () => {
    if (!activeClass || !guardWrite("新建分层学习小组")) return;
    if (!newGroupName.trim()) {
      toast.error("请输入学习小组名称");
      return;
    }
    if (groupMemberIds.length === 0) {
      toast.error("请至少选择 1 名学生加入分层小组");
      return;
    }
    try {
      await createClassStudyGroup(activeClass.id, {
        name: `${newGroupTier} · ${newGroupName.trim()}`,
        tier: newGroupTier === "基础夯实" ? "foundation" : newGroupTier === "拔尖挑战" ? "challenge" : "standard",
        studentIds: groupMemberIds,
      });
      toast.success(`已创建分层小组（${groupMemberIds.length} 名成员）`);
      setNewGroupName("");
      setGroupMemberIds([]);
      setSelectedStudentIds([]);
      setGroupPanelOpen(false);
      await loadRoster(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建学习小组失败");
    }
  };

  const effectiveInviteCode = (inviteCode || activeClass?.inviteCode || "").trim().toUpperCase();

  const inviteShareUrl = useMemo(() => {
    if (!effectiveInviteCode) return "";
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    return buildClassInviteUrl(origin, effectiveInviteCode);
  }, [effectiveInviteCode]);

  const qrData = useMemo(() => {
    if (!inviteShareUrl) return null;
    try {
      return generateQrSvgData(inviteShareUrl, 2);
    } catch {
      return null;
    }
  }, [inviteShareUrl]);

  return (
    <div className="flex flex-col gap-6">
      {/* 顶部班级管理工具条 */}
      <Paper stock="paper" rules="none" seed="classes-header-sheet" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-hand text-2xl font-bold text-ink">班级花名册与班级管理</h2>
            <p className="text-sm text-ink-muted">
              像整理实体档案夹一样管理班级生命周期、邀请码二维码、学生分层小组与协管教师。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="teacher-create-class-btn"
              onClick={() => {
                if (classFormOpen && !editingClass) {
                  setClassFormOpen(false);
                } else {
                  openCreateClassDialog();
                }
              }}
            >
              <Plus className="size-4" />
              <span>{classFormOpen && !editingClass ? "收起建班表单" : "新建班级"}</span>
            </Button>
            {activeClass ? (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => void openTeachersSheet()}
              >
                <Users className="size-4" />
                <span>协管教师</span>
              </Button>
            ) : null}
          </div>
        </div>

        {/* 原位展开：轻量化新建 / 编辑班级表单（支持按班级名称自动推断学段、年级与当前学年） */}
        {classFormOpen ? (
          <Paper
            stock="slip"
            edge="cut"
            tilt={false}
            seed="class-form-inline"
            data-testid="class-form-inline-panel"
            className="mt-4 space-y-3 border border-line-soft p-4"
          >
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="font-hand text-base font-bold text-ink">
                  {editingClass ? `编辑班级档案 · ${editingClass.className}` : "快速新建授课班级"}
                </p>
                <p className="text-xs text-ink-muted">
                  输入班级名称（如「九年级一班」「高二（2）班」「四年级三班」）自动推断学段、年级与当前学年，可随时手动微调。
                </p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-label="收起班级表单"
                onClick={() => setClassFormOpen(false)}
              >
                <X className="size-4" />
              </Button>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              <div className="grid gap-1.5 sm:col-span-2">
                <Label htmlFor="cls-name" className="text-xs">
                  班级名称
                </Label>
                <Input
                  id="cls-name"
                  data-testid="class-form-name-input"
                  value={formName}
                  onChange={(e) => handleClassNameChange(e.target.value)}
                  placeholder="例如：九年级一班 / 高二（2）班 / 四年级三班"
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="cls-subject" className="text-xs">
                  主授学科
                </Label>
                <Input
                  id="cls-subject"
                  data-testid="class-form-subject-input"
                  value={formSubject}
                  onChange={(e) => setFormSubject(e.target.value)}
                  placeholder="数学 / 语文 / 英语"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                <Badge variant="secondary" data-testid="class-form-inferred-summary">
                  {formStage === "elementary" ? "小学" : formStage === "high" ? "高中" : "初中"} · {formGrade} 年级 · {formYear} 学年
                </Badge>
              </div>
              <Collapsible open={classFormDetailsOpen} onOpenChange={setClassFormDetailsOpen}>
                <CollapsibleTrigger asChild>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-xs text-ink-muted"
                    data-testid="class-form-toggle-details-btn"
                  >
                    <ChevronDown
                      className={`size-3.5 transition-transform ${classFormDetailsOpen ? "rotate-180" : ""}`}
                    />
                    <span>{classFormDetailsOpen ? "收起学段/年级/学年" : "调整学段、年级与学年"}</span>
                  </Button>
                </CollapsibleTrigger>
                <CollapsibleContent className="mt-3 grid grid-cols-1 gap-3 border-t border-line-soft pt-3 sm:grid-cols-3">
                  <div className="grid gap-1.5">
                    <Label className="text-xs">学段</Label>
                    <Select
                      value={formStage}
                      onValueChange={(v) => {
                        setFormStageTouched(true);
                        setFormStage(v as K12Stage);
                      }}
                    >
                      <SelectTrigger data-testid="class-form-stage-select">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="elementary">小学</SelectItem>
                        <SelectItem value="middle">初中</SelectItem>
                        <SelectItem value="high">高中</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="cls-grade" className="text-xs">
                      年级（1-12）
                    </Label>
                    <Input
                      id="cls-grade"
                      data-testid="class-form-grade-input"
                      type="number"
                      min={1}
                      max={12}
                      value={formGrade}
                      onChange={(e) => {
                        setFormGradeTouched(true);
                        setFormGrade(e.target.value);
                      }}
                    />
                  </div>
                  <div className="grid gap-1.5">
                    <Label htmlFor="cls-year" className="text-xs">
                      学年
                    </Label>
                    <Input
                      id="cls-year"
                      data-testid="class-form-year-input"
                      value={formYear}
                      onChange={(e) => {
                        setFormYearTouched(true);
                        setFormYear(e.target.value);
                      }}
                      placeholder="2025-2026"
                    />
                  </div>
                </CollapsibleContent>
              </Collapsible>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <Button type="button" size="sm" variant="outline" onClick={() => setClassFormOpen(false)}>
                取消
              </Button>
              <Button
                type="button"
                size="sm"
                data-testid="class-form-submit-btn"
                disabled={submittingClass}
                onClick={() => void handleSaveClass()}
              >
                {submittingClass ? "保存中..." : editingClass ? "保存修改" : "确认建班"}
              </Button>
            </div>
          </Paper>
        ) : null}

        <Separator className="my-4" />

        <div className="flex flex-wrap items-center justify-between gap-3">
          <Tabs
            value={statusFilter}
            onValueChange={(v) => setStatusFilter(v as ClassStatusFilter)}
          >
            <TabsList>
              <TabsTrigger value="active">在读班级</TabsTrigger>
              <TabsTrigger value="archived">已归档</TabsTrigger>
              <TabsTrigger value="all">全部班级</TabsTrigger>
            </TabsList>
          </Tabs>

          <span className="text-xs text-ink-muted tabular-nums">
            共 {classes.length} 个班级档案卡
          </span>
        </div>

        {/* 班级索引卡网格 */}
        {loadingClasses ? (
          <div className="mt-4">
            <WorkbenchSectionSkeleton rows={3} seed="teacher-skeleton-sheet" />
          </div>
        ) : classes.length === 0 ? (
          <Empty seed="classes-empty" className="mt-4">
            <EmptyHeader>
              <EmptyMedia doodle="book" size={56} />
              <EmptyTitle>当前筛选下暂无班级</EmptyTitle>
              <EmptyDescription>点击右上角「新建班级」，立刻开启花名册与教学活页管理。</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {classes.map((cls) => {
              const isSelected = cls.id === activeClass?.id;
              const isArchived = Boolean(cls.archivedAt);
              return (
                <IndexCard
                  key={cls.id}
                  seed={`cls-card-${cls.id}`}
                  rules="none"
                  hole
                  className={`min-h-0 pt-4 pb-8 ${isSelected ? "ring-2 ring-ink-you/60" : ""}`}
                >
                  <IndexCardHeader className="h-auto pb-1.5">
                    <div className="flex w-full min-w-0 items-center justify-between gap-2">
                      <Button
                        disableInk
                        type="button"
                        variant="ghost"
                        className="h-auto min-w-0 flex-1 justify-start p-0 text-left font-normal hover:bg-transparent"
                        onClick={() => onSelectClassId(cls.id)}
                      >
                        <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                          {cls.className}
                        </IndexCardTitle>
                      </Button>
                      <Stamp
                        text={getClassCardStatusStampText(
                          isArchived,
                          isSelected,
                          cls.studentCount,
                          locale,
                        )}
                        shape="rect"
                        ink={isArchived ? "ink" : isSelected ? "ink-you" : "green"}
                        w={isSelected ? 78 : 70}
                        h={26}
                        tilt={-2}
                        className="shrink-0"
                        seed={`cls-card-stamp-${cls.id}`}
                      />
                    </div>
                  </IndexCardHeader>
                  <IndexCardContent className="space-y-0.5 pt-2 text-xs text-ink-soft">
                    <p className="font-medium text-ink-muted">
                      {STAGE_LABELS[cls.stage] ?? "中学"} · {cls.gradeLevel} 年级 · {cls.subject || "综合"}
                    </p>
                    <p>学年：{cls.academicYear || "2025-2026"}</p>
                    <p className="tabular-nums">邀请码：{cls.inviteCode || "点击查看"}</p>
                  </IndexCardContent>
                  <IndexCardFooter className="flex flex-wrap items-center justify-between gap-1.5 pt-2">
                    <Button
                      type="button"
                      size="sm"
                      variant={isSelected ? "secondary" : "ghost"}
                      onClick={() => onSelectClassId(cls.id)}
                    >
                      查看花名册
                    </Button>
                    <div className="flex items-center gap-1">
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={`编辑 ${cls.className}`}
                        onClick={() => openEditClassDialog(cls)}
                      >
                        <Pencil className="size-3.5" />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="ghost"
                        aria-label={isArchived ? `恢复 ${cls.className}` : `归档 ${cls.className}`}
                        onClick={() => setArchiveTarget(cls)}
                      >
                        {isArchived ? (
                          <RotateCcw className="size-3.5 text-green" />
                        ) : (
                          <Archive className="size-3.5 text-ink-muted" />
                        )}
                      </Button>
                    </div>
                  </IndexCardFooter>
                </IndexCard>
              );
            })}
          </div>
        )}
      </Paper>

      {/* 学生名册台账 Paper + Table */}
      {activeClass ? (
        <Paper stock="paper" rules="none" seed={`roster-${activeClass.id}`} className="p-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="font-hand text-xl font-bold text-ink">
                {activeClass.className} · 学生花名册（{students.length} 人）
              </h3>
              <p className="text-xs text-ink-muted">
                支持按姓名/学号搜索、分层学习小组标签、批量导入、导出 CSV 与重置学生密码
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant={credentialsOpen ? "default" : "secondary"}
                data-testid="teacher-credentials-center-btn"
                onClick={() => {
                  if (credentialsOpen) {
                    setCredentialsOpen(false);
                  } else {
                    void openCredentialsCenter(credentialsTab);
                  }
                }}
              >
                <IdCard className="size-3.5" />
                <span>入班与家校凭证中心</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant={groupPanelOpen ? "secondary" : "outline"}
                data-testid="teacher-create-study-group-btn"
                onClick={() => {
                  if (groupPanelOpen) {
                    setGroupPanelOpen(false);
                  } else {
                    openStudyGroupPanel();
                  }
                }}
              >
                <Plus className="size-3.5" />
                <span>新建分层小组</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="teacher-import-students-btn"
                onClick={() => setImportOpen(true)}
              >
                <UserPlus className="size-3.5" />
                <span>添加/批量导入</span>
              </Button>
              <Button type="button" size="sm" variant="ghost" onClick={() => void handleExportCsv()}>
                <Download className="size-3.5" />
                <span>导出 CSV</span>
              </Button>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
            <div className="relative w-full max-w-xs">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-muted" />
              <Input
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索学生姓名、学号或邮箱..."
                className="pl-9"
              />
            </div>

            {studyGroups.length > 0 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                {studyGroups.map((grp) => (
                  <Badge key={grp.id} variant="secondary">
                    {grp.name}（{grp.studentIds?.length ?? 0}）
                  </Badge>
                ))}
              </div>
            ) : null}
          </div>

          {/* 原位展开：新建分层小组面板（含显式学生成员多选器） */}
          {groupPanelOpen ? (
            <Paper
              stock="slip"
              edge="cut"
              tilt={false}
              seed="create-study-group-inline"
              data-testid="study-group-inline-panel"
              className="mt-4 space-y-4 p-4"
            >
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-hand text-base font-bold text-ink">新建分层学习小组</p>
                  <p className="text-xs text-ink-muted">
                    用于分层作业布置与课堂分组协作，请显式勾选需要编入该小组的学生成员。
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  aria-label="收起新建分层小组面板"
                  onClick={() => setGroupPanelOpen(false)}
                >
                  <X className="size-4" />
                </Button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label className="text-xs">分层维度</Label>
                  <Select value={newGroupTier} onValueChange={setNewGroupTier}>
                    <SelectTrigger>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="基础夯实">基础夯实</SelectItem>
                      <SelectItem value="能力进阶">能力进阶</SelectItem>
                      <SelectItem value="拔尖挑战">拔尖挑战</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="grp-name" className="text-xs">
                    小组名称
                  </Label>
                  <Input
                    id="grp-name"
                    data-testid="study-group-name-input"
                    value={newGroupName}
                    onChange={(e) => setNewGroupName(e.target.value)}
                    placeholder="例如：函数探究一组"
                  />
                </div>
              </div>

              <div className="space-y-2 rounded-sm border border-line-soft bg-paper/75 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Label className="text-xs font-bold text-ink">选择小组成员（必选）</Label>
                    <Badge
                      variant={groupMemberIds.length > 0 ? "secondary" : "outline"}
                      data-testid="study-group-selected-count"
                    >
                      已选 {groupMemberIds.length} / {students.length} 人
                    </Badge>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      onClick={() =>
                        setGroupMemberIds(filteredGroupCandidates.map((s) => s.studentId))
                      }
                    >
                      全选当前
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="h-7 px-2 text-xs"
                      onClick={() => setGroupMemberIds([])}
                    >
                      清空
                    </Button>
                  </div>
                </div>

                <div className="relative">
                  <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-ink-muted" />
                  <Input
                    value={groupMemberSearch}
                    onChange={(e) => setGroupMemberSearch(e.target.value)}
                    placeholder="按姓名或学号过滤候选学生..."
                    data-testid="study-group-member-search"
                    className="h-8 pl-8 text-xs"
                  />
                </div>

                {filteredGroupCandidates.length === 0 ? (
                  <p className="py-3 text-center text-xs text-ink-muted">暂无匹配的候选学生</p>
                ) : (
                  <ScrollCueContainer
                    direction="vertical"
                    data-testid="study-group-member-picker"
                    viewportClassName="grid max-h-44 grid-cols-1 gap-1.5 pt-1 sm:grid-cols-2 md:grid-cols-3"
                  >
                    {filteredGroupCandidates.map((stu) => {
                      const checked = groupMemberIds.includes(stu.studentId);
                      return (
                        <label
                          key={stu.studentId}
                          className="flex cursor-pointer items-center gap-2 rounded-sm border border-line-soft/70 bg-paper px-2.5 py-1.5 text-xs hover:bg-paper-shade/60"
                        >
                          <Checkbox
                            checked={checked}
                            aria-label={`选择成员 ${stu.displayName}`}
                            data-testid={`study-group-member-${stu.studentId}`}
                            onCheckedChange={(c) =>
                              toggleGroupMemberSelection(stu.studentId, c === true)
                            }
                          />
                          <span className="truncate font-medium text-ink">{stu.displayName}</span>
                          {stu.studentNo ? (
                            <span className="ml-auto shrink-0 font-mono text-xs text-ink-muted">
                              {stu.studentNo}
                            </span>
                          ) : null}
                        </label>
                      );
                    })}
                  </ScrollCueContainer>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button type="button" size="sm" variant="outline" onClick={() => setGroupPanelOpen(false)}>
                  取消
                </Button>
                <Button
                  type="button"
                  size="sm"
                  data-testid="study-group-submit-btn"
                  onClick={() => void handleCreateStudyGroup()}
                >
                  创建小组 ({groupMemberIds.length} 人)
                </Button>
              </div>
            </Paper>
          ) : null}

          {/* 原位展开：统一「入班与家校凭证中心」（收拢邀请码、家校打印卡与家长绑定码清单） */}
          {credentialsOpen ? (
            <Paper
              stock="slip"
              edge="cut"
              tilt={false}
              seed="class-credentials-center-panel"
              data-testid="class-credentials-center-panel"
              className="mt-4 space-y-4 p-4"
            >
              <div className="flex flex-wrap items-start justify-between gap-2 print:hidden">
                <div>
                  <p className="flex items-center gap-2 font-hand text-base font-bold text-ink">
                    <IdCard className="size-4 text-ink-you" />
                    <span>入班与家校凭证中心 · {activeClass.className}</span>
                  </p>
                  <p className="text-xs text-ink-muted">
                    统一管理班级入班邀请码、A4 裁切打印家校卡与全班家长绑定码清单。
                  </p>
                </div>
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="shrink-0"
                  aria-label="收起入班与家校凭证中心"
                  onClick={() => setCredentialsOpen(false)}
                >
                  <X className="size-4" />
                </Button>
              </div>

              <Tabs
                value={credentialsTab}
                onValueChange={(v) =>
                  void openCredentialsCenter(v as "invite" | "cards" | "parent-links")
                }
                data-testid="class-credentials-center-tabs"
                className="space-y-4"
              >
                <TabsList className="print:hidden">
                  <TabsTrigger value="invite" data-testid="credentials-tab-invite">
                    班级邀请码
                  </TabsTrigger>
                  <TabsTrigger value="cards" data-testid="credentials-tab-cards">
                    家校打印卡
                  </TabsTrigger>
                  <TabsTrigger value="parent-links" data-testid="credentials-tab-parent-links">
                    家长绑定码清单
                  </TabsTrigger>
                </TabsList>

                <TabsContent value="invite" data-testid="credentials-invite-panel" className="space-y-3 print:hidden">
                  <div className="flex flex-wrap items-center justify-between gap-4 rounded-sm border border-line-soft bg-paper/75 p-4">
                    <div className="flex items-center gap-4">
                      {qrData ? (
                        <button
                          type="button"
                          data-testid="class-invite-qr-preview"
                          onClick={() => setInviteQrDialogOpen(true)}
                          className="shrink-0 cursor-pointer rounded-sm border border-line-soft bg-paper p-2 transition-colors hover:border-ink-you focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                          title="点击放大投影班级入班二维码"
                          aria-label={`放大查看班级邀请链接二维码 ${effectiveInviteCode}`}
                        >
                          <svg
                            viewBox={`0 0 ${qrData.size} ${qrData.size}`}
                            className="size-24 text-ink"
                            role="img"
                            aria-label={`班级邀请链接二维码 ${effectiveInviteCode}`}
                          >
                            <path d={qrData.pathD} fill="currentColor" />
                          </svg>
                        </button>
                      ) : (
                        <div className="flex size-24 shrink-0 items-center justify-center rounded-sm border border-dashed border-line-soft text-ink-muted">
                          <QrCode className="size-8" />
                        </div>
                      )}
                      <div className="space-y-1.5">
                        <p className="text-xs text-ink-muted">
                          当前班级入班码（扫码或打开邀请链接直达学生入班确认）
                        </p>
                        {inviteError && !loadingInvite ? (
                          <WorkbenchErrorState
                            compact
                            title="邀请码获取失败"
                            error={inviteError}
                            onRetry={() => void loadInviteCodeData(activeClass)}
                            retryLabel="重试获取"
                            testId="class-invite-error-state"
                            retryTestId="class-invite-retry-btn"
                          />
                        ) : (
                          <p
                            className="font-mono text-2xl font-bold tracking-widest text-ink-you"
                            data-testid="class-invite-code-value"
                          >
                            {loadingInvite
                              ? "加载中..."
                              : inviteCode || activeClass.inviteCode || "点击右侧生成"}
                          </p>
                        )}
                        <label className="flex cursor-pointer items-center gap-2 text-xs text-ink-soft">
                          <Switch
                            checked={inviteEnabled}
                            onCheckedChange={(checked) => void handleToggleInviteEnabled(checked)}
                          />
                          <span>{inviteEnabled ? "允许学生凭码加入" : "已暂停凭码加入"}</span>
                        </label>
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="default"
                        data-testid="copy-class-invite-link-btn"
                        disabled={loadingInvite || Boolean(inviteError) || !inviteShareUrl}
                        onClick={() => {
                          if (!inviteShareUrl) return;
                          if (navigator.clipboard) {
                            void navigator.clipboard.writeText(inviteShareUrl);
                            toast.success("已复制班级邀请链接");
                          }
                        }}
                      >
                        <Link2 className="size-3.5" />
                        <span>复制邀请链接</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="expand-class-invite-qr-btn"
                        disabled={loadingInvite || Boolean(inviteError) || !qrData}
                        onClick={() => setInviteQrDialogOpen(true)}
                      >
                        <QrCode className="size-3.5" />
                        <span>放大二维码</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loadingInvite || Boolean(inviteError) || !effectiveInviteCode}
                        onClick={() => {
                          if (!effectiveInviteCode) return;
                          if (navigator.clipboard) {
                            void navigator.clipboard.writeText(effectiveInviteCode);
                            toast.success("已复制班级邀请码");
                          }
                        }}
                      >
                        <Copy className="size-3.5" />
                        <span>复制邀请码</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={loadingInvite}
                        onClick={() => void handleRotateInvite()}
                      >
                        <RefreshCw className={`size-3.5 ${loadingInvite ? "animate-spin" : ""}`} />
                        <span>重置新码</span>
                      </Button>
                    </div>
                  </div>
                </TabsContent>

                <TabsContent
                  value="cards"
                  data-testid="student-account-cards-dialog"
                  className="space-y-4"
                >
                  <div className="space-y-3 print:hidden">
                    <p className="text-xs text-ink-muted">
                      整合学生学号、班级码、未激活专属一次性认领码、家长绑定码及双直达二维码（学生扫码直达认领页、家长扫码直达家长注册绑定页），支持 A4 纸打印裁切发放。
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Tabs
                        value={accountCardsMode}
                        onValueChange={(v) => setAccountCardsMode(v as "combined" | "student" | "parent")}
                        data-testid="account-cards-mode-tabs"
                      >
                        <TabsList>
                          <TabsTrigger value="combined">家校一体</TabsTrigger>
                          <TabsTrigger value="student">仅学生卡</TabsTrigger>
                          <TabsTrigger value="parent">仅家长卡</TabsTrigger>
                        </TabsList>
                      </Tabs>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="batch-issue-claim-codes-btn"
                        disabled={loadingClaimCodes || students.length === 0}
                        onClick={() => void handleBatchIssueClaimCodes(false, false)}
                      >
                        <RefreshCw className={`size-3.5 ${loadingClaimCodes ? "animate-spin" : ""}`} />
                        <span>{loadingClaimCodes ? "补发中..." : "补发学生认领码"}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="cards-batch-parent-links-btn"
                        disabled={loadingParentLinks || students.length === 0}
                        onClick={() => void handleBatchParentCodes({ switchToListTab: false })}
                      >
                        <HeartHandshake className="size-3.5" />
                        <span>{loadingParentLinks ? "生成中..." : "生成/刷新家长码"}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => {
                          const classJoinCode = accountCardsInviteCode || activeClass.inviteCode || "";
                          const lines = students.map((s) => {
                            const personalCode =
                              s.status === "unclaimed"
                                ? `\t专属认领码:${claimCodeMap[s.studentId]?.claimCode || "待补发"}`
                                : "\t状态:已激活";
                            const pCode = parentLinkMap[s.studentId]?.code;
                            const parentPart = pCode
                              ? `\t家长绑定码:${pCode}\t家长直达:${buildParentBindUrl(siteOrigin, pCode)}`
                              : "\t家长绑定码:待生成";
                            return `${s.displayName}\t学号:${s.studentNo || "未分配"}\t班级码:${classJoinCode}${personalCode}${parentPart}`;
                          });
                          if (navigator.clipboard && lines.length > 0) {
                            void navigator.clipboard.writeText(lines.join("\n"));
                            toast.success(`已复制 ${lines.length} 名学生家校凭证清单`);
                          }
                        }}
                      >
                        <Copy className="size-3.5" />
                        <span>复制全班清单</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        data-testid="trigger-print-account-cards-btn"
                        disabled={students.length === 0}
                        onClick={() => {
                          if (typeof window !== "undefined") {
                            window.print();
                          }
                        }}
                      >
                        <Printer className="size-3.5" />
                        <span>打印全班家校卡</span>
                      </Button>
                    </div>
                  </div>

              <ScrollCueContainer
                direction="vertical"
                id="triedu-student-account-cards-print-sheet"
                data-testid="student-account-cards-sheet"
                viewportClassName="max-h-[60vh] space-y-4 py-1"
              >
                {students.length === 0 ? (
                  <Empty seed="account-cards-empty">
                    <EmptyHeader>
                      <EmptyMedia doodle="key" size={56} />
                      <EmptyTitle>当前班级暂无学生</EmptyTitle>
                      <EmptyDescription>请先导入班级花名册后再生成家校直达登录卡。</EmptyDescription>
                    </EmptyHeader>
                  </Empty>
                ) : (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 print:grid-cols-2 print:gap-3">
                    {students.map((stu) => {
                      const classJoinCode = accountCardsInviteCode || activeClass.inviteCode || "";
                      const studentClaimUrl = classJoinCode
                        ? buildStudentClaimUrl(siteOrigin, classJoinCode, stu.studentNo)
                        : "";
                      const studentQr = studentClaimUrl
                        ? generateQrSvgData(studentClaimUrl, 2)
                        : null;
                      const parentLink = parentLinkMap[stu.studentId];
                      const parentBindUrl = parentLink?.code
                        ? buildParentBindUrl(siteOrigin, parentLink.code)
                        : "";
                      const parentQr = parentBindUrl ? generateQrSvgData(parentBindUrl, 2) : null;
                      const isUnclaimed = stu.status === "unclaimed";
                      const showStudentSection = accountCardsMode !== "parent";
                      const showParentSection = accountCardsMode !== "student";
                      return (
                        <Paper
                          key={stu.studentId}
                          stock="index-card"
                          rules="none"
                          tilt={false}
                          seed={`stu-login-card-${stu.studentId}`}
                          className="break-inside-avoid p-4"
                          data-testid={`student-account-card-${stu.studentId}`}
                        >
                          <div className="flex items-start justify-between gap-2 border-b border-line-soft pb-2">
                            <div className="min-w-0">
                              <p className="text-xs text-ink-muted">
                                {activeClass.className} ·{" "}
                                {accountCardsMode === "parent"
                                  ? "家长直达绑定卡"
                                  : accountCardsMode === "student"
                                    ? "学生账号认领卡"
                                    : "家校一体直达卡"}
                              </p>
                              <p className="truncate font-hand text-lg font-bold text-ink">{stu.displayName}</p>
                            </div>
                            <Badge variant={isUnclaimed ? "outline" : "secondary"}>
                              {isUnclaimed ? "待首次认领" : "已激活"}
                            </Badge>
                          </div>

                          {showStudentSection ? (
                            <div className="mt-3 flex items-start justify-between gap-3">
                              <div className="min-w-0 flex-1 space-y-1.5 text-xs text-ink-soft">
                                <p className="flex items-center justify-between gap-2">
                                  <span className="text-ink-muted">学号</span>
                                  <span className="font-mono text-sm font-bold text-ink">
                                    {stu.studentNo || "未分配（请补录）"}
                                  </span>
                                </p>
                                <p className="flex items-center justify-between gap-2">
                                  <span className="text-ink-muted">班级码</span>
                                  <span className="font-mono text-sm font-bold text-ink-you">
                                    {classJoinCode || "待生成"}
                                  </span>
                                </p>
                                {isUnclaimed ? (
                                  <div className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-warm/60 px-2 py-1">
                                    <span className="text-ink-muted">专属认领码（一次性）</span>
                                    <span
                                      className="font-mono text-sm font-bold text-ink"
                                      data-testid={`student-claim-code-value-${stu.studentId}`}
                                    >
                                      {claimCodeMap[stu.studentId]?.claimCode ||
                                        (loadingClaimCodes ? "加载中..." : "待补发")}
                                    </span>
                                  </div>
                                ) : null}
                                <div className="pt-1 text-xs leading-relaxed text-ink-muted">
                                  <p>1. 学生扫码直达认领页（自动填入班级码与学号），补填姓名与一次性认领码设密码激活。</p>
                                  <p>2. 再次登录：输入学号 + 班级码 + 密码即可进入学习空间。</p>
                                </div>
                                {isUnclaimed ? (
                                  <div className="pt-1 print:hidden">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="ghost"
                                      className="h-7 px-2 text-xs"
                                      data-testid={`rotate-claim-code-${stu.studentId}`}
                                      disabled={rotatingClaimStudentId === stu.studentId}
                                      onClick={() => void handleRotateStudentClaimCode(stu)}
                                    >
                                      <RotateCcw className="size-3.5" />
                                      <span>
                                        {rotatingClaimStudentId === stu.studentId
                                          ? "重置中..."
                                          : "重置认领码（作废旧码）"}
                                      </span>
                                    </Button>
                                  </div>
                                ) : null}
                              </div>

                              {studentQr ? (
                                <div className="flex shrink-0 flex-col items-center gap-1 rounded-sm border border-line-soft p-1.5">
                                  <svg
                                    viewBox={studentQr.viewBox}
                                    className="size-20 text-ink"
                                    role="img"
                                    data-testid={`student-claim-qr-${stu.studentId}`}
                                    data-qr-url={studentClaimUrl}
                                    aria-label={`${stu.displayName} 学生扫码直达认领二维码`}
                                  >
                                    <path d={studentQr.pathD} fill="currentColor" />
                                  </svg>
                                  <span className="text-xs font-medium text-ink-muted">学生扫码认领</span>
                                </div>
                              ) : null}
                            </div>
                          ) : null}

                          {showParentSection ? (
                            <div
                              className={`${showStudentSection ? "mt-3 border-t border-dashed border-line-soft pt-3" : "mt-3"} flex items-start justify-between gap-3`}
                              data-testid={`student-card-parent-section-${stu.studentId}`}
                            >
                              <div className="min-w-0 flex-1 space-y-1.5 text-xs text-ink-soft">
                                <div className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper-soft/70 px-2 py-1">
                                  <span className="inline-flex items-center gap-1 text-ink-muted">
                                    <HeartHandshake className="size-3.5 text-ink-you" />
                                    <span>家长绑定码</span>
                                  </span>
                                  <span
                                    className="font-mono text-sm font-bold text-ink-you"
                                    data-testid={`student-card-parent-code-${stu.studentId}`}
                                  >
                                    {parentLink?.code || (loadingParentLinks ? "生成中..." : "待生成")}
                                  </span>
                                </div>
                                {parentLink ? (
                                  <p className="text-xs text-ink-muted">
                                    剩余可用 {parentLink.remainingUses}/{parentLink.maxUses} 次 · 有效期至{" "}
                                    {parentLink.expiresAt ? parentLink.expiresAt.slice(0, 10) : "—"}
                                  </p>
                                ) : null}
                                <p className="text-xs leading-relaxed text-ink-muted">
                                  家长微信/浏览器扫码直达家长注册页（自动锁定家长身份并绑定孩子），或登录后在家长端输入上方绑定码关联。
                                </p>
                              </div>

                              {parentQr ? (
                                <div className="flex shrink-0 flex-col items-center gap-1 rounded-sm border border-line-soft p-1.5">
                                  <svg
                                    viewBox={parentQr.viewBox}
                                    className="size-20 text-ink"
                                    role="img"
                                    data-testid={`parent-bind-qr-${stu.studentId}`}
                                    data-qr-url={parentBindUrl}
                                    aria-label={`${stu.displayName} 家长扫码直达绑定二维码`}
                                  >
                                    <path d={parentQr.pathD} fill="currentColor" />
                                  </svg>
                                  <span className="text-xs font-medium text-ink-muted">家长扫码绑定</span>
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </Paper>
                      );
                    })}
                  </div>
                )}
              </ScrollCueContainer>
                </TabsContent>

                {/* 视图 3：家长绑定码清单 */}
                <TabsContent
                  value="parent-links"
                  className="mt-4 space-y-3 print:hidden"
                  data-testid="batch-parent-links-panel"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-ink-muted">
                      共 {parentLinksBatch?.items?.length ?? 0} 名学生，每枚绑定码最多支持{" "}
                      {parentLinksBatch?.maxUses ?? 2} 位家长复用。
                    </p>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="parent-links-refresh-btn"
                        disabled={loadingParentLinks || students.length === 0}
                        onClick={() => void handleBatchParentCodes({ switchToListTab: false })}
                      >
                        <RefreshCw className={`size-3.5 ${loadingParentLinks ? "animate-spin" : ""}`} />
                        <span>{loadingParentLinks ? "生成中..." : "生成/刷新家长码"}</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="copy-all-parent-links-btn"
                        disabled={(parentLinksBatch?.items?.length ?? 0) === 0}
                        onClick={handleCopyAllParentLinks}
                      >
                        <Copy className="size-3.5" />
                        <span>复制全班文本</span>
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid="export-parent-links-csv-btn"
                        disabled={(parentLinksBatch?.items?.length ?? 0) === 0}
                        onClick={handleExportParentLinksCsv}
                      >
                        <Download className="size-3.5" />
                        <span>导出 UTF-8 CSV</span>
                      </Button>
                    </div>
                  </div>

                  <ScrollCueContainer
                    direction="vertical"
                    viewportClassName="max-h-[420px] py-1"
                  >
                    {(parentLinksBatch?.items?.length ?? 0) === 0 ? (
                      <Empty seed="parent-links-empty">
                        <EmptyHeader>
                          <EmptyMedia doodle="key" size={48} />
                          <EmptyTitle>暂无可展示的家长绑定码</EmptyTitle>
                          <EmptyDescription>
                            点击上方「生成/刷新家长码」即可为本班学生批量生成家长绑定码与直达链接。
                          </EmptyDescription>
                        </EmptyHeader>
                      </Empty>
                    ) : (
                      <Table data-testid="batch-parent-links-table">
                        <TableHeader>
                          <TableRow>
                            <TableHead>学生 / 学号</TableHead>
                            <TableHead>家长绑定码</TableHead>
                            <TableHead>剩余 / 有效期</TableHead>
                            <TableHead className="text-right">快捷复制</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {(parentLinksBatch?.items ?? []).map((item) => {
                            const directUrl = buildParentBindUrl(siteOrigin, item.code);
                            return (
                              <TableRow key={item.studentId} data-testid={`parent-link-row-${item.studentId}`}>
                                <TableCell>
                                  <div className="font-medium text-ink">{item.displayName}</div>
                                  <div className="font-mono text-xs text-ink-muted">
                                    {studentNoById[item.studentId] || "未分配学号"}
                                  </div>
                                </TableCell>
                                <TableCell>
                                  <span
                                    className="font-mono text-sm font-bold text-ink-you"
                                    data-testid={`parent-link-code-${item.studentId}`}
                                  >
                                    {item.code}
                                  </span>
                                </TableCell>
                                <TableCell>
                                  <div className="text-xs font-medium text-ink-soft">
                                    剩余 {item.remainingUses}/{item.maxUses} 次
                                  </div>
                                  <div className="text-xs text-ink-muted">
                                    至 {item.expiresAt ? item.expiresAt.slice(0, 10) : "—"}
                                  </div>
                                </TableCell>
                                <TableCell className="text-right">
                                  <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      data-testid={`copy-parent-link-${item.studentId}`}
                                      onClick={() => {
                                        if (typeof navigator !== "undefined" && navigator.clipboard) {
                                          void navigator.clipboard.writeText(item.code);
                                          toast.success(`已复制 ${item.displayName} 的家长绑定码`);
                                        }
                                      }}
                                    >
                                      <Copy className="size-3.5" />
                                      <span>绑定码</span>
                                    </Button>
                                    <Button
                                      type="button"
                                      size="sm"
                                      variant="outline"
                                      data-testid={`copy-parent-url-${item.studentId}`}
                                      onClick={() => {
                                        if (typeof navigator !== "undefined" && navigator.clipboard) {
                                          void navigator.clipboard.writeText(directUrl);
                                          toast.success(`已复制 ${item.displayName} 的家长直达链接`);
                                        }
                                      }}
                                    >
                                      <Link2 className="size-3.5" />
                                      <span>直达链接</span>
                                    </Button>
                                  </div>
                                </TableCell>
                              </TableRow>
                            );
                          })}
                        </TableBody>
                      </Table>
                    )}
                  </ScrollCueContainer>
                </TabsContent>
              </Tabs>
            </Paper>
          ) : null}

          <ScrollCueContainer
            direction="horizontal"
            controlsPlacement="top"
            showHorizontalHint={filteredStudents.length > 0}
            hintLabel="左右切换花名册列"
            className="mt-4"
          >
            {loadingStudents ? (
              <WorkbenchSectionSkeleton rows={3} seed="teacher-skeleton-sheet" />
            ) : filteredStudents.length === 0 ? (
              <Empty seed="roster-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="pencil" size={56} />
                  <EmptyTitle>花名册中暂无匹配学生</EmptyTitle>
                  <EmptyDescription>可点击「添加/批量导入」录入学生，或分享班级邀请码二维码让学生自助加入。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div data-density="calm">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">
                        <Checkbox
                          disableInk
                          checked={allFilteredSelected}
                          aria-label="全选当前花名册学生"
                          data-testid="roster-select-all-checkbox"
                          onCheckedChange={(checked) => toggleSelectAllFiltered(checked === true)}
                        />
                      </TableHead>
                      <TableHead>学号</TableHead>
                      <TableHead>学生姓名</TableHead>
                      <TableHead>账号邮箱</TableHead>
                      <TableHead>家长绑定</TableHead>
                      <TableHead>分层分组</TableHead>
                      <TableHead className="text-right">教务操作</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {filteredStudents.map((stu, idx) => {
                      const isResetOpen = resetTarget?.studentId === stu.studentId;
                      return (
                        <RosterStudentRow
                          key={stu.studentId}
                          stu={stu}
                          rowIndex={idx}
                          groups={studentGroupMap.get(stu.studentId) ?? EMPTY_ROSTER_GROUPS}
                          isSelected={selectedStudentIdSet.has(stu.studentId)}
                          canMessageStudent={Boolean(onMessageStudent)}
                          isResetOpen={isResetOpen}
                          resetPopoverState={
                            isResetOpen
                              ? {
                                  activeClassInviteCode: activeClass?.inviteCode || "",
                                  directResetResult,
                                  resetTokenInfo,
                                  issuingReset,
                                  customResetPassword,
                                  resetAdvancedOpen,
                                  onDirectResetPassword: () =>
                                    void handleDirectResetStudentPassword(),
                                  onIssuePasswordReset: (target) =>
                                    void handleIssuePasswordReset(target),
                                  onCustomResetPasswordChange: setCustomResetPassword,
                                  onResetAdvancedOpenChange: setResetAdvancedOpen,
                                }
                              : null
                          }
                          onToggleSelect={toggleRowStudentSelection}
                          onOpenProfile360={openStudentProfile360}
                          onMessageParent={handleMessageStudentParent}
                          onOpenResetPassword={openResetPasswordDialog}
                          onCloseResetPassword={closeResetPasswordDialog}
                          onRequestRemoveStudent={handleRequestRemoveStudent}
                        />
                      );
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </ScrollCueContainer>

          {/* 底部浮动批量操作条 */}
          {selectedStudentIds.length > 0 ? (
            <Paper
              stock="slip"
              edge="cut"
              tilt={false}
              seed="roster-floating-batch-bar"
              data-testid="roster-batch-action-bar"
              className="sticky bottom-4 z-20 mt-4 flex flex-wrap items-center justify-between gap-3 border border-ink-you/40 px-4 py-3 shadow-md"
            >
              <div className="flex items-center gap-2 text-sm">
                <Badge variant="secondary" className="tabular-nums">
                  已勾选 {selectedStudentIds.length} 名学生
                </Badge>
                <span className="text-xs text-ink-muted">可直接批量编入新建分层学习小组</span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedStudentIds([])}
                >
                  清空勾选
                </Button>
                <Button
                  type="button"
                  size="sm"
                  data-testid="roster-batch-create-group-btn"
                  onClick={() => openStudyGroupPanel(selectedStudentIds)}
                >
                  <Plus className="size-3.5" />
                  <span>编入分层小组 ({selectedStudentIds.length})</span>
                </Button>
              </div>
            </Paper>
          ) : null}
        </Paper>
      ) : null}

      {/* 归档 / 恢复班级 AlertDialog */}
      <AlertDialog open={Boolean(archiveTarget)} onOpenChange={(open) => !open && setArchiveTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {archiveTarget?.archivedAt ? "确认恢复已归档班级？" : "确认归档此班级？"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {archiveTarget?.archivedAt
                ? `恢复后「${archiveTarget.className}」将重新出现在在读班级列表中，历史作业与成绩数据保持完整。`
                : `归档后「${archiveTarget?.className}」将移入已归档列表，不会删除任何历史学生与成绩记录，随时可恢复。`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleArchiveOrRestore()}>
              {archiveTarget?.archivedAt ? "确认恢复" : "确认归档"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 批量导入学生主工作区二级视图（支持 Excel/CSV 上传、列映射、异常行导出与一键临时学号兜底） */}
      <WorkspacePageView
        open={importOpen}
        onClose={() => {
          setImportOpen(false);
          resetStudentImportState();
        }}
        subviewId="roster-import"
        data-testid="teacher-import-students-dialog"
        breadcrumbLabel="批量导入学生"
        title="添加或批量导入学生"
        description="支持上传 Excel（.xlsx）或 CSV 文件（自动识别 UTF-8 / GB18030），也可直接粘贴「姓名,学号」「姓名,学号,家长手机号」或「姓名,邮箱」。免邮箱学生必须具备学号才能完成账号认领与二次登录。"
        icon={<FileSpreadsheet className="size-5 text-ink-you" />}
        isDirty={Boolean(importText.trim() || importFileName || importWorkbook)}
        dirtyConfirmTitle="放弃尚未提交的花名册导入？"
        dirtyConfirmDescription="当前已载入或填写的学生名单尚未导入，离开后将清空本次导入草稿。"
      >
        <Paper
          stock="paper"
          seed="roster-import-surface"
          className="flex min-h-[60vh] flex-1 flex-col gap-4 p-5"
        >
          <div className="space-y-3">
            {/* 模板下载与文件上传栏 */}
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-testid="roster-download-template-btn"
                onClick={handleDownloadStudentTemplate}
              >
                <Download className="size-3.5" />
                <span>下载模板 CSV</span>
              </Button>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-line-soft px-3 py-1.5 text-xs font-medium text-ink hover:bg-paper-shade">
                <Upload className="size-3.5" />
                <span>上传 Excel / CSV</span>
                <input
                  type="file"
                  accept=".xlsx,.csv,.tsv,.txt"
                  className="hidden"
                  data-testid="roster-import-file-input"
                  onChange={(e) => void handleStudentImportFileChange(e)}
                />
              </label>
              {importFileName ? (
                <div className="flex items-center gap-1.5 rounded-md border border-line-soft bg-paper-shade/60 px-2.5 py-1 text-xs text-ink">
                  <span className="max-w-[180px] truncate font-medium">{importFileName}</span>
                  {importEncoding === "gb18030" ? (
                    <Badge variant="outline" className="text-xs">
                      GB18030
                    </Badge>
                  ) : null}
                  <button
                    type="button"
                    aria-label="清除已选文件"
                    className="rounded-sm text-ink-muted transition-[color,transform] hover:text-ink active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                    onClick={resetStudentImportState}
                  >
                    <X className="size-3.5" />
                  </button>
                </div>
              ) : null}
            </div>

            {/* 工作表切换与列映射（载入文件后显示） */}
            {activeImportRows && activeImportRows.length > 0 ? (
              <Paper stock="slip" seed="roster-column-mapping" className="space-y-2.5 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-medium text-ink">
                    表头行与列映射（共 {activeImportRows.length} 行）
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {importWorkbook && importWorkbook.sheets.length > 1 ? (
                      <div className="flex items-center gap-1.5">
                        <Label className="text-xs text-ink-muted">工作表</Label>
                        <Select
                          value={String(importSheetIndex)}
                          onValueChange={(v) => {
                            setImportSheetIndex(Number(v));
                            setImportHeaderRowOverride(null);
                            setImportMappingOverride(null);
                          }}
                        >
                          <SelectTrigger
                            className="h-7 w-36 text-xs"
                            data-testid="roster-sheet-select"
                          >
                            <SelectValue />
                          </SelectTrigger>
                          <SelectContent>
                            {importWorkbook.sheets.map((s, idx) => (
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
                        value={String(parsedImport.headerRowIndex)}
                        onValueChange={(v) => {
                          setImportHeaderRowOverride(Number(v));
                          setImportMappingOverride(null);
                        }}
                      >
                        <SelectTrigger
                          className="h-7 w-28 text-xs"
                          data-testid="roster-header-row-select"
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="-1">无表头</SelectItem>
                          {activeImportRows.slice(0, 10).map((_, idx) => (
                            <SelectItem key={idx} value={String(idx)}>
                              第 {idx + 1} 行
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {(
                    [
                      { key: "nameCol", label: "姓名列" },
                      { key: "studentNoCol", label: "学号列" },
                      { key: "parentPhoneCol", label: "家长手机号" },
                      { key: "emailCol", label: "邮箱列" },
                    ] as const
                  ).map(({ key, label }) => (
                    <div key={key} className="space-y-1">
                      <Label className="text-xs text-ink-muted">{label}</Label>
                      <Select
                        value={String(parsedImport.mapping[key])}
                        onValueChange={(v) =>
                          setImportMappingOverride((prev) => ({
                            ...prev,
                            [key]: Number(v),
                          }))
                        }
                      >
                        <SelectTrigger
                          className="h-7 text-xs"
                          data-testid={`roster-map-${key}`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value="-1">未映射</SelectItem>
                          {importColumnOptions.map((col) => (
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

            {/* 纯文本粘贴区（保留向后兼容；未上传 .xlsx 时可直接编辑） */}
            {!importWorkbook ? (
              <Textarea
                rows={6}
                data-testid="roster-import-textarea"
                value={importText}
                onChange={(e) => {
                  const val = e.target.value;
                  setImportText(val);
                  if (importRawRows) {
                    setImportRawRows(val.trim() ? parseCsvMatrix(val) : null);
                  }
                }}
                placeholder={"林星辰,20250901\n周子墨,20250902\n陈雨桐"}
              />
            ) : null}

            {/* 异常行明细与导出 */}
            {parsedImport.invalidRows.length > 0 ? (
              <Alert variant="destructive" data-testid="roster-invalid-rows-alert">
                <AlertTriangle className="size-4" />
                <AlertTitle>
                  发现 {parsedImport.invalidRows.length} 行格式异常（导入时将自动跳过）
                </AlertTitle>
                <AlertDescription className="mt-1 space-y-2">
                  <div className="space-y-1 text-xs">
                    {parsedImport.invalidRows.slice(0, 5).map((row, idx) => (
                      <div key={`${row.row}-${idx}`} className="flex items-center justify-between gap-2">
                        <span className="truncate">
                          第 {row.row} 行：{row.displayName || row.email || "未命名"}
                        </span>
                        <span className="shrink-0 font-mono">
                          {formatRosterRowErrorReason(row.reason)}
                        </span>
                      </div>
                    ))}
                    {parsedImport.invalidRows.length > 5 ? (
                      <p className="text-xs opacity-85">
                        其余 {parsedImport.invalidRows.length - 5} 条异常请导出 CSV 查看并修正...
                      </p>
                    ) : null}
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-testid="roster-export-invalid-btn"
                    onClick={handleExportInvalidStudentRows}
                  >
                    <Download className="size-3.5" />
                    <span>导出异常行 CSV</span>
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}

            {parsedImport.missingStudentNoRows.length > 0 ? (
              <Alert variant="destructive" data-testid="roster-missing-student-no-alert">
                <AlertTriangle className="size-4" />
                <AlertTitle>
                  检测到 {parsedImport.missingStudentNoRows.length} 名免邮箱学生未填写学号
                </AlertTitle>
                <AlertDescription className="mt-1 space-y-2">
                  <p className="text-xs leading-relaxed">
                    无学号且无邮箱的学生无法通过「学号 + 班级码」认领或再次登录（涉及：
                    {parsedImport.missingStudentNoRows
                      .slice(0, 5)
                      .map((r) => r.displayName)
                      .join("、")}
                    {parsedImport.missingStudentNoRows.length > 5 ? " 等" : ""}）。
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    data-testid="roster-generate-temp-student-nos-btn"
                    onClick={handleGenerateTemporaryStudentNos}
                  >
                    <Sparkles className="size-3.5" />
                    <span>一键生成临时学号兜底</span>
                  </Button>
                </AlertDescription>
              </Alert>
            ) : null}

            {parsedImport.items.length > 0 ? (
              <Paper stock="slip" seed="roster-import-preview" className="p-3">
                <ScrollCueContainer direction="vertical" viewportClassName="max-h-40">
                <div className="mb-2 flex items-center justify-between text-xs text-ink-muted">
                  <span>导入预览（可导入 {parsedImport.items.length} 人）</span>
                  {parsedImport.missingStudentNoRows.length === 0 ? (
                    <Badge variant="secondary">全部可认领/登录</Badge>
                  ) : (
                    <Badge variant="destructive">
                      {parsedImport.missingStudentNoRows.length} 人缺学号
                    </Badge>
                  )}
                </div>
                <div className="space-y-1 text-xs">
                  {parsedImport.items.slice(0, 8).map((item, idx) => (
                    <div
                      key={`${item.displayName ?? item.email}-${idx}`}
                      className="flex items-center justify-between border-b border-line-soft/60 py-1 last:border-b-0"
                    >
                      <span className="font-medium text-ink">{item.displayName || item.email}</span>
                      <span className="font-mono text-ink-muted">
                        {item.studentNo || item.email || "未填写学号"}
                      </span>
                    </div>
                  ))}
                  {parsedImport.items.length > 8 ? (
                    <p className="pt-1 text-xs text-ink-muted">
                      其余 {parsedImport.items.length - 8} 行将在确认后一并导入...
                    </p>
                  ) : null}
                </div>
                </ScrollCueContainer>
              </Paper>
            ) : null}
          </div>
          <div className="mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-line-soft pt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => {
                setImportOpen(false);
                resetStudentImportState();
              }}
            >
              取消
            </Button>
            <Button
              type="button"
              data-testid="roster-import-confirm-btn"
              disabled={importingStudents || parsedImport.items.length === 0}
              onClick={() => void handleImportStudents()}
            >
              {importingStudents ? "导入中..." : `确认导入 (${parsedImport.items.length})`}
            </Button>
          </div>
        </Paper>
      </WorkspacePageView>

      {/* 移除学生 AlertDialog */}
      <AlertDialog
        open={Boolean(removeStudentTarget)}
        onOpenChange={(open) => !open && setRemoveStudentTarget(null)}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认移出花名册？</AlertDialogTitle>
            <AlertDialogDescription>
              将把学生「{removeStudentTarget?.displayName}」从 {activeClass?.className} 移出。历史作业提交仍保留在系统档案中。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleRemoveStudent()}>确认移出</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* 协管教师管理居中工作台弹窗 */}
      <Dialog
        open={teachersSheetOpen}
        onOpenChange={(open) => {
          setTeachersSheetOpen(open);
          if (!open) {
            teachersRequest.cancel();
          }
        }}
      >
        <DialogContent
          data-testid="co-teachers-dialog"
          data-layout-mode="workspace"
          className="flex max-h-[85vh] w-full flex-col sm:max-w-2xl"
        >
          <DialogHeader>
            <DialogTitle className="font-hand text-xl">
              协管教师管理 · {activeClass?.className}
            </DialogTitle>
            <DialogDescription>
              邀请同年级任课教师或助教协同查看花名册、课表与作业批改。
            </DialogDescription>
          </DialogHeader>

          <ScrollCueContainer direction="vertical" className="mt-4 flex-1 min-h-0" viewportClassName="h-full space-y-4 pr-1">
            <Paper stock="slip" seed="add-coteacher-form" className="space-y-3 p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="font-hand text-sm font-bold text-ink">从校内教师名录添加协管</p>
                {selectedSchoolTeacher ? (
                  <Badge variant="secondary" data-testid="co-teacher-selected-badge">
                    已选：{selectedSchoolTeacher.displayName}（{selectedSchoolTeacher.email}）
                  </Badge>
                ) : null}
              </div>

              <div className="space-y-2">
                <div className="relative">
                  <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-ink-muted" />
                  <Input
                    data-testid="co-teacher-search-input"
                    className="pl-9"
                    value={teacherSearchQuery}
                    onChange={(e) => setTeacherSearchQuery(e.target.value)}
                    placeholder="按教师姓名或邮箱搜索校内同事..."
                  />
                </div>

                <ScrollCueContainer
                  direction="vertical"
                  showScrollButtons={false}
                  data-testid="co-teacher-directory-list"
                  className="max-h-44 rounded-sm border border-line-soft bg-paper"
                  viewportClassName="space-y-1 p-1.5"
                >
                  {loadingSchoolTeachers ? (
                    <p className="px-2 py-3 text-center text-xs text-ink-muted">
                      正在加载校内教师名录...
                    </p>
                  ) : schoolTeachersError ? (
                    <WorkbenchErrorState
                      compact
                      title="校内教师名录加载失败"
                      error={schoolTeachersError}
                      onRetry={() => void openTeachersSheet()}
                      testId="school-teachers-error-state"
                      retryTestId="school-teachers-retry-btn"
                    />
                  ) : availableSchoolTeachers.length === 0 ? (
                    <p className="px-2 py-3 text-center text-xs text-ink-muted">
                      {teacherSearchQuery.trim()
                        ? "未找到匹配的校内教师，请尝试更换姓名或邮箱关键词。"
                        : "暂无可添加的其他校内教师（均已在协管名单中）。"}
                    </p>
                  ) : (
                    availableSchoolTeachers.map((teacher) => {
                      const isSelected = teacher.id === selectedSchoolTeacherId;
                      return (
                        <button
                          key={teacher.id}
                          type="button"
                          data-testid={`co-teacher-option-${teacher.id}`}
                          aria-pressed={isSelected}
                          onClick={() => setSelectedSchoolTeacherId(teacher.id)}
                          className={`flex w-full items-center justify-between gap-2 rounded-sm px-2.5 py-2 text-left text-xs transition-colors ${
                            isSelected
                              ? "border border-ink-you bg-paper-shade font-medium text-ink"
                              : "border border-transparent text-ink-soft hover:bg-paper-shade/60 hover:text-ink"
                          }`}
                        >
                          <div className="min-w-0 flex-1">
                            <p className="truncate font-medium text-ink">{teacher.displayName}</p>
                            <p className="truncate text-xs text-ink-muted">{teacher.email}</p>
                          </div>
                          {isSelected ? (
                            <Badge variant="default" className="shrink-0 text-xs">
                              已选中
                            </Badge>
                          ) : null}
                        </button>
                      );
                    })
                  )}
                </ScrollCueContainer>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <Select
                  value={newTeacherRole}
                  onValueChange={(v) => setNewTeacherRole(v as ClassTeacherRole)}
                >
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="homeroom">班主任</SelectItem>
                    <SelectItem value="subject_teacher">任课教师</SelectItem>
                    <SelectItem value="assistant">助教</SelectItem>
                  </SelectContent>
                </Select>
                <Input
                  value={newTeacherSubject}
                  onChange={(e) => setNewTeacherSubject(e.target.value)}
                  placeholder="学科（选填）"
                />
              </div>
              <Button
                type="button"
                size="sm"
                className="w-full sm:w-auto"
                data-testid="co-teacher-add-submit-btn"
                disabled={!selectedSchoolTeacherId}
                onClick={() => void handleAddCoTeacher()}
              >
                添加协作者
              </Button>
            </Paper>

            <Separator />

            <div className="space-y-2.5">
              <p className="font-hand text-sm font-bold text-ink">当前协管教师 ({coTeachers.length})</p>
              {loadingTeachers ? (
                <p className="text-sm text-ink-muted">读取协管名单中...</p>
              ) : coTeachersError ? (
                <WorkbenchErrorState
                  compact
                  title="协管教师名单加载失败"
                  error={coTeachersError}
                  onRetry={() => void openTeachersSheet()}
                  testId="co-teachers-error-state"
                  retryTestId="co-teachers-retry-btn"
                />
              ) : coTeachers.length === 0 ? (
                <p className="text-sm text-ink-muted">当前仅您一人管理此班级。</p>
              ) : (
                coTeachers.map((t) => (
                  <Paper
                    key={t.teacherUserId}
                    stock="paper"
                    edge="cut"
                    tilt={false}
                    seed={`coteacher-${t.teacherUserId}`}
                    className="flex items-center justify-between gap-2 p-3"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-hand text-sm font-bold text-ink">{t.displayName}</p>
                      <p className="truncate text-xs text-ink-muted">
                        {TEACHER_ROLE_LABELS[t.role] ?? t.role} · {t.email}
                      </p>
                    </div>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      className="text-red"
                      onClick={() => void handleRemoveCoTeacher(t.teacherUserId)}
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </Paper>
                ))
              )}
            </div>
          </ScrollCueContainer>
        </DialogContent>
      </Dialog>

      {/* 学生 360° 学情画像与一键干预主工作区二级视图 */}
      <WorkspacePageView
        open={profile360Open}
        onClose={() => {
          profile360Request.cancel();
          setProfile360Open(false);
        }}
        subviewId="student-360"
        entityId={profile360Student?.studentId}
        data-testid="student-profile360-sheet"
        breadcrumbLabel={`${profile360Data?.student.displayName ?? profile360Student?.displayName ?? "学生"} · 360° 学情画像`}
        title={`${profile360Data?.student.displayName ?? profile360Student?.displayName ?? "学生"} · 360° 学情画像`}
        description={`${profile360Data?.className ?? ""}${profile360Data?.student.email ? ` · ${profile360Data.student.email}` : ""}`}
        icon={<UserSearch className="size-5 text-ink-you" />}
      >
        <Paper
          stock="paper"
          seed="student-profile360-surface"
          className="flex min-h-[60vh] flex-1 flex-col gap-4 p-5"
        >

          {/* 一键预警干预操作栏 */}
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="profile360-intervene-assignment-btn"
              onClick={handleInterveneAssignmentFrom360}
            >
              <ClipboardCheck className="size-4" />
              <span>布置定向巩固作业</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="profile360-intervene-message-btn"
              onClick={handleInterveneMessageFrom360}
            >
              <Mail className="size-4" />
              <span>发送家校私信</span>
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              data-testid="profile360-term-report-card-btn"
              onClick={() => setProfile360ReportCardOpen(true)}
            >
              <BookOpenCheck className="size-4" />
              <span>学期报告单</span>
            </Button>
            {profile360Data ? (
              <Badge variant="outline" className="ml-auto text-xs">
                {profile360Data.hasLinkedParent
                  ? `已绑定 ${profile360Data.linkedParents.length} 位家长`
                  : "未绑定家长"}
              </Badge>
            ) : null}
          </div>

          <Separator />

          <ScrollCueContainer
            direction="vertical"
            className="min-h-0 flex-1"
            viewportClassName="h-full pr-1 pb-4"
          >
            {loadingProfile360 ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-ink-muted">
                <Loader2 className="size-4 animate-spin" />
                <span>正在汇总该生近期成绩、错题、课堂行为与家校回流...</span>
              </div>
            ) : profile360Error ? (
              <WorkbenchErrorState
                title="360° 学情画像加载失败"
                error={profile360Error}
                onRetry={() => {
                  if (profile360Student) {
                    void openStudentProfile360(profile360Student);
                  }
                }}
                seed="profile360-error"
                testId="profile360-error-state"
                retryTestId="profile360-retry-btn"
              />
            ) : !profile360Data ? (
              <Empty seed="profile360-empty">
                <EmptyHeader>
                  <EmptyMedia doodle="book" size={56} />
                  <EmptyTitle>暂未获取到 360° 学情数据</EmptyTitle>
                  <EmptyDescription>请稍后重试，或确认该生已加入当前班级。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <div className="space-y-4">
                {selectedClassId ? (
                  <TermReportCardDrawer
                    open={profile360ReportCardOpen}
                    onOpenChange={setProfile360ReportCardOpen}
                    classId={selectedClassId}
                    className={profile360Data.className || "当前班级"}
                    initialStudentId={profile360Data.student.studentId}
                  />
                ) : null}

                <div className="grid grid-cols-1 gap-4 lg:grid-cols-2 lg:items-start">
                  {/* 左栏：家校协同回流 + 近期作业成绩趋势 */}
                  <div className="min-w-0 space-y-4">
                    {/* 1. 脱敏家校协同回流卡片（严格遵循隐私护栏） */}
                    <StudentProfile360LoopbackCard
                      loopback={profile360Data.homeSchoolLoopback}
                      recentPositiveLogs={profile360Data.behavior?.recentLogs ?? []}
                      studentName={profile360Data.student.displayName}
                    />

                    {/* 2. 近期作业成绩与班级均分对照 */}
                    <Paper stock="paper" seed="profile360-scores" className="space-y-3 p-4">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="flex items-center gap-1.5 font-hand text-base font-bold text-ink">
                          <BookOpenCheck className="size-4 text-ink-you" />
                          <span>近期成绩趋势（vs 班级均分）</span>
                        </h3>
                        <Badge variant="secondary" className="tabular-nums text-xs">
                          共 {profile360Data.recentScores.length} 次
                        </Badge>
                      </div>
                      {profile360Data.recentScores.length === 0 ? (
                        <p className="text-xs text-ink-muted">近期暂无已发布作业成绩记录。</p>
                      ) : (
                        <div className="space-y-2">
                          {profile360Data.recentScores.slice(0, 6).map((item) => {
                            const formatted = formatProfile360ScoreDisplay(item);
                            return (
                              <div
                                key={item.assignmentId}
                                className="flex items-center justify-between gap-2 border-b border-line-soft pb-1.5 text-xs"
                              >
                                <span className="truncate font-medium text-ink">{item.titleZh}</span>
                                <div className="flex shrink-0 items-center gap-2 tabular-nums">
                                  <span
                                    className={
                                      formatted.hasScore
                                        ? "font-bold text-ink"
                                        : "font-medium text-ink-muted"
                                    }
                                  >
                                    {formatted.scoreText}
                                  </span>
                                  <span className="text-ink-muted">{formatted.classAvgText}</span>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </Paper>
                  </div>

                  {/* 右栏：知识图谱薄弱点与错题 + 课堂行为与考勤摘要 */}
                  <div className="min-w-0 space-y-4">
                    {/* 3. 知识图谱薄弱点与未掌握错题 */}
                    <Paper stock="paper" seed="profile360-weak-nodes" className="space-y-3 p-4">
                      <h3 className="font-hand text-base font-bold text-ink">薄弱知识点与近期错题</h3>
                      {(profile360Data.knowledgeGraph?.weakNodes ?? []).length > 0 ? (
                        <div className="flex flex-wrap gap-1.5">
                          {(profile360Data.knowledgeGraph?.weakNodes ?? []).slice(0, 6).map((node) => (
                            <Badge key={node.id} variant="outline" className="text-xs tabular-nums">
                              {node.titleZh || node.nameZh} · {Math.round(node.pKnow)}%
                            </Badge>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-ink-muted">暂无显著薄弱知识节点。</p>
                      )}

                      {profile360Data.mistakes.length > 0 ? (
                        <div className="space-y-2 pt-1">
                          {profile360Data.mistakes.slice(0, 4).map((m) => (
                            <div
                              key={m.id}
                              className="rounded-sm border border-line-soft bg-paper-soft/60 p-2.5 text-xs"
                            >
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-bold text-ink">{m.knowledgePoint || m.subject}</span>
                                <Badge variant="secondary" className="text-xs">
                                  复习 {m.reviewCount} 次
                                </Badge>
                              </div>
                              <p className="mt-1 line-clamp-2 text-ink-soft">{m.questionText}</p>
                              {m.errorReason ? (
                                <p className="mt-1 text-ink-muted">错因：{m.errorReason}</p>
                              ) : null}
                            </div>
                          ))}
                        </div>
                      ) : null}
                    </Paper>

                    {/* 4. 课堂行为与考勤摘要 */}
                    <Paper stock="paper" seed="profile360-behavior" className="space-y-3 p-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <h3 className="font-hand text-base font-bold text-ink">课堂行为与考勤摘要</h3>
                        <div className="flex flex-wrap items-center gap-1.5 text-xs tabular-nums">
                          <Badge variant="secondary">
                            总积分 {profile360Data.behavior?.totalPoints ?? 0}
                          </Badge>
                          <Badge variant="outline">
                            表扬 {profile360Data.behavior?.positiveCount ?? 0}
                          </Badge>
                          <Badge variant="outline">
                            出勤 {profile360Data.attendance?.summary?.present ?? 0} /{" "}
                            {profile360Data.attendance?.summary?.total ?? 0}
                          </Badge>
                        </div>
                      </div>

                      {(profile360Data.behavior?.recentLogs ?? []).length > 0 ? (
                        <div className="space-y-2">
                          {(profile360Data.behavior?.recentLogs ?? []).slice(0, 5).map((log) => (
                            <div
                              key={log.id}
                              className="flex flex-wrap items-center justify-between gap-2 border-b border-line-soft pb-1.5 text-xs"
                            >
                              <span className="font-medium text-ink">
                                {log.labelZh}（{log.delta >= 0 ? `+${log.delta}` : log.delta}）
                              </span>
                              <BehaviorLogEncouragementBadge log={log} />
                            </div>
                          ))}
                        </div>
                      ) : (
                        <p className="text-xs text-ink-muted">近期暂无课堂行为记录。</p>
                      )}
                    </Paper>
                  </div>
                </div>
              </div>
            )}
          </ScrollCueContainer>
        </Paper>
      </WorkspacePageView>

      {/* 居中放大班级邀请二维码投影弹窗 */}
      <Dialog open={inviteQrDialogOpen} onOpenChange={setInviteQrDialogOpen}>
        <DialogContent className="sm:max-w-lg" data-testid="class-invite-qr-dialog">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 font-hand text-xl">
              <QrCode className="size-5 text-ink-you" />
              <span>课堂入班二维码投影 · {activeClass?.className ?? "当前班级"}</span>
            </DialogTitle>
            <DialogDescription>
              学生使用手机或平板扫码，即可直接打开入班确认弹窗；未登录学生完成登录后将自动衔接加入班级。
            </DialogDescription>
          </DialogHeader>

          <div className="flex flex-col items-center gap-4 py-2">
            {qrData ? (
              <div className="rounded-md border border-line-soft bg-paper p-4">
                <svg
                  viewBox={`0 0 ${qrData.size} ${qrData.size}`}
                  className="size-60 text-ink sm:size-64"
                  role="img"
                  aria-label={`课堂投影班级邀请二维码 ${effectiveInviteCode}`}
                >
                  <path d={qrData.pathD} fill="currentColor" />
                </svg>
              </div>
            ) : null}

            <div className="w-full space-y-2 text-center">
              <p className="text-xs text-ink-muted">班级邀请码</p>
              <p
                className="font-mono text-3xl font-bold tracking-widest text-ink-you"
                data-testid="class-invite-qr-dialog-code"
              >
                {effectiveInviteCode || "—"}
              </p>
              {inviteShareUrl ? (
                <div
                  className="break-all rounded-sm border border-line-soft bg-paper-soft/70 px-3 py-2 font-mono text-xs text-ink-soft"
                  data-testid="class-invite-qr-dialog-url"
                >
                  {inviteShareUrl}
                </div>
              ) : null}
            </div>
          </div>

          <DialogFooter className="flex-wrap gap-2 sm:justify-between">
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                size="sm"
                data-testid="class-invite-qr-dialog-copy-link-btn"
                disabled={!inviteShareUrl}
                onClick={() => {
                  if (!inviteShareUrl) return;
                  if (navigator.clipboard) {
                    void navigator.clipboard.writeText(inviteShareUrl);
                    toast.success("已复制班级邀请链接");
                  }
                }}
              >
                <Link2 className="size-4" />
                <span>复制邀请链接</span>
              </Button>
              <Button
                type="button"
                size="sm"
                variant="outline"
                disabled={!effectiveInviteCode}
                onClick={() => {
                  if (!effectiveInviteCode) return;
                  if (navigator.clipboard) {
                    void navigator.clipboard.writeText(effectiveInviteCode);
                    toast.success("已复制班级邀请码");
                  }
                }}
              >
                <Copy className="size-4" />
                <span>复制邀请码</span>
              </Button>
            </div>
            <Button type="button" size="sm" variant="outline" onClick={() => setInviteQrDialogOpen(false)}>
              关闭
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <SeatLimitUpgradeDialog
        open={seatLimitPrompt !== null}
        onOpenChange={(open) => {
          if (!open) setSeatLimitPrompt(null);
        }}
        details={seatLimitPrompt?.details ?? null}
        userRole={currentUserRole ?? "teacher"}
        actionContext={seatLimitPrompt?.actionContext}
        onNavigateToBilling={() => {
          setImportOpen(false);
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
