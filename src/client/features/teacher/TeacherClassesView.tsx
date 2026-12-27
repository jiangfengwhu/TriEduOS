import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Archive,
  Copy,
  Download,
  KeyRound,
  Pencil,
  Plus,
  QrCode,
  RefreshCw,
  RotateCcw,
  Search,
  Trash2,
  UserPlus,
  Users,
} from "lucide-react";
import type {
  ClassStudentSummary,
  ClassStudyGroup,
  K12Stage,
  SchoolClassSummary,
} from "@shared/types";
import {
  addClassTeacher,
  archiveClass,
  batchGenerateClassParentLinks,
  createClass,
  createClassStudyGroup,
  exportClassStudentsCsv,
  fetchClassInviteCode,
  importClassStudents,
  issueStudentPasswordResetToken,
  listClassesByStatus,
  listClassStudents,
  listClassStudyGroups,
  listClassTeachers,
  removeClassStudent,
  removeClassTeacher,
  restoreClass,
  rotateClassInviteCode,
  triggerCsvDownload,
  updateClassInfo,
  updateClassInviteCode,
  type ClassLifecycleSummary,
  type ClassStatusFilter,
  type ClassTeacherRole,
  type ClassTeacherSummary,
} from "@/api";
import { generateQrSvgData } from "@/lib/qrcode";
import { InlineContextualAgentBar } from "@/features/agent/InlineContextualAgentBar";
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
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import { IndexCard, IndexCardContent, IndexCardFooter, IndexCardHeader, IndexCardTitle } from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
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
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { LooseleafSectionSkeleton, useSandboxWriteGuard } from "./shared";

