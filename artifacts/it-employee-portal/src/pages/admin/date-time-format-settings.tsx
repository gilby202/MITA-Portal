import { useState, useEffect } from "react";
import {
  useGetDateTimeFormat,
  useUpdateDateTimeFormat,
  getGetDateTimeFormatQueryKey,
  type DateTimeFormatSettings,
  DateTimeFormatSettingsWeekStartDay,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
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
import { useToast } from "@/hooks/use-toast";
import { Loader2, Save, Calendar } from "lucide-react";
import { formatDate, formatTime, formatDateTime } from "@/lib/date-format";

const DATE_PATTERN_OPTIONS: { value: string; label: string }[] = [
  { value: "MM/dd/yyyy", label: "MM/DD/YYYY  (e.g. 05/20/2026)" },
  { value: "dd/MM/yyyy", label: "DD/MM/YYYY  (e.g. 20/05/2026)" },
  { value: "yyyy-MM-dd", label: "YYYY-MM-DD  (e.g. 2026-05-20)" },
  { value: "MMM d, yyyy", label: "Mon D, YYYY  (e.g. May 20, 2026)" },
  { value: "MMMM d, yyyy", label: "Month D, YYYY  (e.g. May 20, 2026)" },
  { value: "d MMMM yyyy", label: "D Month YYYY  (e.g. 20 May 2026)" },
  { value: "EEE, MMM d, yyyy", label: "Day, Mon D, YYYY  (e.g. Wed, May 20, 2026)" },
];

const EXAMPLE_DATE = new Date(2026, 4, 20, 14, 5, 37);

export function DateTimeFormatSettingsCard() {
  const { data, isLoading } = useGetDateTimeFormat();
  const update = useUpdateDateTimeFormat();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [fmt, setFmt] = useState<DateTimeFormatSettings | null>(null);

  useEffect(() => {
    if (data) setFmt({ ...data });
  }, [data]);

  if (isLoading || !fmt) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground py-4">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading…
      </div>
    );
  }

  const dirty = data
    ? JSON.stringify(fmt) !== JSON.stringify(data)
    : false;

  const save = async () => {
    await update.mutateAsync({ data: fmt });
    await qc.invalidateQueries({ queryKey: getGetDateTimeFormatQueryKey() });
    toast({ title: "Date & time format saved" });
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Calendar className="h-5 w-5" />
          Date & Time Format
        </CardTitle>
        <CardDescription>
          Controls how dates and times are displayed everywhere in the portal — timesheets, activity log,
          tickets, assets, SOPs, notifications, and exports. Changes apply immediately for all users.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        <div className="grid sm:grid-cols-2 gap-4">
          <div className="space-y-1.5">
            <Label>Date format</Label>
            <Select
              value={fmt.datePattern}
              onValueChange={(v) => setFmt({ ...fmt, datePattern: v })}
            >
              <SelectTrigger data-testid="select-date-pattern">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {DATE_PATTERN_OPTIONS.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>
                    {opt.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-1.5">
            <Label>Time format</Label>
            <Select
              value={fmt.timeFormat}
              onValueChange={(v) => setFmt({ ...fmt, timeFormat: v as "12h" | "24h" })}
            >
              <SelectTrigger data-testid="select-time-format">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="12h">12-hour (e.g. 2:05 PM)</SelectItem>
                <SelectItem value="24h">24-hour (e.g. 14:05)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className="grid sm:grid-cols-2 gap-4">
          <div className="flex items-center justify-between rounded-lg border p-4">
            <div>
              <Label>Show seconds</Label>
              <p className="text-xs text-muted-foreground">
                Display seconds in all time displays (e.g. 2:05:37 PM)
              </p>
            </div>
            <Switch
              checked={fmt.showSeconds}
              onCheckedChange={(v) => setFmt({ ...fmt, showSeconds: v })}
              data-testid="switch-show-seconds"
            />
          </div>

          <div className="space-y-1.5">
            <Label>First day of week</Label>
            <Select
              value={String(fmt.weekStartDay)}
              onValueChange={(v) => setFmt({ ...fmt, weekStartDay: Number(v) as DateTimeFormatSettingsWeekStartDay })}
            >
              <SelectTrigger data-testid="select-week-start">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="0">Sunday</SelectItem>
                <SelectItem value="1">Monday</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              Also sets the week boundary in timesheets.
            </p>
          </div>
        </div>

        <div className="rounded-lg border bg-muted/30 p-4 space-y-2">
          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wider">Live Preview</p>
          <div className="grid sm:grid-cols-3 gap-3 text-sm">
            <div>
              <p className="text-xs text-muted-foreground mb-0.5">Date</p>
              <p className="font-medium font-mono">{formatDate(EXAMPLE_DATE, fmt)}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-0.5">Time</p>
              <p className="font-medium font-mono">{formatTime(EXAMPLE_DATE, fmt)}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground mb-0.5">Date + Time</p>
              <p className="font-medium font-mono">{formatDateTime(EXAMPLE_DATE, fmt)}</p>
            </div>
          </div>
          <p className="text-xs text-muted-foreground pt-1">
            Week starts on: <span className="font-medium">{fmt.weekStartDay === 0 ? "Sunday" : "Monday"}</span>
          </p>
        </div>

        <div className="flex justify-end">
          <Button
            onClick={save}
            disabled={!dirty || update.isPending}
            data-testid="button-save-date-time-format"
          >
            {update.isPending ? (
              <Loader2 className="h-4 w-4 mr-2 animate-spin" />
            ) : (
              <Save className="h-4 w-4 mr-2" />
            )}
            Save format
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
