import { useState, useRef, useEffect } from "react";
import {
  useGetSession,
  useGetMySchedule,
  useGetMyTimesheet,
  useGetTimeClockStatus,
  useEditTimeEntry,
  useDeleteTimeEntry,
  useListTickets,
  useExportUserReport,
  getGetMyTimesheetQueryKey,
  getGetTimeClockStatusQueryKey,
  type TimeEntry as Entry,
  type Ticket,
} from "@workspace/api-client-react";
import { Link } from "wouter";
import { formatDistanceToNow } from "date-fns";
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
import { Clock, CalendarDays, Pencil, Camera, Trash2, Loader2, Ticket as TicketIcon, Download } from "lucide-react";
import { UserAvatar } from "@/components/user-avatar";
import { customFetch } from "@workspace/api-client-react";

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

function formatHoursLive(h: number) {
  const total = Math.max(0, Math.floor(h * 3600));
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  return `${hh}h ${String(mm).padStart(2, "0")}m ${String(ss).padStart(2, "0")}s`;
}

function AvatarUpload({ name, avatarUrl, onUpdated }: { name: string; avatarUrl: string | null | undefined; onUpdated: () => void }) {
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);

  const handleFile = async (file: File) => {
    if (!file.type.startsWith("image/")) {
      toast({ title: "Images only", description: "Please select a JPG, PNG, GIF, or WebP file.", variant: "destructive" });
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      toast({ title: "File too large", description: "Please use an image under 5 MB.", variant: "destructive" });
      return;
    }

    setUploading(true);
    try {
      const urlRes = await fetch("/api/storage/uploads/request-url", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: file.name, size: file.size, contentType: file.type }),
      });
      if (!urlRes.ok) throw new Error("Failed to get upload URL");
      const { uploadURL, objectPath } = await urlRes.json();

      const putRes = await fetch(uploadURL, {
        method: "PUT",
        body: file,
        headers: { "Content-Type": file.type },
      });
      if (!putRes.ok) throw new Error("Failed to upload image");

      await customFetch("/api/profile/avatar", {
        method: "POST",
        body: JSON.stringify({ objectPath }),
      });

      onUpdated();
      toast({ title: "Profile photo updated" });
    } catch (err) {
      toast({ title: "Upload failed", description: err instanceof Error ? err.message : "Unknown error", variant: "destructive" });
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  };

  const handleRemove = async () => {
    setUploading(true);
    try {
      await customFetch("/api/profile/avatar", { method: "DELETE" });
      onUpdated();
      toast({ title: "Profile photo removed" });
    } catch {
      toast({ title: "Could not remove photo", variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  return (
    <div className="flex items-center gap-5">
      <div className="relative">
        <UserAvatar name={name} avatarUrl={avatarUrl} size="xl" />
        {uploading && (
          <div className="absolute inset-0 rounded-full bg-black/40 flex items-center justify-center">
            <Loader2 className="h-5 w-5 text-white animate-spin" />
          </div>
        )}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">{name}</p>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="outline"
            onClick={() => fileRef.current?.click()}
            disabled={uploading}
          >
            <Camera className="h-3.5 w-3.5 mr-1.5" />
            {avatarUrl ? "Change photo" : "Upload photo"}
          </Button>
          {avatarUrl && (
            <Button
              size="sm"
              variant="ghost"
              onClick={handleRemove}
              disabled={uploading}
              className="text-destructive hover:text-destructive"
            >
              <Trash2 className="h-3.5 w-3.5 mr-1.5" />
              Remove
            </Button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">JPG, PNG, GIF or WebP · max 5 MB</p>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) handleFile(file);
          }}
        />
      </div>
    </div>
  );
}

function useLiveHours() {
  const { data: status, dataUpdatedAt } = useGetTimeClockStatus({ query: { refetchInterval: 30_000 } });
  const [extraSeconds, setExtraSeconds] = useState(0);

  useEffect(() => {
    if (!status?.isClockedIn) { setExtraSeconds(0); return; }
    const tick = () => setExtraSeconds(Math.max(0, (Date.now() - dataUpdatedAt) / 1000));
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [status?.isClockedIn, dataUpdatedAt]);

  const todayHours = (status?.todayHours ?? 0) + extraSeconds / 3600;
  const weekHours = (status?.weekHours ?? 0) + extraSeconds / 3600;
  return { todayHours, weekHours, isClockedIn: status?.isClockedIn ?? false };
}

const TICKET_STATUS_GROUPS: { key: string; label: string; statuses: string[]; color: string }[] = [
  {
    key: "open",
    label: "Open",
    statuses: ["New", "Open"],
    color: "bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-400",
  },
  {
    key: "in_progress",
    label: "In Progress",
    statuses: ["In Progress"],
    color: "bg-indigo-100 text-indigo-700 border-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-400",
  },
  {
    key: "waiting",
    label: "Waiting",
    statuses: ["Waiting on Client", "Waiting on Vendor"],
    color: "bg-yellow-100 text-yellow-700 border-yellow-200 dark:bg-yellow-900/30 dark:text-yellow-400",
  },
];

const TICKET_PRIORITY_COLORS: Record<string, string> = {
  Critical: "bg-red-100 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-400",
  High: "bg-orange-100 text-orange-700 border-orange-200 dark:bg-orange-900/30 dark:text-orange-400",
  Medium: "bg-yellow-100 text-yellow-700 border-yellow-200 dark:bg-yellow-900/30 dark:text-yellow-400",
  Low: "bg-green-100 text-green-700 border-green-200 dark:bg-green-900/30 dark:text-green-400",
};

function MyTicketsCard({ tickets, isLoading }: { tickets: Ticket[] | undefined; isLoading: boolean }) {
  const active = (tickets ?? []).filter((t) =>
    TICKET_STATUS_GROUPS.some((g) => g.statuses.includes(t.status))
  );
  const totalActive = active.length;

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <TicketIcon className="h-4 w-4" /> My Tickets
        </CardTitle>
        <CardDescription>
          {isLoading
            ? "Loading..."
            : totalActive === 0
            ? "Tickets assigned to you will appear here."
            : `${totalActive} active ticket${totalActive === 1 ? "" : "s"} assigned to you.`}
        </CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <p className="text-sm text-muted-foreground">Loading...</p>
        ) : totalActive === 0 ? (
          <div className="text-center py-8 text-sm text-muted-foreground">
            <TicketIcon className="h-8 w-8 mx-auto mb-2 opacity-40" />
            <p className="font-medium">You have no open tickets</p>
            <p className="text-xs mt-1">When tickets are assigned to you, they'll show up here.</p>
          </div>
        ) : (
          <div className="space-y-5">
            {TICKET_STATUS_GROUPS.map((group) => {
              const rows = active.filter((t) => group.statuses.includes(t.status));
              if (rows.length === 0) return null;
              return (
                <div key={group.key} data-testid={`group-${group.key}`}>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-semibold text-sm flex items-center gap-2">
                      <span
                        className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${group.color}`}
                      >
                        {group.label}
                      </span>
                    </h3>
                    <span className="text-xs tabular-nums text-muted-foreground">
                      {rows.length}
                    </span>
                  </div>
                  <div className="border rounded-md divide-y">
                    {rows.map((t) => (
                      <Link key={t.id} href={`/tickets/${t.id}`}>
                        <div
                          className="flex items-center gap-3 p-3 text-sm hover:bg-muted/50 transition-colors cursor-pointer group"
                          data-testid={`row-my-ticket-${t.id}`}
                        >
                          <span className="text-xs font-mono text-muted-foreground w-14 flex-shrink-0 text-right hidden sm:block">
                            #{t.ticketNumber}
                          </span>
                          <div className="flex-1 min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-xs font-mono text-muted-foreground sm:hidden">
                                #{t.ticketNumber}
                              </span>
                              <span className="font-medium text-foreground group-hover:text-primary transition-colors truncate">
                                {t.title}
                              </span>
                              {t.priority && (
                                <span
                                  className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium border ${
                                    TICKET_PRIORITY_COLORS[t.priority] ?? ""
                                  }`}
                                >
                                  {t.priority}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground mt-0.5">
                              <span className="font-medium text-foreground/80">{t.clientName}</span>
                              {t.updatedAt && (
                                <>
                                  <span>·</span>
                                  <span className="flex items-center gap-1">
                                    <Clock className="h-3 w-3" />
                                    {formatDistanceToNow(new Date(t.updatedAt), { addSuffix: true })}
                                  </span>
                                </>
                              )}
                            </div>
                          </div>
                        </div>
                      </Link>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

export default function Profile() {
  const { data: session, refetch: refetchSession } = useGetSession();
  const isSuperAdmin = session?.user.role === "super_admin";
  const { data: schedule } = useGetMySchedule();
  const { data: timesheet, isLoading } = useGetMyTimesheet();
  const { todayHours: liveTodayHours, weekHours: liveWeekHours, isClockedIn } = useLiveHours();
  const { data: myTickets, isLoading: ticketsLoading } = useListTickets({ view: "mine" });
  const editEntry = useEditTimeEntry();
  const deleteEntry = useDeleteTimeEntry();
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

  const handleDelete = async (e: Entry) => {
    if (!isSuperAdmin) return;
    const inProgress = !e.clockOutAt;
    const range = `${formatDateTime(e.clockInAt)} → ${e.clockOutAt ? formatDateTime(e.clockOutAt) : "in progress"}`;
    if (!confirm(`Delete this time entry?\n\n${range}${inProgress ? "\n\n⚠ This entry is still in progress and the user is currently clocked in." : ""}\n\nThis cannot be undone.`)) return;
    const reason = prompt("Reason for deleting (required, will be logged):");
    if (!reason || !reason.trim()) {
      if (reason !== null) toast({ title: "Reason required", variant: "destructive" });
      return;
    }
    try {
      await deleteEntry.mutateAsync({ id: e.id, data: { reason: reason.trim() } });
      qc.invalidateQueries({ queryKey: getGetMyTimesheetQueryKey() });
      qc.invalidateQueries({ queryKey: getGetTimeClockStatusQueryKey() });
      toast({ title: "Time entry deleted", description: "The deletion was logged." });
    } catch {
      toast({ title: "Could not delete entry", variant: "destructive" });
    }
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

  const exportReport = useExportUserReport();
  const handleExportPdf = async () => {
    if (!session?.user.id) return;
    try {
      const blob = await exportReport.mutateAsync({ userId: session.user.id });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `profile_${session.user.name.replace(/[^A-Za-z0-9_-]+/g, "_")}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch {
      toast({ title: "Could not export PDF", variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">My Profile</h1>
          <p className="text-sm text-muted-foreground">Photo, schedule, hours, and time entries.</p>
        </div>
        <Button
          variant="outline"
          onClick={handleExportPdf}
          disabled={!session?.user.id || exportReport.isPending}
        >
          {exportReport.isPending ? (
            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
          ) : (
            <Download className="mr-2 h-4 w-4" />
          )}
          Export PDF
        </Button>
      </div>

      {session && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">Profile photo</CardTitle>
            <CardDescription>Your photo will appear wherever your name is shown across the portal.</CardDescription>
          </CardHeader>
          <CardContent>
            <AvatarUpload
              name={session.user.name}
              avatarUrl={(session.user as any).avatarUrl}
              onUpdated={() => refetchSession()}
            />
          </CardContent>
        </Card>
      )}

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Notifications</CardTitle>
          <CardDescription>Choose which alerts reach you, on which channels, and set quiet hours.</CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/notifications/preferences">
            <Button variant="outline" data-testid="link-profile-notification-preferences">Manage notification preferences</Button>
          </Link>
        </CardContent>
      </Card>

      <MyTicketsCard tickets={myTickets} isLoading={ticketsLoading} />

      <div className="grid gap-4 md:grid-cols-3">
        <Card className={isClockedIn ? "border-emerald-300 dark:border-emerald-700" : ""}>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-2">
              Today
              {isClockedIn && (
                <span className="flex items-center gap-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-900/30 px-1.5 py-0.5 rounded-full">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" /> LIVE
                </span>
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold tabular-nums" data-testid="text-today-hours">
              {isClockedIn ? formatHoursLive(liveTodayHours) : formatHours(liveTodayHours)}
            </div>
            {isClockedIn && (
              <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-1">Clocked in — counting now</p>
            )}
          </CardContent>
        </Card>
        <Card className={isClockedIn ? "border-emerald-300 dark:border-emerald-700" : ""}>
          <CardHeader className="pb-2">
            <CardDescription className="flex items-center gap-2">
              This week
              {isClockedIn && (
                <span className="flex items-center gap-1 text-[10px] font-semibold text-emerald-600 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-900/30 px-1.5 py-0.5 rounded-full">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" /> LIVE
                </span>
              )}
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="text-3xl font-bold tabular-nums" data-testid="text-week-hours">
              {isClockedIn ? formatHoursLive(liveWeekHours) : formatHours(liveWeekHours)}
            </div>
            {isClockedIn && (
              <p className="text-xs text-emerald-600 dark:text-emerald-400 mt-1">Updating every second</p>
            )}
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
                        {isSuperAdmin && (
                          <>
                            {e.clockOutAt && (
                              <Button size="sm" variant="ghost" onClick={() => openEdit(e)} data-testid={`button-edit-${e.id}`}>
                                <Pencil className="h-3.5 w-3.5" />
                              </Button>
                            )}
                            <Button
                              size="sm"
                              variant="ghost"
                              className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950"
                              onClick={() => handleDelete(e)}
                              data-testid={`button-delete-${e.id}`}
                              title="Delete entry"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </>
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
