import { useState, useEffect, useMemo, useRef } from "react";
import { useDateFormat } from "@/hooks/use-date-format";
import { useCanPermission } from "@/hooks/use-can-permission";
import {
  formatDate as fmtDateUtil,
  DEFAULT_DATE_TIME_FORMAT,
  type DateTimeFormatSettings,
} from "@/lib/date-format";
import { useRoute, Link } from "wouter";
import { useQuery, useMutation, useQueryClient, useInfiniteQuery } from "@tanstack/react-query";
import { formatDistanceToNow, format as dateFnsFormat } from "date-fns";
import {
  useGetSession,
  getGetSessionQueryKey,
  useGetUserPublicProfile,
  getGetUserPublicProfileQueryKey,
  customFetch,
  useGetMySchedule,
  useGetMyTimesheet,
  useGetTimeClockStatus,
  useEditTimeEntry,
  useDeleteTimeEntry,
  useListTickets,
  getGetMyTimesheetQueryKey,
  getGetTimeClockStatusQueryKey,
  type PublicProfile,
  type ProfileAuditEntry,
  type ProfileActivityPage,
  type ProfileActivityItem,
  type ProfileActivityType,
  type ProfileTrendsResponse,
  type ProfileTrendMetric,
  type TimeEntry,
  type Ticket,
} from "@workspace/api-client-react";
import { ScreenshotsTab } from "@/components/activity-screenshots-tab";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MentionInput } from "@/components/mention-input";
import { MentionText } from "@/components/mention-text";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import { UserAvatar } from "@/components/user-avatar";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Pencil, Save, X, Eye, EyeOff, Mail, Phone, Briefcase, Building2, Globe, History, Shield, Ticket as TicketIcon, Timer, Clock, ListChecks, Activity as ActivityIcon, BarChart3, Filter, ChevronDown, Award, Plus, Minus, MoreVertical, Medal, Crown, Zap, Flame, Star, ShieldCheck, Boxes, FileText, Wrench, KeyRound, Users as UsersIcon, Camera, Download, Trash2, Bell, CalendarDays, Briefcase as WorkIcon } from "lucide-react";

const BADGE_ICON_MAP: Record<string, React.ComponentType<{ className?: string }>> = {
  award: Award,
  medal: Medal,
  crown: Crown,
  zap: Zap,
  flame: Flame,
  star: Star,
  "shield-check": ShieldCheck,
  shield: Shield,
  boxes: Boxes,
  "file-text": FileText,
  wrench: Wrench,
  "key-round": KeyRound,
  users: UsersIcon,
};

function BadgeIcon({ icon, className }: { icon: string; className?: string }) {
  const Cmp = BADGE_ICON_MAP[icon] ?? Award;
  return <Cmp className={className} />;
}
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ResponsiveContainer,
  LineChart,
  Line,
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip as RechartsTooltip,
} from "recharts";

// ─── ExportReportDialog ──────────────────────────────────────────────────────

type ReportType =
  | "summary"
  | "time_attendance"
  | "tickets"
  | "tasks"
  | "assets"
  | "badges"
  | "full";

const REPORT_TYPE_OPTIONS: {
  value: ReportType;
  label: string;
  description: string;
  needsDateRange: boolean;
}[] = [
  {
    value: "summary",
    label: "Profile Summary",
    description: "Name, role, bio, skills, contact info, and performance stats.",
    needsDateRange: false,
  },
  {
    value: "time_attendance",
    label: "Time & Attendance",
    description: "Clock-in/out records for the selected date range.",
    needsDateRange: true,
  },
  {
    value: "tickets",
    label: "Ticket History",
    description: "Support tickets assigned during the selected date range.",
    needsDateRange: true,
  },
  {
    value: "tasks",
    label: "Task History",
    description: "Tasks assigned during the selected date range.",
    needsDateRange: true,
  },
  {
    value: "assets",
    label: "Assigned Assets",
    description: "Currently assigned hardware and equipment.",
    needsDateRange: false,
  },
  {
    value: "badges",
    label: "Badge Collection",
    description: "All earned badges and achievements.",
    needsDateRange: false,
  },
  {
    value: "full",
    label: "Full Report",
    description: "All sections combined — profile, time, tickets, tasks, assets, and badges.",
    needsDateRange: true,
  },
];

