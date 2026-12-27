import { useCallback, useEffect, useMemo, useState } from "react";
import { Download, Send, Upload } from "lucide-react";
import type { GradebookResponse, SchoolClassSummary } from "@shared/types";
import {
  commitGradebookCsvImportApi,
  fetchClassGradebook,
  previewGradebookCsvImportApi,
  releaseAssignmentGrades,
  upsertGradebookCellApi,
} from "@/api";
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
import { BarChart, ChartContainer, type ChartConfig } from "@/components/ui/chart";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty";
import {
  IndexCard,
  IndexCardContent,
  IndexCardHeader,
  IndexCardTitle,
} from "@/components/ui/index-card";
import { Input } from "@/components/ui/input";
import { Paper } from "@/components/ui/paper";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Stamp } from "@/components/ui/stamp";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Tally } from "@/components/ui/tally";
import { Textarea } from "@/components/ui/textarea";
import { ClassContextBar, LooseleafSectionSkeleton, useSandboxWriteGuard } from "./shared";

export interface TeacherGradebookViewProps {
  classes: SchoolClassSummary[];
  selectedClassId: string;
  onSelectClassId: (classId: string) => void;
}

const CHART_CONFIG: ChartConfig = {
  count: { label: "人数", color: "var(--ll-ink-you)" },
};