export interface TeacherClassesViewProps {
  initialClasses: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
  onRefreshWorkspace?: () => void;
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

export function TeacherClassesView({
  initialClasses,
  selectedClassId,
  onSelectClassId,
  onRefreshWorkspace,
}: TeacherClassesViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const [statusFilter, setStatusFilter] = useState<ClassStatusFilter>("active");
  const [classes, setClasses] = useState<ClassLifecycleSummary[]>(
    initialClasses.map((c) => ({ ...c })),
  );
  const [loadingClasses, setLoadingClasses] = useState(false);

  const [students, setStudents] = useState<ClassStudentSummary[]>([]);
  const [studyGroups, setStudyGroups] = useState<ClassStudyGroup[]>([]);
  const [loadingStudents, setLoadingStudents] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  // Dialogs & Sheets
  const [classFormOpen, setClassFormOpen] = useState(false);
  const [editingClass, setEditingClass] = useState<ClassLifecycleSummary | null>(null);
  const [formName, setFormName] = useState("");
  const [formSubject, setFormSubject] = useState("数学");
  const [formGrade, setFormGrade] = useState("9");
  const [formStage, setFormStage] = useState<K12Stage>("middle");
  const [formYear, setFormYear] = useState("2025-2026");
  const [submittingClass, setSubmittingClass] = useState(false);

  // Archive / Restore AlertDialog
  const [archiveTarget, setArchiveTarget] = useState<ClassLifecycleSummary | null>(null);

  // Invite Code & QR Dialog
  const [inviteOpen, setInviteOpen] = useState(false);
  const [inviteCode, setInviteCode] = useState("");
  const [inviteEnabled, setInviteEnabled] = useState(true);
  const [loadingInvite, setLoadingInvite] = useState(false);

  // Student Import / Add Dialog
  const [importOpen, setImportOpen] = useState(false);
  const [importText, setImportText] = useState("");
  const [importingStudents, setImportingStudents] = useState(false);

  // Remove Student AlertDialog
  const [removeStudentTarget, setRemoveStudentTarget] = useState<ClassStudentSummary | null>(null);

  // Reset Password Dialog
  const [resetTarget, setResetTarget] = useState<ClassStudentSummary | null>(null);
  const [resetTokenInfo, setResetTokenInfo] = useState<{ token: string; expiresAt: string } | null>(null);
  const [issuingReset, setIssuingReset] = useState(false);

  // Co-teachers Sheet
  const [teachersSheetOpen, setTeachersSheetOpen] = useState(false);
  const [coTeachers, setCoTeachers] = useState<ClassTeacherSummary[]>([]);
  const [loadingTeachers, setLoadingTeachers] = useState(false);
  const [newTeacherEmail, setNewTeacherEmail] = useState("");
  const [newTeacherRole, setNewTeacherRole] = useState<ClassTeacherRole>("subject_teacher");
  const [newTeacherSubject, setNewTeacherSubject] = useState("");

  // Study Group Dialog
  const [groupDialogOpen, setGroupDialogOpen] = useState(false);
  const [newGroupName, setNewGroupName] = useState("");
  const [newGroupTier, setNewGroupTier] = useState("基础夯实");

  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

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
    if (activeClass?.id) {
      void loadRoster(activeClass.id);
    }
  }, [activeClass?.id, loadRoster]);

  const filteredStudents = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return students;
    return students.filter(
      (s) =>
        s.displayName.toLowerCase().includes(q) ||
        (s.email && s.email.toLowerCase().includes(q)) ||
        (s.studentNo && s.studentNo.toLowerCase().includes(q)),
    );
  }, [students, searchQuery]);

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

  const openCreateClassDialog = () => {
    setEditingClass(null);
    setFormName("");
    setFormSubject("数学");
    setFormGrade("9");
    setFormStage("middle");
    setFormYear("2025-2026");
    setClassFormOpen(true);
  };

  const openEditClassDialog = (cls: ClassLifecycleSummary) => {
    setEditingClass(cls);
    setFormName(cls.className);
    setFormSubject(cls.subject || "数学");
    setFormGrade(String(cls.gradeLevel || 9));
    setFormStage(cls.stage || "middle");
    setFormYear(cls.academicYear || "2025-2026");
    setClassFormOpen(true);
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

  const openInviteDialog = async (cls: ClassLifecycleSummary) => {
    setInviteOpen(true);
    setLoadingInvite(true);
    setInviteCode(cls.inviteCode || "");
    try {
      const res = await fetchClassInviteCode(cls.id);
      setInviteCode(res.inviteCode?.code || "");
      setInviteEnabled(res.inviteCode?.isActive ?? true);
    } catch {
      setInviteCode(cls.inviteCode || "TRIEDU-901");
    } finally {
      setLoadingInvite(false);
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

  const handleBatchParentCodes = async () => {
    if (!activeClass || !guardWrite("批量生成家长绑定码")) return;
    try {
      const res = await batchGenerateClassParentLinks(activeClass.id);
      toast.success(`已为全班生成 ${res.items?.length ?? 0} 份家长绑定码`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "批量生成失败");
    }
  };

  const handleImportStudents = async () => {
    if (!activeClass || !guardWrite("批量添加学生")) return;
    const lines = importText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length === 0) {
      toast.error("请输入至少一名学生姓名（每行一名，可用逗号分隔学号）");
      return;
    }
    const items = lines.map((line) => {
      const [displayName, studentNo] = line.split(/[,，\t]/).map((s) => s.trim());
      return { displayName: displayName || line, studentNo: studentNo || undefined };
    });
    setImportingStudents(true);
    try {
      await importClassStudents(activeClass.id, { items });
      toast.success(`已导入 ${items.length} 名学生预邀记录`);
      setImportText("");
      setImportOpen(false);
      await loadRoster(activeClass.id);
      onRefreshWorkspace?.();
    } catch (err) {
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

  const handleIssuePasswordReset = async (student: ClassStudentSummary) => {
    if (!guardWrite("签发学生重置密码令牌")) return;
    setResetTarget(student);
    setResetTokenInfo(null);
    setIssuingReset(true);
    try {
      const res = await issueStudentPasswordResetToken(student.studentId);
      setResetTokenInfo({
        token: res.token,
        expiresAt: res.expiresAt,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "签发重置令牌失败");
    } finally {
      setIssuingReset(false);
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

  const openTeachersSheet = async () => {
    if (!activeClass) return;
    setTeachersSheetOpen(true);
    setLoadingTeachers(true);
    try {
      const res = await listClassTeachers(activeClass.id);
      setCoTeachers(res.teachers ?? []);
    } catch {
      setCoTeachers([]);
    } finally {
      setLoadingTeachers(false);
    }
  };

  const handleAddCoTeacher = async () => {
    if (!activeClass || !guardWrite("添加协管教师")) return;
    if (!newTeacherEmail.trim()) {
      toast.error("请输入协管教师邮箱");
      return;
    }
    try {
      await addClassTeacher(activeClass.id, {
        email: newTeacherEmail.trim(),
        role: newTeacherRole === "homeroom" ? "subject_teacher" : newTeacherRole,
        subjectLabel: newTeacherSubject.trim() || undefined,
      });
      toast.success("已添加协管教师");
      setNewTeacherEmail("");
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
    try {
      await createClassStudyGroup(activeClass.id, {
        name: `${newGroupTier} · ${newGroupName.trim()}`,
        tier: newGroupTier === "基础夯实" ? "foundation" : newGroupTier === "拔尖挑战" ? "challenge" : "standard",
        studentIds: students.slice(0, 3).map((s) => s.studentId),
      });
      toast.success("已创建分层小组");
      setNewGroupName("");
      setGroupDialogOpen(false);
      await loadRoster(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "创建学习小组失败");
    }
  };

  const qrData = useMemo(() => {
    if (!inviteCode) return null;
    try {
      return generateQrSvgData(inviteCode, 2);
    } catch {
      return null;
    }
  }, [inviteCode]);

  return (
    <div className="flex flex-col gap-6">
      {/* 顶部班级管理工具条 */}
      <Paper stock="paper" rules="ruled" seed="classes-header-sheet" className="p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="font-hand text-2xl font-bold text-ink">班级花名册与班级管理</h2>
            <p className="text-sm text-ink-muted">
              像整理实体档案夹一样管理班级生命周期、邀请码二维码、学生分层小组与协管教师。
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button type="button" size="sm" onClick={openCreateClassDialog}>
              <Plus className="size-4" />
              <span>新建班级</span>
            </Button>
            {activeClass ? (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void openInviteDialog(activeClass)}
                >
                  <QrCode className="size-4" />
                  <span>邀请码与二维码</span>
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void openTeachersSheet()}
                >
                  <Users className="size-4" />
                  <span>协管教师</span>
                </Button>
              </>
            ) : null}
          </div>
        </div>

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
            <LooseleafSectionSkeleton rows={3} />
          </div>
        ) : classes.length === 0 ? (
          <Empty seed="classes-empty" className="mt-4">
            <EmptyHeader>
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
                  hole
                  className={isSelected ? "ring-2 ring-ink-you/60" : ""}
                >
                  <IndexCardHeader className="pb-2">
                    <div className="flex items-start justify-between gap-2">
                      <button
                        type="button"
                        className="text-left"
                        onClick={() => onSelectClassId(cls.id)}
                      >
                        <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                          {cls.className}
                        </IndexCardTitle>
                        <p className="text-xs text-ink-muted">
                          {STAGE_LABELS[cls.stage] ?? "中学"} · {cls.gradeLevel} 年级 · {cls.subject || "综合"}
                        </p>
                      </button>
                      <Stamp
                        text={isArchived ? "ARCHIVED" : isSelected ? "SELECTED" : `${cls.studentCount}人`}
                        shape="rect"
                        ink={isArchived ? "ink" : isSelected ? "ink-you" : "green"}
                        w={70}
                        h={24}
                        tilt={-2}
                        seed={`cls-card-stamp-${cls.id}`}
                      />
                    </div>
                  </IndexCardHeader>
                  <IndexCardContent className="text-xs text-ink-soft">
                    <p>学年：{cls.academicYear || "2025-2026"}</p>
                    <p className="mt-0.5 tabular-nums">邀请码：{cls.inviteCode || "点击查看"}</p>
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
        <Paper stock="ledger" rules="ledger" seed={`roster-${activeClass.id}`} className="p-5">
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
              <Button type="button" size="sm" variant="outline" onClick={() => setGroupDialogOpen(true)}>
                <Plus className="size-3.5" />
                <span>新建分层小组</span>
              </Button>
              <Button type="button" size="sm" variant="outline" onClick={() => setImportOpen(true)}>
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

          <div className="mt-4 overflow-x-auto">
            {loadingStudents ? (
              <LooseleafSectionSkeleton rows={3} />
            ) : filteredStudents.length === 0 ? (
              <Empty seed="roster-empty">
                <EmptyHeader>
                  <EmptyTitle>花名册中暂无匹配学生</EmptyTitle>
                  <EmptyDescription>可点击「添加/批量导入」录入学生，或分享班级邀请码二维码让学生自助加入。</EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>学号</TableHead>
                    <TableHead>学生姓名</TableHead>
                    <TableHead>账号邮箱</TableHead>
                    <TableHead>分层分组</TableHead>
                    <TableHead className="text-right">教务操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredStudents.map((stu, idx) => {
                    const groups = studentGroupMap.get(stu.studentId) ?? [];
                    return (
                      <TableRow key={stu.studentId}>
                        <TableCell className="font-mono text-xs tabular-nums text-ink-muted">
                          {stu.studentNo || String(idx + 1).padStart(2, "0")}
                        </TableCell>
                        <TableCell className="font-hand font-bold text-ink">
                          {stu.displayName}
                        </TableCell>
                        <TableCell className="text-xs text-ink-muted">{stu.email || "预邀未认领"}</TableCell>
                        <TableCell>
                          {groups.length > 0 ? (
                            <div className="flex flex-wrap gap-1.5">
                              {groups.map((g) => (
                                <Stamp
                                  key={g}
                                  text={g.slice(0, 6)}
                                  shape="rect"
                                  ink="ink-you"
                                  w={64}
                                  h={22}
                                  tilt={-1}
                                  seed={`grp-${stu.studentId}-${g}`}
                                />
                              ))}
                            </div>
                          ) : (
                            <Badge variant="outline">标准组</Badge>
                          )}
                        </TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1">
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              onClick={() => void handleIssuePasswordReset(stu)}
                            >
                              <KeyRound className="size-3.5" />
                              <span className="hidden sm:inline">重置密码</span>
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              className="text-red"
                              onClick={() => setRemoveStudentTarget(stu)}
                            >
                              <Trash2 className="size-3.5" />
                              <span className="hidden sm:inline">移除</span>
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </div>
        </Paper>
      ) : null}

      <InlineContextualAgentBar
        role="teacher"
        sectionLabel="班级花名册"
        contextSummary={
          activeClass
            ? `当前班级：${activeClass.className}（${students.length} 名学生，${studyGroups.length} 个分层小组）`
            : "班级花名册与分层分组管理"
        }
        quickPrompts={[
          "帮我按基础/进阶/挑战三层为本班设计一套分组合作学习规则",
          "起草一份开学初发给家长的班级邀请码使用说明",
        ]}
      />

      {/* 创建 / 编辑班级 Dialog */}
      <Dialog open={classFormOpen} onOpenChange={setClassFormOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editingClass ? "编辑班级档案" : "新建授课班级"}</DialogTitle>
            <DialogDescription>填写班级名称、学段、年级与主授学科，立即生成班级活页夹。</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 py-2">
            <div className="grid gap-1.5">
              <Label htmlFor="cls-name">班级名称</Label>
              <Input
                id="cls-name"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="例如：九年级一班"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label>学段</Label>
                <Select value={formStage} onValueChange={(v) => setFormStage(v as K12Stage)}>
                  <SelectTrigger>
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
                <Label htmlFor="cls-grade">年级</Label>
                <Input
                  id="cls-grade"
                  type="number"
                  min={1}
                  max={12}
                  value={formGrade}
                  onChange={(e) => setFormGrade(e.target.value)}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="cls-subject">学科</Label>
                <Input
                  id="cls-subject"
                  value={formSubject}
                  onChange={(e) => setFormSubject(e.target.value)}
                  placeholder="数学 / 语文 / 英语"
                />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="cls-year">学年</Label>
                <Input
                  id="cls-year"
                  value={formYear}
                  onChange={(e) => setFormYear(e.target.value)}
                  placeholder="2025-2026"
                />
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setClassFormOpen(false)}>
              取消
            </Button>
            <Button type="button" disabled={submittingClass} onClick={() => void handleSaveClass()}>
              {submittingClass ? "保存中..." : "保存班级"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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

      {/* 邀请码与二维码分享 Dialog */}
      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>班级邀请码与扫码入班</DialogTitle>
            <DialogDescription>
              投影二维码或复制邀请码发给学生，也可一键为全班生成家长绑定码。
            </DialogDescription>
          </DialogHeader>
          <div className="flex flex-col items-center gap-4 py-2">
            {qrData ? (
              <Paper stock="paper" seed="invite-qr-paper" className="p-4">
                <svg
                  viewBox={qrData.viewBox}
                  className="size-40 text-ink"
                  role="img"
                  aria-label={`班级邀请码二维码 ${inviteCode}`}
                >
                  <path d={qrData.pathD} fill="currentColor" />
                </svg>
              </Paper>
            ) : null}

            <div className="flex items-center gap-2">
              <span className="font-mono text-2xl font-bold tracking-widest text-ink">
                {loadingInvite ? "读取中..." : inviteCode || "暂无邀请码"}
              </span>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  if (inviteCode && navigator.clipboard) {
                    void navigator.clipboard.writeText(inviteCode);
                    toast.success("已复制邀请码");
                  }
                }}
              >
                <Copy className="size-3.5" />
                <span>复制</span>
              </Button>
            </div>

            <div className="flex w-full items-center justify-between rounded-sm border border-line-soft px-3 py-2">
              <span className="text-sm text-ink">允许学生通过邀请码加入</span>
              <Switch checked={inviteEnabled} onCheckedChange={(c) => void handleToggleInviteEnabled(c)} />
            </div>
          </div>
          <DialogFooter className="flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => void handleRotateInvite()}>
              <RefreshCw className="size-3.5" />
              <span>轮换新码</span>
            </Button>
            <Button type="button" variant="secondary" size="sm" onClick={() => void handleBatchParentCodes()}>
              <span>批量生成家长绑定码</span>
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 批量导入学生 Dialog */}
      <Dialog open={importOpen} onOpenChange={setImportOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>添加或批量导入学生</DialogTitle>
            <DialogDescription>每行一位学生，格式为「姓名」或「姓名,学号」。</DialogDescription>
          </DialogHeader>
          <Textarea
            rows={6}
            value={importText}
            onChange={(e) => setImportText(e.target.value)}
            placeholder={"林星辰,20250901\n周子墨,20250902\n陈雨桐,20250903"}
          />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setImportOpen(false)}>
              取消
            </Button>
            <Button type="button" disabled={importingStudents} onClick={() => void handleImportStudents()}>
              {importingStudents ? "导入中..." : "确认导入"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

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

      {/* 重置学生密码 Dialog */}
      <Dialog open={Boolean(resetTarget)} onOpenChange={(open) => !open && setResetTarget(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>学生重置密码凭证 · {resetTarget?.displayName}</DialogTitle>
            <DialogDescription>将下方一次性重置口令交给学生或家长，用于安全重设登录密码。</DialogDescription>
          </DialogHeader>
          <div className="py-2">
            {issuingReset ? (
              <p className="text-sm text-ink-muted">正在签发一次性重置令牌...</p>
            ) : resetTokenInfo ? (
              <Paper stock="slip" seed="reset-token-slip" className="space-y-2 p-4">
                <p className="text-xs text-ink-muted">一次性重置令牌</p>
                <p className="break-all font-mono text-lg font-bold text-ink">{resetTokenInfo.token}</p>
                <p className="text-xs text-ink-muted">有效期至：{resetTokenInfo.expiresAt}</p>
              </Paper>
            ) : (
              <p className="text-sm text-ink-muted">未能生成重置令牌，请检查权限或稍后重试。</p>
            )}
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => setResetTarget(null)}>
              我知道了
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 新建分层小组 Dialog */}
      <Dialog open={groupDialogOpen} onOpenChange={setGroupDialogOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>新建分层学习小组</DialogTitle>
            <DialogDescription>用于分层作业布置与课堂分组协作。</DialogDescription>
          </DialogHeader>
          <div className="grid gap-3 py-2">
            <div className="grid gap-1.5">
              <Label>分层维度</Label>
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
              <Label htmlFor="grp-name">小组名称</Label>
              <Input
                id="grp-name"
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                placeholder="例如：函数探究一组"
              />
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setGroupDialogOpen(false)}>
              取消
            </Button>
            <Button type="button" onClick={() => void handleCreateStudyGroup()}>
              创建小组
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 协管教师管理 Sheet */}
      <Sheet open={teachersSheetOpen} onOpenChange={setTeachersSheetOpen}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-md">
          <SheetHeader>
            <SheetTitle>协管教师管理 · {activeClass?.className}</SheetTitle>
            <SheetDescription>邀请同年级任课教师或助教协同查看花名册、课表与作业批改。</SheetDescription>
          </SheetHeader>

          <div className="mt-5 space-y-4">
            <Paper stock="slip" seed="add-coteacher-form" className="space-y-3 p-4">
              <p className="font-hand text-sm font-bold text-ink">添加协管教师</p>
              <Input
                value={newTeacherEmail}
                onChange={(e) => setNewTeacherEmail(e.target.value)}
                placeholder="教师邮箱（例如 li@school.edu.cn）"
              />
              <div className="grid grid-cols-2 gap-2">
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
              <Button type="button" size="sm" className="w-full" onClick={() => void handleAddCoTeacher()}>
                添加协作者
              </Button>
            </Paper>

            <Separator />

            <div className="space-y-2.5">
              <p className="font-hand text-sm font-bold text-ink">当前协管教师 ({coTeachers.length})</p>
              {loadingTeachers ? (
                <p className="text-sm text-ink-muted">读取协管名单中...</p>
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
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}
