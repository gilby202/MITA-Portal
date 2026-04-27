import { useState } from "react";
import {
  useListSchedules,
  useUpdateUserSchedule,
  getListSchedulesQueryKey,
  type UserSchedule,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { useToast } from "@/hooks/use-toast";
import { Pencil } from "lucide-react";

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function SchedulesCard() {
  const { data: schedules, isLoading } = useListSchedules();
  const update = useUpdateUserSchedule();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState<UserSchedule | null>(null);
  const [draft, setDraft] = useState<UserSchedule | null>(null);

  const open = (s: UserSchedule) => { setEditing(s); setDraft({ ...s, daysOfWeek: [...s.daysOfWeek] }); };

  const toggleDay = (i: number) => {
    if (!draft) return;
    const has = draft.daysOfWeek.includes(i);
    setDraft({ ...draft, daysOfWeek: has ? draft.daysOfWeek.filter((d) => d !== i) : [...draft.daysOfWeek, i].sort() });
  };

  const save = async () => {
    if (!draft) return;
    await update.mutateAsync({
      id: draft.userId,
      data: {
        daysOfWeek: draft.daysOfWeek,
        startTime: draft.startTime,
        endTime: draft.endTime,
        expectedDailyHours: Number(draft.expectedDailyHours),
        lunchMinutes: Number(draft.lunchMinutes),
        active: draft.active,
      },
    });
    qc.invalidateQueries({ queryKey: getListSchedulesQueryKey() });
    setEditing(null);
    toast({ title: "Schedule updated" });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Employee Schedules</CardTitle>
        <CardDescription>Working days, hours, and expected duration per user.</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading && <p className="text-sm text-muted-foreground">Loading...</p>}
        <div className="border rounded-md divide-y">
          {schedules?.map((s) => (
            <div key={s.userId} className="flex items-center justify-between gap-2 p-3" data-testid={`row-schedule-${s.userId}`}>
              <div className="flex-1 min-w-0">
                <div className="font-medium truncate">{s.userName}</div>
                <div className="text-xs text-muted-foreground break-words">
                  {DAYS.filter((_, i) => s.daysOfWeek.includes(i)).join(", ")} · {s.startTime}–{s.endTime} · {s.expectedDailyHours}h
                </div>
              </div>
              {!s.active && <Badge variant="outline" className="shrink-0">Inactive</Badge>}
              <Button size="sm" variant="ghost" className="shrink-0" onClick={() => open(s)} data-testid={`button-edit-schedule-${s.userId}`}>
                <Pencil className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>
      </CardContent>

      <Dialog open={!!editing} onOpenChange={(v) => !v && setEditing(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Edit schedule {editing && `· ${editing.userName}`}</DialogTitle>
            <DialogDescription>Set the working days and shift hours.</DialogDescription>
          </DialogHeader>
          {draft && (
            <div className="space-y-3">
              <div>
                <Label>Working days</Label>
                <div className="flex gap-2 mt-2">
                  {DAYS.map((d, i) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => toggleDay(i)}
                      className={`px-3 py-1.5 rounded-md text-sm border ${draft.daysOfWeek.includes(i) ? "bg-primary text-primary-foreground border-primary" : "bg-background"}`}
                      data-testid={`button-day-${i}`}
                    >
                      {d}
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <Label>Start time</Label>
                  <Input type="time" value={draft.startTime} onChange={(e) => setDraft({ ...draft, startTime: e.target.value })} />
                </div>
                <div>
                  <Label>End time</Label>
                  <Input type="time" value={draft.endTime} onChange={(e) => setDraft({ ...draft, endTime: e.target.value })} />
                </div>
                <div>
                  <Label>Expected daily hours</Label>
                  <Input type="number" step="0.5" min={0} value={draft.expectedDailyHours} onChange={(e) => setDraft({ ...draft, expectedDailyHours: Number(e.target.value) })} />
                </div>
                <div>
                  <Label>Lunch (minutes)</Label>
                  <Input type="number" min={0} value={draft.lunchMinutes} onChange={(e) => setDraft({ ...draft, lunchMinutes: Number(e.target.value) })} />
                </div>
              </div>
              <div className="flex items-center justify-between">
                <Label>Active</Label>
                <Switch checked={draft.active} onCheckedChange={(v) => setDraft({ ...draft, active: v })} />
              </div>
            </div>
          )}
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditing(null)}>Cancel</Button>
            <Button onClick={save} disabled={update.isPending} data-testid="button-save-schedule">Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}