export function TeacherGradebookView({
  classes,
  selectedClassId,
  onSelectClassId,
}: TeacherGradebookViewProps) {
  const { guardWrite } = useSandboxWriteGuard();
  const activeClass = useMemo(
    () => classes.find((c) => c.id === selectedClassId) ?? classes[0] ?? null,
    [classes, selectedClassId],
  );

  const [gradebook, setGradebook] = useState<GradebookResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [editingCell, setEditingCell] = useState<{
    studentId: string;
    assignmentId: string;
    value: string;
  } | null>(null);

  // Release draft grades AlertDialog
  const [releaseDialogOpen, setReleaseDialogOpen] = useState(false);

  // CSV Import Dialog
  const [csvOpen, setCsvOpen] = useState(false);
  const [csvText, setCsvText] = useState("");
  const [csvPreviewCount, setCsvPreviewCount] = useState<number | null>(null);
  const [csvBusy, setCsvBusy] = useState(false);

  const loadGradebook = useCallback(async (classId: string) => {
    if (!classId) return;
    setLoading(true);
    try {
      const data = await fetchClassGradebook(classId);
      setGradebook(data);
    } catch {
      setGradebook(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (activeClass?.id) {
      void loadGradebook(activeClass.id);
    }
  }, [activeClass?.id, loadGradebook]);

  const draftAssignmentIds = useMemo(() => {
    if (!gradebook) return [];
    return gradebook.assignments
      .filter((a) => (a.draftGradedCount ?? 0) > 0)
      .map((a) => a.id);
  }, [gradebook]);

  const distributionData = useMemo(() => {
    const buckets = [
      { band: "90+", count: 0 },
      { band: "80-89", count: 0 },
      { band: "70-79", count: 0 },
      { band: "60-69", count: 0 },
      { band: "<60", count: 0 },
    ];
    if (!gradebook) return buckets;
    for (const row of gradebook.students) {
      const scores = Object.values(row.scores ?? {})
        .map((c) => c.score)
        .filter((s): s is number => typeof s === "number");
      if (scores.length === 0) continue;
      const avg = scores.reduce((a, b) => a + b, 0) / scores.length;
      if (avg >= 90) buckets[0].count += 1;
      else if (avg >= 80) buckets[1].count += 1;
      else if (avg >= 70) buckets[2].count += 1;
      else if (avg >= 60) buckets[3].count += 1;
      else buckets[4].count += 1;
    }
    return buckets;
  }, [gradebook]);

  const commitCellEdit = async (studentId: string, assignmentId: string, raw: string) => {
    setEditingCell(null);
    if (!activeClass || !gradebook) return;
    const trimmed = raw.trim().toUpperCase();
    if (!trimmed) return;
    if (!guardWrite("修改成绩册单元格")) return;

    const isExcused = trimmed === "EX";
    const numScore = isExcused ? null : Number(trimmed);
    if (!isExcused && (Number.isNaN(numScore) || (numScore ?? 0) < 0)) {
      toast.error("请输入有效分数，或输入 EX 标记免考");
      return;
    }

    try {
      await upsertGradebookCellApi(activeClass.id, assignmentId, studentId, {
        status: isExcused ? "excused" : "graded",
        score: numScore,
      });
      toast.success(isExcused ? "已标记免考 (EX)" : `已录入成绩：${numScore} 分`);
      await loadGradebook(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "保存成绩失败");
    }
  };

  const handleReleaseAllDrafts = async () => {
    if (!guardWrite("一键发布全部草稿成绩")) return;
    try {
      const targets =
        draftAssignmentIds.length > 0
          ? draftAssignmentIds
          : (gradebook?.assignments ?? []).slice(0, 1).map((a) => a.id);
      for (const id of targets) {
        await releaseAssignmentGrades(id);
      }
      toast.success(`已正式发布 ${targets.length} 份作业的草稿成绩`);
      setReleaseDialogOpen(false);
      if (activeClass?.id) await loadGradebook(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "发布成绩失败");
    }
  };

  const handleExportCsv = () => {
    if (!gradebook) return;
    const headers = ["学生姓名", ...gradebook.assignments.map((a) => a.titleZh)];
    const rows = gradebook.students.map((stu) => [
      stu.displayName,
      ...gradebook.assignments.map((a) => {
        const cell = stu.scores[a.id];
        if (!cell) return "";
        if (cell.status === "excused") return "EX";
        return cell.score !== null ? String(cell.score) : "";
      }),
    ]);
    const csv = [headers, ...rows].map((r) => r.map((c) => `"${c.replace(/"/g, '""')}"`).join(",")).join("\n");
    const blob = new Blob([`\uFEFF${csv}`], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${gradebook.className}-教务成绩册.csv`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("已导出教务成绩册 CSV");
  };

  const handleCsvPreview = async () => {
    if (!activeClass || !csvText.trim() || !guardWrite("预览 CSV 成绩导入")) return;
    setCsvBusy(true);
    try {
      const res = await previewGradebookCsvImportApi(activeClass.id, { csvContent: csvText });
      setCsvPreviewCount(res.matchedStudents ?? res.totalRows ?? 0);
      toast.success(`解析成功，可导入 ${res.matchedStudents ?? res.totalRows ?? 0} 名学生成绩记录`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "CSV 预览失败");
    } finally {
      setCsvBusy(false);
    }
  };

  const handleCsvCommit = async () => {
    if (!activeClass || !csvText.trim() || !guardWrite("提交 CSV 成绩导入")) return;
    setCsvBusy(true);
    try {
      await commitGradebookCsvImportApi(activeClass.id, { csvContent: csvText });
      toast.success("CSV 成绩已写入教务成绩册");
      setCsvOpen(false);
      setCsvText("");
      setCsvPreviewCount(null);
      await loadGradebook(activeClass.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "导入失败");
    } finally {
      setCsvBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-6">
      <ClassContextBar
        classes={classes}
        selectedClassId={selectedClassId}
        onSelectClassId={onSelectClassId}
        extra={
          <>
            <Button type="button" size="sm" variant="outline" onClick={() => setCsvOpen(true)}>
              <Upload className="size-4" />
              <span>CSV 导入</span>
            </Button>
            <Button type="button" size="sm" variant="outline" onClick={handleExportCsv}>
              <Download className="size-4" />
              <span>导出成绩册</span>
            </Button>
            <Button type="button" size="sm" onClick={() => setReleaseDialogOpen(true)}>
              <Send className="size-4" />
              <span>一键发布草稿成绩</span>
            </Button>
          </>
        }
      />

      {/* 教务账本主纸页 + 粘性首列成绩矩阵 */}
      <Paper stock="ledger" rules="ledger" seed="gradebook-ledger" className="p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-hand text-2xl font-bold text-ink">
              {gradebook?.className ?? activeClass?.className ?? "班级"} · 纸质教务成绩册
            </h2>
            <p className="text-xs text-ink-muted">
              点击任意单元格直接录分（输入 EX 标记免考，Enter 保存）；支持键盘导航与草稿成绩统一发布
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Badge variant="secondary" className="tabular-nums">
              班级均分：{gradebook?.classAveragePercent != null ? `${Math.round(gradebook.classAveragePercent)}%` : "--"}
            </Badge>
            <Badge variant="outline" className="tabular-nums">
              完成率：{gradebook ? `${Math.round((gradebook.overallCompletionRate ?? 0) > 1 ? gradebook.overallCompletionRate : (gradebook.overallCompletionRate ?? 0) * 100)}%` : "--"}
            </Badge>
          </div>
        </div>

        <Separator className="my-4" />

        {loading ? (
          <LooseleafSectionSkeleton rows={3} />
        ) : !gradebook || gradebook.students.length === 0 ? (
          <Empty seed="gradebook-empty">
            <EmptyHeader>
              <EmptyTitle>成绩册暂无学生记录</EmptyTitle>
              <EmptyDescription>在班级花名册添加学生并发布作业后，成绩矩阵会自动铺开。</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="sticky left-0 z-10 min-w-32 bg-paper font-bold">
                    学生姓名
                  </TableHead>
                  {gradebook.assignments.map((asg) => (
                    <TableHead key={asg.id} className="min-w-32 text-center">
                      <div className="font-hand text-xs font-bold text-ink">{asg.titleZh}</div>
                      <div className="text-xs tabular-nums text-ink-muted">
                        满分 {asg.maxScore} · 均分 {asg.averageScore != null ? asg.averageScore.toFixed(1) : "--"}
                      </div>
                    </TableHead>
                  ))}
                  <TableHead className="min-w-24 text-right font-bold">个人均分</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {gradebook.students.map((stu) => {
                  const vals = gradebook.assignments
                    .map((a) => stu.scores[a.id]?.score)
                    .filter((v): v is number => typeof v === "number");
                  const avg = vals.length > 0 ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
                  return (
                    <TableRow key={stu.studentId}>
                      <TableCell className="sticky left-0 z-10 bg-paper font-hand font-bold text-ink">
                        {stu.displayName}
                      </TableCell>
                      {gradebook.assignments.map((asg) => {
                        const cell = stu.scores[asg.id];
                        const isEditing =
                          editingCell?.studentId === stu.studentId &&
                          editingCell?.assignmentId === asg.id;
                        return (
                          <TableCell key={asg.id} className="text-center tabular-nums">
                            {isEditing ? (
                              <Input
                                autoFocus
                                value={editingCell.value}
                                onChange={(e) =>
                                  setEditingCell({ ...editingCell, value: e.target.value })
                                }
                                onBlur={() =>
                                  void commitCellEdit(stu.studentId, asg.id, editingCell.value)
                                }
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    void commitCellEdit(stu.studentId, asg.id, editingCell.value);
                                  } else if (e.key === "Escape") {
                                    setEditingCell(null);
                                  }
                                }}
                                className="mx-auto h-7 w-16 text-center font-mono text-xs tabular-nums"
                              />
                            ) : (
                              <button
                                type="button"
                                onClick={() =>
                                  setEditingCell({
                                    studentId: stu.studentId,
                                    assignmentId: asg.id,
                                    value:
                                      cell?.status === "excused"
                                        ? "EX"
                                        : cell?.score !== null && cell?.score !== undefined
                                          ? String(cell.score)
                                          : "",
                                  })
                                }
                                className="inline-flex min-w-14 items-center justify-center gap-1 rounded-sm px-2 py-1 text-sm hover:bg-paper-shade"
                              >
                                {cell?.status === "excused" ? (
                                  <Stamp text="EX" shape="rect" ink="ink-you" w={36} h={20} seed={`ex-${stu.studentId}-${asg.id}`} />
                                ) : cell?.score !== null && cell?.score !== undefined ? (
                                  <>
                                    <span className="font-mono font-bold text-ink">{cell.score}</span>
                                    {cell.isDraftGrade ? (
                                      <Stamp text="草稿" shape="rect" ink="red" w={38} h={18} seed={`dr-${stu.studentId}-${asg.id}`} />
                                    ) : null}
                                  </>
                                ) : (
                                  <span className="text-ink-muted">--</span>
                                )}
                              </button>
                            )}
                          </TableCell>
                        );
                      })}
                      <TableCell className="text-right font-mono font-bold tabular-nums text-ink">
                        {avg !== null ? avg.toFixed(1) : "--"}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </Paper>

      {/* 成绩分布纸墨图表 + 薄弱知识点分析卡 */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        <div className="lg:col-span-7">
          <IndexCard seed="gradebook-dist-card" hole className="h-full">
            <IndexCardHeader>
              <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                班级成绩分布纸墨图
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent>
              <ChartContainer config={CHART_CONFIG} className="h-56 w-full">
                <BarChart
                  data={distributionData}
                  xKey="band"
                  series={["count"]}
                  showValues
                  showGrid
                  label="班级成绩分数段分布"
                />
              </ChartContainer>
            </IndexCardContent>
          </IndexCard>
        </div>

        <div className="lg:col-span-5">
          <IndexCard seed="gradebook-weak-card" hole className="h-full">
            <IndexCardHeader>
              <IndexCardTitle className="font-hand text-lg font-bold text-ink">
                薄弱知识点排查卡
              </IndexCardTitle>
            </IndexCardHeader>
            <IndexCardContent className="space-y-3">
              {gradebook?.weakPoints && gradebook.weakPoints.length > 0 ? (
                gradebook.weakPoints.slice(0, 5).map((wp) => (
                  <div
                    key={wp.assignmentId}
                    className="flex items-center justify-between gap-2 border-b border-line-soft pb-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-hand text-sm font-bold text-ink">
                        {wp.titleZh}
                      </p>
                      <p className="text-xs text-ink-muted tabular-nums">
                        均分 {Math.round(wp.averagePercent)}%
                        {wp.knowledgeGaps?.length ? ` · ${wp.knowledgeGaps.slice(0, 2).join("、")}` : ""}
                      </p>
                    </div>
                    <Tally
                      count={Math.max(1, Math.min(15, wp.belowThresholdCount ?? 3))}
                      size="sm"
                      tone="red"
                      seed={`wp-${wp.assignmentId}`}
                    />
                  </div>
                ))
              ) : (
                <p className="text-sm text-ink-muted">
                  当前班级的薄弱知识点会在作业批改沉淀后自动汇总呈现。
                </p>
              )}
            </IndexCardContent>
          </IndexCard>
        </div>
      </div>

      <InlineContextualAgentBar
        role="teacher"
        sectionLabel="纸质教务成绩册"
        contextSummary={`当前成绩册：${gradebook?.className ?? activeClass?.className ?? ""}（${gradebook?.totalStudents ?? 0} 名学生）`}
        quickPrompts={[
          "根据当前分数段分布，帮我写一段家长会学情分析发言稿",
          "针对薄弱知识点设计一套 15 分钟微专题补救方案",
        ]}
      />

      {/* 一键发布草稿成绩 AlertDialog */}
      <AlertDialog open={releaseDialogOpen} onOpenChange={setReleaseDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>确认发布全部草稿成绩？</AlertDialogTitle>
            <AlertDialogDescription>
              发布后，成绩册中标记为「草稿」的分数将立即对学生和家长端可见。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>取消</AlertDialogCancel>
            <AlertDialogAction onClick={() => void handleReleaseAllDrafts()}>
              确认发布
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* CSV 导入 Dialog */}
      <Dialog open={csvOpen} onOpenChange={setCsvOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>CSV 批量导入成绩</DialogTitle>
            <DialogDescription>粘贴 CSV 文本（首行为列名：学生姓名, 作业名称），先预览校验再确认写入。</DialogDescription>
          </DialogHeader>
          <Textarea
            rows={6}
            value={csvText}
            onChange={(e) => {
              setCsvText(e.target.value);
              setCsvPreviewCount(null);
            }}
            placeholder={"学生姓名,二次函数顶点式练习\n林星辰,94\n周子墨,88"}
          />
          {csvPreviewCount !== null ? (
            <p className="text-xs font-bold text-green">预检通过：共识别 {csvPreviewCount} 条成绩记录。</p>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="outline" disabled={csvBusy} onClick={() => void handleCsvPreview()}>
              预检 CSV
            </Button>
            <Button type="button" disabled={csvBusy || !csvText.trim()} onClick={() => void handleCsvCommit()}>
              确认导入
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
