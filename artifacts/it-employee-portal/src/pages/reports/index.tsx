import { useState, useMemo } from "react";
import { useGetSession, useGetReportTickets, useGetReportTime, useGetReportTasks, useGetReportPto, useGetReportClients, useGetReportAudit } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Ticket, Clock, CheckSquare, CalendarOff, BarChart3, Building2, ShieldAlert } from "lucide-react";
import {
  BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Cell,
  PieChart, Pie, Legend,
} from "recharts";

const TONE_COLORS: Record<string, string> = {
  blue: "#3b82f6", green: "#22c55e", amber: "#f59e0b",
  violet: "#8b5cf6", indigo: "#6366f1", red: "#ef4444",
};

function toDateStr(d: Date) { return d.toISOString().slice(0, 10); }
function dfltFrom() { const d = new Date(); d.setDate(d.getDate() - 30); return toDateStr(d); }
function dfltTo() { return toDateStr(new Date()); }

function scopeLabel(s?: string) { return s === "team" ? "Your Team" : s === "personal" ? "Your Records" : "Company"; }

function ScopeBadge({ scope }: { scope?: string }) {
  const variant = scope === "team" ? "secondary" : scope === "personal" ? "outline" : "default";
  return <Badge variant={variant} className="text-xs">Viewing: {scopeLabel(scope)}</Badge>;
}

function StatCard({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <Card>
      <CardContent className="pt-5 pb-4">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-3xl font-bold mt-1">{value}</p>
        {sub && <p className="text-xs text-muted-foreground mt-0.5">{sub}</p>}
      </CardContent>
    </Card>
  );
}

function HBar({ data, color = "#3b82f6", height }: { data: { label: string; value: number }[]; color?: string; height?: number }) {
  if (!data.length) return <p className="text-sm text-muted-foreground py-4">No data for this period.</p>;
  const h = height ?? Math.max(220, data.length * 36);
  return (
    <ResponsiveContainer width="100%" height={h}>
      <BarChart data={data} layout="vertical" margin={{ left: 8, right: 24, top: 4, bottom: 4 }}>
        <XAxis type="number" tick={{ fontSize: 11 }} />
        <YAxis type="category" dataKey="label" width={140} tick={{ fontSize: 11 }} />
        <Tooltip />
        <Bar dataKey="value" radius={3} fill={color} />
      </BarChart>
    </ResponsiveContainer>
  );
}

function VBar({ data, color = "#3b82f6" }: { data: { label: string; value: number }[]; color?: string }) {
  if (!data.length) return <p className="text-sm text-muted-foreground py-4">No data for this period.</p>;
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={data} margin={{ left: 8, right: 8, top: 4, bottom: 40 }}>
        <XAxis dataKey="label" tick={{ fontSize: 10 }} angle={-25} textAnchor="end" />
        <YAxis tick={{ fontSize: 11 }} />
        <Tooltip />
        <Bar dataKey="value" radius={3} fill={color} />
      </BarChart>
    </ResponsiveContainer>
  );
}

function Donut({ data }: { data: { label: string; value: number; tone?: string }[] }) {
  if (!data.length) return <p className="text-sm text-muted-foreground py-4">No data for this period.</p>;
  const pd = data.map(d => ({ name: d.label, value: d.value, fill: TONE_COLORS[d.tone ?? "blue"] ?? "#3b82f6" }));
  return (
    <ResponsiveContainer width="100%" height={220}>
      <PieChart>
        <Pie data={pd} cx="50%" cy="45%" innerRadius={48} outerRadius={75} dataKey="value" nameKey="name">
          {pd.map((e, i) => <Cell key={i} fill={e.fill} />)}
        </Pie>
        <Tooltip formatter={(v: number, n: string) => [v, n]} />
        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
      </PieChart>
    </ResponsiveContainer>
  );
}

