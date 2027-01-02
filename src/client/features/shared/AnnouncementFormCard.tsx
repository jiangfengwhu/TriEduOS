import { useEffect, useState } from "react";
import {
  BarChart3,
  BellRing,
  CheckCheck,
  CheckCircle2,
  ClipboardList,
  Clock,
  Download,
  Lock,
  PenLine,
} from "lucide-react";
import type {
  AnnouncementFormItem,
  AnnouncementFormSubmissionItem,
  AnnouncementFormSummaryResponse,
  AnnouncementReceiptsResponse,
} from "@shared/types";
import {
  buildAnnouncementFormCsvExportUrl,
  getAnnouncementFormSummary,
  remindAnnouncementFormUnsubmitted,
  submitAnnouncementForm,
} from "@/api";
import { useI18n } from "@/core";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Progress } from "@/components/ui/progress";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { ScrollCueContainer } from "@/components/ui/scroll-cue-container";
import { Separator } from "@/components/ui/separator";
import { toast } from "@/components/ui/sonner";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { formatShortMonthDayTime } from "@/lib/datetime";
import { triggerInAppFileDownload } from "./document-preview-utils";

export interface AnnouncementFormCardProps {
  announcementId: string;
  form: AnnouncementFormItem;
  studentUserId?: string;
  readOnly?: boolean;
  onSubmitted?: (submission: AnnouncementFormSubmissionItem) => void;
}