function defaultDateFrom() {
  return new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
function defaultDateTo() {
  return new Date().toISOString().slice(0, 10);
}

// ────────────────────────────────────────────────────────────────────────
// Scheduled monthly reports (Task #133)
// ────────────────────────────────────────────────────────────────────────

type ReportSchedule = {
  id: string;
  ownerId: string;
  ownerName: string | null;
  scope: "user" | "team";
  targetUserId: string | null;
  targetUserName: string | null;
  reportType: ReportType;
  includeTime: boolean;
  includeTickets: boolean;
  includeTasks: boolean;
  includeAssets: boolean;
  includeBadges: boolean;
  includeManagerNotes: boolean;
  delivery: "store" | "email";
  recipientEmail: string | null;
  cadence: string;
  dayOfMonth: number;
  timeOfDay: string;
  active: boolean;
  label: string;
  lastRunAt: string | null;
  nextRunAt: string | null;
};

type ScheduledReportRun = {
  id: string;
  scheduleId: string;
  targetUserId: string;
  reportType: ReportType;
  filename: string;
  fileSize: number;
  delivery: "store" | "email";
  deliveredTo: string | null;
  status: "success" | "failed";
  errorMessage: string | null;
  generatedAt: string;
  scheduleLabel: string | null;
};

function ScheduleReportDialog({
  open,
  onOpenChange,
  userId,
  targetName,
  targetEmail,
  allowTeamScope,
  onCreated,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  userId: string;
  targetName: string;
  targetEmail: string | null;
  allowTeamScope: boolean;
  onCreated: () => void;
}) {
  const [scope, setScope] = useState<"user" | "team">("user");
  const [reportType, setReportType] = useState<ReportType>("full");
  const [includeTime, setIncludeTime] = useState(true);
  const [includeTickets, setIncludeTickets] = useState(true);
  const [includeTasks, setIncludeTasks] = useState(true);
  const [includeAssets, setIncludeAssets] = useState(true);
  const [includeBadges, setIncludeBadges] = useState(true);
  const [includeManagerNotes, setIncludeManagerNotes] = useState(false);
  const [delivery, setDelivery] = useState<"store" | "email">("store");
  const [recipientEmail, setRecipientEmail] = useState(targetEmail ?? "");
  const [dayOfMonth, setDayOfMonth] = useState<number>(1);
  const [timeOfDay, setTimeOfDay] = useState<string>("06:00");
  const [label, setLabel] = useState<string>("");
  const [saving, setSaving] = useState(false);
  const { toast } = useToast();

  useEffect(() => { if (open) setRecipientEmail(targetEmail ?? ""); }, [open, targetEmail]);

  const handleSubmit = async () => {
    setSaving(true);
    try {
      const body: Record<string, unknown> = {
        scope,
        targetUserId: scope === "user" ? userId : null,
        reportType,
        includeTime, includeTickets, includeTasks, includeAssets, includeBadges,
        includeManagerNotes,
        delivery,
        recipientEmail: delivery === "email" ? recipientEmail : null,
        dayOfMonth,
        timeOfDay,
        label,
        active: true,
      };
      const resp = await fetch(`/api/report-schedules`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ message: "Unknown error" }));
        throw new Error((err as { message?: string }).message ?? `HTTP ${resp.status}`);
      }
      onCreated();
      onOpenChange(false);
      toast({
        title: "Schedule created",
        description: scope === "team"
          ? `Monthly ${reportType} report for your team`
          : `Monthly ${reportType} report for ${targetName}`,
      });
    } catch (err) {
      toast({
        title: "Failed to create schedule",
        description: err instanceof Error ? err.message : "Unknown error",
        variant: "destructive",
      });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !saving && onOpenChange(v)}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Schedule monthly report</DialogTitle>
          <DialogDescription>
            Automatically generate a PDF report for {targetName} every month.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {allowTeamScope && (
            <div className="space-y-1.5">
              <Label>Scope</Label>
              <Select value={scope} onValueChange={(v) => setScope(v as "user" | "team")}>
                <SelectTrigger data-testid="select-schedule-scope"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="user">Just {targetName}</SelectItem>
                  <SelectItem value="team">My entire team (all direct reports)</SelectItem>
                </SelectContent>
              </Select>
              {scope === "team" && (
                <p className="text-xs text-muted-foreground">
                  Generates one PDF per active direct report each month.
                </p>
              )}
            </div>
          )}
          <div className="space-y-1.5">
            <Label>Report type</Label>
            <Select value={reportType} onValueChange={(v) => setReportType(v as ReportType)}>
              <SelectTrigger data-testid="select-schedule-report-type"><SelectValue /></SelectTrigger>
              <SelectContent>
                {REPORT_TYPE_OPTIONS.map((o) => (
                  <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {reportType === "full" && (
            <div className="grid grid-cols-2 gap-2 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={includeTime} onChange={(e) => setIncludeTime(e.target.checked)} /> Time entries</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={includeTickets} onChange={(e) => setIncludeTickets(e.target.checked)} /> Tickets</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={includeTasks} onChange={(e) => setIncludeTasks(e.target.checked)} /> Tasks</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={includeAssets} onChange={(e) => setIncludeAssets(e.target.checked)} /> Assets</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={includeBadges} onChange={(e) => setIncludeBadges(e.target.checked)} /> Badges</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={includeManagerNotes} onChange={(e) => setIncludeManagerNotes(e.target.checked)} /> Manager notes</label>
            </div>
          )}
          <div className="grid grid-cols-2 gap-2">
            <div className="space-y-1.5">
              <Label>Day of month</Label>
              <Input type="number" min={1} max={28} value={dayOfMonth} onChange={(e) => setDayOfMonth(Math.min(28, Math.max(1, Number(e.target.value) || 1)))} data-testid="input-schedule-day" />
            </div>
            <div className="space-y-1.5">
              <Label>Time (HH:MM)</Label>
              <Input value={timeOfDay} onChange={(e) => setTimeOfDay(e.target.value)} placeholder="06:00" data-testid="input-schedule-time" />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label>Delivery</Label>
            <Select value={delivery} onValueChange={(v) => setDelivery(v as "store" | "email")}>
              <SelectTrigger data-testid="select-schedule-delivery"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="store">Store on profile</SelectItem>
                <SelectItem value="email">Email PDF attachment</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {delivery === "email" && (
            <div className="space-y-1.5">
              <Label>Recipient email</Label>
              <Input value={recipientEmail} onChange={(e) => setRecipientEmail(e.target.value)} placeholder="manager@example.com" data-testid="input-schedule-recipient" />
            </div>
          )}
          <div className="space-y-1.5">
            <Label>Label (optional)</Label>
            <Input value={label} onChange={(e) => setLabel(e.target.value)} placeholder="e.g. Monthly performance review" data-testid="input-schedule-label" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} disabled={saving}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={saving} data-testid="button-create-schedule">
            {saving && <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />}
            Create schedule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function ScheduledReportsCard({
  userId,
  targetName,
  targetEmail,
  canManage,
  allowTeamScope,
  viewerId,
}: {
  userId: string;
  targetName: string;
  targetEmail: string | null;
  canManage: boolean;
  allowTeamScope: boolean;
  viewerId: string;
}) {
  const { toast } = useToast();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [schedules, setSchedules] = useState<ReportSchedule[]>([]);
  const [runs, setRuns] = useState<ScheduledReportRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  const refresh = async () => {
    setLoading(true);
    try {
      const [schedRes, runsRes] = await Promise.all([
        canManage
          ? fetch(`/api/report-schedules`, { credentials: "include" })
          : Promise.resolve(null),
        fetch(`/api/users/${userId}/scheduled-reports`, { credentials: "include" }),
      ]);
      if (schedRes && schedRes.ok) {
        const all: ReportSchedule[] = await schedRes.json();
        // Show schedules that apply to this user:
        //  - user-scoped pointed at userId
        //  - team-scoped owned by the viewer (the viewer can manage their
        //    own team-level schedules; shown on this profile when this user
        //    is a member of that team — or on the viewer's own profile so
        //    it's always discoverable).
        setSchedules(all.filter((s) => {
          if (s.scope === "user" && s.targetUserId === userId) return true;
          if (s.scope === "team" && s.ownerId === viewerId) return true;
          return false;
        }));
      } else {
        setSchedules([]);
      }
      if (runsRes.ok) {
        setRuns(await runsRes.json());
      }
    } catch (err) {
      toast({ title: "Failed to load scheduled reports", description: err instanceof Error ? err.message : "", variant: "destructive" });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { void refresh(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [userId, canManage]);

  const handleToggle = async (schedule: ReportSchedule) => {
    setBusyId(schedule.id);
    try {
      const resp = await fetch(`/api/report-schedules/${schedule.id}`, {
        method: "PATCH", credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: !schedule.active }),
      });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      await refresh();
    } catch (err) {
      toast({ title: "Update failed", description: err instanceof Error ? err.message : "", variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (schedule: ReportSchedule) => {
    if (!confirm("Delete this schedule? Existing generated reports will be kept.")) return;
    setBusyId(schedule.id);
    try {
      const resp = await fetch(`/api/report-schedules/${schedule.id}`, { method: "DELETE", credentials: "include" });
      if (!resp.ok && resp.status !== 204) throw new Error(`HTTP ${resp.status}`);
      await refresh();
      toast({ title: "Schedule deleted" });
    } catch (err) {
      toast({ title: "Delete failed", description: err instanceof Error ? err.message : "", variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (schedule: ReportSchedule) => {
    setBusyId(schedule.id);
    try {
      const resp = await fetch(`/api/report-schedules/${schedule.id}/run`, { method: "POST", credentials: "include" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const result = await resp.json();
      toast({ title: "Schedule executed", description: `${result.generated} report(s) generated` });
      await refresh();
    } catch (err) {
      toast({ title: "Run failed", description: err instanceof Error ? err.message : "", variant: "destructive" });
    } finally {
      setBusyId(null);
    }
  };

  const handleDownload = async (run: ScheduledReportRun) => {
    try {
      const resp = await fetch(`/api/scheduled-reports/${run.id}/download`, { credentials: "include" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = run.filename || "report.pdf";
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      toast({ title: "Download failed", description: err instanceof Error ? err.message : "", variant: "destructive" });
    }
  };

  return (
    <Card data-testid="card-scheduled-reports">
      <CardHeader className="flex flex-row items-center justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base flex items-center gap-2">
            <CalendarDays className="h-4 w-4" /> Scheduled reports
          </CardTitle>
          <CardDescription>Automatically generated monthly PDF reports.</CardDescription>
        </div>
        {canManage && (
          <Button size="sm" variant="outline" onClick={() => setDialogOpen(true)} data-testid="button-open-schedule-dialog">
            <Plus className="h-3.5 w-3.5 mr-1.5" /> Schedule
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <div className="flex justify-center py-4"><Loader2 className="h-4 w-4 animate-spin" /></div>
        ) : (
          <>
            {canManage && (
              <div className="space-y-2">
                <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Active schedules</div>
                {schedules.length === 0 ? (
                  <div className="text-sm text-muted-foreground italic">No schedules yet.</div>
                ) : (
                  <div className="space-y-2">
                    {schedules.map((s) => (
                      <div key={s.id} className="border rounded-md p-2.5 text-sm space-y-1" data-testid={`row-schedule-${s.id}`}>
                        <div className="flex items-center justify-between gap-2">
                          <div className="font-medium">
                            {s.label || `Monthly ${s.reportType.replace(/_/g, " ")}`}
                            {s.scope === "team" && <Badge variant="secondary" className="ml-2">Team</Badge>}
                            {!s.active && <Badge variant="outline" className="ml-2">Paused</Badge>}
                          </div>
                          <div className="flex items-center gap-1">
                            <Button size="sm" variant="ghost" disabled={busyId === s.id} onClick={() => handleRunNow(s)} data-testid={`button-run-now-${s.id}`}>Run now</Button>
                            <Button size="sm" variant="ghost" disabled={busyId === s.id} onClick={() => handleToggle(s)}>{s.active ? "Pause" : "Resume"}</Button>
                            <Button size="sm" variant="ghost" disabled={busyId === s.id} onClick={() => handleDelete(s)} data-testid={`button-delete-schedule-${s.id}`}>
                              <Trash2 className="h-3.5 w-3.5" />
                            </Button>
                          </div>
                        </div>
                        <div className="text-xs text-muted-foreground">
                          Day {s.dayOfMonth} at {s.timeOfDay} · {s.delivery === "email" ? `Email to ${s.recipientEmail ?? "—"}` : "Stored on profile"}
                          {s.nextRunAt && <> · Next: {new Date(s.nextRunAt).toLocaleString()}</>}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            <div className="space-y-2">
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide">Generated reports</div>
              {runs.length === 0 ? (
                <div className="text-sm text-muted-foreground italic">No reports generated yet.</div>
              ) : (
                <div className="space-y-1.5">
                  {runs.map((run) => (
                    <div key={run.id} className="flex items-center justify-between gap-2 border rounded-md px-2.5 py-1.5 text-sm" data-testid={`row-report-run-${run.id}`}>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                          <span className="truncate">{run.filename || `${run.reportType} report`}</span>
                          {run.status === "failed" && <Badge variant="destructive">Failed</Badge>}
                        </div>
                        <div className="text-xs text-muted-foreground">
                          {new Date(run.generatedAt).toLocaleString()}
                          {run.deliveredTo && <> · emailed to {run.deliveredTo}</>}
                          {run.errorMessage && <> · {run.errorMessage}</>}
                        </div>
                      </div>
                      {run.status === "success" && (
                        <Button size="sm" variant="ghost" onClick={() => handleDownload(run)} data-testid={`button-download-report-${run.id}`}>
                          <Download className="h-3.5 w-3.5" />
                        </Button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </>
        )}
      </CardContent>
      {canManage && (
        <ScheduleReportDialog
          open={dialogOpen}
          onOpenChange={setDialogOpen}
          userId={userId}
          targetName={targetName}
          targetEmail={targetEmail}
          allowTeamScope={allowTeamScope}
          onCreated={refresh}
        />
      )}
    </Card>
  );
}

function ExportReportDialog({
  userId,
  targetName,
  targetEmail,
  isAdminViewer,
}: {
  userId: string;
  targetName: string;
  targetEmail?: string | null;
  isAdminViewer: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [reportType, setReportType] = useState<ReportType>("summary");
  const [dateFrom, setDateFrom] = useState(defaultDateFrom);
  const [dateTo, setDateTo] = useState(defaultDateTo);
  const [includeTickets, setIncludeTickets] = useState(true);
  const [includeTime, setIncludeTime] = useState(true);
  const [includeTasks, setIncludeTasks] = useState(true);
  const [includeAssets, setIncludeAssets] = useState(true);
  const [includeBadges, setIncludeBadges] = useState(true);
  const [includeManagerNotes, setIncludeManagerNotes] = useState(false);
  const [delivery, setDelivery] = useState<"download" | "email">("download");
  const [emailMessage, setEmailMessage] = useState("");
  const [downloading, setDownloading] = useState(false);
  const { toast } = useToast();

  const selectedOpt = REPORT_TYPE_OPTIONS.find((o) => o.value === reportType)!;
  const needsDateRange = selectedOpt?.needsDateRange ?? false;
  const canEmail = isAdminViewer && !!targetEmail;
  const effectiveDelivery = canEmail ? delivery : "download";

  const handleSubmit = async () => {
    setDownloading(true);
    try {
      const body: Record<string, unknown> = { reportType, delivery: effectiveDelivery };
      if (needsDateRange) {
        body.dateFrom = dateFrom;
        body.dateTo = dateTo;
      }
      if (reportType === "full") {
        body.includeTickets = includeTickets;
        body.includeTime = includeTime;
        body.includeTasks = includeTasks;
        body.includeAssets = includeAssets;
        body.includeBadges = includeBadges;
        if (isAdminViewer) body.includeManagerNotes = includeManagerNotes;
      }
      if (effectiveDelivery === "email" && emailMessage.trim()) {
        body.emailMessage = emailMessage.trim();
      }

      const resp = await fetch(`/api/users/${userId}/report`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify(body),
      });

      if (!resp.ok) {
        const err = await resp.json().catch(() => ({ message: "Unknown error" }));
        throw new Error((err as { message?: string }).message ?? `HTTP ${resp.status}`);
      }

      if (effectiveDelivery === "email") {
        await resp.json().catch(() => null);
        setOpen(false);
        toast({
          title: "Report emailed",
          description: `Sent to ${targetEmail}`,
        });
      } else {
        const blob = await resp.blob();
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        const safeName = targetName.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 40) || "user";
        link.download = `report_${reportType}_${safeName}_${new Date().toISOString().slice(0, 10)}.pdf`;
        document.body.appendChild(link);
        link.click();
        link.remove();
        URL.revokeObjectURL(url);
        setOpen(false);
        toast({ title: "Report downloaded successfully" });
      }
    } catch (err) {
      toast({
        title: effectiveDelivery === "email" ? "Email failed" : "Export failed",
        description: err instanceof Error ? err.message : "Could not generate report",
        variant: "destructive",
      });
    } finally {
      setDownloading(false);
    }
  };

  return (
    <>
      <Button
        variant="outline"
        size="sm"
        onClick={() => setOpen(true)}
        data-testid="button-export-pdf"
      >
        <Download className="h-3.5 w-3.5 mr-1.5" />
        Export PDF
      </Button>

      <Dialog open={open} onOpenChange={(v) => !downloading && setOpen(v)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>Export PDF Report</DialogTitle>
            <DialogDescription>
              Generate a PDF report for <strong>{targetName}</strong>. The file will download
              automatically.
            </DialogDescription>
          </DialogHeader>

          <div className="space-y-4 py-1">
            <div className="space-y-1.5">
              <Label>Report type</Label>
              <Select
                value={reportType}
                onValueChange={(v) => setReportType(v as ReportType)}
              >
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REPORT_TYPE_OPTIONS.map((opt) => (
                    <SelectItem key={opt.value} value={opt.value}>
                      {opt.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
              {selectedOpt && (
                <p className="text-xs text-muted-foreground">{selectedOpt.description}</p>
              )}
            </div>

            {needsDateRange && (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label>From</Label>
                  <Input
                    type="date"
                    value={dateFrom}
                    onChange={(e) => setDateFrom(e.target.value)}
                  />
                </div>
                <div className="space-y-1.5">
                  <Label>To</Label>
                  <Input
                    type="date"
                    value={dateTo}
                    onChange={(e) => setDateTo(e.target.value)}
                  />
                </div>
              </div>
            )}

            {isAdminViewer && (
              <div className="space-y-1.5">
                <Label>Delivery</Label>
                <div className="space-y-2 rounded-md border p-3">
                  <div className="flex items-start gap-2">
                    <Switch
                      id="export-delivery-email"
                      checked={delivery === "email"}
                      disabled={!canEmail}
                      onCheckedChange={(v) => setDelivery(v ? "email" : "download")}
                      data-testid="switch-send-email"
                    />
                    <div className="flex-1">
                      <Label
                        htmlFor="export-delivery-email"
                        className={`font-normal cursor-pointer text-sm ${!canEmail ? "text-muted-foreground" : ""}`}
                      >
                        Send to employee's email
                      </Label>
                      <p className="text-xs text-muted-foreground mt-0.5">
                        {targetEmail
                          ? `Will email the PDF to ${targetEmail}.`
                          : "This user has no email address on file."}
                      </p>
                    </div>
                  </div>
                  {delivery === "email" && canEmail && (
                    <div className="space-y-1.5 pt-1">
                      <Label htmlFor="export-email-message" className="text-xs">
                        Optional message (included in the email body)
                      </Label>
                      <Textarea
                        id="export-email-message"
                        value={emailMessage}
                        onChange={(e) => setEmailMessage(e.target.value)}
                        placeholder="e.g. Here's your annual review summary."
                        rows={3}
                        data-testid="input-email-message"
                      />
                    </div>
                  )}
                </div>
              </div>
            )}

            {reportType === "full" && (
              <div className="space-y-1.5">
                <Label>Include sections</Label>
                <div className="space-y-2">
                  {[
                    {
                      key: "tickets",
                      label: "Ticket history",
                      value: includeTickets,
                      set: setIncludeTickets,
                    },
                    {
                      key: "time",
                      label: "Time & attendance",
                      value: includeTime,
                      set: setIncludeTime,
                    },
                    {
                      key: "tasks",
                      label: "Tasks",
                      value: includeTasks,
                      set: setIncludeTasks,
                    },
                    {
                      key: "assets",
                      label: "Assigned assets",
                      value: includeAssets,
                      set: setIncludeAssets,
                    },
                    {
                      key: "badges",
                      label: "Badges",
                      value: includeBadges,
                      set: setIncludeBadges,
                    },
                    ...(isAdminViewer
                      ? [
                          {
                            key: "managerNotes",
                            label: "Manager notes (admin only)",
                            value: includeManagerNotes,
                            set: setIncludeManagerNotes,
                          },
                        ]
                      : []),
                  ].map(({ key, label, value, set }) => (
                    <div key={key} className="flex items-center gap-2">
                      <Switch
                        id={`export-toggle-${key}`}
                        checked={value}
                        onCheckedChange={set}
                      />
                      <Label
                        htmlFor={`export-toggle-${key}`}
                        className="font-normal cursor-pointer text-sm"
                      >
                        {label}
                      </Label>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => setOpen(false)}
              disabled={downloading}
            >
              Cancel
            </Button>
            <Button onClick={handleSubmit} disabled={downloading} data-testid="button-export-submit">
              {downloading ? (
                <>
                  <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" />
                  {effectiveDelivery === "email" ? "Sending…" : "Generating…"}
                </>
              ) : effectiveDelivery === "email" ? (
                <>
                  <Mail className="h-3.5 w-3.5 mr-1.5" />
                  Send by email
                </>
              ) : (
                <>
                  <Download className="h-3.5 w-3.5 mr-1.5" />
                  Download PDF
                </>
              )}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  sales: "Sales",
  billing: "Billing",
  read_only: "Read Only",
};

const HIDEABLE_FIELDS = ["jobTitle", "bio", "skills", "contactPhone", "contactLinks", "department", "email"] as const;
const HIDEABLE_LABELS: Record<string, string> = {
  jobTitle: "Job title",
  bio: "Bio",
  skills: "Skills",
  contactPhone: "Phone",
  contactLinks: "Links",
  department: "Department",
  email: "Email",
};

const STAT_LABELS: Record<string, string> = {
  ticketsClosed: "Tickets closed",
  activeTickets: "Active tickets",
  completedTickets: "Completed tickets",
  totalTimeWorked: "Time worked",
  totalAssignedAssets: "Assigned assets",
  avgResolutionTime: "Avg resolution",
};

function formatStat(key: string, value: number | null | undefined): string {
  if (value == null) return "—";
  if (key === "totalTimeWorked") {
    const h = Math.floor(value / 60);
    const m = Math.round(value % 60);
    return `${h}h ${m}m`;
  }
  if (key === "avgResolutionTime") {
    return `${value.toFixed(1)}h`;
  }
  return String(Math.round(value));
}

function safeHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

// ----------------------------------------------------------------------------
// Self-only "Work" tab helpers — formerly lived on /pages/profile.tsx, now
// folded into the unified profile page. Only rendered when the viewer is
// looking at their own profile.
// ----------------------------------------------------------------------------

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];


function isSameLocalDay(a: string | Date, b: string | Date): boolean {
  const da = typeof a === "string" ? new Date(a) : a;
  const db = typeof b === "string" ? new Date(b) : b;
  return (
    da.getFullYear() === db.getFullYear() &&
    da.getMonth() === db.getMonth() &&
    da.getDate() === db.getDate()
  );
}

// The timesheet API may return either a bare YYYY-MM-DD ("2026-04-27") OR a
// full UTC-midnight ISO ("2026-04-27T00:00:00.000Z") for week/day boundaries
// — the OpenAPI schema declares `format: date` but in practice the server
// has serialized full ISO strings. Either way we render as a LOCAL date so a
// PST user viewing their Monday timesheet doesn't see Sunday from a naive
// `new Date(iso)` (which interprets the Z and shifts back 8 hours).
//
// We strip the time component if present, then split on "-" so the result is
// always anchored to local midnight of the calendar day. If the input is
// malformed (missing parts, non-numeric) we return an Invalid Date — callers
// must check for it via the Invalid-Date guard in date-format.ts:toDate.
function parseDateStr(s: string): Date {
  const datePart = (s ?? "").split("T")[0];
  const [y, m, d] = datePart.split("-").map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) {
    return new Date(NaN);
  }
  return new Date(y, m - 1, d);
}

function formatWeekRange(start: string, end: string, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT): string {
  return `${fmtDateUtil(parseDateStr(start), fmt)} → ${fmtDateUtil(parseDateStr(end), fmt)}`;
}

function formatShortDate(iso: string, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT): string {
  return fmtDateUtil(parseDateStr(iso), fmt);
}

function formatHours(h: number): string {
  const total = Math.max(0, Math.round(h * 60));
  const hh = Math.floor(total / 60);
  const mm = total % 60;
  return `${hh}h ${String(mm).padStart(2, "0")}m`;
}

function formatHoursLive(h: number): string {
  const total = Math.max(0, Math.floor(h * 3600));
  const hh = Math.floor(total / 3600);
  const mm = Math.floor((total % 3600) / 60);
  const ss = total % 60;
  return `${hh}h ${String(mm).padStart(2, "0")}m ${String(ss).padStart(2, "0")}s`;
}

function toLocalInput(d: Date): string {
  const tz = d.getTimezoneOffset() * 60000;
  return new Date(d.getTime() - tz).toISOString().slice(0, 16);
}

function useLiveHours() {
  const { data: status, dataUpdatedAt } = useGetTimeClockStatus({
    query: { queryKey: getGetTimeClockStatusQueryKey(), refetchInterval: 30_000 },
  });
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
  const { fmtDateTime } = useDateFormat();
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
                      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${group.color}`}>
                        {group.label}
                      </span>
                    </h3>
                    <span className="text-xs tabular-nums text-muted-foreground">{rows.length}</span>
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
                              <span className="text-xs font-mono text-muted-foreground sm:hidden">#{t.ticketNumber}</span>
                              <span className="font-medium text-foreground group-hover:text-primary transition-colors truncate">
                                {t.title}
                              </span>
                              {t.priority && (
                                <span className={`inline-flex items-center px-1.5 py-0.5 rounded-full text-[10px] font-medium border ${TICKET_PRIORITY_COLORS[t.priority] ?? ""}`}>
                                  {t.priority}
                                </span>
                              )}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground mt-0.5">
                              <span className="font-medium text-foreground/80">{t.clientName}</span>
                              {t.updatedAt && (
                                <>
                                  <span>·</span>
                                  <TooltipProvider>
                                    <Tooltip>
                                      <TooltipTrigger asChild>
                                        <span className="flex items-center gap-1 cursor-default">
                                          <Clock className="h-3 w-3" />
                                          {formatDistanceToNow(new Date(t.updatedAt), { addSuffix: true })}
                                        </span>
                                      </TooltipTrigger>
                                      <TooltipContent side="top">{fmtDateTime(t.updatedAt)}</TooltipContent>
                                    </Tooltip>
                                  </TooltipProvider>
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

// Inline avatar editor used in the unified profile header. Triggered by a small
// camera button overlay on the avatar when viewing your own profile.
function AvatarEditOverlay({
  name,
  avatarUrl,
  onUpdated,
}: {
  name: string;
  avatarUrl: string | null | undefined;
  onUpdated: () => void;
}) {
  const { toast } = useToast();
  const fileRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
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
      const { uploadURL, objectPath } = await customFetch<{
        uploadURL: string;
        objectPath: string;
      }>("/api/storage/uploads/request-url", {
        method: "POST",
        body: JSON.stringify({ name: file.name, size: file.size, contentType: file.type }),
      });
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
      setOpen(false);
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
      setOpen(false);
    } catch {
      toast({ title: "Could not remove photo", variant: "destructive" });
    } finally {
      setUploading(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="absolute -bottom-1 -right-1 h-7 w-7 rounded-full bg-background border border-border shadow flex items-center justify-center hover:bg-muted transition-colors"
        aria-label="Edit profile photo"
        data-testid="button-edit-avatar"
      >
        <Camera className="h-3.5 w-3.5" />
      </button>
      <Dialog open={open} onOpenChange={(v) => !uploading && setOpen(v)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Profile photo</DialogTitle>
            <DialogDescription>JPG, PNG, GIF or WebP · max 5 MB</DialogDescription>
          </DialogHeader>
          <div className="flex flex-col items-center gap-4 py-2">
            <div className="relative">
              <UserAvatar name={name} avatarUrl={avatarUrl} size="xl" />
              {uploading && (
                <div className="absolute inset-0 rounded-full bg-black/40 flex items-center justify-center">
                  <Loader2 className="h-5 w-5 text-white animate-spin" />
                </div>
              )}
            </div>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant="outline"
                onClick={() => fileRef.current?.click()}
                disabled={uploading}
                data-testid="button-upload-avatar"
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
                  data-testid="button-remove-avatar"
                >
                  <Trash2 className="h-3.5 w-3.5 mr-1.5" />
                  Remove
                </Button>
              )}
            </div>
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
        </DialogContent>
      </Dialog>
    </>
  );
}

// "Work" tab content — only rendered when isSelf. Includes time-clock stats,
// schedule, my tickets, and editable weekly timesheet (super_admin can edit
// rows). This was previously the entire `/profile` page.
function WorkTab({ isSuperAdmin }: { isSuperAdmin: boolean }) {
  const { fmt, fmtDateTime: fmtDT, fmtTime: fmtT } = useDateFormat();
  const fmtDtLocal = (d: string | Date | null | undefined) => fmtDT(d);
  const fmtTimeLocal = (d: string | Date | null | undefined) => fmtT(d);
  const { data: schedule } = useGetMySchedule();
  const { data: timesheet, isLoading } = useGetMyTimesheet();
  const { todayHours: liveTodayHours, weekHours: liveWeekHours, isClockedIn } = useLiveHours();
  const { data: myTickets, isLoading: ticketsLoading } = useListTickets({ view: "mine" });
  const editEntry = useEditTimeEntry();
  const deleteEntry = useDeleteTimeEntry();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [editing, setEditing] = useState<TimeEntry | null>(null);
  const [clockIn, setClockIn] = useState("");
  const [clockOut, setClockOut] = useState("");
  const [reason, setReason] = useState("");

  const openEdit = (e: TimeEntry) => {
    setEditing(e);
    const ci = new Date(e.clockInAt);
    const co = e.clockOutAt ? new Date(e.clockOutAt) : null;
    setClockIn(toLocalInput(ci));
    setClockOut(co ? toLocalInput(co) : "");
    setReason("");
  };

  const handleDelete = async (e: TimeEntry) => {
    if (!isSuperAdmin) return;
    const inProgress = !e.clockOutAt;
    const range = `${fmtDtLocal(e.clockInAt)} → ${e.clockOutAt ? fmtDtLocal(e.clockOutAt) : "in progress"}`;
    if (!confirm(`Delete this time entry?\n\n${range}${inProgress ? "\n\n⚠ This entry is still in progress and the user is currently clocked in." : ""}\n\nThis cannot be undone.`)) return;
    const r = prompt("Reason for deleting (required, will be logged):");
    if (!r || !r.trim()) {
      if (r !== null) toast({ title: "Reason required", variant: "destructive" });
      return;
    }
    try {
      await deleteEntry.mutateAsync({ id: e.id, data: { reason: r.trim() } });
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

  return (
    <div className="space-y-6">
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
            {timesheet && timesheet.weekStart && timesheet.weekEnd
              ? (() => { try { return `Week of ${formatWeekRange(timesheet.weekStart, timesheet.weekEnd, fmt)}`; } catch { return "Week of —"; } })()
              : "Loading..."}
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
                    {DAYS[day.dayOfWeek]} · {formatShortDate(day.date, fmt)}
                  </h3>
                  <span className="text-sm tabular-nums text-muted-foreground">{formatHours(day.hours)}</span>
                </div>
                <div className="border rounded-md divide-y">
                  {day.entries.map((e) => (
                    <div key={e.id} className="flex items-center justify-between p-3 text-sm" data-testid={`row-entry-${e.id}`}>
                      <div className="flex-1 min-w-0">
                        <div className="font-mono">
                          {fmtDtLocal(e.clockInAt)} → {e.clockOutAt
                            ? (isSameLocalDay(e.clockInAt, e.clockOutAt)
                                ? fmtTimeLocal(e.clockOutAt)
                                : fmtDtLocal(e.clockOutAt))
                            : <span className="text-emerald-600">in progress</span>
                          }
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
    </div>
  );
}

type ProfileMode = "public" | "internal";

function ProfileHeader({
  profile,
  isOnline,
  isSelf,
  onAvatarUpdated,
}: {
  profile: PublicProfile;
  isOnline: boolean;
  isSelf: boolean;
  onAvatarUpdated: () => void;
}) {
  const { fmtDate } = useDateFormat();
  return (
    <Card>
      <CardContent className="p-6">
        <div className="flex flex-col sm:flex-row sm:items-start gap-4">
          <div className="relative">
            <UserAvatar name={profile.name} avatarUrl={profile.avatarUrl ?? null} size="xl" />
            {isOnline && !isSelf && (
              <span
                className="absolute bottom-1 right-1 h-3.5 w-3.5 rounded-full bg-emerald-500 ring-2 ring-background"
                aria-label="Online"
              />
            )}
            {isSelf && (
              <AvatarEditOverlay
                name={profile.name}
                avatarUrl={profile.avatarUrl ?? null}
                onUpdated={onAvatarUpdated}
              />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl font-bold leading-tight">{profile.name}</h1>
            {profile.jobTitle && <div className="text-sm text-muted-foreground mt-0.5">{profile.jobTitle}</div>}
            <div className="mt-2 flex flex-wrap gap-2">
              <Badge variant="secondary">{ROLE_LABELS[profile.role] ?? profile.role}</Badge>
              {profile.department && (
                <Badge variant="outline">
                  <Building2 className="h-3 w-3 mr-1" />
                  {profile.department}
                </Badge>
              )}
              {isOnline ? (
                <Badge className="bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 border-transparent">
                  Online now
                </Badge>
              ) : profile.lastSeenAt ? (
                <Badge variant="outline">Last seen {fmtDate(profile.lastSeenAt)}</Badge>
              ) : null}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function StatsCard({ profile }: { profile: PublicProfile }) {
  const entries = Object.entries(profile.stats ?? {});
  if (entries.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Stats</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {entries.map(([k, v]) => {
            const hiddenInPublic = profile.statVisibilitySettings?.[k] === false;
            return (
              <div key={k} className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground flex items-center gap-1">
                  {STAT_LABELS[k] ?? k}
                  {hiddenInPublic && <EyeOff className="h-3 w-3" aria-label="Hidden from public" />}
                </div>
                <div className="text-lg font-semibold mt-1">{formatStat(k, v as number | null)}</div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

function ContactCard({ profile }: { profile: PublicProfile }) {
  const showAny = profile.email || profile.contactPhone || (profile.contactLinks && profile.contactLinks.length > 0);
  if (!showAny) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Contact</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {profile.email && (
          <a className="flex items-center gap-2 hover:underline" href={`mailto:${profile.email}`}>
            <Mail className="h-4 w-4 text-muted-foreground" />
            {profile.email}
          </a>
        )}
        {profile.contactPhone && (
          <a className="flex items-center gap-2 hover:underline" href={`tel:${profile.contactPhone}`}>
            <Phone className="h-4 w-4 text-muted-foreground" />
            {profile.contactPhone}
          </a>
        )}
        {profile.contactLinks?.map((l, i) => (
          <a
            key={i}
            href={safeHref(l.url) ?? "#"}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 hover:underline truncate"
          >
            <Globe className="h-4 w-4 text-muted-foreground" />
            {l.label || l.url}
          </a>
        ))}
      </CardContent>
    </Card>
  );
}

function AboutCard({ profile }: { profile: PublicProfile }) {
  if (!profile.bio && (!profile.skills || profile.skills.length === 0)) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">About</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {profile.bio && <p className="text-sm"><MentionText body={profile.bio} /></p>}
        {profile.skills && profile.skills.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {profile.skills.map((s, i) => (
              <Badge key={i} variant="secondary">
                {s}
              </Badge>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function EditOwnProfileCard({ profile, canEdit, onSaved }: { profile: PublicProfile; canEdit: boolean; onSaved: () => void }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [jobTitle, setJobTitle] = useState(profile.jobTitle ?? "");
  const [bio, setBio] = useState(profile.bio ?? "");
  const [skillsInput, setSkillsInput] = useState((profile.skills ?? []).join(", "));
  const [phone, setPhone] = useState(profile.contactPhone ?? "");
  const [links, setLinks] = useState<{ label: string; url: string }[]>(profile.contactLinks ?? []);

  useEffect(() => {
    if (open) return;
    setJobTitle(profile.jobTitle ?? "");
    setBio(profile.bio ?? "");
    setSkillsInput((profile.skills ?? []).join(", "));
    setPhone(profile.contactPhone ?? "");
    setLinks(profile.contactLinks ?? []);
  }, [profile, open]);

  const save = useMutation({
    mutationFn: async () => {
      await customFetch("/api/profile/me", {
        method: "PATCH",
        body: JSON.stringify({
          jobTitle,
          bio,
          skills: skillsInput.split(",").map((s) => s.trim()).filter(Boolean),
          contactPhone: phone,
          contactLinks: links.filter((l) => l.url.trim().length > 0),
        }),
      });
    },
    onSuccess: () => {
      toast({ title: "Profile saved" });
      setOpen(false);
      onSaved();
    },
    onError: (e: unknown) => {
      toast({ title: "Could not save", description: e instanceof Error ? e.message : "Unknown error", variant: "destructive" });
    },
  });

  if (!canEdit) return null;
  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="edit-my-profile">
        <Pencil className="h-4 w-4 mr-2" />
        Edit profile
      </Button>
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Edit your profile</CardTitle>
        <CardDescription>Visible on your public profile page (subject to visibility settings).</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1">
          <Label>Job title</Label>
          <Input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} maxLength={120} />
        </div>
        <div className="space-y-1">
          <Label>Bio</Label>
          <MentionInput value={bio} onChange={setBio} rows={4} placeholder="Tell your team about yourself — type @ to mention a teammate" data-testid="input-profile-bio" />
        </div>
        <div className="space-y-1">
          <Label>Skills (comma-separated)</Label>
          <Input value={skillsInput} onChange={(e) => setSkillsInput(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>Phone</Label>
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} />
        </div>
        <div className="space-y-1">
          <Label>Links</Label>
          <div className="space-y-2">
            {links.map((l, i) => (
              <div key={i} className="flex gap-2">
                <Input
                  placeholder="Label"
                  value={l.label}
                  onChange={(e) => setLinks((arr) => arr.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                  className="w-40"
                />
                <Input
                  placeholder="https://…"
                  value={l.url}
                  onChange={(e) => setLinks((arr) => arr.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))}
                />
                <Button variant="ghost" size="icon" onClick={() => setLinks((arr) => arr.filter((_, j) => j !== i))}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setLinks((arr) => [...arr, { label: "", url: "" }])}>
              Add link
            </Button>
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="save-my-profile">
            {save.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
            Save
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function FieldVisibilityCard({ profile, canEdit, onSaved }: { profile: PublicProfile; canEdit: boolean; onSaved: () => void }) {
  const { toast } = useToast();
  const [vis, setVis] = useState<Record<string, "visible" | "hidden">>(
    Object.fromEntries(Object.entries(profile.fieldVisibility ?? {}).filter(([, v]) => v === "hidden")) as Record<string, "visible" | "hidden">,
  );
  useEffect(() => {
    setVis(Object.fromEntries(Object.entries(profile.fieldVisibility ?? {}).filter(([, v]) => v === "hidden")) as Record<string, "visible" | "hidden">);
  }, [profile]);
  const save = useMutation({
    mutationFn: async () => {
      await customFetch("/api/profile/me/visibility", {
        method: "PATCH",
        body: JSON.stringify({ visibility: vis }),
      });
    },
    onSuccess: () => {
      toast({ title: "Visibility updated" });
      onSaved();
    },
    onError: () => toast({ title: "Could not update visibility", variant: "destructive" }),
  });
  if (!canEdit) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Hide fields from public view</CardTitle>
        <CardDescription>Admins and managers can always see hidden fields.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid sm:grid-cols-2 gap-2">
          {HIDEABLE_FIELDS.map((f) => {
            const hidden = vis[f] === "hidden";
            return (
              <label key={f} className="flex items-center justify-between rounded-md border p-2 text-sm cursor-pointer hover:bg-muted/40">
                <span>{HIDEABLE_LABELS[f]}</span>
                <Switch
                  checked={hidden}
                  onCheckedChange={(v) =>
                    setVis((s) => {
                      const next = { ...s };
                      if (v) next[f] = "hidden";
                      else delete next[f];
                      return next;
                    })
                  }
                  data-testid={`hide-${f}`}
                />
              </label>
            );
          })}
        </div>
        <div className="flex justify-end">
          <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="save-visibility">
            {save.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
            Save visibility
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function formatMins(minutes: number | null | undefined): string {
  if (minutes == null) return "—";
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function InternalWorkloadCard({ profile }: { profile: PublicProfile }) {
  const { fmtDate } = useDateFormat();
  const active = profile.activeAssignedTickets ?? [];
  const recent = profile.recentWorkSessions ?? [];
  const tasks = profile.assignedTasks ?? [];
  const weekly = profile.weeklyHours;
  const monthly = profile.monthlyHours;
  const priorityClass: Record<string, string> = {
    Critical: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
    High: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400",
    Medium: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400",
    Low: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
  };
  return (
    <Card data-testid="internal-workload-card">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Shield className="h-4 w-4" /> Workload &amp; time tracking
        </CardTitle>
        <CardDescription>Internal-only view of current assignments and recent activity.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {(weekly !== undefined || monthly !== undefined) && (
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border p-3 bg-muted/30">
              <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" /> Hours this week
              </div>
              <div className="text-2xl font-semibold mt-1" data-testid="weekly-hours">
                {weekly !== undefined ? `${weekly}h` : "—"}
              </div>
            </div>
            <div className="rounded-lg border p-3 bg-muted/30">
              <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" /> Hours this month
              </div>
              <div className="text-2xl font-semibold mt-1" data-testid="monthly-hours">
                {monthly !== undefined ? `${monthly}h` : "—"}
              </div>
            </div>
          </div>
        )}

        <div>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2 flex items-center gap-1.5">
            <TicketIcon className="h-3.5 w-3.5" />
            Active assigned tickets ({active.length})
          </div>
          {active.length === 0 ? (
            <div className="text-sm text-muted-foreground py-2">No active assignments.</div>
          ) : (
            <div className="space-y-1.5" data-testid="active-tickets-list">
              {active.slice(0, 10).map((t) => (
                <Link
                  key={t.id}
                  href={`/tickets/${t.id}`}
                  className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted transition-colors"
                  data-testid={`active-ticket-${t.id}`}
                >
                  <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${priorityClass[t.priority] ?? priorityClass.Low}`}>
                    {t.priority}
                  </span>
                  <span className="flex-1 truncate">{t.title}</span>
                  <span className="text-xs text-muted-foreground shrink-0">{t.status}</span>
                </Link>
              ))}
              {active.length > 10 && (
                <div className="text-xs text-muted-foreground pt-1">+{active.length - 10} more</div>
              )}
            </div>
          )}
        </div>

        <div>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2 flex items-center gap-1.5">
            <ListChecks className="h-3.5 w-3.5" />
            Active assigned tasks ({tasks.length})
          </div>
          {tasks.length === 0 ? (
            <div className="text-sm text-muted-foreground py-2">No active tasks.</div>
          ) : (
            <div className="space-y-1.5" data-testid="active-tasks-list">
              {tasks.slice(0, 10).map((task) => {
                const overdue = task.dueDate ? new Date(task.dueDate).getTime() < Date.now() : false;
                const row = (
                  <div className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted transition-colors" data-testid={`active-task-${task.id}`}>
                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${priorityClass[task.priority] ?? priorityClass.Low}`}>
                      {task.priority}
                    </span>
                    <span className="flex-1 truncate">{task.title}</span>
                    {task.dueDate && (
                      <span className={`text-xs shrink-0 ${overdue ? "text-red-600 dark:text-red-400 font-medium" : "text-muted-foreground"}`}>
                        {fmtDate(task.dueDate)}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground shrink-0">{task.status}</span>
                  </div>
                );
                return task.ticketId ? (
                  <Link key={task.id} href={`/tickets/${task.ticketId}`}>{row}</Link>
                ) : (
                  <div key={task.id}>{row}</div>
                );
              })}
              {tasks.length > 10 && (
                <div className="text-xs text-muted-foreground pt-1">+{tasks.length - 10} more</div>
              )}
            </div>
          )}
        </div>

        <div>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2 flex items-center gap-1.5">
            <Timer className="h-3.5 w-3.5" />
            Recent work sessions ({recent.length})
          </div>
          {recent.length === 0 ? (
            <div className="text-sm text-muted-foreground py-2">No recent sessions.</div>
          ) : (
            <div className="space-y-1.5" data-testid="recent-sessions-list">
              {recent.map((s) => (
                <Link
                  key={s.id}
                  href={`/tickets/${s.ticketId}`}
                  className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted transition-colors"
                  data-testid={`recent-session-${s.id}`}
                >
                  <span className="flex-1 truncate">{s.ticketTitle}</span>
                  <span className="text-xs text-muted-foreground shrink-0">
                    {fmtDate(s.startedAt)}
                  </span>
                  <span className="text-xs font-medium tabular-nums shrink-0 w-16 text-right">
                    {s.stoppedAt ? formatMins(s.durationMinutes ?? null) : <span className="text-emerald-600 dark:text-emerald-400">active</span>}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function AuditCard({ userId }: { userId: string }) {
  const { fmtDateTime } = useDateFormat();
  const { data, isLoading } = useQuery<ProfileAuditEntry[]>({
    queryKey: ["/api/users", userId, "profile/audit"],
    queryFn: () => customFetch<ProfileAuditEntry[]>(`/api/users/${userId}/profile/audit`),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <History className="h-4 w-4" />
          Profile change history
        </CardTitle>
        <CardDescription>Visible to admins and managers only.</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : (data ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">No profile changes recorded.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {(data ?? []).slice(0, 50).map((it) => (
              <li key={it.id} className="border-b last:border-0 pb-2">
                <div>{it.summary}</div>
                <div className="text-xs text-muted-foreground">
                  {fmtDateTime(it.createdAt)} • {it.actorName ?? it.actorId} • {it.scope}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

// --- activity tab ---------------------------------------------------------

const ACTIVITY_TYPE_LABELS: Record<ProfileActivityType, string> = {
  ticket_assigned: "Ticket assigned",
  ticket_closed: "Ticket closed",
  clock_in: "Clock-in",
  clock_out: "Clock-out",
  asset_assigned: "Asset assigned",
  asset_returned: "Asset returned",
  task_completed: "Task completed",
  profile_update: "Profile update",
  manager_note: "Admin note",
};

const ACTIVITY_TYPE_ORDER: ProfileActivityType[] = [
  "ticket_assigned",
  "ticket_closed",
  "clock_in",
  "clock_out",
  "asset_assigned",
  "asset_returned",
  "task_completed",
  "profile_update",
  "manager_note",
];

function ActivityIconForType({ type }: { type: ProfileActivityType }) {
  const cls = "h-4 w-4";
  switch (type) {
    case "ticket_assigned":
    case "ticket_closed":
      return <TicketIcon className={cls} />;
    case "clock_in":
    case "clock_out":
      return <Clock className={cls} />;
    case "asset_assigned":
    case "asset_returned":
      return <Briefcase className={cls} />;
    case "task_completed":
      return <ListChecks className={cls} />;
    case "profile_update":
      return <Pencil className={cls} />;
    case "manager_note":
      return <Shield className={cls} />;
  }
}

function activityHrefFor(item: ProfileActivityItem): string | null {
  if (!item.entityId) return null;
  if (item.entityType === "ticket") return `/tickets/${item.entityId}`;
  if (item.entityType === "asset") return `/assets`;
  if (item.entityType === "task") return `/tasks`;
  return null;
}

type ActivityRangePreset = "all" | "today" | "week" | "month" | "custom";

// Returns YYYY-MM-DD strings sized for the <input type="date"> controls. We
// keep the values in local-date form (the queryFn converts them to UTC ISO
// instants) so a "Today" preset means "today in the viewer's timezone".
function presetDateRange(preset: ActivityRangePreset): { from: string; to: string } {
  const today = new Date();
  const ymd = (d: Date) =>
    `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  if (preset === "today") {
    const s = ymd(today);
    return { from: s, to: s };
  }
  if (preset === "week") {
    // ISO-style week starting Monday.
    const start = new Date(today);
    const day = start.getDay(); // 0=Sun..6=Sat
    const offset = (day + 6) % 7; // Mon=0
    start.setDate(start.getDate() - offset);
    return { from: ymd(start), to: ymd(today) };
  }
  if (preset === "month") {
    const start = new Date(today.getFullYear(), today.getMonth(), 1);
    return { from: ymd(start), to: ymd(today) };
  }
  return { from: "", to: "" };
}

function ActivityTab({ userId }: { userId: string }) {
  const { fmtDateTime } = useDateFormat();
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [selectedTypes, setSelectedTypes] = useState<Set<ProfileActivityType>>(new Set());
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [rangePreset, setRangePreset] = useState<ActivityRangePreset>("all");

  const applyPreset = (preset: ActivityRangePreset) => {
    setRangePreset(preset);
    if (preset !== "custom") {
      const { from: f, to: t } = presetDateRange(preset);
      setFrom(f);
      setTo(t);
    }
  };

  // We pass the filter set as a stable string so the queryKey is sortable.
  const typesParam = useMemo(
    () => [...selectedTypes].sort().join(","),
    [selectedTypes],
  );

  const query = useInfiniteQuery<ProfileActivityPage>({
    queryKey: ["/api/users", userId, "profile/activity", { from, to, typesParam }],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams();
      // Convert YYYY-MM-DD inputs into local-day instants symmetrically so
      // "Today" / "This week" / "This month" presets respect the viewer's
      // timezone (otherwise `new Date("YYYY-MM-DD")` parses as UTC midnight
      // and shifts the window for non-UTC users).
      const localStart = (s: string) => {
        const [y, m, d] = s.split("-").map(Number);
        return new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();
      };
      const localEnd = (s: string) => {
        const [y, m, d] = s.split("-").map(Number);
        return new Date(y, m - 1, d, 23, 59, 59, 999).toISOString();
      };
      if (from) qs.set("from", localStart(from));
      if (to) qs.set("to", localEnd(to));
      if (typesParam) qs.set("types", typesParam);
      qs.set("limit", "30");
      if (pageParam) qs.set("cursor", String(pageParam));
      return customFetch<ProfileActivityPage>(
        `/api/users/${userId}/profile/activity?${qs.toString()}`,
      );
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    enabled: !!userId,
  });

  const allowedTypes = (query.data?.pages[0]?.allowedTypes ?? []) as ProfileActivityType[];
  const items = useMemo(
    () => (query.data?.pages ?? []).flatMap((p) => p.items),
    [query.data],
  );

  const toggleType = (t: ProfileActivityType) => {
    setSelectedTypes((s) => {
      const next = new Set(s);
      if (next.has(t)) next.delete(t);
      else next.add(t);
      return next;
    });
  };

  const clearFilters = () => {
    setFrom("");
    setTo("");
    setSelectedTypes(new Set());
    setRangePreset("all");
  };

  const visibleAllowed = ACTIVITY_TYPE_ORDER.filter((t) => allowedTypes.includes(t));

  return (
    <Card data-testid="activity-tab">
      <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0">
        <div>
          <CardTitle className="text-base flex items-center gap-2">
            <ActivityIcon className="h-4 w-4" />
            Activity timeline
          </CardTitle>
          <CardDescription>
            Recent events you can see based on this user's profile visibility.
          </CardDescription>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => setFiltersOpen((v) => !v)}
          data-testid="toggle-activity-filters"
        >
          <Filter className="h-3.5 w-3.5 mr-1" />
          Filters
          <ChevronDown className={`h-3.5 w-3.5 ml-1 transition-transform ${filtersOpen ? "rotate-180" : ""}`} />
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {filtersOpen && (
          <div className="rounded-lg border p-3 space-y-3 bg-muted/30">
            <div className="space-y-1">
              <Label className="text-xs">Date range</Label>
              <div className="flex flex-wrap gap-1.5">
                {([
                  ["all", "All time"],
                  ["today", "Today"],
                  ["week", "This week"],
                  ["month", "This month"],
                  ["custom", "Custom range"],
                ] as Array<[ActivityRangePreset, string]>).map(([value, label]) => {
                  const active = rangePreset === value;
                  return (
                    <button
                      key={value}
                      type="button"
                      onClick={() => applyPreset(value)}
                      data-testid={`activity-range-${value}`}
                      className={`text-xs rounded-full border px-2.5 py-1 transition-colors ${
                        active
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background hover:bg-muted"
                      }`}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>
            {rangePreset === "custom" && (
              <div className="grid sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label className="text-xs">From</Label>
                  <Input
                    type="date"
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                    data-testid="activity-from"
                  />
                </div>
                <div className="space-y-1">
                  <Label className="text-xs">To</Label>
                  <Input
                    type="date"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                    data-testid="activity-to"
                  />
                </div>
              </div>
            )}
            <div className="space-y-1">
              <Label className="text-xs">Event types {selectedTypes.size === 0 && <span className="text-muted-foreground">(all visible)</span>}</Label>
              <div className="flex flex-wrap gap-1.5">
                {visibleAllowed.map((t) => {
                  const active = selectedTypes.has(t);
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => toggleType(t)}
                      data-testid={`activity-type-${t}`}
                      className={`text-xs rounded-full border px-2.5 py-1 transition-colors ${
                        active
                          ? "bg-primary text-primary-foreground border-primary"
                          : "bg-background hover:bg-muted"
                      }`}
                    >
                      {ACTIVITY_TYPE_LABELS[t]}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex justify-end">
              <Button variant="ghost" size="sm" onClick={clearFilters} data-testid="activity-clear-filters">
                Clear
              </Button>
            </div>
          </div>
        )}

        {query.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-6">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading activity…
          </div>
        ) : items.length === 0 ? (
          <p className="text-sm text-muted-foreground py-6 text-center">
            No activity to show in this range.
          </p>
        ) : (
          <ol className="relative border-l border-border ml-2 space-y-3" data-testid="activity-list">
            {items.map((item) => {
              const href = activityHrefFor(item);
              const ts = new Date(item.ts);
              const body = (
                <div className="flex items-start gap-3 -ml-[9px]">
                  <span className="mt-1 flex h-4 w-4 items-center justify-center rounded-full bg-background border border-border text-muted-foreground">
                    <ActivityIconForType type={item.type} />
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm">{item.summary}</div>
                    <div className="text-xs text-muted-foreground mt-0.5">
                      <Badge variant="outline" className="mr-1.5 text-[10px] py-0 px-1.5 font-normal">
                        {ACTIVITY_TYPE_LABELS[item.type]}
                      </Badge>
                      {fmtDateTime(ts)}
                    </div>
                  </div>
                </div>
              );
              return (
                <li key={item.id} className="pl-4" data-testid={`activity-item-${item.type}`}>
                  {href ? (
                    <Link href={href} className="block hover:bg-muted/50 rounded-md py-1.5 -my-1.5 -mx-2 px-2 transition-colors">
                      {body}
                    </Link>
                  ) : (
                    <div className="py-1.5">{body}</div>
                  )}
                </li>
              );
            })}
          </ol>
        )}

        {query.hasNextPage && (
          <div className="flex justify-center">
            <Button
              variant="outline"
              size="sm"
              onClick={() => query.fetchNextPage()}
              disabled={query.isFetchingNextPage}
              data-testid="activity-load-more"
            >
              {query.isFetchingNextPage ? <Loader2 className="h-3.5 w-3.5 mr-2 animate-spin" /> : null}
              Load more
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// --- trends tab -----------------------------------------------------------

type TrendBucket = "week" | "month" | "quarter" | "year";

const BUCKET_LABELS: Record<TrendBucket, string> = {
  week: "Weekly",
  month: "Monthly",
  quarter: "Quarterly",
  year: "Yearly",
};

function formatPeriodLabel(iso: string, bucket: TrendBucket): string {
  const d = new Date(iso);
  if (bucket === "week") {
    return `Wk ${dateFnsFormat(d, "MMM d")}`;
  }
  if (bucket === "month") {
    return dateFnsFormat(d, "MMM ''yy");
  }
  if (bucket === "quarter") {
    const q = Math.floor(d.getUTCMonth() / 3) + 1;
    return `Q${q} '${String(d.getUTCFullYear()).slice(-2)}`;
  }
  return String(d.getUTCFullYear());
}

const METRIC_DISPLAY: Record<
  string,
  {
    label: string;
    chart: "line" | "bar";
    valueFormat: (n: number | null) => string;
    yAxisFormatter?: (n: number) => string;
  }
> = {
  ticketsClosed: {
    label: "Tickets closed",
    chart: "bar",
    valueFormat: (n) => (n == null ? "—" : String(Math.round(n))),
  },
  hoursWorked: {
    label: "Hours worked",
    chart: "bar",
    valueFormat: (n) => (n == null ? "—" : `${n.toFixed(1)}h`),
  },
  avgResolutionHours: {
    label: "Avg resolution time",
    chart: "line",
    valueFormat: (n) => (n == null ? "—" : `${n.toFixed(1)}h`),
  },
  tasksCompleted: {
    label: "Tasks completed",
    chart: "bar",
    valueFormat: (n) => (n == null ? "—" : String(Math.round(n))),
  },
  attendanceConsistency: {
    label: "Attendance consistency",
    chart: "line",
    valueFormat: (n) => (n == null ? "—" : `${n.toFixed(0)}%`),
    yAxisFormatter: (n) => `${n}%`,
  },
  firstResponseHours: {
    label: "First-response time",
    chart: "line",
    valueFormat: (n) => (n == null ? "—" : `${n.toFixed(1)}h`),
  },
};

const METRIC_ORDER = [
  "ticketsClosed",
  "hoursWorked",
  "avgResolutionHours",
  "tasksCompleted",
  "attendanceConsistency",
  "firstResponseHours",
] as const;

function TrendChart({
  metric,
  bucket,
}: {
  metric: ProfileTrendMetric;
  bucket: TrendBucket;
}) {
  const def = METRIC_DISPLAY[metric.key];
  if (!def) return null;
  if (!metric.visible) {
    return (
      <Card data-testid={`trend-${metric.key}`}>
        <CardHeader className="pb-2">
          <CardTitle className="text-sm flex items-center gap-2">
            {def.label}
            <EyeOff className="h-3 w-3 text-muted-foreground" />
          </CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-xs text-muted-foreground py-8 text-center">
            Hidden by this user's profile settings.
          </p>
        </CardContent>
      </Card>
    );
  }
  const data = (metric.series ?? []).map((p) => ({
    period: p.period,
    label: formatPeriodLabel(p.period, bucket),
    value: p.value,
  }));
  const hasAnyValue = data.some((d) => d.value != null && d.value !== 0);
  return (
    <Card data-testid={`trend-${metric.key}`}>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm flex items-center gap-2">
          {def.label}
          {metric.hiddenInPublic && (
            <EyeOff className="h-3 w-3 text-muted-foreground" aria-label="Hidden in public view" />
          )}
        </CardTitle>
      </CardHeader>
      <CardContent>
        {!hasAnyValue ? (
          <p className="text-xs text-muted-foreground py-8 text-center">No data in this range.</p>
        ) : (
          <div className="h-48 w-full">
            <ResponsiveContainer width="100%" height="100%">
              {def.chart === "line" ? (
                <LineChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                  <YAxis
                    tick={{ fontSize: 11 }}
                    width={36}
                    tickFormatter={def.yAxisFormatter}
                  />
                  <RechartsTooltip
                    formatter={(v: number | string) => def.valueFormat(typeof v === "number" ? v : null)}
                    labelClassName="text-xs"
                    contentStyle={{ fontSize: 12 }}
                  />
                  <Line
                    type="monotone"
                    dataKey="value"
                    stroke="hsl(221, 83%, 53%)"
                    strokeWidth={2}
                    dot={{ r: 2 }}
                    connectNulls
                  />
                </LineChart>
              ) : (
                <BarChart data={data} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-border" />
                  <XAxis dataKey="label" tick={{ fontSize: 11 }} interval="preserveStartEnd" />
                  <YAxis tick={{ fontSize: 11 }} width={36} />
                  <RechartsTooltip
                    formatter={(v: number | string) => def.valueFormat(typeof v === "number" ? v : null)}
                    labelClassName="text-xs"
                    contentStyle={{ fontSize: 12 }}
                  />
                  <Bar dataKey="value" fill="hsl(221, 83%, 53%)" radius={[3, 3, 0, 0]} />
                </BarChart>
              )}
            </ResponsiveContainer>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

// ----------------------------------------------------------------------------
// Badges tab — shows earned badges, lets the user hide/show their own, and
// lets admins/managers award/revoke from the available catalogue.
// ----------------------------------------------------------------------------

type UserBadgeDto = {
  id: string;
  userId: string;
  badgeKey: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  earnedAt: string;
  source: "auto" | "manual";
  awardedById: string | null;
  awardedByName: string | null;
  reason: string;
  hidden: boolean;
};

type BadgeDefDto = {
  key: string;
  name: string;
  description: string;
  icon: string;
  category: string;
  ruleType: string;
  ruleConfig: Record<string, unknown>;
  enabled: boolean;
  defaultPublic: boolean;
  builtIn: boolean;
};

type BadgeAuditDto = {
  id: string;
  badgeKey: string;
  badgeName: string;
  userId: string | null;
  userName: string | null;
  actorId: string | null;
  actorName: string | null;
  action: string;
  reason: string;
  createdAt: string;
};

function BadgesTab({ userId, isSelf, viewerRole }: { userId: string; isSelf: boolean; viewerRole: string }) {
  const { fmtDate } = useDateFormat();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const isAdminLike = viewerRole === "super_admin" || viewerRole === "admin";
  const isHistoryViewer = isAdminLike || viewerRole === "manager";
  const earnedKey = ["user-badges", userId];
  const earnedQuery = useQuery({
    queryKey: earnedKey,
    queryFn: () => customFetch<UserBadgeDto[]>(`/api/users/${userId}/badges`),
  });
  const defsQuery = useQuery({
    queryKey: ["badge-definitions"],
    queryFn: () => customFetch<BadgeDefDto[]>(`/api/badges/definitions`),
    enabled: isAdminLike,
  });
  const historyKey = ["user-badge-history", userId];
  const historyQuery = useQuery({
    queryKey: historyKey,
    queryFn: () =>
      customFetch<BadgeAuditDto[]>(`/api/users/${userId}/badges/history?limit=50`),
    enabled: isHistoryViewer,
  });
  // Mirror backend's `canEditOwn` gate on self hide/show.
  const profileSettingsQuery = useQuery({
    queryKey: ["badges-profile-settings"],
    queryFn: () =>
      customFetch<{ rolePerms: Array<{ role: string; canEditOwn: boolean }> }>(
        `/profile-settings`,
      ),
    enabled: isSelf,
    staleTime: 60_000,
  });
  const canSelfHide = isSelf
    ? (profileSettingsQuery.data?.rolePerms ?? []).find(
        (r) => r.role === viewerRole,
      )?.canEditOwn ?? true
    : false;

  const [awardDialog, setAwardDialog] = useState<{ open: boolean; badgeKey: string; reason: string }>({
    open: false,
    badgeKey: "",
    reason: "",
  });

  const toggleHidden = useMutation({
    mutationFn: async (vars: { badgeKey: string; hidden: boolean }) =>
      customFetch<UserBadgeDto>(`/api/users/${userId}/badges/${vars.badgeKey}`, {
        method: "PATCH",
        body: JSON.stringify({ hidden: vars.hidden }),
      }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: earnedKey }),
    onError: (err: unknown) => toast({ title: "Couldn't update badge", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" }),
  });

  const award = useMutation({
    mutationFn: async (vars: { badgeKey: string; reason: string }) =>
      customFetch<UserBadgeDto>(`/api/users/${userId}/badges/${vars.badgeKey}/award`, {
        method: "POST",
        body: JSON.stringify({ reason: vars.reason }),
      }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: earnedKey });
      toast({ title: "Badge awarded" });
      setAwardDialog({ open: false, badgeKey: "", reason: "" });
    },
    onError: (err: unknown) => toast({ title: "Couldn't award", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" }),
  });

  const revoke = useMutation({
    mutationFn: async (args: { badgeKey: string; reason: string }) =>
      customFetch<void>(`/api/users/${userId}/badges/${args.badgeKey}/revoke`, { method: "POST", body: JSON.stringify({ reason: args.reason }) }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: earnedKey });
      toast({ title: "Badge revoked" });
    },
    onError: (err: unknown) => toast({ title: "Couldn't revoke", description: err instanceof Error ? err.message : "Try again.", variant: "destructive" }),
  });

  const earned: UserBadgeDto[] = Array.isArray(earnedQuery.data) ? earnedQuery.data : [];
  const earnedKeys = new Set(earned.map((b) => b.badgeKey));
  const allDefs: BadgeDefDto[] = Array.isArray(defsQuery.data) ? defsQuery.data : [];
  const availableToAward = allDefs.filter((d) => d.enabled && !earnedKeys.has(d.key));

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <Award className="h-4 w-4" /> Earned badges
            </CardTitle>
            <CardDescription>
              {isSelf ? "Badges you've earned. Hide any you'd rather not show on your public profile." : "Recognitions earned by this user."}
            </CardDescription>
          </div>
          {isAdminLike && (
            <Button
              size="sm"
              variant="outline"
              onClick={() => setAwardDialog({ open: true, badgeKey: availableToAward[0]?.key ?? "", reason: "" })}
              data-testid="button-award-badge"
              disabled={availableToAward.length === 0}
            >
              <Plus className="h-3.5 w-3.5 mr-1.5" /> Award badge
            </Button>
          )}
        </CardHeader>
        <CardContent>
          {earnedQuery.isLoading ? (
            <div className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Loading…</div>
          ) : earned.length === 0 ? (
            <p className="text-sm text-muted-foreground" data-testid="text-no-badges">
              {isSelf ? "You haven't earned any badges yet — keep at it!" : "No badges earned yet."}
            </p>
          ) : (
            <ul className="grid sm:grid-cols-2 lg:grid-cols-3 gap-3" data-testid="list-earned-badges">
              {earned.map((b) => (
                <li
                  key={b.id}
                  className={`relative rounded-lg border p-3 ${b.hidden ? "opacity-60" : ""}`}
                  data-testid={`badge-card-${b.badgeKey}`}
                >
                  <div className="flex items-start gap-3">
                    <div className="h-10 w-10 rounded-full bg-primary/10 flex items-center justify-center shrink-0">
                      <BadgeIcon icon={b.icon ?? "award"} className="h-5 w-5 text-primary" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        <p className="font-medium text-sm truncate">{b.name}</p>
                        {b.source === "manual" && (
                          <Badge variant="secondary" className="text-[10px] px-1.5 py-0 h-4">Awarded</Badge>
                        )}
                        {b.hidden && (
                          <Badge variant="outline" className="text-[10px] px-1.5 py-0 h-4">Hidden</Badge>
                        )}
                      </div>
                      <p className="text-xs text-muted-foreground line-clamp-2">{b.description}</p>
                      <p className="text-[11px] text-muted-foreground mt-1" data-testid={`text-badge-earned-${b.badgeKey}`}>
                        {b.source === "manual" && b.awardedByName
                          ? `Awarded by ${b.awardedByName} on ${fmtDate(b.earnedAt)}`
                          : `Earned ${fmtDate(b.earnedAt)}`}
                      </p>
                      {b.reason && (
                        <p className="text-[11px] italic text-muted-foreground mt-0.5" data-testid={`text-badge-reason-${b.badgeKey}`}>
                          "{b.reason}"
                        </p>
                      )}
                    </div>
                    {((isSelf && canSelfHide) || isAdminLike) && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button variant="ghost" size="icon" className="h-7 w-7 -mr-1" data-testid={`button-badge-menu-${b.badgeKey}`}>
                            <MoreVertical className="h-4 w-4" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {isSelf && canSelfHide && (
                            <DropdownMenuItem
                              onClick={() => toggleHidden.mutate({ badgeKey: b.badgeKey, hidden: !b.hidden })}
                              data-testid={`menu-toggle-hidden-${b.badgeKey}`}
                            >
                              {b.hidden ? (
                                <><Eye className="h-3.5 w-3.5 mr-2" /> Show on profile</>
                              ) : (
                                <><EyeOff className="h-3.5 w-3.5 mr-2" /> Hide from profile</>
                              )}
                            </DropdownMenuItem>
                          )}
                          {isAdminLike && (
                            <DropdownMenuItem
                              onClick={() => {
                                const reason = prompt(`Revoke "${b.name}" from this user? Optional reason for the audit log:`, "");
                                if (reason !== null) revoke.mutate({ badgeKey: b.badgeKey, reason: reason.trim() });
                              }}
                              data-testid={`menu-revoke-${b.badgeKey}`}
                            >
                              <Minus className="h-3.5 w-3.5 mr-2" /> Revoke badge
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {isHistoryViewer && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base flex items-center gap-2">
              <Award className="h-4 w-4" /> Badge history
            </CardTitle>
            <CardDescription>
              Auto-grants, manual awards, and revokes for this user. Visible to admins and managers.
            </CardDescription>
          </CardHeader>
          <CardContent>
            {historyQuery.isLoading ? (
              <div className="flex items-center gap-2 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Loading…
              </div>
            ) : (Array.isArray(historyQuery.data) ? historyQuery.data : []).length === 0 ? (
              <p className="text-sm text-muted-foreground">No badge activity yet.</p>
            ) : (
              <ul
                className="space-y-2 max-h-[360px] overflow-auto"
                data-testid="list-user-badge-history"
              >
                {(Array.isArray(historyQuery.data) ? historyQuery.data : []).map((entry) => (
                  <li
                    key={entry.id}
                    className="text-xs flex items-center gap-2 flex-wrap"
                    data-testid={`row-history-${entry.id}`}
                  >
                    <Badge
                      variant={
                        entry.action === "revoked"
                          ? "destructive"
                          : entry.action === "awarded"
                            ? "default"
                            : entry.action === "earned"
                              ? "secondary"
                              : "outline"
                      }
                      className="text-[10px]"
                    >
                      {entry.action}
                    </Badge>
                    <span className="font-medium">{entry.badgeName}</span>
                    {entry.actorName && (
                      <span className="text-muted-foreground">by {entry.actorName}</span>
                    )}
                    <span className="text-muted-foreground ml-auto">
                      {fmtDate(entry.createdAt)}
                    </span>
                    {entry.reason && (
                      <span className="basis-full text-muted-foreground italic pl-1">
                        "{entry.reason}"
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </CardContent>
        </Card>
      )}

      {isAdminLike && (
        <Dialog open={awardDialog.open} onOpenChange={(open) => setAwardDialog((d) => ({ ...d, open }))}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle>Award a badge</DialogTitle>
              <DialogDescription>Pick a badge and optionally note why this user earned it.</DialogDescription>
            </DialogHeader>
            <div className="space-y-3">
              <div>
                <Label htmlFor="award-badge-select">Badge</Label>
                <Select
                  value={awardDialog.badgeKey}
                  onValueChange={(v) => setAwardDialog((d) => ({ ...d, badgeKey: v }))}
                >
                  <SelectTrigger id="award-badge-select" data-testid="select-award-badge">
                    <SelectValue placeholder="Select a badge" />
                  </SelectTrigger>
                  <SelectContent>
                    {availableToAward.map((b) => (
                      <SelectItem key={b.key} value={b.key}>{b.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="award-reason">Reason (optional)</Label>
                <Textarea
                  id="award-reason"
                  rows={3}
                  value={awardDialog.reason}
                  onChange={(e) => setAwardDialog((d) => ({ ...d, reason: e.target.value }))}
                  placeholder="e.g. Outstanding work on the Q2 migration"
                  data-testid="input-award-reason"
                />
              </div>
            </div>
            <DialogFooter>
              <Button variant="outline" onClick={() => setAwardDialog({ open: false, badgeKey: "", reason: "" })}>Cancel</Button>
              <Button
                onClick={() => award.mutate({ badgeKey: awardDialog.badgeKey, reason: awardDialog.reason })}
                disabled={!awardDialog.badgeKey || award.isPending}
                data-testid="button-confirm-award"
              >
                {award.isPending ? <Loader2 className="h-3.5 w-3.5 mr-1.5 animate-spin" /> : <Award className="h-3.5 w-3.5 mr-1.5" />}
                Award
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </div>
  );
}

function TrendsTab({ userId }: { userId: string }) {
  const [bucket, setBucket] = useState<TrendBucket>("month");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [customOpen, setCustomOpen] = useState(false);

  const query = useQuery<ProfileTrendsResponse>({
    queryKey: ["/api/users", userId, "profile/trends", { bucket, from, to }],
    queryFn: async () => {
      const qs = new URLSearchParams();
      qs.set("bucket", bucket);
      if (from) qs.set("from", new Date(from).toISOString());
      if (to) qs.set("to", new Date(to + "T23:59:59").toISOString());
      return customFetch<ProfileTrendsResponse>(
        `/api/users/${userId}/profile/trends?${qs.toString()}`,
      );
    },
    enabled: !!userId,
  });

  return (
    <Card data-testid="trends-tab">
      <CardHeader>
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
          <div>
            <CardTitle className="text-base flex items-center gap-2">
              <BarChart3 className="h-4 w-4" />
              Performance trends
            </CardTitle>
            <CardDescription>
              Aggregated over time. Some metrics may be hidden by visibility settings.
            </CardDescription>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <Tabs value={bucket} onValueChange={(v) => setBucket(v as TrendBucket)}>
              <TabsList className="h-8">
                {(Object.keys(BUCKET_LABELS) as TrendBucket[]).map((b) => (
                  <TabsTrigger key={b} value={b} className="h-7 text-xs px-2.5" data-testid={`bucket-${b}`}>
                    {BUCKET_LABELS[b]}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            <Button
              variant="outline"
              size="sm"
              className="h-8"
              onClick={() => setCustomOpen((v) => !v)}
              data-testid="toggle-trends-custom-range"
            >
              Custom range
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {customOpen && (
          <div className="rounded-lg border p-3 grid sm:grid-cols-3 gap-3 items-end bg-muted/30">
            <div className="space-y-1">
              <Label className="text-xs">From</Label>
              <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="trends-from" />
            </div>
            <div className="space-y-1">
              <Label className="text-xs">To</Label>
              <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} data-testid="trends-to" />
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => { setFrom(""); setTo(""); }}
              data-testid="trends-clear-range"
            >
              Reset to defaults
            </Button>
          </div>
        )}

        {query.isLoading ? (
          <div className="flex items-center gap-2 text-sm text-muted-foreground py-8">
            <Loader2 className="h-4 w-4 animate-spin" /> Loading trends…
          </div>
        ) : query.data ? (
          <div className="grid md:grid-cols-2 gap-3">
            {METRIC_ORDER.map((key) => {
              const metric = (query.data!.metrics as Record<string, ProfileTrendMetric>)[key];
              if (!metric) return null;
              return <TrendChart key={key} metric={metric} bucket={bucket} />;
            })}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">Could not load trends.</p>
        )}
      </CardContent>
    </Card>
  );
}

export default function PublicProfilePage() {
  const { fmtDate, fmtTime, fmtDateTime } = useDateFormat();
  const [, params] = useRoute("/users/:userId");
  const userId = params?.userId ?? "";
  const { data: session } = useGetSession();
  const viewerRole = session?.user.role ?? "";
  const isAdminish = viewerRole === "super_admin" || viewerRole === "admin" || viewerRole === "manager";
  const isSuperAdmin = viewerRole === "super_admin";
  const isSelf = session?.user.id === userId;
  // Screenshots tab visibility is gated on the EFFECTIVE
  // `view_user_screenshots` permission — i.e. the same DB-aware path the
  // backend uses (canDbWithOverride). Out of the box only admin/super_admin
  // carry it, but admins can grant it via per-user overrides to a
  // delegated viewer; this hook re-checks once that override lands so the
  // tab appears without a code change. We still suppress on self because
  // it's intended as an admin-of-someone-else surface, not a self-monitor
  // dashboard.
  const canViewScreenshotsPerm = useCanPermission("view_user_screenshots", "view");
  const canViewScreenshots = !isSelf && canViewScreenshotsPerm;
  // Internal mode is admin/manager-only by design — it surfaces the full
  // privileged record (manager id, status, admin notes for admins). Self users
  // already see their own editable profile via the public view; they do not
  // get the internal mode toggle.
  const canSeeInternal = isAdminish && !isSelf;
  const [mode, setMode] = useState<ProfileMode>("public");
  // Default tab: Work for self, Overview for others. We need an effect (not
  // just useState's initial value) because session resolves asynchronously
  // and the route's userId can change while this component stays mounted —
  // without this, a self user can land on Overview on cold load, or carry a
  // stale "work" selection over to another user's profile.
  const [activeTab, setActiveTab] = useState<string>(isSelf ? "work" : "overview");
  useEffect(() => {
    setActiveTab((current) => {
      if (isSelf) {
        // First render after session resolves to "this is me": land on Work.
        return current === "overview" ? "work" : current;
      }
      // Viewing someone else: "work" tab doesn't exist for them.
      return current === "work" ? "overview" : current;
    });
  }, [isSelf, userId]);
  const qc = useQueryClient();
  const { toast } = useToast();

  const publicQuery = useGetUserPublicProfile(userId, {
    query: { queryKey: getGetUserPublicProfileQueryKey(userId), retry: false, enabled: !!userId },
  });
  const internalQuery = useQuery<PublicProfile>({
    queryKey: ["/api/users", userId, "profile/internal"],
    queryFn: () => customFetch<PublicProfile>(`/api/users/${userId}/profile/internal`),
    enabled: !!userId && canSeeInternal && mode === "internal",
    retry: false,
  });

  const profile = mode === "internal" && internalQuery.data ? internalQuery.data : publicQuery.data;
  const error = publicQuery.error as { status?: number; message?: string } | null;
  const profileHidden = error?.status === 403;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["/api/users", userId] });
    publicQuery.refetch();
    internalQuery.refetch();
  };

  const refreshAfterAvatar = () => {
    refresh();
    // The avatar shows up in the layout header (via session) and on every
    // place that renders this user's avatar (via the public profile query).
    qc.invalidateQueries({ queryKey: getGetSessionQueryKey() });
  };

  const isOnline = useMemo(() => {
    if (!profile?.lastSeenAt) return false;
    return Date.now() - new Date(profile.lastSeenAt).getTime() < 5 * 60 * 1000;
  }, [profile?.lastSeenAt]);

  if (!userId) return null;
  if (publicQuery.isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground p-6">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading profile…
      </div>
    );
  }
  if (profileHidden && !isAdminish && !isSelf) {
    return (
      <Card className="max-w-xl mx-auto mt-10">
        <CardHeader>
          <CardTitle>Profile not available</CardTitle>
          <CardDescription>This user's public profile is currently hidden.</CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/team" className="text-primary hover:underline">
            Back to team
          </Link>
        </CardContent>
      </Card>
    );
  }
  if (!profile) {
    return (
      <Card className="max-w-xl mx-auto mt-10">
        <CardHeader>
          <CardTitle>User not found</CardTitle>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="space-y-4 max-w-4xl mx-auto">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <Link href="/team" className="text-sm text-muted-foreground hover:underline">
          ← Back to team
        </Link>
        <div className="flex items-center gap-2 flex-wrap">
          {canSeeInternal && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Shield className="h-3.5 w-3.5" />
              <Tabs value={mode} onValueChange={(v) => setMode(v as ProfileMode)}>
                <TabsList className="h-8">
                  <TabsTrigger value="public" className="h-7 text-xs">
                    <Eye className="h-3 w-3 mr-1" />
                    Public view
                  </TabsTrigger>
                  <TabsTrigger value="internal" className="h-7 text-xs">
                    <EyeOff className="h-3 w-3 mr-1" />
                    Internal view
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
          )}
          {isSelf && (
            <Link href="/notifications/preferences">
              <Button variant="outline" size="sm" data-testid="link-profile-notification-preferences">
                <Bell className="h-3.5 w-3.5 mr-1.5" />
                Notifications
              </Button>
            </Link>
          )}
          {(isSelf || isAdminish) && profile && (
            <ExportReportDialog
              userId={userId}
              targetName={profile.name}
              targetEmail={profile.email ?? null}
              isAdminViewer={isAdminish}
            />
          )}
          {isSelf && <EditOwnProfileCard profile={profile} canEdit={true} onSaved={refresh} />}
        </div>
      </div>

      <ProfileHeader
        profile={profile}
        isOnline={isOnline}
        isSelf={isSelf}
        onAvatarUpdated={refreshAfterAvatar}
      />

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList
          className={`grid ${
            isSelf
              ? "grid-cols-5 max-w-2xl"
              : canViewScreenshots
                ? "grid-cols-5 max-w-2xl"
                : "grid-cols-4 max-w-xl"
          }`}
        >
          {isSelf && (
            <TabsTrigger value="work" data-testid="section-tab-work">
              <WorkIcon className="h-3.5 w-3.5 mr-1.5" />
              Work
            </TabsTrigger>
          )}
          <TabsTrigger value="overview" data-testid="section-tab-overview">Overview</TabsTrigger>
          <TabsTrigger value="activity" data-testid="section-tab-activity">
            <ActivityIcon className="h-3.5 w-3.5 mr-1.5" />
            Activity
          </TabsTrigger>
          {canViewScreenshots && (
            <TabsTrigger value="screenshots" data-testid="section-tab-screenshots">
              <Camera className="h-3.5 w-3.5 mr-1.5" />
              Screenshots
            </TabsTrigger>
          )}
          <TabsTrigger value="badges" data-testid="section-tab-badges">
            <Award className="h-3.5 w-3.5 mr-1.5" />
            Badges
          </TabsTrigger>
          <TabsTrigger value="trends" data-testid="section-tab-trends">
            <BarChart3 className="h-3.5 w-3.5 mr-1.5" />
            Trends
          </TabsTrigger>
        </TabsList>

        {isSelf && (
          <TabsContent value="work" className="mt-4">
            <WorkTab isSuperAdmin={isSuperAdmin} />
          </TabsContent>
        )}

        <TabsContent value="overview" className="mt-4">
          <div className="grid md:grid-cols-3 gap-4">
            <div className="md:col-span-2 space-y-4">
              <AboutCard profile={profile} />
              <StatsCard profile={profile} />
              {mode === "internal" && profile.adminNotes !== undefined && profile.adminNotes !== "" && (
                <Card>
                  <CardHeader>
                    <CardTitle className="text-base flex items-center gap-2">
                      <Shield className="h-4 w-4" /> Private admin notes
                    </CardTitle>
                  </CardHeader>
                  <CardContent className="text-sm whitespace-pre-wrap">{profile.adminNotes}</CardContent>
                </Card>
              )}
              {mode === "internal" && canSeeInternal && (
                <InternalWorkloadCard profile={profile} />
              )}
              {mode === "internal" && canSeeInternal && <AuditCard userId={userId} />}
              {profile && (() => {
                const viewerId = session?.user.id ?? "";
                const isAdminLike = viewerRole === "super_admin" || viewerRole === "admin";
                const isManagerOfTarget = viewerRole === "manager" && profile.managerId === viewerId;
                const canManage = isAdminLike || isManagerOfTarget || (viewerRole === "manager" && isSelf);
                const showCard = isSelf || isAdminLike || isManagerOfTarget;
                if (!showCard) return null;
                return (
                  <ScheduledReportsCard
                    userId={userId}
                    targetName={profile.name}
                    targetEmail={profile.email ?? null}
                    canManage={canManage}
                    allowTeamScope={viewerRole === "manager" || isAdminLike}
                    viewerId={viewerId}
                  />
                );
              })()}
            </div>
            <div className="space-y-4">
              <ContactCard profile={profile} />
              {isSelf && (
                <>
                  <Separator />
                  <FieldVisibilityCard profile={profile} canEdit={true} onSaved={refresh} />
                </>
              )}
            </div>
          </div>
        </TabsContent>

        <TabsContent value="activity" className="mt-4">
          <ActivityTab userId={userId} />
        </TabsContent>

        {canViewScreenshots && (
          <TabsContent value="screenshots" className="mt-4">
            <ScreenshotsTab userId={userId} />
          </TabsContent>
        )}

        <TabsContent value="badges" className="mt-4">
          <BadgesTab userId={userId} isSelf={isSelf} viewerRole={viewerRole} />
        </TabsContent>

        <TabsContent value="trends" className="mt-4">
          <TrendsTab userId={userId} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