function MetricTable({ data }: { data: { label: string; value: number; tone?: string }[] }) {
  if (!data.length) return <p className="text-sm text-muted-foreground">No data for this period.</p>;
  const max = Math.max(...data.map(d => d.value), 1);
  return (
    <div className="space-y-2.5">
      {data.map((row, i) => (
        <div key={i} className="flex items-center gap-3">
          <span className="text-sm w-36 truncate shrink-0" title={row.label}>{row.label}</span>
          <div className="flex-1 bg-muted rounded-full h-2">
            <div className="h-2 rounded-full transition-all" style={{ width: `${(row.value / max) * 100}%`, background: TONE_COLORS[row.tone ?? "blue"] ?? "#3b82f6" }} />
          </div>
          <span className="text-sm font-medium w-10 text-right tabular-nums">{row.value}</span>
        </div>
      ))}
    </div>
  );
}

function DateRangePicker({ from, to, onChange }: { from: string; to: string; onChange: (f: string, t: string) => void }) {
  return (
    <div className="flex items-end gap-3">
      <div>
        <Label className="text-xs">From</Label>
        <Input type="date" className="h-8 text-sm w-36" value={from} onChange={e => onChange(e.target.value, to)} />
      </div>
      <div>
        <Label className="text-xs">To</Label>
        <Input type="date" className="h-8 text-sm w-36" value={to} onChange={e => onChange(from, e.target.value)} />
      </div>
    </div>
  );
}

function Loading() { return <div className="text-sm text-muted-foreground py-10 text-center">Loading...</div>; }

function OverviewTab({ from, to, scope }: { from: string; to: string; scope: string }) {
  const { data: tk } = useGetReportTickets({ from, to });
  const { data: tm } = useGetReportTime({ from, to });
  const { data: ts } = useGetReportTasks({ from, to });
  const { data: pt } = useGetReportPto({ from, to });
  return (
    <div className="space-y-6">
      <ScopeBadge scope={scope} />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatCard label="Total Tickets" value={tk?.total ?? "—"} sub={`${tk?.open ?? 0} open`} />
        <StatCard label="Hours Worked" value={tm ? `${tm.totalHours}h` : "—"} sub={`across ${tm?.employeeCount ?? 0} employees`} />
        <StatCard label="Tasks" value={ts?.total ?? "—"} sub={`${ts?.completionRate ?? 0}% completion rate`} />
        <StatCard label="PTO Requests" value={pt?.totalRequests ?? "—"} sub={`${pt?.pendingRequests ?? 0} pending`} />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {tk && tk.byStatus.length > 0 && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Ticket Status</CardTitle></CardHeader>
            <CardContent><Donut data={tk.byStatus} /></CardContent>
          </Card>
        )}
        {ts && ts.byStatus.length > 0 && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Task Status</CardTitle></CardHeader>
            <CardContent><Donut data={ts.byStatus} /></CardContent>
          </Card>
        )}
        {tm && tm.byEmployee.length > 0 && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Top Hours by Employee</CardTitle></CardHeader>
            <CardContent><MetricTable data={tm.byEmployee.slice(0, 6)} /></CardContent>
          </Card>
        )}
        {pt && pt.byType.length > 0 && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">PTO by Type</CardTitle></CardHeader>
            <CardContent><Donut data={pt.byType} /></CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function TicketsTab({ from, to }: { from: string; to: string }) {
  const { data, isLoading } = useGetReportTickets({ from, to });
  if (isLoading) return <Loading />;
  if (!data) return null;
  return (
    <div className="space-y-6">
      <ScopeBadge scope={data.scope} />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatCard label="Total Tickets" value={data.total} />
        <StatCard label="Open" value={data.open} />
        <StatCard label="Closed / Resolved" value={data.closed} />
        <StatCard label="Avg. Resolution Time" value={`${Math.round(data.avgResolutionHours)}h`} sub="for closed tickets" />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">By Status</CardTitle></CardHeader>
          <CardContent><Donut data={data.byStatus} /></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">By Priority</CardTitle></CardHeader>
          <CardContent><Donut data={data.byPriority} /></CardContent>
        </Card>
      </div>
      {data.byAssignee.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Tickets by Assignee</CardTitle></CardHeader>
          <CardContent><HBar data={data.byAssignee} color={TONE_COLORS.blue} /></CardContent>
        </Card>
      )}
      {data.byClient.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Tickets by Client</CardTitle></CardHeader>
          <CardContent><HBar data={data.byClient} color={TONE_COLORS.violet} /></CardContent>
        </Card>
      )}
    </div>
  );
}

