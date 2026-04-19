import { useState } from "react";
import {
  useGetSession,
  useGetMySchedule,
  useGetMyTimesheet,
  useEditTimeEntry,
  getGetMyTimesheetQueryKey,
  getGetTimeClockStatusQueryKey,
  type TimeEntry as Entry,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { Clock, CalendarDays, Pencil } from "lucide-react";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

function formatDateTime(d: string | Date | null | undefined) {
  if (!d) return "—";
  const date = typeof d === "string" ? new Date(d) : d;
  return date.toLocaleString();
}

function formatHours(h: number) {
  const total = Math.max(0, Math.round(h * 60));
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return `${hh}h ${String(mm).padStart(2, "0")}m`;
}

export default function Profile() {
  const { data: session } = useGetSession();
  const isSuperAdmin = session?.user.role === "super_admin";
  const { data: schedule } = useGetMySchedule();
  const { data: timesheet, isLoading } = useGetMyTimesheet();
  const editEntry = useEditTimeEntry();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState<Entry | null>(null);
  const [clockIn, setClockIn] = useState("");
  const [clockOut, setClockOut] = useState("");
  const [reason, setReason] = useState("");

  const openEdit = (e: Entry) => {
    setEditing(e);
    const ci = new Date(e.clockInAt);
    const co = e.clockOutAt ? new Date(e.clockOutAt) : null;
    setClockIn(toLocalInput(ci));
    setClockOut(co ? toLocalInput(co) : "");
    setReason("");
  };

  const submit = async () => {
    if (!editing) return;
    if (!reason.trim()) { toast({ title: "Reason required", variant: "destructive" }); return; }
    try {
      await editEntry.mutateAsync({
        id: editing.id,
        data: {
          clockInAt: new Date(clockIn).toISOString(),
          clockOutAt: clockOut ? new Date(clockOut).toISOString() : null,
          reason: reason.trim(),
        } as never,
      });
      qc.invalidateQueries({ queryKey: getGetMyTimesheetQueryKey() });
      qc.invalidateQueries({ queryKey: getGetTimeClockStatusQueryKey() });
      setEditing(null);
      toast({ title: "Time entry updated", description: "Edit was logged for accountability." });
    } catch {
      toast({ title: "Could not update entry", variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold tracking-tight">My Profile</h1>
        <p className="text-sm text-muted-foreground">Schedule, hours, and time entries.</p>
      </div>

      <div className="grid gap-4 md:grid-cols-3">
        <Card>
          <CardHeader className="pb-2"><CardDescription>Today</CardDescription></CardHeader>
          <CardContent>
            <div className="text-3xl font-bold tabular-nums" data-testid="text-today-hours">
              {formatHours(timesheet?.todayHours ?? 0)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>This week</CardDescription></CardHeader>
          <CardContent>
            <div className="text-3xl font-bold tabular-nums" data-testid="text-week-hours">
              {formatHours(timesheet?.weekHours ?? 0)}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardDescription>Expected daily</CardDescription></CardHeader>
          <CardContent>
            <div className="text-3xl font-bold tabular-nums">
              {schedule?.expectedDailyHours ?? 8}h
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><CalendarDays className="h-4 w-4" /> My schedule</CardTitle>
          <CardDescription>Set by an admin. Contact them for changes.</CardDescription>
        </CardHeader>
        <CardContent>
          {schedule ? (
            <div className="grid gap-3 md:grid-cols-2">
              <div className="flex flex-wrap gap-2">
                {DAYS.map((d, i) => (
                  <Badge
                    key={d}
                    variant={schedule.daysOfWeek.includes(i) ? "default" : "outline"}
                    className={schedule.daysOfWeek.includes(i) ? "" : "opacity-50"}
                  >
                    {d}
                  </Badge>
                ))}
              </div>
              <div className="text-sm">
                <div><span className="text-muted-foreground">Hours:</span> {schedule.startTime} – {schedule.endTime}</div>
                <div><span className="text-muted-foreground">Lunch:</span> {schedule.lunchMinutes} min</div>
                <div><span className="text-muted-foreground">Status:</span> {schedule.active ? "Active" : "Inactive"}</div>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">No schedule assigned.</p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2"><Clock className="h-4 w-4" /> Weekly timesheet</CardTitle>
          <CardDescription>
            {timesheet ? `Week of ${timesheet.weekStart} → ${timesheet.weekEnd}` : "Loading..."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
          {timesheet && timesheet.days.every((d) => d.entries.length === 0) && (
            <p className="text-sm text-muted-foreground">No entries this week. Clock in to start tracking.</p>
          )}
          <div className="space-y-4">
            {timesheet?.days.map((day) => day.entries.length > 0 && (
              <div key={day.date}>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="font-semibold text-sm">
                    {DAYS[day.dayOfWeek]} · {day.date}
                  </h3>
                  <span className="text-sm tabular-nums text-muted-foreground">{formatHours(day.hours)}</span>
                </div>
                <div className="border rounded-md divide-y">
                  {day.entries.map((e) => (
                    <div key={e.id} className="flex items-center justify-between p-3 text-sm" data-testid={`row-entry-${e.id}`}>
                      <div className="flex-1 min-w-0">
                        <div className="font-mono">
                          {formatDateTime(e.clockInAt)} → {e.clockOutAt ? formatDateTime(e.clockOutAt) : <span className="text-emerald-600">in progress</span>}
                        </div>
                        <div className="flex gap-2 mt-1">
                          {e.entryType === "auto_clock_out" && (
                            <Badge variant="destructive" className="text-xs">Auto clock-out</Badge>
                          )}
                          {e.edited && (
                            <Badge variant="secondary" className="text-xs">Edited</Badge>
                          )}
                          {e.editReason && (
                            <span className="text-xs text-muted-foreground italic">"{e.editReason}"</span>
                          )}
                          {e.autoClockOutReason && (
                            <span className="text-xs text-muted-foreground italic">"{e.autoClockOutReason}"</span>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="tabular-nums font-medium">{formatHours(e.totalHours)}</span>
                        {e.clockOutAt && isSuperAdmin && (
                          <Button size="sm" variant="ghost" onClick={() => openEdit(e)} data-testid={`button-edit-${e.id}`}>
                            <Pencil className="h-3.5 w-3.5" />
                          </Button>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <Dialog open={!!editing} onOpenChange={(v) => !v && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit time entry</DialogTitle>
            <DialogDescription>A reason is required and the change will be logged.</DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Clock in</Label>
              <Input type="datetime-local" value={clockIn} onChange={(e) => setClockIn(e.target.value)} data-testid="input-clock-in" />
            </div>
            <div>
              <Label>Clock out</Label>
              <Input type="datetime-local" value={clockOut} onChange={(e) => setClockOut(e.target.value)} data-testid="input-clock-out" />
            </div>
            <div>
              <Label>Reason</Label>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why was this entry edited?" data-testid="input-reason" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button onClick={submit} disabled={editEntry.isPending} data-testid="button-save-edit">Save with reason</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {session && <p className="text-xs text-muted-foreground text-center">Signed in as {session.user.name} · {session.user.role}</p>}
    </div>
  );
}

function toLocalInput(d: Date) {
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tz).toISOString().slice(0, 16);
}