export function AnnouncementFormCard({
  announcementId,
  form,
  studentUserId,
  readOnly = false,
  onSubmitted,
}: AnnouncementFormCardProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";

  const [mySubmission, setMySubmission] = useState<AnnouncementFormSubmissionItem | null>(
    form.mySubmission ?? null,
  );
  const [answers, setAnswers] = useState<Record<string, string | string[]>>(
    () => (form.mySubmission?.answers ? { ...form.mySubmission.answers } : {}),
  );
  const [signatureText, setSignatureText] = useState<string>(
    () => form.mySubmission?.signatureText ?? "",
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    setMySubmission(form.mySubmission ?? null);
    setAnswers(form.mySubmission?.answers ? { ...form.mySubmission.answers } : {});
    setSignatureText(form.mySubmission?.signatureText ?? "");
  }, [form.id, form.mySubmission]);

  const isLocked =
    readOnly ||
    form.isClosed ||
    (Boolean(mySubmission) && !form.allowEditBeforeDeadline);

  const toggleMultiOption = (fieldId: string, optionId: string, checked: boolean) => {
    setAnswers((prev) => {
      const current = Array.isArray(prev[fieldId]) ? [...(prev[fieldId] as string[])] : [];
      const next = checked
        ? Array.from(new Set([...current, optionId]))
        : current.filter((id) => id !== optionId);
      return { ...prev, [fieldId]: next };
    });
  };

  const handleSubmit = async () => {
    if (isLocked) return;
    if (form.requireSignature && !signatureText.trim()) {
      toast.error(isEn ? "Please enter your electronic signature" : "请先填写电子签名确认");
      return;
    }
    setSubmitting(true);
    try {
      const res = await submitAnnouncementForm(announcementId, {
        studentUserId,
        answers,
        signatureText: signatureText.trim(),
      });
      setMySubmission(res.submission);
      onSubmitted?.(res.submission);
      toast.success(
        isEn
          ? mySubmission
            ? "Form response updated"
            : "Form submitted successfully"
          : mySubmission
            ? "收集表提交记录已更新"
            : "收集表已提交确认",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : isEn ? "Submission failed" : "提交失败，请检查必填项");
    } finally {
      setSubmitting(false);
    }
  };

  const formTypeLabel =
    form.formType === "poll"
      ? isEn
        ? "Poll"
        : "投票接龙"
      : form.formType === "signoff"
        ? isEn
          ? "E-Signoff"
          : "电子签收"
        : isEn
          ? "Collection Form"
          : "信息收集表";

  return (
    <div className="mt-3 space-y-3 rounded-sm border border-line-soft bg-paper-soft/50 p-3.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <ClipboardList className="h-4 w-4 text-primary" />
          <span className="text-sm font-semibold text-ink">
            {isEn && form.titleEn ? form.titleEn : form.titleZh}
          </span>
          <Badge variant="outline" className="text-xs">
            {formTypeLabel}
          </Badge>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {form.deadlineAt && (
            <span className="inline-flex items-center gap-1 text-xs text-ink-muted">
              <Clock className="h-3.5 w-3.5" />
              {isEn ? "Due:" : "截止："}
              {form.deadlineAt.slice(0, 16).replace("T", " ")}
            </span>
          )}
          {form.isClosed ? (
            <Badge variant="secondary" className="text-xs">
              <Lock className="mr-1 h-3 w-3" />
              {isEn ? "Closed" : "已截止"}
            </Badge>
          ) : mySubmission ? (
            <Badge variant="secondary" className="text-xs text-green">
              <CheckCircle2 className="mr-1 h-3 w-3" />
              {isEn ? "Submitted" : "已提交"}
            </Badge>
          ) : null}
        </div>
      </div>

      <div className="space-y-3">
        {form.fields.map((field) => {
          const label = isEn && field.labelEn ? field.labelEn : field.labelZh;
          return (
            <div key={field.id} className="space-y-1.5">
              <Label className="text-xs font-medium text-ink">
                {label}
                {field.required && <span className="ml-1 text-destructive">*</span>}
              </Label>

              {field.type === "single_choice" && field.options && (
                <RadioGroup
                  value={typeof answers[field.id] === "string" ? (answers[field.id] as string) : ""}
                  onValueChange={(val) =>
                    setAnswers((prev) => ({ ...prev, [field.id]: val }))
                  }
                  disabled={isLocked}
                  className="space-y-1.5"
                >
                  {field.options.map((opt) => (
                    <label
                      key={opt.id}
                      className="flex cursor-pointer items-center gap-2 rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 text-xs"
                    >
                      <RadioGroupItem value={opt.id} disabled={isLocked} />
                      <span>{isEn && opt.labelEn ? opt.labelEn : opt.labelZh}</span>
                    </label>
                  ))}
                </RadioGroup>
              )}

              {field.type === "multi_choice" && field.options && (
                <div className="space-y-1.5">
                  {field.options.map((opt) => {
                    const selected = Array.isArray(answers[field.id])
                      ? (answers[field.id] as string[]).includes(opt.id)
                      : false;
                    return (
                      <label
                        key={opt.id}
                        className="flex cursor-pointer items-center gap-2 rounded-sm border border-line-soft bg-paper px-2.5 py-1.5 text-xs"
                      >
                        <Checkbox
                          checked={selected}
                          disabled={isLocked}
                          onCheckedChange={(checked) =>
                            toggleMultiOption(field.id, opt.id, Boolean(checked))
                          }
                        />
                        <span>{isEn && opt.labelEn ? opt.labelEn : opt.labelZh}</span>
                      </label>
                    );
                  })}
                </div>
              )}

              {field.type === "text" && (
                <Textarea
                  value={typeof answers[field.id] === "string" ? (answers[field.id] as string) : ""}
                  onChange={(e) =>
                    setAnswers((prev) => ({ ...prev, [field.id]: e.target.value }))
                  }
                  disabled={isLocked}
                  rows={2}
                  className="text-xs"
                  placeholder={isEn ? "Enter your response..." : "请输入填报内容..."}
                />
              )}
            </div>
          );
        })}

        {form.requireSignature && (
          <div className="space-y-1.5 rounded-sm border border-line-soft bg-paper p-2.5">
            <Label className="inline-flex items-center gap-1.5 text-xs font-medium text-ink">
              <PenLine className="h-3.5 w-3.5 text-primary" />
              {isEn ? "Electronic Signature (Type full name to confirm)" : "电子签名确认（请输入家长/学生姓名）"}
              <span className="text-destructive">*</span>
            </Label>
            <Input
              value={signatureText}
              onChange={(e) => setSignatureText(e.target.value)}
              disabled={isLocked}
              className="h-8 text-xs"
              placeholder={isEn ? "Type your name to sign..." : "例如：林妈妈 / 张三"}
            />
          </div>
        )}
      </div>

      {!readOnly && (
        <div className="flex items-center justify-end gap-2 pt-1">
          {form.isClosed ? (
            <span className="text-xs text-ink-muted">
              {isEn ? "Submission closed after deadline" : "已超过截止时间，不可提交或修改"}
            </span>
          ) : (
            <Button
              type="button"
              size="sm"
              disabled={submitting || isLocked}
              onClick={() => void handleSubmit()}
            >
              {submitting
                ? isEn
                  ? "Submitting..."
                  : "提交中..."
                : mySubmission
                  ? isEn
                    ? "Update Response"
                    : "更新提交"
                  : isEn
                    ? "Submit Form"
                    : "提交收集表"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

export interface AnnouncementFormSummarySheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  announcementId: string;
  announcementTitle?: string;
  hasForm?: boolean;
  defaultTab?: "receipts" | "form";
  receiptsData?: AnnouncementReceiptsResponse | null;
  receiptsLoading?: boolean;
  exportingReceipts?: boolean;
  onExportReceiptsCsv?: () => void;
  onRemindUnread?: () => void;
}

export function AnnouncementFormSummarySheet({
  open,
  onOpenChange,
  announcementId,
  announcementTitle,
  hasForm = true,
  defaultTab = "receipts",
  receiptsData,
  receiptsLoading = false,
  exportingReceipts = false,
  onExportReceiptsCsv,
  onRemindUnread,
}: AnnouncementFormSummarySheetProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";

  const showReceiptsPanel = receiptsData !== undefined || receiptsLoading || Boolean(onExportReceiptsCsv);
  const showTabs = hasForm && showReceiptsPanel;
  const [activeTab, setActiveTab] = useState<"receipts" | "form">(
    hasForm ? defaultTab : "receipts",
  );
  const [loading, setLoading] = useState(false);
  const [summary, setSummary] = useState<AnnouncementFormSummaryResponse | null>(null);
  const [reminding, setReminding] = useState(false);

  useEffect(() => {
    if (!open) return;
    setActiveTab(hasForm ? defaultTab : "receipts");
  }, [defaultTab, hasForm, open, announcementId]);

  useEffect(() => {
    if (!open) {
      setLoading(false);
      return;
    }
    if (!announcementId || !hasForm) {
      setSummary(null);
      setLoading(false);
      return;
    }
    let cancelled = false;
    setSummary(null);
    setLoading(true);
    getAnnouncementFormSummary(announcementId)
      .then((res) => {
        if (!cancelled) setSummary(res);
      })
      .catch((err) => {
        if (!cancelled) {
          toast.error(err instanceof Error ? err.message : isEn ? "Failed to load form summary" : "加载收集统计失败");
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [open, announcementId, hasForm, isEn]);

  const handleRemindAll = async () => {
    if (!announcementId) return;
    setReminding(true);
    try {
      const res = await remindAnnouncementFormUnsubmitted(announcementId);
      toast.success(
        isEn
          ? `Reminded ${res.remindedCount} unsubmitted parent(s)`
          : `已向 ${res.remindedCount} 位未填家长发送站内催办提醒`,
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : isEn ? "Reminder failed" : "发送催办失败");
    } finally {
      setReminding(false);
    }
  };

  const handleExportCsv = () => {
    if (!announcementId) return;
    triggerInAppFileDownload(
      buildAnnouncementFormCsvExportUrl(announcementId),
      `announcement-${announcementId}-responses.csv`,
    );
  };

  const completionPct =
    summary && summary.totalTargetParents > 0
      ? Math.min(100, Math.round((summary.submittedCount / summary.totalTargetParents) * 100))
      : 0;

  const receiptsPct =
    receiptsData && receiptsData.targetParentCount > 0
      ? Math.min(100, Math.round((receiptsData.acknowledgedCount / receiptsData.targetParentCount) * 100))
      : 0;

  const renderReceiptsContent = () => {
    if (receiptsLoading || !receiptsData) {
      return (
        <div className="py-10 text-center text-sm text-ink-muted">
          {receiptsLoading
            ? isEn
              ? "Loading read receipts..."
              : "正在加载已读回执明细..."
            : isEn
              ? "No receipt data"
              : "暂无回执数据"}
        </div>
      );
    }

    return (
      <div className="space-y-5" data-testid="announcement-unified-receipts-panel">
        <div className="space-y-3 rounded-sm border border-line-soft bg-paper-soft/50 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <Badge variant="secondary" className="tabular-nums">
                站内已读 {receiptsData.acknowledgedCount} / {receiptsData.targetParentCount}（{receiptsPct}%）
              </Badge>
              {(receiptsData.publicReceiptCount ?? 0) > 0 ? (
                <Badge variant="outline" className="tabular-nums">
                  微信链接回执 {receiptsData.publicReceiptCount}
                </Badge>
              ) : null}
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onExportReceiptsCsv ? (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  disabled={exportingReceipts}
                  data-testid="announcement-receipts-export-csv-btn"
                  onClick={onExportReceiptsCsv}
                >
                  <Download className="mr-1.5 h-3.5 w-3.5" />
                  <span>{exportingReceipts ? "导出中..." : "导出 CSV"}</span>
                </Button>
              ) : null}
              {onRemindUnread && (receiptsData.unacknowledged?.length ?? 0) > 0 ? (
                <Button
                  type="button"
                  size="sm"
                  onClick={onRemindUnread}
                >
                  <BellRing className="mr-1.5 h-3.5 w-3.5" />
                  <span>催读未读 ({receiptsData.unacknowledged.length})</span>
                </Button>
              ) : null}
            </div>
          </div>
          <Progress value={receiptsPct} className="h-2" />
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
          {/* 左栏：未读家长 + 微信链接免登录回执 */}
          <div className="min-w-0 space-y-4 lg:col-span-6">
            <div className="space-y-2">
              <h4 className="font-hand text-sm font-bold text-ink">
                未读家长 ({receiptsData.unacknowledged?.length ?? 0})
              </h4>
              {(receiptsData.unacknowledged ?? []).length === 0 ? (
                <p className="rounded-sm border border-line-soft bg-paper px-3 py-2 text-xs text-green">
                  全班家长均已签收回执！
                </p>
              ) : (
                <div className="space-y-1.5">
                  {receiptsData.unacknowledged.map((u) => (
                    <div
                      key={u.parentId}
                      className="flex items-center justify-between rounded-sm border border-line-soft bg-paper px-3 py-2 text-xs"
                    >
                      <span>
                        {u.parentName}（{(u.studentNames ?? []).join("、")}家长）
                      </span>
                      <Badge variant="outline">未读</Badge>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {(receiptsData.publicReceipts ?? []).length > 0 ? (
              <>
                <Separator />
                <div className="space-y-2">
                  <h4 className="font-hand text-sm font-bold text-ink">
                    微信链接免登录回执 ({receiptsData.publicReceipts?.length ?? 0})
                  </h4>
                  <div className="space-y-1.5">
                    {(receiptsData.publicReceipts ?? []).map((pr) => (
                      <div
                        key={pr.id}
                        className="space-y-1 rounded-sm border border-line-soft bg-paper px-3 py-2 text-xs"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-medium text-ink">{pr.studentName}家长</span>
                          <div className="flex items-center gap-1.5">
                            <Badge variant="secondary">微信链接回执</Badge>
                            <span className="text-ink-muted">
                              {formatShortMonthDayTime(pr.confirmedAt)}
                            </span>
                          </div>
                        </div>
                        {pr.signerNote ? (
                          <p className="text-ink-muted">备注：{pr.signerNote}</p>
                        ) : null}
                      </div>
                    ))}
                  </div>
                </div>
              </>
            ) : null}
          </div>

          {/* 右栏：站内已签收家长 */}
          <div className="min-w-0 space-y-2 lg:col-span-6">
            <h4 className="font-hand text-sm font-bold text-ink">
              站内已签收家长 ({receiptsData.acknowledged?.length ?? 0})
            </h4>
            {(receiptsData.acknowledged ?? []).length === 0 ? (
              <p className="rounded-sm border border-line-soft bg-paper px-3 py-2 text-xs text-ink-muted">
                暂无站内已签收记录
              </p>
            ) : (
              <div className="space-y-1.5">
                {(receiptsData.acknowledged ?? []).map((a) => (
                  <div
                    key={a.parentId}
                    className="flex items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper px-3 py-2 text-xs"
                  >
                    <span>
                      {a.parentName}（{(a.studentNames ?? []).join("、")}家长）
                    </span>
                    <div className="flex items-center gap-1.5">
                      <Badge variant="outline">站内已读</Badge>
                      <span className="text-ink-muted">
                        {formatShortMonthDayTime(a.acknowledgedAt)}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  const renderFormSummaryContent = () => {
    if (loading || !summary) {
      return (
        <div className="py-10 text-center text-sm text-ink-muted">
          {loading ? (isEn ? "Loading summary..." : "正在加载汇总数据...") : (isEn ? "No data" : "暂无数据")}
        </div>
      );
    }

    return (
      <div className="space-y-5" data-testid="announcement-unified-form-panel">
        {/* KPI Summary + Actions */}
        <div className="space-y-3 rounded-sm border border-line-soft bg-paper-soft/50 p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-medium text-ink">
              {isEn
                ? `Submitted ${summary.submittedCount} / ${summary.totalTargetParents} target parents (${completionPct}%)`
                : `已提交 ${summary.submittedCount} / ${summary.totalTargetParents} 位目标家长（${completionPct}%）`}
            </div>
            <div className="flex items-center gap-2">
              <Button type="button" size="sm" variant="outline" onClick={handleExportCsv}>
                <Download className="mr-1.5 h-3.5 w-3.5" />
                {isEn ? "Export CSV" : "导出 CSV"}
              </Button>
              {summary.unsubmittedCount > 0 && (
                <Button
                  type="button"
                  size="sm"
                  disabled={reminding}
                  onClick={() => void handleRemindAll()}
                >
                  <BellRing className="mr-1.5 h-3.5 w-3.5" />
                  {reminding
                    ? isEn
                      ? "Sending..."
                      : "催办中..."
                    : isEn
                      ? `Remind (${summary.unsubmittedCount})`
                      : `催办未填 (${summary.unsubmittedCount})`}
                </Button>
              )}
            </div>
          </div>
          <Progress value={completionPct} className="h-2" />
        </div>

        <div className="grid grid-cols-1 gap-5 lg:grid-cols-12 lg:items-start">
          {/* 左栏：分题统计汇总 */}
          <div className="min-w-0 space-y-3 lg:col-span-7">
            <h4 className="text-xs font-semibold text-ink-muted">
              {isEn ? "Question Breakdown" : "分题统计汇总"}
            </h4>
            {summary.fieldSummaries.map((fs) => (
              <div key={fs.fieldId} className="space-y-2 rounded-sm border border-line-soft bg-paper p-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm font-medium text-ink">
                    {isEn && fs.labelEn ? fs.labelEn : fs.labelZh}
                  </span>
                  <Badge variant="outline" className="shrink-0 text-xs">
                    {isEn ? `${fs.answerCount} answers` : `${fs.answerCount} 份作答`}
                  </Badge>
                </div>
                {fs.options && fs.options.length > 0 && (
                  <div className="space-y-1.5">
                    {fs.options.map((opt) => {
                      const pct =
                        fs.answerCount > 0 ? Math.round((opt.count / fs.answerCount) * 100) : 0;
                      return (
                        <div key={opt.optionId} className="space-y-1">
                          <div className="flex items-center justify-between text-xs">
                            <span>{isEn && opt.labelEn ? opt.labelEn : opt.labelZh}</span>
                            <span className="text-ink-muted tabular-nums">
                              {opt.count} ({pct}%)
                            </span>
                          </div>
                          <Progress value={pct} className="h-1.5" />
                        </div>
                      );
                    })}
                  </div>
                )}
                {fs.textAnswers && fs.textAnswers.length > 0 && (
                  <ul className="list-disc space-y-1 pl-4 text-xs text-ink-muted">
                    {fs.textAnswers.slice(0, 8).map((txt, idx) => (
                      <li key={idx}>{txt}</li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>

          {/* 右栏：未填家长名单 + 已提交明细 */}
          <div className="min-w-0 space-y-5 lg:col-span-5">
            {summary.unsubmittedParents.length > 0 && (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold text-ink-muted">
                  {isEn
                    ? `Unsubmitted Parents (${summary.unsubmittedParents.length})`
                    : `未填家长名单（${summary.unsubmittedParents.length} 人）`}
                </h4>
                <div className="flex flex-wrap gap-1.5">
                  {summary.unsubmittedParents.map((p) => (
                    <Badge key={p.parentId} variant="outline" className="text-xs">
                      {isEn && p.parentNameEn ? p.parentNameEn : p.parentName}
                      {p.studentNames.length > 0 ? ` (${p.studentNames.join("/")})` : ""}
                    </Badge>
                  ))}
                </div>
              </div>
            )}

            <div className="space-y-2">
              <h4 className="text-xs font-semibold text-ink-muted">
                {isEn
                  ? `Submission Details (${summary.submissions.length})`
                  : `已提交明细（${summary.submissions.length} 条）`}
              </h4>
              <div className="space-y-1.5">
                {summary.submissions.map((sub) => (
                  <div
                    key={sub.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-sm border border-line-soft bg-paper px-3 py-2 text-xs"
                  >
                    <div>
                      <span className="font-medium text-ink">
                        {isEn && sub.respondentNameEn ? sub.respondentNameEn : sub.respondentName}
                      </span>
                      {sub.studentNames && sub.studentNames.length > 0 && (
                        <span className="ml-1.5 text-ink-muted">
                          ({sub.studentNames.join("/")})
                        </span>
                      )}
                      {sub.signatureText && (
                        <Badge variant="secondary" className="ml-2 text-xs">
                          <PenLine className="mr-1 h-3 w-3" />
                          {sub.signatureText}
                        </Badge>
                      )}
                    </div>
                    <span className="text-ink-muted tabular-nums">
                      {sub.submittedAt.slice(0, 16).replace("T", " ")}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex h-[88vh] max-h-[88vh] w-full max-w-[min(96vw,1024px)] flex-col gap-4 overflow-hidden sm:max-w-[min(96vw,1024px)] max-sm:h-[94dvh] max-sm:max-h-[94dvh]"
        data-testid="announcement-form-summary-sheet"
        data-layout-mode="workspace"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-xl font-bold text-ink">
            {showTabs ? (
              <CheckCheck className="h-4 w-4 text-primary" />
            ) : hasForm ? (
              <BarChart3 className="h-4 w-4 text-primary" />
            ) : (
              <CheckCheck className="h-4 w-4 text-primary" />
            )}
            {showTabs
              ? isEn
                ? "Announcement Receipts & Form Progress"
                : "公告回执与填报进度"
              : hasForm
                ? isEn
                  ? "Form Responses & Summary"
                  : "收集表汇总统计与催办"
                : isEn
                  ? "Announcement Read Receipts"
                  : "公告已读回执统计"}
          </DialogTitle>
          <DialogDescription>
            {announcementTitle ||
              (isEn
                ? "Track parent read receipts, form submissions, CSV exports, and reminders"
                : "统一查看家长站内已读回执、微信链接回执与收集表填报统计，支持 CSV 导出与一键催办")}
          </DialogDescription>
        </DialogHeader>

        {showTabs ? (
          <Tabs
            value={activeTab}
            onValueChange={(v) => setActiveTab(v as "receipts" | "form")}
            className="flex min-h-0 flex-1 flex-col gap-3"
          >
            <TabsList className="w-fit">
              <TabsTrigger value="receipts" data-testid="announcement-progress-tab-receipts">
                <CheckCheck className="mr-1.5 size-3.5" />
                <span>已读回执</span>
                {receiptsData ? (
                  <Badge variant="secondary" className="ml-1.5 tabular-nums text-xs">
                    {receiptsData.acknowledgedCount}/{receiptsData.targetParentCount}
                  </Badge>
                ) : null}
              </TabsTrigger>
              <TabsTrigger value="form" data-testid="announcement-progress-tab-form">
                <BarChart3 className="mr-1.5 size-3.5" />
                <span>收集表填报统计</span>
                {summary ? (
                  <Badge variant="secondary" className="ml-1.5 tabular-nums text-xs">
                    {summary.submittedCount}/{summary.totalTargetParents}
                  </Badge>
                ) : null}
              </TabsTrigger>
            </TabsList>

            <ScrollCueContainer
              direction="vertical"
              className="min-h-0 flex-1"
              viewportClassName="h-full pr-1 pb-2"
            >
              <TabsContent value="receipts" className="mt-0">
                {renderReceiptsContent()}
              </TabsContent>
              <TabsContent value="form" className="mt-0">
                {renderFormSummaryContent()}
              </TabsContent>
            </ScrollCueContainer>
          </Tabs>
        ) : (
          <ScrollCueContainer
            direction="vertical"
            className="min-h-0 flex-1"
            viewportClassName="h-full pr-1 pb-2"
          >
            {hasForm ? renderFormSummaryContent() : renderReceiptsContent()}
          </ScrollCueContainer>
        )}
      </DialogContent>
    </Dialog>
  );
}
