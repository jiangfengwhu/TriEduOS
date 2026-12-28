import { useCallback, useEffect, useState, type SyntheticEvent } from "react";
import { BellRing, Clock, Loader2, Moon, ShieldAlert } from "lucide-react";
import type {
  NotificationPreferences,
  UpdateNotificationPreferencesRequest,
  WorkspaceRole,
} from "@shared/types";
import {
  fetchNotificationPreferencesApi,
  getLocalizedErrorInfo,
  updateNotificationPreferencesApi,
} from "@/api";
import { useI18n, useIsSandbox } from "@/core";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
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
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { toast } from "@/components/ui/sonner";
import { Switch } from "@/components/ui/switch";

const RE_HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

export const QUIET_HOURS_PRESETS: ReadonlyArray<{
  id: string;
  label: string;
  start: string;
  end: string;
}> = [
  { id: "teacher-evening", label: "21:00–07:30（课后常规）", start: "21:00", end: "07:30" },
  { id: "night-standard", label: "22:00–07:00（夜间休息）", start: "22:00", end: "07:00" },
  { id: "early-rest", label: "20:30–07:00（早间护眼）", start: "20:30", end: "07:00" },
];

export interface NotificationPreferencesFormState {
  enableGradeAlerts: boolean;
  gradeThreshold: string;
  enableAssignmentAlerts: boolean;
  enableAnnouncementAlerts: boolean;
  enableAttendanceAlerts: boolean;
  enableMessageAlerts: boolean;
  enableAgentAlerts: boolean;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
}

export const DEFAULT_NOTIFICATION_PREFERENCES_FORM: NotificationPreferencesFormState = {
  enableGradeAlerts: true,
  gradeThreshold: "75",
  enableAssignmentAlerts: true,
  enableAnnouncementAlerts: true,
  enableAttendanceAlerts: true,
  enableMessageAlerts: true,
  enableAgentAlerts: true,
  quietHoursEnabled: false,
  quietHoursStart: "21:00",
  quietHoursEnd: "07:30",
};

export function mapPreferencesToForm(
  prefs: NotificationPreferences,
): NotificationPreferencesFormState {
  const start = (prefs.quietHoursStart ?? "").trim();
  const end = (prefs.quietHoursEnd ?? "").trim();
  const quietEnabled = Boolean(start && end);
  return {
    enableGradeAlerts: prefs.enableGradeAlerts,
    gradeThreshold: String(
      Number.isFinite(prefs.gradeThreshold) ? Math.round(prefs.gradeThreshold) : 75,
    ),
    enableAssignmentAlerts: prefs.enableAssignmentAlerts,
    enableAnnouncementAlerts: prefs.enableAnnouncementAlerts,
    enableAttendanceAlerts: prefs.enableAttendanceAlerts,
    enableMessageAlerts: prefs.enableMessageAlerts,
    enableAgentAlerts: prefs.enableAgentAlerts,
    quietHoursEnabled: quietEnabled,
    quietHoursStart: quietEnabled ? start : "21:00",
    quietHoursEnd: quietEnabled ? end : "07:30",
  };
}

export function validateGradeThreshold(raw: string): {
  valid: boolean;
  value?: number;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) {
    return { valid: false, error: "成绩预警阈值需为 0 至 100 的整数。" };
  }
  const num = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(num) || num < 0 || num > 100) {
    return { valid: false, error: "成绩预警阈值需在 0 至 100 分之间。" };
  }
  return { valid: true, value: num };
}

export function validateQuietHoursRange(
  enabled: boolean,
  start: string,
  end: string,
): { valid: boolean; error?: string } {
  if (!enabled) return { valid: true };
  const s = start.trim();
  const e = end.trim();
  if (!RE_HHMM.test(s) || !RE_HHMM.test(e)) {
    return { valid: false, error: "请填写有效的 HH:MM 格式时间（例如 21:00 与 07:30）。" };
  }
  if (s === e) {
    return { valid: false, error: "免打扰开始与结束时间不能相同。" };
  }
  return { valid: true };
}

