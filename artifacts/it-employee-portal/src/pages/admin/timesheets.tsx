import { useEffect, useMemo, useState } from "react";
import {
  useListAdminTimesheets,
  useListUsers,
  useEditTimeEntry,
  useDeleteTimeEntry,
  getListAdminTimesheetsQueryKey,
  getGetMyTimesheetQueryKey,
  getGetTimeClockStatusQueryKey,
  type TimeEntry,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AlertCircle, Clock, Pencil, Search, Trash2, Users } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function ymd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function startOfDay(d: Date): Date {
  const x = new Date(d);
  x.setHours(0, 0, 0, 0);
  return x;
}

function fmtDateTime(d: string | Date | null | undefined): string {
  if (!d) return "—";
  return new Date(d as string).toLocaleString();
}

function fmtTime(d: string | Date): string {
  return new Date(d as string).toLocaleTimeString(undefined, {
    hour: "numeric",
    minute: "2-digit",
  });
}

function formatDayHeader(ymdStr: string): string {
  const [y, m, d] = ymdStr.split("-").map(Number);
  const date = new Date(y, m - 1, d);
  const today = ymd(new Date());
  const yesterday = ymd(new Date(Date.now() - 86_400_000));
  let prefix = "";
  if (ymdStr === today) prefix = "Today · ";
  else if (ymdStr === yesterday) prefix = "Yesterday · ";
  return (
    prefix +
    date.toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric" })
  );
}

function durationSince(d: Date, now: number): string {
  const ms = Math.max(0, now - d.getTime());
  const totalMin = Math.floor(ms / 60_000);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h === 0) return `${m}m`;
  return `${h}h ${m}m`;
}

function toLocalInput(d: Date): string {
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tz).toISOString().slice(0, 16);
}

type Preset = "today" | "this_week" | "last_week" | "last_14" | "this_month" | "custom";

const PRESET_OPTIONS: { value: Preset; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "this_week", label: "This week" },
  { value: "last_week", label: "Last week" },
  { value: "last_14", label: "Last 14 days" },
  { value: "this_month", label: "This month" },
  { value: "custom", label: "Custom" },
];

function presetRange(p: Preset, current: { from: string; to: string }): { from: string; to: string } {
  const today = startOfDay(new Date());
  switch (p) {
    case "today":
      return { from: ymd(today), to: ymd(today) };
    case "this_week": {
      // Week starts Monday.
      const day = today.getDay();
      const diff = day === 0 ? 6 : day - 1;
      const monday = new Date(today);
      monday.setDate(today.getDate() - diff);
      return { from: ymd(monday), to: ymd(today) };
    }
    case "last_week": {
      const day = today.getDay();
      const diff = day === 0 ? 6 : day - 1;
      const lastMonday = new Date(today);
      lastMonday.setDate(today.getDate() - diff - 7);
      const lastSunday = new Date(lastMonday);
      lastSunday.setDate(lastMonday.getDate() + 6);
      return { from: ymd(lastMonday), to: ymd(lastSunday) };
    }
    case "last_14": {
      const start = new Date(today);
      start.setDate(today.getDate() - 13);
      return { from: ymd(start), to: ymd(today) };
    }
    case "this_month": {
      const start = new Date(today.getFullYear(), today.getMonth(), 1);
      return { from: ymd(start), to: ymd(today) };
    }
    case "custom":
      return current;
  }
}

type StatusChip = "all" | "edited" | "auto_clock_out" | "missed" | "in_progress";

const STATUS_CHIPS: { value: StatusChip; label: string }[] = [
  { value: "all", label: "All" },
  { value: "in_progress", label: "In progress" },
  { value: "edited", label: "Edited" },
  { value: "auto_clock_out", label: "Auto clock-out" },
  { value: "missed", label: "Missed clock-out" },
];

// "Missed clock-out" matches the backend definition: an entry that is still
// open (no clockOutAt) AND was clocked in more than 24h ago.
function isMissed(e: TimeEntry, nowMs: number): boolean {
  if (e.clockOutAt) return false;
  return nowMs - new Date(e.clockInAt).getTime() > 86_400_000;
}

