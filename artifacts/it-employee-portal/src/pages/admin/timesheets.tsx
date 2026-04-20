import { useState } from "react";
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
import { Pencil, Trash2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

function fmt(d: string | Date | null | undefined) {
  if (!d) return "—";
  return new Date(d as string).toLocaleString();
}

function toLocalInput(d: Date) {
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tz).toISOString().slice(0, 16);
}

export function AdminTimesheetsCard() {
  const { data: users } = useListUsers();
  const [userId, setUserId] = useState<string>("all");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [status, setStatus] = useState<string>("all");
  const { toast } = useToast();
  const qc = useQueryClient();

  const { data: rows, isLoading } = useListAdminTimesheets({
    userId: userId === "all" ? undefined : userId,
    from: from || undefined,
    to: to || undefined,
    status: status === "all" ? undefined : (status as "edited" | "auto_clock_out" | "missed"),
  });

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
      invalidateAll();
      setEditing(null);
      toast({ title: "Time entry updated", description: "Edit was logged for accountability." });
    } catch {
      toast({ title: "Could not update entry", variant: "destructive" });
    }
  };

  const handleDelete = async (e: TimeEntry) => {
    const inProgress = !e.clockOutAt;
    const range = `${fmt(e.clockInAt)} → ${e.clockOutAt ? fmt(e.clockOutAt) : "in progress"}`;
    if (!confirm(`Delete this time entry for ${e.userName}?\n\n${range}${inProgress ? "\n\n⚠ This entry is still in progress and the user is currently clocked in." : ""}\n\nThis cannot be undone.`)) return;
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

  return (
    <Card>
      <CardHeader>
        <CardTitle>All Timesheets</CardTitle>
        <CardDescription>Filter by employee, date range, and status. Edit or delete any entry; changes are logged.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 md:grid-cols-4">
          <div>
            <Label>Employee</Label>
            <Select value={userId} onValueChange={setUserId}>
              <SelectTrigger data-testid="select-user"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All employees</SelectItem>
                {users?.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>From</Label>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="input-from" />
          </div>
          <div>
            <Label>To</Label>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} data-testid="input-to" />
          </div>
          <div>
            <Label>Status</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger data-testid="select-status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="edited">Edited</SelectItem>
                <SelectItem value="auto_clock_out">Auto clock-out</SelectItem>
                <SelectItem value="missed">Missed clock-out</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="border rounded-md divide-y">
          {isLoading && <div className="p-3 text-sm text-muted-foreground">Loading...</div>}
          {!isLoading && (!rows || rows.length === 0) && (
            <div className="p-3 text-sm text-muted-foreground">No entries match the filters.</div>
          )}
          {rows?.map((e) => (
            <div key={e.id} className="flex items-center justify-between p-3 text-sm" data-testid={`row-admin-entry-${e.id}`}>
              <div className="flex-1 min-w-0">
                <div className="font-medium">{e.userName}</div>
                <div className="font-mono text-xs">
                  {fmt(e.clockInAt)} → {e.clockOutAt ? fmt(e.clockOutAt) : <span className="text-emerald-600">in progress</span>}
                </div>
                <div className="flex gap-2 mt-1">
                  {e.entryType === "auto_clock_out" && <Badge variant="destructive" className="text-xs">Auto</Badge>}
                  {e.edited && <Badge variant="secondary" className="text-xs">Edited</Badge>}
                  {e.editReason && <span className="text-xs text-muted-foreground italic">"{e.editReason}"</span>}
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span className="tabular-nums font-medium">{e.totalHours.toFixed(2)}h</span>
                {e.clockOutAt && (
                  <Button size="sm" variant="ghost" onClick={() => openEdit(e)} data-testid={`button-admin-edit-${e.id}`} title="Edit entry">
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="text-red-600 hover:text-red-700 hover:bg-red-50 dark:hover:bg-red-950"
                  onClick={() => handleDelete(e)}
                  data-testid={`button-admin-delete-${e.id}`}
                  title="Delete entry"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ))}
        </div>
      </CardContent>

      <Dialog open={!!editing} onOpenChange={(v) => !v && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit time entry</DialogTitle>
            <DialogDescription>
              {editing && <>For <strong>{editing.userName}</strong>. A reason is required and the change will be logged.</>}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div>
              <Label>Clock in</Label>
              <Input type="datetime-local" value={clockIn} onChange={(e) => setClockIn(e.target.value)} data-testid="input-admin-clock-in" />
            </div>
            <div>
              <Label>Clock out</Label>
              <Input type="datetime-local" value={clockOut} onChange={(e) => setClockOut(e.target.value)} data-testid="input-admin-clock-out" />
            </div>
            <div>
              <Label>Reason</Label>
              <Textarea value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why is this entry being edited?" data-testid="input-admin-reason" />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button onClick={submitEdit} disabled={editEntry.isPending} data-testid="button-admin-save-edit">Save with reason</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
