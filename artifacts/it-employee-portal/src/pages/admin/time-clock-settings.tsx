import { useEffect, useState } from "react";
import {
  useGetTimeClockSettings,
  useUpdateTimeClockSettings,
  getGetTimeClockSettingsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";

export function TimeClockSettingsCard() {
  const { data, isLoading } = useGetTimeClockSettings();
  const update = useUpdateTimeClockSettings();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [s, setS] = useState(data);

  useEffect(() => { if (data) setS(data); }, [data]);

  if (isLoading || !s) return null;

  const save = async () => {
    await update.mutateAsync({ data: s });
    qc.invalidateQueries({ queryKey: getGetTimeClockSettingsQueryKey() });
    toast({ title: "Settings saved" });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Time Clock Settings</CardTitle>
        <CardDescription>Activity check rules and schedule reminder banner.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between">
          <div>
            <Label>Activity checks enabled</Label>
            <p className="text-xs text-muted-foreground">Prompt users while clocked in.</p>
          </div>
          <Switch checked={s.activityChecksEnabled} onCheckedChange={(v) => setS({ ...s, activityChecksEnabled: v })} data-testid="switch-activity-checks" />
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Label>Interval (minutes)</Label>
            <Input type="number" min={1} value={s.intervalMinutes} onChange={(e) => setS({ ...s, intervalMinutes: Number(e.target.value) })} data-testid="input-interval" />
          </div>
          <div>
            <Label>Response window (seconds)</Label>
            <Input type="number" min={5} value={s.responseSeconds} onChange={(e) => setS({ ...s, responseSeconds: Number(e.target.value) })} data-testid="input-response" />
          </div>
        </div>
        <hr />
        <div>
          <Label>Session inactivity timeout (minutes)</Label>
          <p className="text-xs text-muted-foreground mb-1.5">Users with no activity for this duration will be automatically signed out. Also controls the "Online" indicator in the user directory.</p>
          <Input type="number" min={5} max={480} className="w-40" value={s.sessionTimeoutMinutes} onChange={(e) => setS({ ...s, sessionTimeoutMinutes: Number(e.target.value) })} data-testid="input-session-timeout" />
        </div>
        <hr />
        <div>
          <Label className="text-base font-semibold">User Directory Activity Timers</Label>
          <p className="text-xs text-muted-foreground mt-0.5 mb-3">Controls status badges and live timers shown on the Team page.</p>
          <div className="flex items-center justify-between mb-3">
            <div>
              <Label>Show activity timers in directory</Label>
              <p className="text-xs text-muted-foreground">Display session duration and inactivity timers for each user.</p>
            </div>
            <Switch checked={s.showActivityTimers} onCheckedChange={(v) => setS({ ...s, showActivityTimers: v })} data-testid="switch-show-timers" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label>Idle threshold (minutes)</Label>
              <p className="text-xs text-muted-foreground mb-1">No interaction for this long = Idle badge.</p>
              <Input type="number" min={1} max={60} value={s.idleThresholdMinutes} onChange={(e) => setS({ ...s, idleThresholdMinutes: Number(e.target.value) })} data-testid="input-idle-threshold" />
            </div>
            <div>
              <Label>Inactive threshold (minutes)</Label>
              <p className="text-xs text-muted-foreground mb-1">No interaction for this long = Inactive badge.</p>
              <Input type="number" min={1} max={120} value={s.inactiveThresholdMinutes} onChange={(e) => setS({ ...s, inactiveThresholdMinutes: Number(e.target.value) })} data-testid="input-inactive-threshold" />
            </div>
          </div>
        </div>
        <div className="flex items-center justify-between">
          <div>
            <Label>Auto clock-out on failed check</Label>
            <p className="text-xs text-muted-foreground">End the shift if no response.</p>
          </div>
          <Switch checked={s.autoClockOutOnFail} onCheckedChange={(v) => setS({ ...s, autoClockOutOnFail: v })} data-testid="switch-auto-out" />
        </div>
        <div>
          <Label>Prompt text</Label>
          <Textarea value={s.promptText} onChange={(e) => setS({ ...s, promptText: e.target.value })} data-testid="input-prompt-text" />
        </div>
        <hr />
        <div className="flex items-center justify-between">
          <div>
            <Label>Schedule reminder banner</Label>
            <p className="text-xs text-muted-foreground">Show a warning when scheduled but not clocked in.</p>
          </div>
          <Switch checked={s.bannerEnabled} onCheckedChange={(v) => setS({ ...s, bannerEnabled: v })} data-testid="switch-banner" />
        </div>
        <div>
          <Label>Banner text</Label>
          <Textarea value={s.bannerText} onChange={(e) => setS({ ...s, bannerText: e.target.value })} data-testid="input-banner-text" />
        </div>
        <Button onClick={save} disabled={update.isPending} data-testid="button-save-settings">Save settings</Button>
      </CardContent>
    </Card>
  );
}
