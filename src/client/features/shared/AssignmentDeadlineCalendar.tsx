import { useMemo, useState } from "react";
import {
  CalendarDays,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Filter,
  ListTodo,
  RotateCcw,
} from "lucide-react";
import { useI18n } from "@/core";
import {
  downloadIcsFile,
  generateAssignmentsIcs,
  type CalendarAssignmentEventInput,
} from "@/lib/ics-export";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "@/components/ui/empty";
import { Paper } from "@/components/ui/paper";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { toast } from "@/components/ui/sonner";

export type CalendarDueRange = "all" | "overdue" | "today" | "next7d" | "thisMonth";
export type CalendarDisplayMode = "week" | "month" | "todo";

export interface CalendarAssignmentItem {
  id: string;
  titleZh: string;
  titleEn?: string;
  subject: string;
  classId?: string;
  className?: string;
  dueAt: string;
  status: string;
  statusLabelZh: string;
  statusLabelEn: string;
  isCompleted?: boolean;
  isOverdue?: boolean;
  scoreLabel?: string;
}

export interface CalendarFilterState {
  subject: string;
  className: string;
  status: string;
  dueRange: CalendarDueRange;
}

export function toLocalDateKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

export function startOfWeekMonday(date: Date): Date {
  const d = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const day = d.getDay();
  const diff = day === 0 ? -6 : 1 - day;
  d.setDate(d.getDate() + diff);
  return d;
}

export function filterCalendarAssignments(
  items: CalendarAssignmentItem[],
  filters: CalendarFilterState,
  now: Date = new Date(),
): CalendarAssignmentItem[] {
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const todayEnd = todayStart + 24 * 60 * 60 * 1000 - 1;
  const next7End = todayStart + 7 * 24 * 60 * 60 * 1000 - 1;
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const monthEnd = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999).getTime();

  return items.filter((item) => {
    if (filters.subject !== "all" && item.subject !== filters.subject) {
      return false;
    }
    if (filters.className !== "all" && (item.className ?? "") !== filters.className) {
      return false;
    }
    if (filters.status !== "all" && item.status !== filters.status) {
      return false;
    }
    if (filters.dueRange !== "all") {
      const dueMs = new Date(item.dueAt).getTime();
      if (Number.isNaN(dueMs)) return false;
      if (filters.dueRange === "overdue") {
        if (!(dueMs < now.getTime() && !item.isCompleted)) return false;
      } else if (filters.dueRange === "today") {
        if (dueMs < todayStart || dueMs > todayEnd) return false;
      } else if (filters.dueRange === "next7d") {
        if (dueMs < todayStart || dueMs > next7End) return false;
      } else if (filters.dueRange === "thisMonth") {
        if (dueMs < monthStart || dueMs > monthEnd) return false;
      }
    }
    return true;
  });
}

export interface AssignmentDeadlineCalendarProps {
  items: CalendarAssignmentItem[];
  role: "student" | "parent" | "teacher";
  calendarTitle?: string;
  onSelectAssignment?: (item: CalendarAssignmentItem) => void;
}