function TimeTab({ from, to }: { from: string; to: string }) {
  const { data, isLoading } = useGetReportTime({ from, to });
  if (isLoading) return <Loading />;
  if (!data) return null;
  return (
    <div className="space-y-6">
      <ScopeBadge scope={data.scope} />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <StatCard label="Total Hours Worked" value={`${data.totalHours}h`} />
        <StatCard label="Employees" value={data.employeeCount} />
        <StatCard label="Avg Hours / Employee" value={`${data.avgHoursPerEmployee}h`} />
      </div>
      {data.byEmployee.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Hours by Employee</CardTitle></CardHeader>
          <CardContent>
            <HBar data={data.byEmployee.map(d => ({ ...d, value: Math.round(d.value * 10) / 10 }))} color={TONE_COLORS.blue} />
          </CardContent>
        </Card>
      )}
      {data.byWeekday.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Clock-Ins by Day of Week</CardTitle></CardHeader>
          <CardContent><VBar data={data.byWeekday} color={TONE_COLORS.indigo} /></CardContent>
        </Card>
      )}
    </div>
  );
}

function TasksTab({ from, to }: { from: string; to: string }) {
  const { data, isLoading } = useGetReportTasks({ from, to });
  if (isLoading) return <Loading />;
  if (!data) return null;
  return (
    <div className="space-y-6">
      <ScopeBadge scope={data.scope} />
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
        <StatCard label="Total Tasks" value={data.total} />
        <StatCard label="Completed" value={data.completed} />
        <StatCard label="Overdue" value={data.overdue} />
        <StatCard label="Completion Rate" value={`${data.completionRate}%`} />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">By Status</CardTitle></CardHeader>
          <CardContent><Donut data={data.byStatus} /></CardContent>
        </Card>
        {data.byAssignee.length > 0 && (
          <Card>
            <CardHeader className="pb-2"><CardTitle className="text-sm">Tasks by Assignee</CardTitle></CardHeader>
            <CardContent><MetricTable data={data.byAssignee} /></CardContent>
          </Card>
        )}
      </div>
    </div>
  );
}

function PtoTab({ from, to }: { from: string; to: string }) {
  const { data, isLoading } = useGetReportPto({ from, to });
  if (isLoading) return <Loading />;
  if (!data) return null;
  return (
    <div className="space-y-6">
      <ScopeBadge scope={data.scope} />
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
        <StatCard label="Total Requests" value={data.totalRequests} />
        <StatCard label="Pending Approval" value={data.pendingRequests} />
        <StatCard label="Approved" value={data.approvedRequests} />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">By Type</CardTitle></CardHeader>
          <CardContent><Donut data={data.byType} /></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">By Status</CardTitle></CardHeader>
          <CardContent><Donut data={data.byStatus} /></CardContent>
        </Card>
      </div>
      {data.byEmployee.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Requests by Employee</CardTitle></CardHeader>
          <CardContent><MetricTable data={data.byEmployee} /></CardContent>
        </Card>
      )}
    </div>
  );
}

function ClientsTab({ from, to }: { from: string; to: string }) {
  const { data, isLoading } = useGetReportClients({ from, to });
  if (isLoading) return <Loading />;
  if (!data) return null;
  return (
    <div className="space-y-6">
      <ScopeBadge scope={data.scope} />
      <div className="grid grid-cols-2 gap-4">
        <StatCard label="Total Clients" value={data.totalClients} />
        <StatCard label="Active This Period" value={data.activeClients} sub="had at least one ticket" />
      </div>
      {data.byTicketVolume.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Ticket Volume by Client</CardTitle></CardHeader>
          <CardContent><HBar data={data.byTicketVolume} color={TONE_COLORS.blue} /></CardContent>
        </Card>
      )}
      {data.byOpenTickets.length > 0 && (
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Open Tickets by Client</CardTitle></CardHeader>
          <CardContent><MetricTable data={data.byOpenTickets} /></CardContent>
        </Card>
      )}
    </div>
  );
}

