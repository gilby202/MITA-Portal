import { useEffect, useState } from "react";
import {
  useGetActivityMonitoringSettings,
  useUpdateActivityMonitoringSettings,
  getGetActivityMonitoringSettingsQueryKey,
  type ActivityMonitoringSettings,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { useToast } from "@/hooks/use-toast";

const INTERVAL_OPTIONS: ActivityMonitoringSettings["intervalMinutes"][] = [
  5, 10, 15, 30,
];

export function ActivityMonitoringSettingsCard() {
  const { data, isLoading } = useGetActivityMonitoringSettings();
  const update = useUpdateActivityMonitoringSettings();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [s, setS] = useState<ActivityMonitoringSettings | undefined>(data);

  useEffect(() => {
    if (data) setS(data);
  }, [data]);

  if (isLoading || !s) return null;

  const save = async () => {
    await update.mutateAsync({ data: s });
    qc.invalidateQueries({ queryKey: getGetActivityMonitoringSettingsQueryKey() });
    toast({ title: "Activity monitoring settings saved" });
  };

  const isDirty =
    !!data &&
    (data.enabled !== s.enabled ||
      data.intervalMinutes !== s.intervalMinutes ||
      data.retentionDays !== s.retentionDays);
  const showSaveButton = s.enabled || isDirty;

  return (
    <Card>
      <CardHeader>
        <CardTitle>Activity Screenshots</CardTitle>
        <CardDescription>
          When on, the portal periodically captures the page each clocked-in
          user is viewing. Captures only happen inside this browser tab — the
          screen, camera, and other apps are never accessed. Off by default.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex items-center justify-between">
          <div>
            <Label>Enable activity screenshots</Label>
            <p className="text-xs text-muted-foreground">
              When off, no captures are recorded for any user in this workspace.
            </p>
          </div>
          <Switch
            checked={s.enabled}
            onCheckedChange={(v) => setS({ ...s, enabled: v })}
            data-testid="switch-activity-monitoring-enabled"
          />
        </div>
        {s.enabled && (
          <>
        <div>
          <Label>Capture interval</Label>
          <p className="text-xs text-muted-foreground mb-1.5">
            How often a clocked-in user's portal page is rasterized.
          </p>
          <Select
            value={String(s.intervalMinutes)}
            onValueChange={(v) =>
              setS({
                ...s,
                intervalMinutes: Number(v) as ActivityMonitoringSettings["intervalMinutes"],
              })
            }
          >
            <SelectTrigger className="w-48" data-testid="select-activity-monitoring-interval">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {INTERVAL_OPTIONS.map((m) => (
                <SelectItem key={m} value={String(m)}>
                  Every {m} minutes
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <div className="flex items-center justify-between">
            <Label>Retention</Label>
            <span className="text-sm font-medium" data-testid="label-activity-monitoring-retention">
              {s.retentionDays} days
            </span>
          </div>
          <p className="text-xs text-muted-foreground mb-2">
            Screenshots older than this are deleted automatically each day.
          </p>
          <Slider
            min={7}
            max={90}
            step={1}
            value={[s.retentionDays]}
            onValueChange={([v]) => setS({ ...s, retentionDays: v })}
            data-testid="slider-activity-monitoring-retention"
          />
        </div>
          </>
        )}
        {showSaveButton && (
          <Button
            onClick={save}
            disabled={update.isPending}
            data-testid="button-save-activity-monitoring"
          >
            Save settings
          </Button>
        )}
      </CardContent>
    </Card>
  );
}