export function buildNotificationPreferencesPayload(
  form: NotificationPreferencesFormState,
): { payload?: UpdateNotificationPreferencesRequest; error?: string } {
  const thresholdCheck = validateGradeThreshold(form.gradeThreshold);
  if (!thresholdCheck.valid) {
    return { error: thresholdCheck.error };
  }
  const quietCheck = validateQuietHoursRange(
    form.quietHoursEnabled,
    form.quietHoursStart,
    form.quietHoursEnd,
  );
  if (!quietCheck.valid) {
    return { error: quietCheck.error };
  }
  return {
    payload: {
      enableGradeAlerts: form.enableGradeAlerts,
      gradeThreshold: thresholdCheck.value,
      enableAssignmentAlerts: form.enableAssignmentAlerts,
      enableAnnouncementAlerts: form.enableAnnouncementAlerts,
      enableAttendanceAlerts: form.enableAttendanceAlerts,
      enableMessageAlerts: form.enableMessageAlerts,
      enableAgentAlerts: form.enableAgentAlerts,
      quietHoursStart: form.quietHoursEnabled ? form.quietHoursStart.trim() : "",
      quietHoursEnd: form.quietHoursEnabled ? form.quietHoursEnd.trim() : "",
    },
  };
}

const ALERT_TOGGLE_ITEMS: ReadonlyArray<{
  key: keyof Pick<
    NotificationPreferencesFormState,
    | "enableGradeAlerts"
    | "enableAssignmentAlerts"
    | "enableAnnouncementAlerts"
    | "enableAttendanceAlerts"
    | "enableMessageAlerts"
    | "enableAgentAlerts"
  >;
  label: string;
  description: string;
}> = [
  {
    key: "enableGradeAlerts",
    label: "成绩预警与发布提醒",
    description: "成绩发布或低于设定阈值时发送站内提醒",
  },
  {
    key: "enableAssignmentAlerts",
    label: "作业动态与批改提醒",
    description: "新作业发布、提交截止与评语回复通知",
  },
  {
    key: "enableAnnouncementAlerts",
    label: "班级与校级公告",
    description: "重要通知、活动安排与公告回复提醒",
  },
  {
    key: "enableAttendanceAlerts",
    label: "考勤与请假审批",
    description: "请假申请、审批结果与异常考勤动态",
  },
  {
    key: "enableMessageAlerts",
    label: "家校消息与互动",
    description: "家校书信新留言与鼓励反馈提醒",
  },
  {
    key: "enableAgentAlerts",
    label: "AI 助手与自动化提醒",
    description: "AI 教研任务完成或待确认操作提醒",
  },
];

export interface NotificationPreferencesDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  role: WorkspaceRole;
}