function AuditTab({ from, to }: { from: string; to: string }) {
  const { data, isLoading } = useGetReportAudit({ from, to });
  if (isLoading) return <Loading />;
  if (!data) return null;
  return (
    <div className="space-y-6">
      <ScopeBadge scope={data.scope} />
      <div className="grid grid-cols-2 gap-4">
        <StatCard label="Total Audit Events" value={data.totalActions} />
      </div>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Events by Action Type</CardTitle></CardHeader>
          <CardContent><MetricTable data={data.byAction} /></CardContent>
        </Card>
        <Card>
          <CardHeader className="pb-2"><CardTitle className="text-sm">Most Active Users</CardTitle></CardHeader>
          <CardContent><MetricTable data={data.byUser} /></CardContent>
        </Card>
      </div>
    </div>
  );
}

export default function Reports() {
  const { data: session } = useGetSession();
  const role = session?.user.role ?? "";

  const [from, setFrom] = useState(dfltFrom);
  const [to, setTo] = useState(dfltTo);

  const isSuperAdmin = role === "super_admin";
  const isAdmin = role === "admin";
  const isManager = role === "manager";
  const isBilling = role === "billing";
  const isSales = role === "sales";

  const hasReporting = isSuperAdmin || isAdmin || isManager;
  const hasClients = isSuperAdmin || isAdmin || isSales || isBilling;
  const overviewScope = isSuperAdmin || isAdmin ? "company" : isManager ? "team" : "personal";

  const tabs = useMemo(() => {
    const t: { id: string; label: string; icon: React.ElementType }[] = [];
    if (hasReporting) t.push({ id: "overview", label: "Overview",          icon: BarChart3 });
    if (hasReporting) t.push({ id: "tickets",  label: "Tickets",           icon: Ticket });
    if (hasReporting) t.push({ id: "time",     label: "Time & Attendance", icon: Clock });
    if (hasReporting) t.push({ id: "tasks",    label: "Tasks",             icon: CheckSquare });
    if (hasReporting) t.push({ id: "pto",      label: "People & PTO",      icon: CalendarOff });
    if (hasClients)   t.push({ id: "clients",  label: "Clients",           icon: Building2 });
    if (isSuperAdmin) t.push({ id: "audit",    label: "Audit & System",    icon: ShieldAlert });
    return t;
  }, [role]);

  const subtitle =
    (isSuperAdmin || isAdmin) ? "Company-wide analytics across tickets, time, tasks, and PTO." :
    isManager ? "Analytics scoped to your team's activity." :
    (isBilling || isSales) ? "Client health and ticket activity." : "";

  if (!tabs.length) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold tracking-tight">Reports</h1>
        <Card>
          <CardContent className="py-12 text-center text-muted-foreground text-sm">
            You don't have access to reports. Contact your administrator if you believe this is an error.
          </CardContent>
        </Card>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 pb-2 border-b">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Reports</h1>
          {subtitle && <p className="text-sm text-muted-foreground mt-0.5 max-w-lg">{subtitle}</p>}
        </div>
        <DateRangePicker from={from} to={to} onChange={(f, t) => { setFrom(f); setTo(t); }} />
      </div>

      <Tabs defaultValue={tabs[0].id}>
        <TabsList className="flex-wrap h-auto gap-1 mb-2">
          {tabs.map(tab => {
            const Icon = tab.icon;
            return (
              <TabsTrigger key={tab.id} value={tab.id}>
                <Icon className="h-4 w-4 mr-1.5" />
                {tab.label}
              </TabsTrigger>
            );
          })}
        </TabsList>

        <TabsContent value="overview" className="mt-4"><OverviewTab from={from} to={to} scope={overviewScope} /></TabsContent>
        <TabsContent value="tickets"  className="mt-4"><TicketsTab  from={from} to={to} /></TabsContent>
        <TabsContent value="time"     className="mt-4"><TimeTab     from={from} to={to} /></TabsContent>
        <TabsContent value="tasks"    className="mt-4"><TasksTab    from={from} to={to} /></TabsContent>
        <TabsContent value="pto"      className="mt-4"><PtoTab      from={from} to={to} /></TabsContent>
        <TabsContent value="clients"  className="mt-4"><ClientsTab  from={from} to={to} /></TabsContent>
        <TabsContent value="audit"    className="mt-4"><AuditTab    from={from} to={to} /></TabsContent>
      </Tabs>
    </div>
  );
}
