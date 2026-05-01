import { useMemo, useState } from "react";
import {
  useGetMySchedule,
  useGetSession,
  useListPtoRequests,
  type PtoRequest,
  type UserSchedule,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { ChevronLeft, ChevronRight, Plus, Calendar as CalendarIcon, Clock, CalendarOff } from "lucide-react";
import { RequestTimeOffDialog } from "@/components/request-time-off-dialog";
import { useDateFormat } from "@/hooks/use-date-format";
import { formatDate as libFmtDate, formatTime as libFmtTime, DEFAULT_DATE_TIME_FORMAT } from "@/lib/date-format";
import { format as dateFnsFormat } from "date-fns";
import type { DateTimeFormatSettings } from "@/lib/date-format";

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

type DateKey = string; // YYYY-MM-DD

function toKey(d: Date): DateKey {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function startOfWeek(d: Date): Date {
  const out = new Date(d);
  out.setHours(0, 0, 0, 0);
  out.setDate(out.getDate() - out.getDay());
  return out;
}

function startOfMonth(d: Date): Date {
  const out = new Date(d.getFullYear(), d.getMonth(), 1);
  out.setHours(0, 0, 0, 0);
  return out;
}

function dateOnly(value: string): string {
  return value.length >= 10 ? value.slice(0, 10) : value;
}

function dayInRange(day: DateKey, start: string, end: string): boolean {
  const s = dateOnly(start);
  const e = dateOnly(end);
  return day >= s && day <= e;
}

function ptoForDay(day: DateKey, requests: PtoRequest[] | undefined) {
  return (requests ?? []).find((r) => dayInRange(day, r.startDate, r.endDate));
}

function fmtTime(time: string): string {
  // "HH:MM" → "9:00 AM"
  const [h, m] = time.split(":").map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  const ampm = h < 12 ? "AM" : "PM";
  return `${hour}:${String(m).padStart(2, "0")} ${ampm}`;
}

function statusColor(status: string): string {
  if (status === "Approved") return "bg-emerald-500/80 dark:bg-emerald-600/80";
  if (status === "Pending") return "bg-amber-400/80 dark:bg-amber-500/80";
  if (status === "Denied") return "bg-rose-400/80 dark:bg-rose-500/80";
  return "bg-slate-400";
}

function TodayView({ schedule, requests }: { schedule: UserSchedule; requests: PtoRequest[] | undefined }) {
  const { fmt } = useDateFormat();
  const now = new Date();
  const todayKey = toKey(now);
  const dow = now.getDay();
  const isWorkDay = schedule.daysOfWeek.includes(dow) && schedule.active;
  const pto = ptoForDay(todayKey, requests);

  const [sh, sm] = schedule.startTime.split(":").map(Number);
  const [eh, em] = schedule.endTime.split(":").map(Number);
  const startMin = sh * 60 + sm;
  const endMin = eh * 60 + em;
  const nowMin = now.getHours() * 60 + now.getMinutes();
  const totalSpan = Math.max(endMin - startMin, 1);
  const elapsedFrac = Math.min(Math.max((nowMin - startMin) / totalSpan, 0), 1);

  return (
    <Card data-testid="card-schedule-today">
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <CalendarIcon className="h-4 w-4" />
          {dateFnsFormat(now, "EEEE")} · {libFmtDate(now, fmt)}
          {pto && (
            <Badge variant="outline" className={`text-white ${statusColor(pto.status)}`} data-testid="badge-today-pto">
              {pto.status === "Approved" ? "Approved" : pto.status} {pto.type}
            </Badge>
          )}
          {!pto && isWorkDay && (
            <Badge variant="outline" data-testid="badge-today-working">Working day</Badge>
          )}
          {!pto && !isWorkDay && (
            <Badge variant="outline" data-testid="badge-today-off">Day off</Badge>
          )}
        </CardTitle>
        <CardDescription>
          {isWorkDay
            ? `Shift ${fmtTime(schedule.startTime)}–${fmtTime(schedule.endTime)} · ${Number(schedule.expectedDailyHours)}h expected · ${schedule.lunchMinutes}min lunch`
            : "Not scheduled to work today."}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isWorkDay ? (
          <div className="space-y-3">
            <div className="relative h-10 rounded-md bg-muted overflow-hidden border" data-testid="bar-today-shift">
              <div
                className="absolute top-0 bottom-0 left-0 bg-primary/20 dark:bg-primary/30"
                style={{ width: `${elapsedFrac * 100}%` }}
              />
              <div
                className="absolute top-0 bottom-0 w-0.5 bg-primary"
                style={{ left: `${elapsedFrac * 100}%` }}
                data-testid="bar-today-now"
              />
              <div className="absolute inset-0 flex items-center justify-between px-2 text-xs font-medium">
                <span>{fmtTime(schedule.startTime)}</span>
                <span className="flex items-center gap-1 text-muted-foreground">
                  <Clock className="h-3 w-3" />
                  {libFmtTime(now, fmt)}
                </span>
                <span>{fmtTime(schedule.endTime)}</span>
              </div>
            </div>
          </div>
        ) : (
          <div className="text-sm text-muted-foreground py-4 text-center">Enjoy your day off!</div>
        )}
      </CardContent>
    </Card>
  );
}

function WeekView({
  schedule,
  requests,
  anchor,
  setAnchor,
}: {
  schedule: UserSchedule;
  requests: PtoRequest[] | undefined;
  anchor: Date;
  setAnchor: (d: Date) => void;
}) {
  const { fmt } = useDateFormat();
  const start = startOfWeek(anchor);
  const days = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(start);
    d.setDate(d.getDate() + i);
    return d;
  });
  const todayKey = toKey(new Date());

  return (
    <Card data-testid="card-schedule-week">
      <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <CardTitle>Week of {libFmtDate(start, fmt)}</CardTitle>
          <CardDescription>Working days, hours, and any time off.</CardDescription>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="outline" onClick={() => setAnchor(new Date(anchor.getTime() - 7 * 86400000))} data-testid="button-week-prev">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button size="sm" variant="outline" onClick={() => setAnchor(new Date())} data-testid="button-week-today">
            Today
          </Button>
          <Button size="sm" variant="outline" onClick={() => setAnchor(new Date(anchor.getTime() + 7 * 86400000))} data-testid="button-week-next">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-7 gap-1 sm:gap-2">
          {days.map((d) => {
            const key = toKey(d);
            const dow = d.getDay();
            const isWork = schedule.daysOfWeek.includes(dow) && schedule.active;
            const pto = ptoForDay(key, requests);
            const isToday = key === todayKey;
            return (
              <div
                key={key}
                className={`rounded-md border p-1.5 sm:p-2 min-h-[88px] flex flex-col gap-1 ${isToday ? "ring-2 ring-primary" : ""}`}
                data-testid={`week-day-${key}`}
              >
                <div className="text-[10px] uppercase tracking-wide text-muted-foreground">{DAY_NAMES[dow]}</div>
                <div className="text-sm font-semibold">{d.getDate()}</div>
                {pto ? (
                  <div className={`mt-auto text-[10px] sm:text-xs text-white px-1.5 py-0.5 rounded ${statusColor(pto.status)}`} data-testid={`week-pto-${key}`}>
                    {pto.type}
                  </div>
                ) : isWork ? (
                  <div className="mt-auto text-[10px] sm:text-xs px-1.5 py-0.5 rounded bg-primary/15 text-primary truncate" data-testid={`week-shift-${key}`}>
                    {schedule.startTime}–{schedule.endTime}
                  </div>
                ) : (
                  <div className="mt-auto text-[10px] text-muted-foreground">Off</div>
                )}
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

function MonthView({
  schedule,
  requests,
  anchor,
  setAnchor,
}: {
  schedule: UserSchedule;
  requests: PtoRequest[] | undefined;
  anchor: Date;
  setAnchor: (d: Date) => void;
}) {
  const { fmt } = useDateFormat();
  const monthStart = startOfMonth(anchor);
  const gridStart = startOfWeek(monthStart);
  const cells = Array.from({ length: 42 }, (_, i) => {
    const d = new Date(gridStart);
    d.setDate(d.getDate() + i);
    return d;
  });
  const todayKey = toKey(new Date());
  const monthLabel = dateFnsFormat(anchor, "MMMM yyyy");

  return (
    <Card data-testid="card-schedule-month">
      <CardHeader className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <CardTitle>{monthLabel}</CardTitle>
          <CardDescription>Scheduled work-days and any time off.</CardDescription>
        </div>
        <div className="flex items-center gap-1">
          <Button size="sm" variant="outline" onClick={() => setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() - 1, 1))} data-testid="button-month-prev">
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <Button size="sm" variant="outline" onClick={() => setAnchor(new Date())} data-testid="button-month-today">
            Today
          </Button>
          <Button size="sm" variant="outline" onClick={() => setAnchor(new Date(anchor.getFullYear(), anchor.getMonth() + 1, 1))} data-testid="button-month-next">
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-7 gap-px text-[10px] uppercase tracking-wide text-muted-foreground mb-1">
          {DAY_NAMES.map((d) => <div key={d} className="px-1 py-0.5">{d}</div>)}
        </div>
        <div className="grid grid-cols-7 gap-px bg-border rounded-md overflow-hidden border">
          {cells.map((d) => {
            const key = toKey(d);
            const inMonth = d.getMonth() === anchor.getMonth();
            const dow = d.getDay();
            const isWork = schedule.daysOfWeek.includes(dow) && schedule.active;
            const pto = ptoForDay(key, requests);
            const isToday = key === todayKey;
            return (
              <div
                key={key}
                className={`bg-background min-h-[60px] p-1 text-xs flex flex-col ${inMonth ? "" : "opacity-40"} ${isToday ? "ring-2 ring-primary ring-inset" : ""}`}
                data-testid={`month-day-${key}`}
              >
                <div className="font-medium">{d.getDate()}</div>
                <div className="mt-auto flex flex-col gap-0.5">
                  {pto && (
                    <span className={`text-[9px] sm:text-[10px] text-white px-1 rounded truncate ${statusColor(pto.status)}`} data-testid={`month-pto-${key}`}>
                      {pto.type}
                    </span>
                  )}
                  {!pto && isWork && (
                    <span className="text-[9px] sm:text-[10px] px-1 rounded bg-primary/15 text-primary truncate">Work</span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
          <span className="flex items-center gap-1"><span className="inline-block h-3 w-3 rounded bg-primary/15" /> Scheduled work</span>
          <span className="flex items-center gap-1"><span className={`inline-block h-3 w-3 rounded ${statusColor("Approved")}`} /> Approved PTO</span>
          <span className="flex items-center gap-1"><span className={`inline-block h-3 w-3 rounded ${statusColor("Pending")}`} /> Pending PTO</span>
        </div>
      </CardContent>
    </Card>
  );
}

export default function SchedulePage() {
  const { data: schedule, isLoading: loadingSchedule } = useGetMySchedule();
  const { data: session } = useGetSession();
  const myUserId = session?.user.id ?? null;
  const { data: allRequests, isLoading: loadingRequests } = useListPtoRequests();
  const requests = useMemo(
    () => (myUserId ? (allRequests ?? []).filter((r) => r.userId === myUserId) : []),
    [allRequests, myUserId],
  );
  const [requestOpen, setRequestOpen] = useState(false);
  const [weekAnchor, setWeekAnchor] = useState<Date>(new Date());
  const [monthAnchor, setMonthAnchor] = useState<Date>(new Date());

  const myRequests = useMemo(() => requests ?? [], [requests]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold tracking-tight flex items-center gap-2">
            <CalendarIcon className="h-6 w-6" /> My Schedule
          </h1>
          <p className="text-sm text-muted-foreground mt-1">Your shift, with upcoming time off overlaid.</p>
        </div>
        <Button onClick={() => setRequestOpen(true)} data-testid="button-open-request-time-off">
          <Plus className="mr-2 h-4 w-4" /> Request Time Off
        </Button>
      </div>

      {(loadingSchedule || loadingRequests) && (
        <Card><CardContent className="p-6 text-sm text-muted-foreground">Loading…</CardContent></Card>
      )}

      {schedule && (
        <Tabs defaultValue="today">
          <TabsList>
            <TabsTrigger value="today" data-testid="tab-schedule-today">Today</TabsTrigger>
            <TabsTrigger value="week" data-testid="tab-schedule-week">Week</TabsTrigger>
            <TabsTrigger value="month" data-testid="tab-schedule-month">Month</TabsTrigger>
          </TabsList>
          <TabsContent value="today" className="mt-4">
            <TodayView schedule={schedule} requests={myRequests} />
          </TabsContent>
          <TabsContent value="week" className="mt-4">
            <WeekView schedule={schedule} requests={myRequests} anchor={weekAnchor} setAnchor={setWeekAnchor} />
          </TabsContent>
          <TabsContent value="month" className="mt-4">
            <MonthView schedule={schedule} requests={myRequests} anchor={monthAnchor} setAnchor={setMonthAnchor} />
          </TabsContent>
        </Tabs>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <CalendarOff className="h-4 w-4" /> Upcoming time off
          </CardTitle>
          <CardDescription>Pending and approved requests.</CardDescription>
        </CardHeader>
        <CardContent>
          {myRequests.length === 0 ? (
            <p className="text-sm text-muted-foreground">No requests yet.</p>
          ) : (
            <div className="border rounded-md divide-y">
              {myRequests.slice(0, 8).map((r) => (
                <div key={r.id} className="flex items-center justify-between p-3" data-testid={`row-schedule-pto-${r.id}`}>
                  <div className="min-w-0">
                    <div className="font-medium truncate">{r.type}</div>
                    <div className="text-xs text-muted-foreground">{dateOnly(r.startDate)} → {dateOnly(r.endDate)}</div>
                  </div>
                  <Badge variant="outline" className={`text-white ${statusColor(r.status)}`}>{r.status}</Badge>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      <RequestTimeOffDialog open={requestOpen} onOpenChange={setRequestOpen} />
    </div>
  );
}