function entryMatchesStatus(e: TimeEntry, chip: StatusChip, nowMs: number): boolean {
  switch (chip) {
    case "all":
      return true;
    case "in_progress":
      return !e.clockOutAt;
    case "edited":
      return e.edited === true;
    case "auto_clock_out":
      return e.entryType === "auto_clock_out";
    case "missed":
      return isMissed(e, nowMs);
  }
}

function isFlagged(e: TimeEntry, nowMs: number): boolean {
  return (
    e.edited === true ||
    e.entryType === "auto_clock_out" ||
    isMissed(e, nowMs)
  );
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export function AdminTimesheetsCard() {
  const { data: users } = useListUsers();
  const [userId, setUserId] = useState<string>("all");
  const [nameSearch, setNameSearch] = useState<string>("");
  const [preset, setPreset] = useState<Preset>("this_week");
  const initialRange = useMemo(() => presetRange("this_week", { from: "", to: "" }), []);
  const [from, setFrom] = useState<string>(initialRange.from);
  const [to, setTo] = useState<string>(initialRange.to);
  const [statusChip, setStatusChip] = useState<StatusChip>("all");
  const { toast } = useToast();
  const qc = useQueryClient();

  // Tick once a minute so "clocked in for X" stays fresh.
  const [now, setNow] = useState<number>(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  // Main query: scoped to the manager's filters. Status is applied
  // client-side so the chip toggles don't refetch and the summary tiles can
  // see all entry types in the period.
  const {
    data: rows,
    isLoading,
    isError,
    refetch,
  } = useListAdminTimesheets({
    userId: userId === "all" ? undefined : userId,
    from: from || undefined,
    to: to || undefined,
  });

  // Live-clocked-in query: always today, all employees, so the panel reflects
  // "right now" even when the manager is reviewing a historical range. The
  // `now` tick recomputes today's key so the date rolls over at midnight, and
  // refetchInterval keeps membership fresh even if no other event invalidates
  // the query.
  const todayYmd = useMemo(() => ymd(startOfDay(new Date(now))), [now]);
  const { data: todayRows } = useListAdminTimesheets(
    { from: todayYmd, to: todayYmd },
    { query: { refetchInterval: 60_000, refetchOnWindowFocus: true } },
  );

  const liveClockedIn = useMemo(() => {
    if (!todayRows) return [];
    // Pick most recent open entry per user.
    const byUser = new Map<string, TimeEntry>();
    for (const e of todayRows) {
      if (e.clockOutAt) continue;
      const prev = byUser.get(e.userId);
      if (!prev || new Date(e.clockInAt).getTime() > new Date(prev.clockInAt).getTime()) {
        byUser.set(e.userId, e);
      }
    }
    return Array.from(byUser.values()).sort((a, b) => a.userName.localeCompare(b.userName));
  }, [todayRows]);

  // Apply employee-name search and status chip on the main rows.
  const filtered = useMemo(() => {
    if (!rows) return [];
    const search = nameSearch.trim().toLowerCase();
    return rows.filter((e) => {
      if (search && !e.userName.toLowerCase().includes(search)) return false;
      if (!entryMatchesStatus(e, statusChip, now)) return false;
      return true;
    });
  }, [rows, nameSearch, statusChip, now]);

  // Summary tiles operate on the full period data (after employee filters but
  // before the status chip) so they describe what's in the range, not what's
  // currently selected.
  const summary = useMemo(() => {
    if (!rows) {
      return {
        totalHours: 0,
        employees: 0,
        avgPerEmployee: 0,
        flagged: 0,
        flaggedEdited: 0,
        flaggedAuto: 0,
        flaggedMissed: 0,
      };
    }
    const search = nameSearch.trim().toLowerCase();
    const scoped = rows.filter((e) => !search || e.userName.toLowerCase().includes(search));
    const total = scoped.reduce((acc, e) => acc + (e.totalHours ?? 0), 0);
    const empSet = new Set(scoped.map((e) => e.userId));
    // Count UNIQUE flagged entries (auto_clock_out can also be edited; missed
    // overlaps with in-progress) so the tile total isn't double-counted.
    const flagged = scoped.filter((e) => isFlagged(e, now)).length;
    return {
      totalHours: total,
      employees: empSet.size,
      avgPerEmployee: empSet.size ? total / empSet.size : 0,
      flagged,
      flaggedEdited: scoped.filter((e) => e.edited === true).length,
      flaggedAuto: scoped.filter((e) => e.entryType === "auto_clock_out").length,
      flaggedMissed: scoped.filter((e) => isMissed(e, now)).length,
    };
  }, [rows, nameSearch, now]);

  // Group filtered rows by day (newest first), employee within day.
  const grouped = useMemo(() => {
    const map = new Map<string, TimeEntry[]>();
    for (const e of filtered) {
      const dayKey = ymd(new Date(e.clockInAt));
      const list = map.get(dayKey);
      if (list) list.push(e);
      else map.set(dayKey, [e]);
    }
    const days = Array.from(map.keys()).sort((a, b) => b.localeCompare(a));
    return days.map((d) => {
      const dayRows = map.get(d)!.slice().sort((a, b) => {
        const cmp = a.userName.localeCompare(b.userName);
        if (cmp) return cmp;
        return new Date(a.clockInAt).getTime() - new Date(b.clockInAt).getTime();
      });
      const subtotal = dayRows.reduce((acc, r) => acc + (r.totalHours ?? 0), 0);
      return { day: d, rows: dayRows, subtotal };
    });
  }, [filtered]);

  const totalFilteredHours = useMemo(
    () => filtered.reduce((acc, e) => acc + (e.totalHours ?? 0), 0),
    [filtered],
  );

  // ---------------------------------------------------------------------------
  // Mutations
  // ---------------------------------------------------------------------------

  const editEntry = useEditTimeEntry();
  const deleteEntry = useDeleteTimeEntry();
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const [clockIn, setClockIn] = useState("");
  const [clockOut, setClockOut] = useState("");
  const [reason, setReason] = useState("");

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: getListAdminTimesheetsQueryKey() });
    qc.invalidateQueries({ queryKey: getGetMyTimesheetQueryKey() });
    qc.invalidateQueries({ queryKey: getGetTimeClockStatusQueryKey() });
  };

  const openEdit = (e: TimeEntry) => {
    setEditing(e);
    setClockIn(toLocalInput(new Date(e.clockInAt)));
    setClockOut(e.clockOutAt ? toLocalInput(new Date(e.clockOutAt)) : "");
    setReason("");
  };

  const submitEdit = async () => {
    if (!editing) return;
    if (!reason.trim()) {
      toast({ title: "Reason required", variant: "destructive" });
      return;
    }
    try {
      await editEntry.mutateAsync({
        id: editing.id,
        data: {
          clockInAt: new Date(clockIn).toISOString(),
          clockOutAt: clockOut ? new Date(clockOut).toISOString() : null,
          reason: reason.trim(),
        } as never,
      });
      invalidateAll();
      setEditing(null);
      toast({ title: "Time entry updated", description: "Edit was logged for accountability." });
    } catch {
      toast({ title: "Could not update entry", variant: "destructive" });
    }
  };

  const handleDelete = async (e: TimeEntry) => {
    const inProgress = !e.clockOutAt;
    const range = `${fmtDateTime(e.clockInAt)} → ${e.clockOutAt ? fmtDateTime(e.clockOutAt) : "in progress"}`;
    if (
      !confirm(
        `Delete this time entry for ${e.userName}?\n\n${range}${inProgress ? "\n\n⚠ This entry is still in progress and the user is currently clocked in." : ""}\n\nThis cannot be undone.`,
      )
    )
      return;
    const why = prompt("Reason for deleting (required, will be logged):");
    if (!why || !why.trim()) {
      if (why !== null) toast({ title: "Reason required", variant: "destructive" });
      return;
    }
    try {
      await deleteEntry.mutateAsync({ id: e.id, data: { reason: why.trim() } });
      invalidateAll();
      toast({ title: "Time entry deleted", description: "The deletion was logged." });
    } catch {
      toast({ title: "Could not delete entry", variant: "destructive" });
    }
  };

  // ---------------------------------------------------------------------------
  // Filter handlers
  // ---------------------------------------------------------------------------

  const applyPreset = (p: Preset) => {
    setPreset(p);
    if (p !== "custom") {
      const r = presetRange(p, { from, to });
      setFrom(r.from);
      setTo(r.to);
    }
  };

  const resetFilters = () => {
    setUserId("all");
    setNameSearch("");
    setStatusChip("all");
    applyPreset("this_week");
  };

  const filtersAreNonDefault =
    userId !== "all" ||
    nameSearch.trim() !== "" ||
    statusChip !== "all" ||
    preset !== "this_week";

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  return (
    <Card>
      <CardHeader>
        <CardTitle>Time & Attendance</CardTitle>
        <CardDescription>
          See who's on the clock right now, scan the period at a glance, and edit or delete
          entries — every change is logged.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* --- Currently clocked in --------------------------------------- */}
        <section
          aria-labelledby="live-clocked-in-heading"
          data-testid="section-currently-clocked-in"
        >
          <div className="flex items-center justify-between mb-2">
            <h3
              id="live-clocked-in-heading"
              className="text-sm font-semibold flex items-center gap-2"
            >
              <span className="inline-flex h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
              Currently clocked in
            </h3>
            <span className="text-xs text-muted-foreground tabular-nums">
              {liveClockedIn.length} {liveClockedIn.length === 1 ? "person" : "people"}
            </span>
          </div>
          {liveClockedIn.length === 0 ? (
            <div className="text-sm text-muted-foreground border rounded-md p-3 bg-muted/30">
              No one is clocked in right now.
            </div>
          ) : (
            <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {liveClockedIn.map((e) => (
                <div
                  key={e.id}
                  className="border rounded-md p-3 bg-emerald-50/60 dark:bg-emerald-950/20 border-emerald-200 dark:border-emerald-900"
                  data-testid={`live-clocked-in-${e.userId}`}
                >
                  <div className="font-medium text-sm">{e.userName}</div>
                  <div className="text-xs text-muted-foreground mt-0.5">
                    Since {fmtTime(e.clockInAt)} ·{" "}
                    <span className="text-emerald-700 dark:text-emerald-400 font-medium">
                      {durationSince(new Date(e.clockInAt), now)}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        {/* --- Summary tiles ---------------------------------------------- */}
        <section aria-labelledby="summary-heading" data-testid="section-summary">
          <h3 id="summary-heading" className="sr-only">
            Period summary
          </h3>
          <div className="grid gap-2 grid-cols-2 lg:grid-cols-4">
            <SummaryTile
              icon={<Clock className="h-4 w-4" />}
              label="Total hours"
              value={`${summary.totalHours.toFixed(2)}h`}
              testid="tile-total-hours"
            />
            <SummaryTile
              icon={<Users className="h-4 w-4" />}
              label="Employees with activity"
              value={summary.employees.toString()}
              testid="tile-employees"
            />
            <SummaryTile
              icon={<Clock className="h-4 w-4" />}
              label="Avg hours / employee"
              value={`${summary.avgPerEmployee.toFixed(2)}h`}
              testid="tile-avg-hours"
            />
            <SummaryTile
              icon={<AlertCircle className="h-4 w-4" />}
              label="Flagged entries"
              value={summary.flagged.toString()}
              hint={
                <>
                  {summary.flaggedEdited} edited · {summary.flaggedAuto} auto · {summary.flaggedMissed} missed
                </>
              }
              testid="tile-flagged"
            />
          </div>
        </section>

        {/* --- Date presets ----------------------------------------------- */}
        <section aria-labelledby="period-heading" className="space-y-2">
          <h3 id="period-heading" className="text-sm font-semibold">
            Period
          </h3>
          <div className="flex flex-wrap gap-1.5" data-testid="preset-row">
            {PRESET_OPTIONS.map((opt) => (
              <Button
                key={opt.value}
                size="sm"
                variant={preset === opt.value ? "default" : "outline"}
                onClick={() => applyPreset(opt.value)}
                data-testid={`preset-${opt.value}`}
              >
                {opt.label}
              </Button>
            ))}
          </div>
          {/* Date inputs are always rendered (so testing tools can target them
              regardless of the active preset). Editing either input switches
              the preset to "Custom". */}
          <div className="grid gap-3 sm:grid-cols-2 max-w-md">
            <div>
              <Label>From</Label>
              <Input
                type="date"
                value={from}
                onChange={(e) => {
                  setFrom(e.target.value);
                  setPreset("custom");
                }}
                data-testid="input-from"
              />
            </div>
            <div>
              <Label>To</Label>
              <Input
                type="date"
                value={to}
                onChange={(e) => {
                  setTo(e.target.value);
                  setPreset("custom");
                }}
                data-testid="input-to"
              />
            </div>
          </div>
        </section>

        {/* --- Employee filter + name search ------------------------------ */}
        <section className="grid gap-3 md:grid-cols-2">
          <div>
            <Label>Employee</Label>
            <Select value={userId} onValueChange={setUserId}>
              <SelectTrigger data-testid="select-user">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All employees</SelectItem>
                {users?.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>Search by name</Label>
            <div className="relative">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-muted-foreground pointer-events-none" />
              <Input
                value={nameSearch}
                onChange={(e) => setNameSearch(e.target.value)}
                placeholder="Filter by employee name…"
                className="pl-8"
                data-testid="input-name-search"
              />
            </div>
          </div>
        </section>

        {/* --- Status chips ----------------------------------------------- */}
        <section aria-label="Status filter" data-testid="status-chip-row">
          <div className="flex flex-wrap gap-1.5">
            {STATUS_CHIPS.map((chip) => (
              <Button
                key={chip.value}
                size="sm"
                variant={statusChip === chip.value ? "default" : "outline"}
                onClick={() => setStatusChip(chip.value)}
                data-testid={`chip-status-${chip.value}`}
              >
                {chip.label}
              </Button>
            ))}
          </div>
        </section>

        {/* --- Entry list ------------------------------------------------- */}
        <section aria-label="Entries">
          {isLoading && (
            <div className="border rounded-md p-6 text-sm text-muted-foreground text-center">
              Loading entries…
            </div>
          )}
          {!isLoading && isError && (
            <div className="border rounded-md p-6 text-sm text-center bg-destructive/5 border-destructive/30">
              <div className="font-medium text-destructive mb-2">
                Couldn't load timesheet entries.
              </div>
              <Button size="sm" variant="outline" onClick={() => refetch()}>
                Try again
              </Button>
            </div>
          )}
          {!isLoading && !isError && grouped.length === 0 && (
            <div className="border rounded-md p-6 text-sm text-center space-y-3">
              <div className="text-muted-foreground">
                {filtersAreNonDefault
                  ? "No entries match your filters."
                  : "No timesheet entries yet for this period."}
              </div>
              {filtersAreNonDefault && (
                <Button size="sm" variant="outline" onClick={resetFilters}>
                  Reset filters
                </Button>
              )}
            </div>
          )}
          {!isLoading && !isError && grouped.length > 0 && (
            <div className="space-y-4">
              {grouped.map((g) => (
                <div
                  key={g.day}
                  className="border rounded-md overflow-hidden"
                  data-testid={`day-group-${g.day}`}
                >
                  <div className="flex items-center justify-between px-3 py-2 bg-muted/50 border-b">
                    <div className="text-sm font-semibold">{formatDayHeader(g.day)}</div>
                    <div className="text-xs text-muted-foreground tabular-nums">
                      {g.rows.length} {g.rows.length === 1 ? "entry" : "entries"} ·{" "}
                      <span className="font-medium">{g.subtotal.toFixed(2)}h</span>
                    </div>
                  </div>
                  <div className="divide-y">
                    {g.rows.map((e) => (
                      <EntryRow
                        key={e.id}
                        entry={e}
                        onEdit={openEdit}
                        onDelete={handleDelete}
                      />
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}

          {!isLoading && !isError && grouped.length > 0 && (
            <div
              className="sticky bottom-0 mt-3 border rounded-md px-3 py-2 bg-background/95 backdrop-blur flex items-center justify-between text-sm"
              data-testid="entries-footer-total"
            >
              <span className="text-muted-foreground">Total for filtered period</span>
              <span className="tabular-nums font-medium">
                {totalFilteredHours.toFixed(2)}h across {filtered.length}{" "}
                {filtered.length === 1 ? "entry" : "entries"}
              </span>
            </div>
          )}
        </section>
      </CardContent>

      <Dialog open={!!editing} onOpenChange={(v) => !v && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit time entry</DialogTitle>
            <DialogDescription>
              {editing && (
                <>
                  For <strong>{editing.userName}</strong>. A reason is required and the change
                  will be logged.
                </>
              )}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Clock in</Label>
              <Input
                type="datetime-local"
                value={clockIn}
                onChange={(e) => setClockIn(e.target.value)}
                data-testid="input-admin-clock-in"
              />
            </div>
            <div>
              <Label>Clock out</Label>
              <Input
                type="datetime-local"
                value={clockOut}
                onChange={(e) => setClockOut(e.target.value)}
                data-testid="input-admin-clock-out"
              />
            </div>
            <div>
              <Label>Reason</Label>
              <Textarea
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Why is this entry being edited?"
                data-testid="input-admin-reason"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>
              Cancel
            </Button>
            <Button
              onClick={submitEdit}
              disabled={editEntry.isPending}
              data-testid="button-admin-save-edit"
            >
              Save with reason
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

// ---------------------------------------------------------------------------
// Sub-components
// ---------------------------------------------------------------------------

function SummaryTile({
  icon,
  label,
  value,
  hint,
  testid,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: React.ReactNode;
  testid: string;
}) {
  return (
    <div className="border rounded-md p-3" data-testid={testid}>
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {icon}
        <span>{label}</span>
      </div>
      <div className="text-2xl font-semibold tabular-nums mt-1">{value}</div>
      {hint && <div className="text-[11px] text-muted-foreground mt-0.5">{hint}</div>}
    </div>
  );
}

function EntryRow({
  entry,
  onEdit,
  onDelete,
}: {
  entry: TimeEntry;
  onEdit: (e: TimeEntry) => void;
  onDelete: (e: TimeEntry) => void;
}) {
  const inProgress = !entry.clockOutAt;
  return (
    <div
      className={cn(
        // Mobile: stacked card. Desktop: grid columns aligned for scanning.
        "p-3 text-sm",
        "md:grid md:grid-cols-[minmax(0,1.4fr)_minmax(0,1.6fr)_auto_minmax(0,1.5fr)_auto] md:gap-3 md:items-center",
      )}
      data-testid={`row-admin-entry-${entry.id}`}
    >
      <div className="font-medium truncate">{entry.userName}</div>
      <div className="font-mono text-xs text-muted-foreground mt-1 md:mt-0">
        {fmtTime(entry.clockInAt)} →{" "}
        {entry.clockOutAt ? (
          fmtTime(entry.clockOutAt)
        ) : (
          <span className="text-emerald-600 font-semibold">in progress</span>
        )}
      </div>
      <div className="tabular-nums font-medium mt-1 md:mt-0 md:text-right md:w-16">
        {entry.totalHours.toFixed(2)}h
      </div>
      <div className="flex flex-wrap gap-1.5 mt-1 md:mt-0">
        {inProgress && (
          <Badge className="text-xs bg-emerald-600 hover:bg-emerald-600 text-white">
            In progress
          </Badge>
        )}
        {entry.entryType === "auto_clock_out" && (
          <Badge variant="destructive" className="text-xs">
            Auto
          </Badge>
        )}
        {entry.edited && (
          <Badge variant="secondary" className="text-xs">
            Edited
          </Badge>
        )}
        {entry.editReason && (
          <span className="text-xs text-muted-foreground italic truncate max-w-[16rem]">
            "{entry.editReason}"
          </span>
        )}
      </div>
      <div className="flex items-center gap-1 mt-2 md:mt-0 md:justify-end">
        {entry.clockOutAt && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => onEdit(entry)}
            data-testid={`button-admin-edit-${entry.id}`}
            title="Edit entry"
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        )}
        <Button
          size="sm"
          variant="ghost"
          className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950"
          onClick={() => onDelete(entry)}
          data-testid={`button-admin-delete-${entry.id}`}
          title="Delete entry"
        >
          <Trash2 className="h-3.5 w-3.5" />
        </Button>
      </div>
    </div>
  );
}