const WEEKDAY_HEADERS_ZH = ["周一", "周二", "周三", "周四", "周五", "周六", "周日"];
const WEEKDAY_HEADERS_EN = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function AssignmentDeadlineCalendar({
  items,
  role,
  calendarTitle,
  onSelectAssignment,
}: AssignmentDeadlineCalendarProps) {
  const { locale } = useI18n();
  const isEn = locale === "en";

  const [displayMode, setDisplayMode] = useState<CalendarDisplayMode>("week");
  const [anchorDate, setAnchorDate] = useState<Date>(() => new Date());
  const [filters, setFilters] = useState<CalendarFilterState>({
    subject: "all",
    className: "all",
    status: "all",
    dueRange: "all",
  });

  const subjectOptions = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      if (it.subject.trim()) set.add(it.subject.trim());
    }
    return Array.from(set).sort();
  }, [items]);

  const classOptions = useMemo(() => {
    const set = new Set<string>();
    for (const it of items) {
      if (it.className?.trim()) set.add(it.className.trim());
    }
    return Array.from(set).sort();
  }, [items]);

  const statusOptions = useMemo(() => {
    const map = new Map<string, { zh: string; en: string }>();
    for (const it of items) {
      if (!map.has(it.status)) {
        map.set(it.status, { zh: it.statusLabelZh, en: it.statusLabelEn });
      }
    }
    return Array.from(map.entries()).map(([value, labels]) => ({
      value,
      label: isEn ? labels.en : labels.zh,
    }));
  }, [items, isEn]);

  const filteredItems = useMemo(
    () =>
      filterCalendarAssignments(items, filters).sort(
        (a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime(),
      ),
    [items, filters],
  );

  const itemsByDateKey = useMemo(() => {
    const map = new Map<string, CalendarAssignmentItem[]>();
    for (const it of filteredItems) {
      const d = new Date(it.dueAt);
      if (Number.isNaN(d.getTime())) continue;
      const key = toLocalDateKey(d);
      const list = map.get(key) ?? [];
      list.push(it);
      map.set(key, list);
    }
    return map;
  }, [filteredItems]);

  const todayKey = useMemo(() => toLocalDateKey(new Date()), []);

  const weekDays = useMemo(() => {
    const monday = startOfWeekMonday(anchorDate);
    return Array.from({ length: 7 }, (_, i) => {
      const d = new Date(monday);
      d.setDate(monday.getDate() + i);
      return d;
    });
  }, [anchorDate]);

  const monthCells = useMemo(() => {
    const year = anchorDate.getFullYear();
    const month = anchorDate.getMonth();
    const firstOfMonth = new Date(year, month, 1);
    const gridStart = startOfWeekMonday(firstOfMonth);
    return Array.from({ length: 42 }, (_, i) => {
      const d = new Date(gridStart);
      d.setDate(gridStart.getDate() + i);
      return {
        date: d,
        inCurrentMonth: d.getMonth() === month,
      };
    });
  }, [anchorDate]);

  const hasActiveFilter =
    filters.subject !== "all" ||
    filters.className !== "all" ||
    filters.status !== "all" ||
    filters.dueRange !== "all";

  const handleShiftPeriod = (dir: -1 | 1) => {
    setAnchorDate((prev) => {
      const next = new Date(prev);
      if (displayMode === "month") {
        next.setMonth(next.getMonth() + dir);
      } else {
        next.setDate(next.getDate() + dir * 7);
      }
      return next;
    });
  };

  const handleExportIcs = () => {
    if (filteredItems.length === 0) {
      toast.warning(isEn ? "No matching assignments to export" : "当前筛选下暂无可导出的作业截止日程");
      return;
    }
    const payload: CalendarAssignmentEventInput[] = filteredItems.map((it) => ({
      id: it.id,
      titleZh: it.titleZh,
      titleEn: it.titleEn,
      subject: it.subject,
      className: it.className,
      dueAt: it.dueAt,
      statusLabel: isEn ? it.statusLabelEn : it.statusLabelZh,
    }));
    const ics = generateAssignmentsIcs(payload, {
      calendarName: calendarTitle,
      locale: isEn ? "en" : "zh-CN",
    });
    const filename = `trieduos-assignments-${role}-${toLocalDateKey(new Date())}.ics`;
    downloadIcsFile(filename, ics);
    toast.success(
      isEn
        ? `Exported ${filteredItems.length} assignment deadline(s) to .ics`
        : `已导出 ${filteredItems.length} 条作业截止日程（.ics）`,
    );
  };

  const periodLabel = useMemo(() => {
    if (displayMode === "month") {
      return isEn
        ? anchorDate.toLocaleDateString("en-US", { year: "numeric", month: "long" })
        : `${anchorDate.getFullYear()}年${anchorDate.getMonth() + 1}月`;
    }
    const start = weekDays[0];
    const end = weekDays[6];
    return `${start.getMonth() + 1}/${start.getDate()} - ${end.getMonth() + 1}/${end.getDate()}`;
  }, [anchorDate, displayMode, isEn, weekDays]);

  const weekdayHeaders = isEn ? WEEKDAY_HEADERS_EN : WEEKDAY_HEADERS_ZH;

  const formatDueClock = (iso: string) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
  };

  return (
    <Paper stock="paper" seed={`assignment-calendar-${role}`} className="space-y-4 p-4 sm:p-5">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <Tabs
            value={displayMode}
            onValueChange={(v) => setDisplayMode(v as CalendarDisplayMode)}
          >
            <TabsList>
              <TabsTrigger value="week">
                <CalendarDays className="mr-1.5 h-3.5 w-3.5" />
                {isEn ? "Week" : "周视图"}
              </TabsTrigger>
              <TabsTrigger value="month">
                <CalendarDays className="mr-1.5 h-3.5 w-3.5" />
                {isEn ? "Month" : "月视图"}
              </TabsTrigger>
              <TabsTrigger value="todo">
                <ListTodo className="mr-1.5 h-3.5 w-3.5" />
                {isEn ? "To-Do" : "待办清单"}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {displayMode !== "todo" && (
            <div className="flex items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleShiftPeriod(-1)}
                aria-label={isEn ? "Previous" : "上一周期"}
              >
                <ChevronLeft className="h-4 w-4" />
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setAnchorDate(new Date())}
              >
                {isEn ? "Today" : "今天"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => handleShiftPeriod(1)}
                aria-label={isEn ? "Next" : "下一周期"}
              >
                <ChevronRight className="h-4 w-4" />
              </Button>
              <span className="ml-2 text-sm font-medium text-ink">{periodLabel}</span>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <Badge variant="outline" className="text-xs">
            {isEn ? `${filteredItems.length} item(s)` : `共 ${filteredItems.length} 项`}
          </Badge>
          <Button type="button" variant="outline" size="sm" onClick={handleExportIcs}>
            <Download className="mr-1.5 h-3.5 w-3.5" />
            {isEn ? "Export .ics" : "导出 .ics"}
          </Button>
        </div>
      </div>

      {/* Multi-Dimensional Filters */}
      <div className="flex flex-wrap items-center gap-2 rounded-sm border border-line-soft bg-paper-soft/50 p-2.5">
        <span className="inline-flex items-center gap-1 text-xs font-medium text-ink-muted">
          <Filter className="h-3.5 w-3.5" />
          {isEn ? "Filters" : "筛选"}
        </span>

        <Select
          value={filters.subject}
          onValueChange={(v) => setFilters((prev) => ({ ...prev, subject: v }))}
        >
          <SelectTrigger className="h-8 w-[130px] text-xs">
            <SelectValue placeholder={isEn ? "Subject" : "全部学科"} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{isEn ? "All subjects" : "全部学科"}</SelectItem>
            {subjectOptions.map((subj) => (
              <SelectItem key={subj} value={subj}>
                {subj}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        {classOptions.length > 0 && (
          <Select
            value={filters.className}
            onValueChange={(v) => setFilters((prev) => ({ ...prev, className: v }))}
          >
            <SelectTrigger className="h-8 w-[140px] text-xs">
              <SelectValue placeholder={isEn ? "Class" : "全部班级"} />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{isEn ? "All classes" : "全部班级"}</SelectItem>
              {classOptions.map((cls) => (
                <SelectItem key={cls} value={cls}>
                  {cls}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        <Select
          value={filters.status}
          onValueChange={(v) => setFilters((prev) => ({ ...prev, status: v }))}
        >
          <SelectTrigger className="h-8 w-[130px] text-xs">
            <SelectValue placeholder={isEn ? "Status" : "提交状态"} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{isEn ? "All statuses" : "全部状态"}</SelectItem>
            {statusOptions.map((opt) => (
              <SelectItem key={opt.value} value={opt.value}>
                {opt.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={filters.dueRange}
          onValueChange={(v) => setFilters((prev) => ({ ...prev, dueRange: v as CalendarDueRange }))}
        >
          <SelectTrigger className="h-8 w-[140px] text-xs">
            <SelectValue placeholder={isEn ? "Due range" : "截止范围"} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{isEn ? "Any due date" : "全部截止时间"}</SelectItem>
            <SelectItem value="overdue">{isEn ? "Overdue" : "已逾期"}</SelectItem>
            <SelectItem value="today">{isEn ? "Due today" : "今日截止"}</SelectItem>
            <SelectItem value="next7d">{isEn ? "Next 7 days" : "未来 7 天"}</SelectItem>
            <SelectItem value="thisMonth">{isEn ? "This month" : "本月截止"}</SelectItem>
          </SelectContent>
        </Select>

        {hasActiveFilter && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 text-xs"
            onClick={() =>
              setFilters({ subject: "all", className: "all", status: "all", dueRange: "all" })
            }
          >
            <RotateCcw className="mr-1 h-3.5 w-3.5" />
            {isEn ? "Reset" : "重置"}
          </Button>
        )}
      </div>

      {/* Week View */}
      {displayMode === "week" && (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-7">
          {weekDays.map((day, idx) => {
            const key = toLocalDateKey(day);
            const isToday = key === todayKey;
            const dayItems = itemsByDateKey.get(key) ?? [];
            return (
              <div
                key={key}
                className={`min-h-[140px] rounded-sm border p-2.5 ${
                  isToday
                    ? "border-primary bg-primary/5"
                    : "border-line-soft bg-paper"
                }`}
              >
                <div className="mb-2 flex items-center justify-between border-b border-line-soft pb-1.5">
                  <span className="text-xs font-medium text-ink-muted">
                    {weekdayHeaders[idx]}
                  </span>
                  <span
                    className={`text-xs font-semibold ${
                      isToday ? "text-primary" : "text-ink"
                    }`}
                  >
                    {day.getMonth() + 1}/{day.getDate()}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {dayItems.length === 0 ? (
                    <p className="text-xs text-ink-muted/70">
                      {isEn ? "No deadlines" : "无截止"}
                    </p>
                  ) : (
                    dayItems.map((it) => (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => onSelectAssignment?.(it)}
                        className={`w-full rounded-sm border p-2 text-left transition-[border-color,transform] hover:border-primary active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1 ${
                          it.isOverdue
                            ? "border-destructive/40 bg-destructive/5"
                            : it.isCompleted
                              ? "border-emerald-600/30 bg-emerald-500/5"
                              : "border-line-soft bg-paper-soft/60"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="truncate text-xs font-medium text-ink">
                            {isEn && it.titleEn ? it.titleEn : it.titleZh}
                          </span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-ink-muted">
                          <span>{it.subject}</span>
                          <span>·</span>
                          <span>{formatDueClock(it.dueAt)}</span>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Month View */}
      {displayMode === "month" && (
        <div className="space-y-1">
          <div className="grid grid-cols-7 gap-1 text-center">
            {weekdayHeaders.map((h) => (
              <div key={h} className="py-1 text-xs font-medium text-ink-muted">
                {h}
              </div>
            ))}
          </div>
          <div className="grid grid-cols-7 gap-1">
            {monthCells.map(({ date, inCurrentMonth }) => {
              const key = toLocalDateKey(date);
              const isToday = key === todayKey;
              const dayItems = itemsByDateKey.get(key) ?? [];
              return (
                <div
                  key={key}
                  className={`min-h-[88px] rounded-sm border p-1.5 ${
                    isToday
                      ? "border-primary bg-primary/5"
                      : inCurrentMonth
                        ? "border-line-soft bg-paper"
                        : "border-line-soft/50 bg-paper-soft/30 opacity-60"
                  }`}
                >
                  <div className="mb-1 flex items-center justify-between">
                    <span
                      className={`text-xs font-medium ${
                        isToday ? "text-primary font-semibold" : "text-ink"
                      }`}
                    >
                      {date.getDate()}
                    </span>
                    {dayItems.length > 0 && (
                      <Badge variant="secondary" className="h-4 px-1 text-xs">
                        {dayItems.length}
                      </Badge>
                    )}
                  </div>
                  <div className="space-y-1">
                    {dayItems.slice(0, 2).map((it) => (
                      <button
                        key={it.id}
                        type="button"
                        onClick={() => onSelectAssignment?.(it)}
                        className="block w-full truncate rounded-sm border border-line-soft bg-paper-soft px-1.5 py-0.5 text-left text-xs text-ink transition-[border-color,transform] hover:border-primary active:scale-[0.98] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pencil-mark focus-visible:ring-offset-1"
                        title={`${it.subject} · ${isEn && it.titleEn ? it.titleEn : it.titleZh}`}
                      >
                        {isEn && it.titleEn ? it.titleEn : it.titleZh}
                      </button>
                    ))}
                    {dayItems.length > 2 && (
                      <p className="text-xs text-ink-muted">
                        +{dayItems.length - 2}
                      </p>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* To-Do List View */}
      {displayMode === "todo" && (
        <div className="space-y-2">
          {filteredItems.length === 0 ? (
            <Empty className="py-8">
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <ListTodo className="h-5 w-5" />
                </EmptyMedia>
                <EmptyTitle>{isEn ? "No matching deadlines" : "暂无符合筛选条件的作业"}</EmptyTitle>
                <EmptyDescription>
                  {isEn
                    ? "Adjust filters or switch to another time range."
                    : "可调整上方学科、班级、状态或截止时间筛选条件。"}
                </EmptyDescription>
              </EmptyHeader>
            </Empty>
          ) : (
            filteredItems.map((it) => (
              <div
                key={it.id}
                className="flex flex-wrap items-center justify-between gap-3 rounded-sm border border-line-soft bg-paper p-3 hover:border-primary/60"
              >
                <div className="min-w-0 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge variant="outline" className="text-xs">
                      {it.subject}
                    </Badge>
                    {it.className && (
                      <Badge variant="secondary" className="text-xs">
                        {it.className}
                      </Badge>
                    )}
                    <span className="text-sm font-medium text-ink">
                      {isEn && it.titleEn ? it.titleEn : it.titleZh}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-ink-muted">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3.5 w-3.5" />
                      {isEn ? "Due:" : "截止："}
                      {toLocalDateKey(new Date(it.dueAt))} {formatDueClock(it.dueAt)}
                    </span>
                    <Badge
                      variant={it.isOverdue ? "destructive" : it.isCompleted ? "secondary" : "outline"}
                      className="text-xs"
                    >
                      {isEn ? it.statusLabelEn : it.statusLabelZh}
                    </Badge>
                    {it.scoreLabel && <span className="font-medium text-ink">{it.scoreLabel}</span>}
                  </div>
                </div>
                {onSelectAssignment && (
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => onSelectAssignment(it)}
                  >
                    {isEn ? "Open" : "查看详情"}
                  </Button>
                )}
              </div>
            ))
          )}
        </div>
      )}
    </Paper>
  );
}
