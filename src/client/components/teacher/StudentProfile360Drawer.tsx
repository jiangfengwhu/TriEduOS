import { useEffect, useState } from "react";
import {
  AlertCircle,
  Award,
  BookOpen,
  CalendarCheck,
  FilePlus2,
  Link2,
  MessageSquare,
  Send,
  TrendingUp,
  User,
  X,
} from "lucide-react";
import { fetchStudentProfile360Api, sendTeacherThreadMessageApi } from "../../lib/api";
import { formatLocalDateTime } from "../../lib/datetime";
import { TutorReviewSection } from "../tutor/TutorReviewSection";
import { Sheet } from "../ui/Sheet";
import type {
  LessonPlanToAssignmentDraft,
  Locale,
  StudentProfile360Response,
} from "../../../shared/types";

interface StudentProfile360DrawerProps {
  open: boolean;
  classId: string | null;
  studentId: string | null;
  locale: Locale;
  onClose: () => void;
  onGoToParentLinkCode?: (studentId: string) => void;
  onCreateRemediationAssignment?: (draft: LessonPlanToAssignmentDraft) => void;
  initialProfile?: StudentProfile360Response | null;
}

export function StudentProfile360Drawer({
  open,
  classId,
  studentId,
  locale,
  onClose,
  onGoToParentLinkCode,
  onCreateRemediationAssignment,
  initialProfile = null,
}: StudentProfile360DrawerProps) {
  const zh = locale === "zh-CN";
  const isDrawerOpen = Boolean(open && classId && studentId);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [profile, setProfile] = useState<StudentProfile360Response | null>(initialProfile);

  // Quick parent contact state
  const [showContactBox, setShowContactBox] = useState(false);
  const [selectedParentId, setSelectedParentId] = useState("");
  const [messageBody, setMessageBody] = useState("");
  const [sendingMsg, setSendingMsg] = useState(false);
  const [msgNotice, setMsgNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !classId || !studentId) return;
    if (
      initialProfile &&
      initialProfile.classId === classId &&
      initialProfile.student.studentId === studentId
    ) {
      setProfile(initialProfile);
      setLoading(false);
      setErrorMsg(null);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setErrorMsg(null);
    setProfile(null);
    setShowContactBox(false);
    setMsgNotice(null);

    fetchStudentProfile360Api(classId, studentId, controller.signal)
      .then((res) => {
        setProfile(res);
        if (res.linkedParents.length > 0) {
          setSelectedParentId(res.linkedParents[0].parentUserId);
        }
        const weakNames = res.weakKnowledgeNodes
          .slice(0, 3)
          .map((n) => n.titleZh || n.nameZh || n.id)
          .join("、");
        const stuName = res.student.displayName;
        setMessageBody(
          zh
            ? `您好！近期关注到 ${stuName} 同学的学习情况${
                weakNames ? `，建议重点巩固「${weakNames}」相关知识点` : ""
              }，希望家校协同给予鼓励与督促。`
            : `Hello, sharing a quick update on ${stuName}'s recent learning progress${
                weakNames ? ` and key topics to review (${weakNames})` : ""
              }.`,
        );
      })
      .catch((err) => {
        if ((err as Error)?.name !== "AbortError") {
          setErrorMsg(
            (err as Error)?.message || (zh ? "加载学生 360° 画像失败" : "Failed to load student 360 profile"),
          );
        }
      })
      .finally(() => setLoading(false));

    return () => controller.abort();
  }, [open, classId, studentId, zh, initialProfile]);

  if (!open || !classId || !studentId) return null;

  const handleSendParentMessage = async () => {
    if (!selectedParentId || !messageBody.trim()) return;
    setSendingMsg(true);
    setMsgNotice(null);
    try {
      await sendTeacherThreadMessageApi(studentId, selectedParentId, {
        body: messageBody.trim(),
      });
      setMsgNotice(zh ? "已发送家校消息给家长！" : "Message sent to parent!");
      setShowContactBox(false);
    } catch (err) {
      setMsgNotice((err as Error)?.message || (zh ? "发送失败" : "Failed to send message"));
    } finally {
      setSendingMsg(false);
    }
  };

  const handleCreateRemediation = () => {
    if (!profile || !onCreateRemediationAssignment) return;
    const weakPoints = [
      ...profile.weakKnowledgeNodes.map((n) => n.titleZh || n.nameZh || ""),
      ...profile.mistakes.map((m) => m.knowledgePoint || ""),
    ].filter((v, idx, arr) => Boolean(v) && arr.indexOf(v) === idx);

    const topPoints = weakPoints.slice(0, 4);
    const questions =
      profile.mistakes.length > 0
        ? profile.mistakes.slice(0, 5).map((m, idx) => ({
            id: `rem_${idx + 1}_${Date.now().toString(36).slice(-4)}`,
            prompt: `[${m.knowledgePoint || m.subject}] ${m.questionText}`,
            points: 20,
            type: "short-answer" as const,
          }))
        : topPoints.map((kp, idx) => ({
            id: `rem_${idx + 1}_${Date.now().toString(36).slice(-4)}`,
            prompt: zh
              ? `请围绕薄弱知识点「${kp}」完成一道综合应用题并写出关键解题步骤。`
              : `Complete a targeted review exercise on "${kp}" showing key steps.`,
            points: 25,
            type: "short-answer" as const,
          }));

    onCreateRemediationAssignment({
      titleZh: `${profile.student.displayName} 定向补救作业`,
      titleEn: `Targeted Remediation for ${profile.student.displayNameEn || profile.student.displayName}`,
      descriptionZh: topPoints.length
        ? `针对 ${profile.student.displayName} 同学的薄弱知识点（${topPoints.join("、")}）定向巩固练习。`
        : `针对 ${profile.student.displayName} 同学的近期学情定向补救练习。`,
      knowledgePoints: topPoints,
      questions,
      targetClassId: classId,
      targetStudentIds: [profile.student.studentId],
      lockedTargetStudent: {
        id: profile.student.studentId,
        name: profile.student.displayName,
      },
    });
    onClose();
  };

  return (
    <Sheet
      open={isDrawerOpen}
      onClose={onClose}
      ariaLabel={zh ? "学生 360° 学情画像" : "Student 360° Profile"}
      maxWidthClassName="max-w-2xl"
      panelClassName="flex h-full w-full max-w-2xl flex-col bg-[var(--surface-elevated)] shadow-[var(--shadow-elevated)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-inset"
    >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-[var(--surface-border)] bg-[var(--surface-muted)] px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--role-soft)] text-[var(--role-soft-ink)]">
              <User className="h-5 w-5" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-[var(--ink-primary)]">
                {profile
                  ? `${profile.student.displayName} · ${zh ? "学生 360° 学情画像" : "Student 360° Profile"}`
                  : zh
                    ? "学生 360° 学情画像"
                    : "Student 360° Profile"}
              </h3>
              <p className="text-xs text-[var(--ink-muted)]">
                {profile ? `${profile.className} · ${profile.student.email || ""}` : zh ? "加载中..." : "Loading..."}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-[var(--ink-muted)] hover:bg-[var(--surface-hover)] hover:text-[var(--ink-primary)]"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 space-y-5 overflow-y-auto p-5">
          {loading ? (
            <div className="py-20 text-center text-sm text-[var(--ink-muted)]">
              {zh ? "正在聚合近期成绩、考勤、错题与知识掌握度..." : "Loading 360° student profile..."}
            </div>
          ) : errorMsg ? (
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-700">
              {errorMsg}
            </div>
          ) : profile ? (
            <>
              {msgNotice && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-medium text-emerald-800">
                  {msgNotice}
                </div>
              )}

              {/* 1. Attendance Summary */}
              <section className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                    <CalendarCheck className="h-4 w-4 text-emerald-600" />
                    {zh ? "考勤出勤概览" : "Attendance Summary"}
                  </div>
                  <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 tabular-nums">
                    {zh
                      ? `出勤率 ${profile.attendance.attendanceRate.toFixed(1)}%`
                      : `Rate ${profile.attendance.attendanceRate.toFixed(1)}%`}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-4 gap-2 text-center tabular-nums">
                  <div className="rounded-lg bg-[var(--surface-muted)] p-2">
                    <div className="text-lg font-bold text-emerald-700">{profile.attendance.present}</div>
                    <div className="text-[11px] text-[var(--ink-muted)]">{zh ? "正常" : "Present"}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--surface-muted)] p-2">
                    <div className="text-lg font-bold text-amber-600">{profile.attendance.late}</div>
                    <div className="text-[11px] text-[var(--ink-muted)]">{zh ? "迟到" : "Late"}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--surface-muted)] p-2">
                    <div className="text-lg font-bold text-rose-600">{profile.attendance.absent}</div>
                    <div className="text-[11px] text-[var(--ink-muted)]">{zh ? "缺勤" : "Absent"}</div>
                  </div>
                  <div className="rounded-lg bg-[var(--surface-muted)] p-2">
                    <div className="text-lg font-bold text-[var(--role-soft-ink)]">{profile.attendance.excused}</div>
                    <div className="text-[11px] text-[var(--ink-muted)]">{zh ? "请假" : "Excused"}</div>
                  </div>
                </div>
              </section>

              {/* 1.5 Classroom Behavior Performance */}
              {(() => {
                const behavior = profile.behavior ?? {
                  totalPoints: 0,
                  positiveCount: 0,
                  needsWorkCount: 0,
                  recentLogs: [],
                };
                const totalLabel =
                  behavior.totalPoints > 0
                    ? `+${behavior.totalPoints}`
                    : String(behavior.totalPoints);
                return (
                  <section
                    data-testid="profile360-behavior-section"
                    className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4"
                  >
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                        <Award className="h-4 w-4 text-[var(--role-soft-ink)]" />
                        {zh ? "课堂行为表现" : "Classroom Behavior"}
                      </div>
                      <span
                        className={`rounded-full px-2.5 py-0.5 text-xs font-semibold tabular-nums ${
                          behavior.totalPoints >= 0
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-amber-50 text-amber-800"
                        }`}
                      >
                        {zh ? `累计 ${totalLabel} 分` : `Total ${totalLabel} pts`}
                      </span>
                    </div>

                    <div className="mt-3 grid grid-cols-3 gap-2 text-center tabular-nums">
                      <div className="rounded-lg bg-[var(--surface-muted)] p-2">
                        <div className="text-lg font-bold text-[var(--ink-primary)]">{totalLabel}</div>
                        <div className="text-[11px] text-[var(--ink-muted)]">
                          {zh ? "课堂总分" : "Total Points"}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--surface-muted)] p-2">
                        <div className="text-lg font-bold text-emerald-700">{behavior.positiveCount}</div>
                        <div className="text-[11px] text-[var(--ink-muted)]">
                          {zh ? "正向激励" : "Positive"}
                        </div>
                      </div>
                      <div className="rounded-lg bg-[var(--surface-muted)] p-2">
                        <div className="text-lg font-bold text-amber-600">{behavior.needsWorkCount}</div>
                        <div className="text-[11px] text-[var(--ink-muted)]">
                          {zh ? "成长提醒" : "Growth Notes"}
                        </div>
                      </div>
                    </div>

                    {behavior.recentLogs.length === 0 ? (
                      <div className="mt-3 rounded-lg border border-[var(--surface-border-subtle)] bg-[var(--surface-muted)]/60 px-3 py-3 text-center text-xs text-[var(--ink-muted)]">
                        {zh
                          ? "该生在本班暂无课堂行为积分记录，可在课堂互动工具箱中快速加分或记录成长提醒。"
                          : "No classroom behavior records yet for this student in this class."}
                      </div>
                    ) : (
                      <ul className="mt-3 max-h-56 space-y-1.5 overflow-y-auto">
                        {behavior.recentLogs.slice(0, 10).map((log) => {
                          const isPositive = log.category === "positive";
                          const deltaText = log.delta > 0 ? `+${log.delta}` : String(log.delta);
                          const teacherLabel = zh
                            ? log.teacherName || ""
                            : log.teacherNameEn || log.teacherName || "";
                          return (
                            <li
                              key={log.id}
                              className="flex items-start justify-between gap-2 rounded-lg border border-[var(--surface-border-subtle)] bg-[var(--surface-muted)] px-2.5 py-2 text-xs"
                            >
                              <div className="min-w-0">
                                <div className="font-medium text-[var(--ink-primary)]">
                                  {zh ? log.labelZh : log.labelEn || log.labelZh}
                                </div>
                                {log.comment && (
                                  <p className="mt-0.5 text-[11px] text-[var(--ink-secondary)]">
                                    {log.comment}
                                  </p>
                                )}
                                <p className="mt-0.5 text-[10px] text-[var(--ink-muted)] tabular-nums">
                                  {teacherLabel ? `${teacherLabel} · ` : ""}
                                  {formatLocalDateTime(log.createdAt, locale)}
                                </p>
                              </div>
                              <span
                                className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-bold tabular-nums ${
                                  isPositive
                                    ? "bg-emerald-100 text-emerald-700"
                                    : "bg-amber-100 text-amber-800"
                                }`}
                              >
                                {deltaText}
                              </span>
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </section>
                );
              })()}

              {/* 2. Recent Scores vs Class Avg */}
              <section className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                  <TrendingUp className="h-4 w-4 text-[var(--role-soft-ink)]" />
                  {zh ? "近期作业成绩走势（对比班级均分）" : "Recent Scores vs Class Average"}
                </div>
                {profile.scoreTrend.length === 0 ? (
                  <p className="mt-2 text-xs text-[var(--ink-muted)]">
                    {zh ? "暂无近期作业记录" : "No recent assignments"}
                  </p>
                ) : (
                  <div className="mt-3 space-y-2.5">
                    {profile.scoreTrend.map((item) => (
                      <div key={item.assignmentId} className="space-y-1">
                        <div className="flex items-center justify-between text-xs">
                          <span className="truncate font-medium text-[var(--ink-primary)]">
                            {zh ? item.titleZh : item.titleEn || item.titleZh}
                          </span>
                          <span className="shrink-0 text-[var(--ink-secondary)] tabular-nums">
                            {item.scorePercent !== null ? (
                              <>
                                <strong className="text-[var(--role-soft-ink)]">{item.scorePercent.toFixed(1)}%</strong>
                                {item.classAveragePercent !== null && (
                                  <span className="ml-1.5 text-[var(--ink-muted)]">
                                    ({zh ? "班均" : "Avg"} {item.classAveragePercent.toFixed(1)}%)
                                  </span>
                                )}
                              </>
                            ) : (
                              <span className="text-[var(--ink-muted)]">{zh ? "未评分" : item.status}</span>
                            )}
                          </span>
                        </div>
                        <div className="relative h-2 overflow-hidden rounded-full bg-[var(--surface-muted)]">
                          {item.scorePercent !== null && (
                            <div
                              className="h-full rounded-full bg-[var(--role-primary)]"
                              style={{ width: `${Math.min(100, Math.max(0, item.scorePercent))}%` }}
                            />
                          )}
                          {item.classAveragePercent !== null && (
                            <div
                              className="absolute top-0 bottom-0 w-0.5 bg-amber-500"
                              style={{ left: `${Math.min(100, Math.max(0, item.classAveragePercent))}%` }}
                              title={zh ? `班级均分 ${item.classAveragePercent}%` : `Class Avg ${item.classAveragePercent}%`}
                            />
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 3. BKT Weak Knowledge Nodes */}
              <section className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                    <BookOpen className="h-4 w-4 text-amber-600" />
                    {zh ? "薄弱知识点（BKT 知识图谱）" : "Weak Knowledge Nodes (BKT)"}
                  </div>
                  {profile.knowledgeGraphSummary && (
                    <span className="text-[11px] text-[var(--ink-muted)] tabular-nums">
                      {zh
                        ? `薄弱 ${profile.knowledgeGraphSummary.weak} / 巩固中 ${profile.knowledgeGraphSummary.developing}`
                        : `Weak ${profile.knowledgeGraphSummary.weak} / Dev ${profile.knowledgeGraphSummary.developing}`}
                    </span>
                  )}
                </div>
                {profile.weakKnowledgeNodes.length === 0 ? (
                  <p className="mt-2 text-xs text-[var(--ink-muted)]">
                    {zh ? "暂无明显薄弱知识点记录" : "No weak knowledge nodes recorded"}
                  </p>
                ) : (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {profile.weakKnowledgeNodes.map((node) => (
                      <div
                        key={node.id}
                        className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-1.5 text-xs"
                      >
                        <div className="font-medium text-amber-900">
                          {node.titleZh || node.nameZh || node.id}
                        </div>
                        <div className="text-[11px] text-amber-700 tabular-nums">
                          {zh ? `掌握度 ${node.pKnow.toFixed(0)}%` : `Mastery ${node.pKnow.toFixed(0)}%`}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* 4. Unmastered / Reviewing Mistakes */}
              <section className="rounded-xl border border-[var(--surface-border)] bg-[var(--surface-card)] p-4">
                <div className="flex items-center gap-2 text-sm font-semibold text-[var(--ink-primary)]">
                  <AlertCircle className="h-4 w-4 text-rose-600" />
                  {zh
                    ? `未掌握 / 复习中错题 (${profile.mistakes.length})`
                    : `Unmastered / Reviewing Mistakes (${profile.mistakes.length})`}
                </div>
                {profile.mistakes.length === 0 ? (
                  <p className="mt-2 text-xs text-[var(--ink-muted)]">
                    {zh ? "当前无未掌握错题" : "No unmastered mistakes"}
                  </p>
                ) : (
                  <div className="mt-3 space-y-2">
                    {profile.mistakes.slice(0, 6).map((m) => (
                      <div key={m.id} className="rounded-lg border border-[var(--surface-border-subtle)] bg-[var(--surface-muted)] p-2.5 text-xs">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-rose-700">
                            {m.subject} · {m.knowledgePoint || (zh ? "综合" : "General")}
                          </span>
                          <span className="rounded bg-[var(--surface-card)] px-1.5 py-0.5 text-[10px] text-[var(--ink-muted)]">
                            {m.masteryStatus === "reviewing"
                              ? zh
                                ? "复习中"
                                : "Reviewing"
                              : zh
                                ? "待掌握"
                                : "Unmastered"}
                          </span>
                        </div>
                        <p className="mt-1 line-clamp-2 text-[var(--ink-secondary)]">{m.questionText}</p>
                        {m.errorReason && (
                          <p className="mt-1 text-[11px] text-[var(--ink-muted)]">
                            {zh ? "错因：" : "Reason: "}
                            {m.errorReason}
                          </p>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* AI Tutor Read-Only Review & Guardrail Events */}
              <TutorReviewSection
                studentId={studentId}
                studentName={profile.student.displayName}
                variant="teacher"
                locale={locale}
              />

              {/* Inline Parent Contact Box */}
              {showContactBox && profile.linkedParents.length > 0 && (
                <section className="space-y-2.5 rounded-xl border border-[var(--role-border)] bg-[var(--role-soft)]/50 p-4">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-semibold text-[var(--role-soft-ink)]">
                      {zh ? "发送家校直连消息" : "Send Message to Parent"}
                    </span>
                    <select
                      value={selectedParentId}
                      onChange={(e) => setSelectedParentId(e.target.value)}
                      className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] px-2.5 py-1 text-xs"
                    >
                      {profile.linkedParents.map((p) => (
                        <option key={p.parentUserId} value={p.parentUserId}>
                          {p.displayName} ({p.relationship})
                        </option>
                      ))}
                    </select>
                  </div>
                  <textarea
                    rows={3}
                    value={messageBody}
                    onChange={(e) => setMessageBody(e.target.value)}
                    className="w-full rounded-lg border border-[var(--surface-border)] bg-[var(--surface-input)] p-2.5 text-xs focus:border-[var(--surface-border-focus)] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-[var(--input-focus-ring)]"
                  />
                  <div className="flex justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowContactBox(false)}
                      className="rounded-lg border border-[var(--surface-border)] bg-[var(--surface-card)] px-3 py-1.5 text-xs text-[var(--ink-secondary)]"
                    >
                      {zh ? "取消" : "Cancel"}
                    </button>
                    <button
                      type="button"
                      disabled={sendingMsg || !messageBody.trim()}
                      onClick={() => void handleSendParentMessage()}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[var(--role-primary)] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)] disabled:opacity-50"
                    >
                      <Send className="h-3.5 w-3.5" />
                      {sendingMsg ? (zh ? "发送中..." : "Sending...") : zh ? "立即发送" : "Send Now"}
                    </button>
                  </div>
                </section>
              )}
            </>
          ) : null}
        </div>

        {/* Footer Actions */}
        {profile && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--surface-border)] bg-[var(--surface-muted)] px-5 py-3.5">
            {profile.linkedParents.length > 0 ? (
              <button
                type="button"
                onClick={() => setShowContactBox((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[var(--role-border)] bg-[var(--surface-card)] px-3.5 py-2 text-xs font-medium text-[var(--role-soft-ink)] hover:bg-[var(--role-soft)]"
              >
                <MessageSquare className="h-4 w-4" />
                {zh ? "一键联系家长" : "Contact Parent"}
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onGoToParentLinkCode?.(studentId);
                  onClose();
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-amber-200 bg-amber-50 px-3.5 py-2 text-xs font-medium text-amber-800 hover:bg-amber-100"
              >
                <Link2 className="h-4 w-4" />
                {zh ? "未绑定家长 · 前往生成绑定码" : "No Linked Parent · Generate Code"}
              </button>
            )}

            {onCreateRemediationAssignment && (
              <button
                type="button"
                onClick={handleCreateRemediation}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-medium text-white hover:bg-[var(--role-primary-hover)]"
              >
                <FilePlus2 className="h-4 w-4" />
                {zh ? "布置定向补救作业" : "Assign Targeted Remediation"}
              </button>
            )}
          </div>
        )}
    </Sheet>
  );
}
