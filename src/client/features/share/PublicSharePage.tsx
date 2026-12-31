import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BookOpenCheck,
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  HeartHandshake,
  Lock,
  Megaphone,
  ShieldCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Desk } from "@/components/ui/desk";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Paper } from "@/components/ui/paper";
import { Reveal } from "@/components/ui/reveal";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Stamp } from "@/components/ui/stamp";
import { Textarea } from "@/components/ui/textarea";
import {
  fetchPublicShareApi,
  submitPublicAnnouncementReceiptApi,
  type PublicShareFetchError,
  type PublicShareViewResponse,
} from "@/lib/wechat-share";

export interface PublicSharePageProps {
  token: string;
  onBackToLogin?: () => void;
  embedded?: boolean;
}

function formatDisplayTime(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 16);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hh = String(d.getHours()).padStart(2, "0");
  const mm = String(d.getMinutes()).padStart(2, "0");
  return `${y}-${m}-${day} ${hh}:${mm}`;
}

export function PublicSharePage({ token, onBackToLogin, embedded = false }: PublicSharePageProps) {
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<PublicShareViewResponse | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [passcodeInput, setPasscodeInput] = useState("");
  const [verifiedPasscode, setVerifiedPasscode] = useState("");
  const [passcodeSubmitting, setPasscodeSubmitting] = useState(false);

  // Announcement anonymous receipt state
  const [studentName, setStudentName] = useState("");
  const [signerNote, setSignerNote] = useState("");
  const [receiptSubmitting, setReceiptSubmitting] = useState(false);
  const [receiptError, setReceiptError] = useState<string | null>(null);
  const [receiptResult, setReceiptResult] = useState<{
    studentName: string;
    confirmedAt: string;
    alreadyConfirmed: boolean;
  } | null>(null);

  const loadShare = useCallback(
    async (passcode?: string) => {
      setLoading(true);
      setErrorCode(null);
      setErrorMsg(null);
      try {
        const res = await fetchPublicShareApi(token, passcode);
        setData(res);
        if (passcode) {
          setVerifiedPasscode(passcode);
        }
      } catch (err) {
        const shareErr = err as PublicShareFetchError;
        setData(null);
        setErrorCode(shareErr.code || "SHARE_LINK_UNAVAILABLE");
        setErrorMsg(shareErr.message || "该分享链接已失效或不存在");
      } finally {
        setLoading(false);
      }
    },
    [token],
  );

  useEffect(() => {
    void loadShare();
  }, [loadShare]);

  const handleUnlockPasscode = async () => {
    const code = passcodeInput.trim();
    if (!code) return;
    setPasscodeSubmitting(true);
    try {
      await loadShare(code);
    } finally {
      setPasscodeSubmitting(false);
    }
  };

  const handleSubmitReceipt = async () => {
    const trimmedName = studentName.trim();
    if (!trimmedName) {
      setReceiptError("请先填写学生姓名后再确认收到");
      return;
    }
    setReceiptSubmitting(true);
    setReceiptError(null);
    try {
      const res = await submitPublicAnnouncementReceiptApi(token, {
        studentName: trimmedName,
        signerNote: signerNote.trim() || undefined,
        passcode: verifiedPasscode || undefined,
      });
      setReceiptResult({
        studentName: res.studentName,
        confirmedAt: res.confirmedAt,
        alreadyConfirmed: res.alreadyConfirmed,
      });
      if (!res.alreadyConfirmed) {
        setData((prev) =>
          prev ? { ...prev, confirmedCount: (prev.confirmedCount ?? 0) + 1 } : prev,
        );
      }
    } catch (err) {
      setReceiptError(err instanceof Error ? err.message : "提交回执失败，请稍后重试");
    } finally {
      setReceiptSubmitting(false);
    }
  };

  const isPasscodeRequired =
    errorCode === "SHARE_PASSCODE_REQUIRED" || errorCode === "SHARE_PASSCODE_INVALID";

  const content = (
    <div className={embedded ? "mx-auto w-full max-w-2xl space-y-4" : "mx-auto w-full max-w-xl space-y-4"}>
      {/* 顶部轻量化品牌栏 */}
      <header className="flex items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2 text-sm font-medium text-ink">
          <ShieldCheck className="size-4 text-green" />
          <span>三元教务 · 免登录只读分享</span>
        </div>
        {onBackToLogin && !embedded ? (
          <Button type="button" variant="ghost" size="sm" onClick={onBackToLogin}>
            登录完整工作台
          </Button>
        ) : null}
      </header>

        {loading ? (
          <Paper stock="paper" seed="share-loading" className="space-y-4 p-6">
            <Skeleton className="h-6 w-32" />
            <Skeleton className="h-7 w-3/4" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-24 w-full" />
          </Paper>
        ) : (
          <Reveal effect="soak" threshold={0.01}>
            {isPasscodeRequired ? (
          <Paper stock="paper" seed="share-passcode" className="space-y-5 p-6">
            <div className="flex items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-full border border-hair bg-desk">
                <Lock className="size-5 text-ink" />
              </div>
              <div>
                <h1 className="text-lg font-semibold text-ink">此分享内容需要访问口令</h1>
                <p className="text-xs text-ink-muted">
                  为保护班级信息安全，请输入老师或家长提供的访问口令查看内容。
                </p>
              </div>
            </div>
            {errorCode === "SHARE_PASSCODE_INVALID" ? (
              <p className="rounded-md border border-line-soft bg-desk px-3 py-2 text-xs text-red">
                访问口令不正确，请核对后重新输入。
              </p>
            ) : null}
            <div className="space-y-2">
              <Label htmlFor="share-passcode-input">访问口令</Label>
              <Input
                id="share-passcode-input"
                type="text"
                value={passcodeInput}
                onChange={(e) => setPasscodeInput(e.target.value)}
                placeholder="请输入 4-16 位访问口令"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    void handleUnlockPasscode();
                  }
                }}
              />
            </div>
            <Button
              type="button"
              className="w-full"
              disabled={passcodeSubmitting || !passcodeInput.trim()}
              onClick={() => void handleUnlockPasscode()}
            >
              {passcodeSubmitting ? "正在验证..." : "验证并查看内容"}
            </Button>
          </Paper>
        ) : errorMsg || !data ? (
          <Paper stock="paper" seed="share-expired" className="space-y-4 p-6 text-center">
            <div className="mx-auto flex size-12 items-center justify-center rounded-full border border-hair bg-desk">
              <AlertTriangle className="size-6 text-vermilion" />
            </div>
            <div className="flex justify-center">
              <Stamp
                text={errorCode === "SHARE_LINK_REVOKED" ? "REVOKED" : "EXPIRED"}
                shape="rect"
                ink="red"
                w={88}
                h={26}
                seed="share-invalid-stamp"
              />
            </div>
            <h1 className="text-lg font-semibold text-ink">
              {errorCode === "SHARE_LINK_REVOKED"
                ? "该分享链接已被发布者撤销"
                : errorCode === "SHARE_LINK_EXPIRED"
                  ? "该分享链接已超过有效期"
                  : "分享链接不存在或已失效"}
            </h1>
            <p className="text-sm text-ink-muted">
              {errorMsg || "请联系班主任或任课教师重新生成最新的微信群分享链接。"}
            </p>
            {onBackToLogin ? (
              <div className="pt-2">
                <Button type="button" variant="outline" onClick={onBackToLogin}>
                  前往登录三元教务
                </Button>
              </div>
            ) : null}
          </Paper>
        ) : (
          <Paper stock="paper" seed={`share-card-${data.resourceType}`} className="space-y-5 p-5 sm:p-7">
            {/* 学校与班级元信息 */}
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">
                  {data.resourceType === "announcement" ? (
                    <span className="inline-flex items-center gap-1">
                      <Megaphone className="size-3.5" />
                      班级公告
                    </span>
                  ) : data.resourceType === "assignment" ? (
                    <span className="inline-flex items-center gap-1">
                      <ClipboardList className="size-3.5" />
                      作业单
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1">
                      <HeartHandshake className="size-3.5" />
                      成长周报
                    </span>
                  )}
                </Badge>
                {data.schoolName ? <Badge variant="secondary">{data.schoolName}</Badge> : null}
                {data.className ? <Badge variant="secondary">{data.className}</Badge> : null}
              </div>
              <span className="text-xs text-ink-muted">
                有效期至 {formatDisplayTime(data.expiresAt)}
              </span>
            </div>

            {/* 1. 公告详情 + 一键免登录回执 */}
            {data.resourceType === "announcement" && data.announcement ? (
              <div className="space-y-5">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {data.announcement.priority === "urgent" ? (
                      <Badge variant="destructive">紧急</Badge>
                    ) : data.announcement.priority === "important" ? (
                      <Badge variant="default">重要</Badge>
                    ) : null}
                    <h1 className="text-xl font-semibold leading-snug text-ink">
                      {data.announcement.title}
                    </h1>
                  </div>
                  <p className="text-xs text-ink-muted">
                    {data.announcement.authorName ? `发布人：${data.announcement.authorName} · ` : ""}
                    发布于 {formatDisplayTime(data.announcement.publishedAt)}
                    {typeof data.confirmedCount === "number" && data.confirmedCount > 0
                      ? ` · 已有 ${data.confirmedCount} 位家长通过微信链接确认`
                      : ""}
                  </p>
                </div>

                <Separator />

                <div className="whitespace-pre-wrap text-sm leading-7 text-ink">
                  {data.announcement.body}
                </div>

                <Separator />

                {/* 免登录一键回执区 */}
                <section aria-label="家长免登录确认回执" className="space-y-3 rounded-lg border border-hair bg-desk p-4">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-sm font-semibold text-ink">免登录确认收到</h2>
                    {receiptResult ? (
                      <Stamp
                        text="CONFIRMED"
                        shape="rect"
                        ink="green"
                        w={96}
                        h={24}
                        seed="receipt-confirmed-stamp"
                      />
                    ) : null}
                  </div>

                  {receiptResult ? (
                    <div className="space-y-2 rounded-md border border-hair bg-paper p-3 text-sm">
                      <div className="flex items-center gap-2 font-medium text-green">
                        <CheckCircle2 className="size-4 shrink-0" />
                        <span>
                          {receiptResult.alreadyConfirmed
                            ? `${receiptResult.studentName} 此前已确认收到`
                            : `已为「${receiptResult.studentName}」登记微信链接回执`}
                        </span>
                      </div>
                      <p className="text-xs text-ink-muted">
                        确认时间：{formatDisplayTime(receiptResult.confirmedAt)} · 老师将在公告回执列表中实时看到您的签收记录。
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-3">
                      <p className="text-xs text-ink-muted">
                        无需注册账号，填写孩子姓名即可一键向班主任反馈「已阅读并知晓」。
                      </p>
                      <div className="space-y-1.5">
                        <Label htmlFor="receipt-student-name">学生姓名（必填）</Label>
                        <Input
                          id="receipt-student-name"
                          value={studentName}
                          onChange={(e) => setStudentName(e.target.value)}
                          placeholder="例如：林晓明"
                          maxLength={40}
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label htmlFor="receipt-signer-note">补充留言（选填）</Label>
                        <Textarea
                          id="receipt-signer-note"
                          value={signerNote}
                          onChange={(e) => setSignerNote(e.target.value)}
                          placeholder="例如：已收到，准时参加"
                          rows={2}
                          maxLength={120}
                        />
                      </div>
                      {receiptError ? (
                        <p className="text-xs text-vermilion">{receiptError}</p>
                      ) : null}
                      <Button
                        type="button"
                        className="w-full"
                        disabled={receiptSubmitting || !studentName.trim()}
                        onClick={() => void handleSubmitReceipt()}
                      >
                        {receiptSubmitting ? "正在提交回执..." : "确认收到通知"}
                      </Button>
                    </div>
                  )}
                </section>
              </div>
            ) : null}

            {/* 2. 作业单只读视图 */}
            {data.resourceType === "assignment" && data.assignment ? (
              <div className="space-y-5">
                <div className="space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {data.assignment.subject ? (
                      <Badge variant="outline">{data.assignment.subject}</Badge>
                    ) : null}
                    <h1 className="text-xl font-semibold leading-snug text-ink">
                      {data.assignment.title}
                    </h1>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                    <span className="inline-flex items-center gap-1">
                      <CalendarClock className="size-3.5" />
                      截止时间：{formatDisplayTime(data.assignment.dueAt)}
                    </span>
                    <span>满分：{data.assignment.maxScore} 分</span>
                  </div>
                </div>

                <Separator />

                {data.assignment.description ? (
                  <div className="space-y-1.5">
                    <h2 className="text-sm font-semibold text-ink">作业说明</h2>
                    <div className="whitespace-pre-wrap text-sm leading-7 text-ink">
                      {data.assignment.description}
                    </div>
                  </div>
                ) : null}

                {data.assignment.questions && data.assignment.questions.length > 0 ? (
                  <div className="space-y-3">
                    <h2 className="flex items-center gap-1.5 text-sm font-semibold text-ink">
                      <BookOpenCheck className="size-4" />
                      题目清单（共 {data.assignment.questions.length} 题）
                    </h2>
                    <ol className="space-y-3">
                      {data.assignment.questions.map((q) => (
                        <li
                          key={q.index}
                          className="rounded-lg border border-hair bg-desk p-3.5 text-sm text-ink"
                        >
                          <div className="flex items-start justify-between gap-2">
                            <span className="font-medium">
                              {q.index}. {q.prompt}
                            </span>
                            {q.points ? (
                              <Badge variant="secondary" className="shrink-0">
                                {q.points} 分
                              </Badge>
                            ) : null}
                          </div>
                          {q.options && q.options.length > 0 ? (
                            <ul className="mt-2 space-y-1 pl-4 text-xs text-ink-muted">
                              {q.options.map((opt, idx) => (
                                <li key={idx}>
                                  {String.fromCharCode(65 + idx)}. {opt}
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </li>
                      ))}
                    </ol>
                  </div>
                ) : null}
              </div>
            ) : null}

            {/* 3. 脱敏家长成长周报视图 */}
            {data.resourceType === "weekly_report" && data.weeklyReport ? (
              <div className="space-y-5">
                <div className="space-y-2">
                  <h1 className="text-xl font-semibold leading-snug text-ink">
                    {data.weeklyReport.title || `${data.weeklyReport.studentName}的本周成长周报`}
                  </h1>
                  <p className="text-xs text-ink-muted">
                    学生：{data.weeklyReport.studentName} · 统计周期：{data.weeklyReport.weekStart} ~{" "}
                    {data.weeklyReport.weekEnd}
                  </p>
                </div>

                {/* 仅展示脱敏成长指标，不展示任何班级排名或他人成绩 */}
                <div className="grid grid-cols-2 gap-3">
                  {typeof data.weeklyReport.attendanceRate === "number" ? (
                    <div className="rounded-lg border border-hair bg-desk p-3">
                      <p className="text-xs text-ink-muted">本周出勤率</p>
                      <p className="mt-1 text-lg font-semibold text-green">
                        {Math.round(
                          data.weeklyReport.attendanceRate <= 1
                            ? data.weeklyReport.attendanceRate * 100
                            : data.weeklyReport.attendanceRate,
                        )}
                        %
                      </p>
                    </div>
                  ) : null}
                  {typeof data.weeklyReport.completedAssignments === "number" &&
                  typeof data.weeklyReport.totalAssignments === "number" ? (
                    <div className="rounded-lg border border-hair bg-desk p-3">
                      <p className="text-xs text-ink-muted">作业完成进度</p>
                      <p className="mt-1 text-lg font-semibold text-ink">
                        {data.weeklyReport.completedAssignments} /{" "}
                        {data.weeklyReport.totalAssignments}
                      </p>
                    </div>
                  ) : null}
                </div>

                <Separator />

                <div className="space-y-2">
                  <h2 className="text-sm font-semibold text-ink">本周综合小结</h2>
                  <p className="whitespace-pre-wrap text-sm leading-7 text-ink">
                    {data.weeklyReport.summary}
                  </p>
                </div>

                {data.weeklyReport.highlights.length > 0 ? (
                  <div className="space-y-2">
                    <h2 className="text-sm font-semibold text-ink">本周闪光点</h2>
                    <ul className="space-y-1.5 pl-4 text-sm text-ink list-disc">
                      {data.weeklyReport.highlights.map((item, idx) => (
                        <li key={idx}>{item}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}

                {data.weeklyReport.parentTips.length > 0 ? (
                  <div className="space-y-2 rounded-lg border border-hair bg-desk p-4">
                    <h2 className="text-sm font-semibold text-ink">家庭陪伴建议</h2>
                    <ul className="space-y-1.5 pl-4 text-sm text-ink list-disc">
                      {data.weeklyReport.parentTips.map((tip, idx) => (
                        <li key={idx}>{tip}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
              </div>
            ) : null}

            <footer className="border-t border-hair pt-3 text-center text-xs text-ink-muted">
              本页面由三元教务生成，仅展示当前单条脱敏内容，不含其他学生或家庭隐私信息。
            </footer>
          </Paper>
            )}
          </Reveal>
        )}
      </div>
  );

  if (embedded) {
    return <div className="px-1 py-2 sm:px-2">{content}</div>;
  }

  return (
    <Desk
      as="main"
      seed={`public-share-${token.slice(0, 8)}`}
      className="min-h-svh px-4 py-6 sm:px-6 sm:py-10"
    >
      {content}
    </Desk>
  );
}