export function NotificationPreferencesDialog({
  open,
  onOpenChange,
  role,
}: NotificationPreferencesDialogProps) {
  const { t } = useI18n();
  const isSandbox = useIsSandbox();

  const [form, setForm] = useState<NotificationPreferencesFormState>(
    DEFAULT_NOTIFICATION_PREFERENCES_FORM,
  );
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const loadPreferences = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    setValidationError(null);
    try {
      const res = await fetchNotificationPreferencesApi();
      if (res?.preferences) {
        setForm(mapPreferencesToForm(res.preferences));
      }
    } catch (err) {
      const info = getLocalizedErrorInfo(err, t, "加载通知偏好设置失败，请稍后重试。");
      setLoadError(info.message);
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    if (!open) return;
    void loadPreferences();
  }, [open, loadPreferences]);

  const handleSubmit = useCallback(
    async (e: SyntheticEvent<HTMLFormElement>) => {
      e.preventDefault();
      if (isSandbox) {
        toast.warning(
          "当前处于 30 秒只读沙盒模式（SANDBOX_READ_ONLY），已拦截「保存通知与免打扰设置」。请登录正式账号后继续。",
        );
        return;
      }

      const built = buildNotificationPreferencesPayload(form);
      if (built.error || !built.payload) {
        setValidationError(built.error ?? "请检查输入项格式。");
        return;
      }

      setValidationError(null);
      setSaving(true);
      try {
        const res = await updateNotificationPreferencesApi(built.payload);
        if (res?.preferences) {
          setForm(mapPreferencesToForm(res.preferences));
        }
        toast.success("通知偏好与免打扰设置已保存");
        onOpenChange(false);
      } catch (err) {
        const info = getLocalizedErrorInfo(err, t, "保存通知偏好失败，请稍后重试。");
        setValidationError(info.message);
        toast.error(info.message);
      } finally {
        setSaving(false);
      }
    },
    [form, isSandbox, onOpenChange, t],
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        stock="paper"
        seed={`notification-prefs-dialog-${role}`}
        data-testid="notification-preferences-dialog"
        className="max-h-[86dvh] overflow-y-auto sm:max-w-lg"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 font-hand text-lg font-bold text-ink">
            <BellRing className="size-4 text-marker" aria-hidden="true" />
            <span>通知与免打扰设置</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-ink-muted">
            按分类管理站内提醒开关，并配置夜间或非工作时段的免打扰静默窗口。
          </DialogDescription>
        </DialogHeader>

        {loading ? (
          <div className="space-y-3 py-4" data-testid="notification-prefs-loading">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-20 w-full" />
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {loadError ? (
              <Alert variant="destructive">
                <ShieldAlert className="size-4" aria-hidden="true" />
                <AlertTitle>未能读取最新配置</AlertTitle>
                <AlertDescription>{loadError}</AlertDescription>
              </Alert>
            ) : null}

            {isSandbox ? (
              <Alert>
                <Moon className="size-4" aria-hidden="true" />
                <AlertTitle>只读沙盒预览</AlertTitle>
                <AlertDescription>
                  当前为只读演示模式，您可以预览通知分类与免打扰时段配置，保存操作将在登录正式账号后生效。
                </AlertDescription>
              </Alert>
            ) : null}

            {/* Six Category Toggles */}
            <div className="space-y-2.5">
              <p className="text-xs font-bold text-ink-muted">通知分类开关</p>
              <div className="space-y-2">
                {ALERT_TOGGLE_ITEMS.map((item) => {
                  const checked = form[item.key];
                  return (
                    <div
                      key={item.key}
                      className="rounded-md border border-line-soft bg-paper px-3.5 py-2.5"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0 flex-1">
                          <Label
                            htmlFor={`notif-pref-${item.key}`}
                            className="text-sm font-bold text-ink"
                          >
                            {item.label}
                          </Label>
                          <p className="text-xs text-ink-muted">{item.description}</p>
                        </div>
                        <Switch
                          id={`notif-pref-${item.key}`}
                          data-testid={`notif-pref-switch-${item.key}`}
                          checked={checked}
                          onCheckedChange={(next) => {
                            setValidationError(null);
                            setForm((prev) => ({ ...prev, [item.key]: next }));
                          }}
                          aria-label={item.label}
                        />
                      </div>

                      {item.key === "enableGradeAlerts" && form.enableGradeAlerts ? (
                        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-2.5">
                          <Label
                            htmlFor="notif-pref-grade-threshold"
                            className="text-xs text-ink-muted"
                          >
                            低分成绩预警阈值（0–100 分，默认 75）
                          </Label>
                          <div className="flex items-center gap-1.5">
                            <Input
                              id="notif-pref-grade-threshold"
                              data-testid="notif-pref-grade-threshold"
                              type="number"
                              inputMode="numeric"
                              min={0}
                              max={100}
                              step={1}
                              value={form.gradeThreshold}
                              onChange={(e) => {
                                setValidationError(null);
                                setForm((prev) => ({ ...prev, gradeThreshold: e.target.value }));
                              }}
                              className="h-8 w-20 text-right text-sm"
                              aria-label="低分成绩预警阈值"
                            />
                            <span className="text-xs text-ink-muted">分</span>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            </div>

            <Separator />

            {/* Quiet Hours Section */}
            <div className="space-y-3">
              <div className="flex items-center justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <Moon className="size-4 text-ink" aria-hidden="true" />
                    <Label
                      htmlFor="notif-pref-quiet-hours-toggle"
                      className="text-sm font-bold text-ink"
                    >
                      免打扰时段（Quiet Hours）
                    </Label>
                    <Badge variant="outline" className="text-xs">
                      Asia/Shanghai
                    </Badge>
                  </div>
                  <p className="mt-0.5 text-xs text-ink-muted">
                    时段内非紧急通知将按静默标记投递；紧急提醒（urgent）仍会高亮穿透。
                  </p>
                </div>
                <Switch
                  id="notif-pref-quiet-hours-toggle"
                  data-testid="notif-pref-quiet-hours-toggle"
                  checked={form.quietHoursEnabled}
                  onCheckedChange={(next) => {
                    setValidationError(null);
                    setForm((prev) => ({ ...prev, quietHoursEnabled: next }));
                  }}
                  aria-label="开启免打扰时段"
                />
              </div>

              {form.quietHoursEnabled ? (
                <div className="space-y-3 rounded-md border border-line-soft bg-paper-shade/50 p-3.5">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div className="space-y-1">
                      <Label htmlFor="notif-pref-quiet-start" className="text-xs text-ink-muted">
                        开始时间（HH:MM）
                      </Label>
                      <Input
                        id="notif-pref-quiet-start"
                        data-testid="notif-pref-quiet-start"
                        type="time"
                        value={form.quietHoursStart}
                        onChange={(e) => {
                          setValidationError(null);
                          setForm((prev) => ({ ...prev, quietHoursStart: e.target.value }));
                        }}
                        className="h-9 text-sm"
                        aria-label="免打扰开始时间"
                      />
                    </div>
                    <div className="space-y-1">
                      <Label htmlFor="notif-pref-quiet-end" className="text-xs text-ink-muted">
                        结束时间（HH:MM）
                      </Label>
                      <Input
                        id="notif-pref-quiet-end"
                        data-testid="notif-pref-quiet-end"
                        type="time"
                        value={form.quietHoursEnd}
                        onChange={(e) => {
                          setValidationError(null);
                          setForm((prev) => ({ ...prev, quietHoursEnd: e.target.value }));
                        }}
                        className="h-9 text-sm"
                        aria-label="免打扰结束时间"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="flex items-center gap-1 text-xs text-ink-muted">
                      <Clock className="size-3.5" aria-hidden="true" />
                      快捷预设：
                    </span>
                    {QUIET_HOURS_PRESETS.map((preset) => (
                      <Button
                        key={preset.id}
                        type="button"
                        size="sm"
                        variant="outline"
                        data-testid={`notif-pref-preset-${preset.id}`}
                        className="h-7 px-2 text-xs"
                        onClick={() => {
                          setValidationError(null);
                          setForm((prev) => ({
                            ...prev,
                            quietHoursEnabled: true,
                            quietHoursStart: preset.start,
                            quietHoursEnd: preset.end,
                          }));
                        }}
                      >
                        {preset.label}
                      </Button>
                    ))}
                  </div>

                  <p className="text-xs text-ink-muted">
                    支持跨午夜时段（如 21:00 至次日 07:30），按 Asia/Shanghai 时区生效；紧急安全提醒不受静默限制。
                  </p>
                </div>
              ) : null}
            </div>

            {validationError ? (
              <p
                role="alert"
                data-testid="notif-pref-validation-error"
                className="text-xs font-bold text-red"
              >
                {validationError}
              </p>
            ) : null}

            <DialogFooter className="gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => onOpenChange(false)}
                disabled={saving}
              >
                取消
              </Button>
              <Button
                type="submit"
                disabled={saving}
                data-testid="notif-pref-save-btn"
              >
                {saving ? (
                  <>
                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                    <span>保存中...</span>
                  </>
                ) : (
                  <span>保存设置</span>
                )}
              </Button>
            </DialogFooter>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
