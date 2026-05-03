import {
  useGetDashboard,
  useClockIn,
  useClockOut,
  useGetTimeClockStatus,
  getGetTimeClockStatusQueryKey,
  getGetDashboardQueryKey,
  useGetDashboardLayout,
  useUpdateDashboardLayout,
  getGetDashboardLayoutQueryKey,
  type DashboardResponse,
  type DashboardTrendPoint,
  type Ticket,
  type Task,
  type Announcement,
  type DailyChecklist,
} from "@workspace/api-client-react";
import { useDateFormat } from "@/hooks/use-date-format";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Clock, Play, Square, CheckCircle2, AlertCircle, Ticket as TicketIcon,
  Calendar as CalendarIcon, Megaphone, Activity, CheckSquare, ListChecks,
  PieChart as PieChartIcon, BarChart3, GripVertical, Pencil, Save, X,
} from "lucide-react";
import { Link } from "wouter";
import { useEffect, useMemo, useState } from "react";
import {
  PieChart, Pie, Cell, BarChart, Bar, XAxis, YAxis, Tooltip,
  ResponsiveContainer, Legend,
} from "recharts";
import {
  DndContext, closestCenter, KeyboardSensor, PointerSensor, TouchSensor,
  useSensor, useSensors, type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext, arrayMove, rectSortingStrategy, sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { cn } from "@/lib/utils";

// ---------------------------------------------------------------------------
// Tile registry
// ---------------------------------------------------------------------------

type TileSpan = string; // tailwind col-span classes
type TileDef = {
  id: string;
  span: TileSpan;
};

// 12-col responsive grid. Default order matches the previous layout closely:
// 4 metric cards, then the 5th wraps; charts come next; then the 2/3+1/3 split
// for the existing data cards.
const TILES: TileDef[] = [
  { id: "metric-open",            span: "col-span-12 sm:col-span-6 lg:col-span-3" },
  { id: "metric-unassigned",      span: "col-span-12 sm:col-span-6 lg:col-span-3" },
  { id: "metric-overdue-tickets", span: "col-span-12 sm:col-span-6 lg:col-span-3" },
  { id: "metric-overdue-tasks",   span: "col-span-12 sm:col-span-6 lg:col-span-3" },
  { id: "metric-unread",          span: "col-span-12 sm:col-span-6 lg:col-span-3" },
  { id: "chart-tickets",          span: "col-span-12 lg:col-span-5" },
  { id: "chart-trend",            span: "col-span-12 lg:col-span-7" },
  { id: "my-tickets",             span: "col-span-12 lg:col-span-8" },
  { id: "announcements",          span: "col-span-12 lg:col-span-4" },
  { id: "my-tasks",               span: "col-span-12 lg:col-span-8" },
  { id: "checklist",              span: "col-span-12 lg:col-span-4" },
];

const DEFAULT_ORDER = TILES.map((t) => t.id);
const TILE_SPAN: Record<string, string> = Object.fromEntries(
  TILES.map((t) => [t.id, t.span]),
);
const KNOWN_TILE = new Set(DEFAULT_ORDER);

function reconcileOrder(saved: string[] | undefined): string[] {
  // Drop unknown ids, then append any new tiles the user hasn't seen yet so
  // future additions still show up in everyone's dashboard.
  if (!saved || saved.length === 0) return DEFAULT_ORDER;
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of saved) {
    if (KNOWN_TILE.has(id) && !seen.has(id)) {
      result.push(id);
      seen.add(id);
    }
  }
  for (const id of DEFAULT_ORDER) {
    if (!seen.has(id)) result.push(id);
  }
  return result;
}

// ---------------------------------------------------------------------------
// Chart helpers
// ---------------------------------------------------------------------------

const PRIORITY_COLORS: Record<string, string> = {
  Critical: "#ef4444",
  High:     "#f97316",
  Medium:   "#3b82f6",
  Low:      "#22c55e",
};
const PRIORITY_FALLBACK = "#6b7280";

function buildPriorityBreakdown(tickets: Ticket[] | undefined) {
  if (!tickets?.length) return [] as { name: string; value: number; fill: string }[];
  const counts = new Map<string, number>();
  for (const t of tickets) {
    counts.set(t.priority, (counts.get(t.priority) ?? 0) + 1);
  }
  return Array.from(counts.entries()).map(([name, value]) => ({
    name,
    value,
    fill: PRIORITY_COLORS[name] ?? PRIORITY_FALLBACK,
  }));
}

function EmptyChart({ message }: { message: string }) {
  return (
    <div className="flex h-[220px] items-center justify-center text-sm text-muted-foreground">
      {message}
    </div>
  );
}

function TicketsBreakdownChart({ tickets }: { tickets: Ticket[] | undefined }) {
  const data = useMemo(() => buildPriorityBreakdown(tickets), [tickets]);
  if (data.length === 0) return <EmptyChart message="No active tickets to chart." />;
  return (
    <ResponsiveContainer width="100%" height={220}>
      <PieChart>
        <Pie
          data={data}
          dataKey="value"
          nameKey="name"
          cx="50%"
          cy="50%"
          innerRadius={50}
          outerRadius={80}
          paddingAngle={2}
        >
          {data.map((d) => <Cell key={d.name} fill={d.fill} />)}
        </Pie>
        <Tooltip
          contentStyle={{
            background: "hsl(var(--background))",
            border: "1px solid hsl(var(--border))",
            borderRadius: 8,
            fontSize: 12,
          }}
          formatter={(value: number, name: string) => [value, name]}
        />
        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
      </PieChart>
    </ResponsiveContainer>
  );
}

function TrendChart({ trend }: { trend: DashboardTrendPoint[] | undefined }) {
  const hasData = (trend ?? []).some((p) => p.opened > 0 || p.closed > 0);
  if (!trend?.length || !hasData) {
    return <EmptyChart message="No ticket activity in the last 7 days." />;
  }
  return (
    <ResponsiveContainer width="100%" height={220}>
      <BarChart data={trend} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
        <XAxis dataKey="label" tick={{ fontSize: 11, fill: "currentColor" }} className="text-muted-foreground" />
        <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: "currentColor" }} className="text-muted-foreground" />
        <Tooltip
          contentStyle={{
            background: "hsl(var(--background))",
            border: "1px solid hsl(var(--border))",
            borderRadius: 8,
            fontSize: 12,
          }}
          cursor={{ fill: "hsl(var(--muted) / 0.4)" }}
        />
        <Legend iconType="circle" iconSize={8} wrapperStyle={{ fontSize: 11 }} />
        <Bar dataKey="opened" name="Opened" fill="#3b82f6" radius={[3, 3, 0, 0]} />
        <Bar dataKey="closed" name="Closed" fill="#22c55e" radius={[3, 3, 0, 0]} />
      </BarChart>
    </ResponsiveContainer>
  );
}

// ---------------------------------------------------------------------------
// Sortable wrapper
// ---------------------------------------------------------------------------

function SortableTile({
  id, editing, span, children,
}: {
  id: string;
  editing: boolean;
  span: string;
  children: React.ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id, disabled: !editing });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.6 : 1,
  };
  return (
    <div
      ref={setNodeRef}
      style={style}
      className={cn(
        span,
        "relative",
        editing && "rounded-xl outline-dashed outline-2 outline-offset-2 outline-primary/40",
      )}
      data-testid={`dashboard-tile-${id}`}
    >
      {editing && (
        <button
          type="button"
          {...attributes}
          {...listeners}
          aria-label={`Reorder ${id}`}
          className="absolute -top-2 -right-2 z-10 flex h-7 w-7 items-center justify-center rounded-full border bg-background shadow-md text-muted-foreground hover:text-foreground cursor-grab active:cursor-grabbing touch-none"
          data-testid={`dashboard-tile-handle-${id}`}
        >
          <GripVertical size={14} />
        </button>
      )}
      <div className={cn(editing && "pointer-events-none select-none")}>
        {children}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Tile content renderers (one per id)
// ---------------------------------------------------------------------------

function MetricTile({
  label, value, tone,
}: { label: string; value: number | string; tone: "positive" | "negative" | "neutral" }) {
  return (
    <Card className="h-full">
      <CardContent className="p-6">
        <div className="flex items-center justify-between space-y-0 pb-2">
          <p className="text-sm font-medium text-gray-500 dark:text-gray-400">{label}</p>
          {tone === "positive" && <CheckCircle2 className="h-4 w-4 text-green-500" />}
          {tone === "negative" && <AlertCircle className="h-4 w-4 text-red-500" />}
          {tone === "neutral" && <Activity className="h-4 w-4 text-gray-400" />}
        </div>
        <div className="text-3xl font-bold">{value}</div>
      </CardContent>
    </Card>
  );
}

function findMetric(dashboard: DashboardResponse | undefined, label: string) {
  return dashboard?.metrics?.find((m) => m.label === label);
}

function MyTicketsTile({ tickets }: { tickets: Ticket[] | undefined }) {
  return (
    <Card className="h-full">
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-lg font-semibold flex items-center gap-2">
          <TicketIcon className="h-5 w-5 text-primary" /> My Active Tickets
        </CardTitle>
        <Link href="/tickets" className="text-sm text-primary hover:underline">View all</Link>
      </CardHeader>
      <CardContent>
        {!tickets?.length ? (
          <div className="text-center py-6 text-gray-500">No active tickets assigned to you.</div>
        ) : (
          <div className="space-y-4">
            {tickets.slice(0, 5).map((ticket) => (
              <div key={ticket.id} className="flex items-center justify-between p-3 rounded-lg border border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
                <div className="min-w-0 flex-1">
                  <Link href={`/tickets/${ticket.id}`} className="font-medium text-sm hover:text-primary truncate block">
                    {ticket.title}
                  </Link>
                  <div className="flex items-center gap-2 mt-1 text-xs text-gray-500">
                    <span className="truncate">{ticket.clientName}</span>
                    <span>•</span>
                    <span>{ticket.status}</span>
                  </div>
                </div>
                <Badge
                  variant={ticket.priority === "Critical" || ticket.priority === "High" ? "destructive" : "secondary"}
                  className="ml-2 whitespace-nowrap"
                >
                  {ticket.priority}
                </Badge>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function MyTasksTile({ tasks, fmtDate }: { tasks: Task[] | undefined; fmtDate: (d?: string | null) => string }) {
  return (
    <Card className="h-full">
      <CardHeader className="flex flex-row items-center justify-between pb-2">
        <CardTitle className="text-lg font-semibold flex items-center gap-2">
          <CheckSquare className="h-5 w-5 text-primary" /> My Tasks
        </CardTitle>
        <Link href="/tasks" className="text-sm text-primary hover:underline">View all</Link>
      </CardHeader>
      <CardContent>
        {!tasks?.length ? (
          <div className="text-center py-6 text-gray-500">No tasks assigned to you.</div>
        ) : (
          <div className="space-y-3">
            {tasks.slice(0, 5).map((task) => (
              <div key={task.id} className="flex items-start gap-3 p-3 rounded-lg border border-gray-100 dark:border-gray-800 hover:bg-gray-50 dark:hover:bg-gray-800/50 transition-colors">
                <div className="mt-0.5 h-4 w-4 rounded border border-gray-300 dark:border-gray-600 flex-shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="font-medium text-sm truncate">{task.title}</div>
                  <div className="flex items-center gap-2 mt-1 text-xs text-gray-500">
                    {task.clientName && <span className="truncate">{task.clientName}</span>}
                    {task.clientName && <span>•</span>}
                    <span className="flex items-center gap-1">
                      <CalendarIcon className="h-3 w-3" />
                      {fmtDate(task.dueDate)}
                    </span>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function AnnouncementsTile({ items, fmtDate }: { items: Announcement[] | undefined; fmtDate: (d?: string | null) => string }) {
  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-lg font-semibold flex items-center gap-2">
          <Megaphone className="h-5 w-5 text-primary" /> Announcements
        </CardTitle>
      </CardHeader>
      <CardContent>
        {!items?.length ? (
          <div className="text-center py-6 text-gray-500">No recent announcements.</div>
        ) : (
          <div className="space-y-4">
            {items.slice(0, 3).map((ann) => (
              <div key={ann.id} className="border-b border-gray-100 dark:border-gray-800 pb-3 last:border-0 last:pb-0">
                <div className="font-medium text-sm mb-1">{ann.title}</div>
                <p className="text-xs text-gray-600 dark:text-gray-400 line-clamp-2">{ann.body}</p>
                <div className="text-[10px] text-gray-500 mt-2">
                  {ann.publishedByName} • {fmtDate(ann.publishedAt)}
                </div>
              </div>
            ))}
            <Link href="/announcements" className="block text-center text-sm text-primary hover:underline mt-2">
              View all announcements
            </Link>
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function ChecklistTile({ checklist }: { checklist: DailyChecklist | undefined }) {
  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-lg font-semibold flex items-center gap-2">
          <ListChecks className="h-5 w-5 text-primary" /> Daily Checklist
        </CardTitle>
      </CardHeader>
      <CardContent>
        {checklist ? (
          <div className="space-y-3">
            <div className="flex items-center justify-between text-sm mb-2">
              <span className="text-gray-500">Progress</span>
              <span className="font-medium">{checklist.completionPercent}%</span>
            </div>
            <div className="w-full bg-gray-100 dark:bg-gray-800 rounded-full h-2">
              <div
                className="bg-primary h-2 rounded-full transition-all duration-500"
                style={{ width: `${checklist.completionPercent}%` }}
              />
            </div>
            <Link href="/checklists" className="block w-full">
              <Button variant="outline" className="w-full mt-4 text-sm">
                Complete Checklist
              </Button>
            </Link>
          </div>
        ) : (
          <div className="text-center py-6 text-gray-500 text-sm">No checklist for today.</div>
        )}
      </CardContent>
    </Card>
  );
}

function ChartCard({ icon, title, children }: { icon: React.ReactNode; title: string; children: React.ReactNode }) {
  return (
    <Card className="h-full">
      <CardHeader className="pb-2">
        <CardTitle className="text-lg font-semibold flex items-center gap-2">
          {icon} {title}
        </CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

function renderTile(id: string, dashboard: DashboardResponse | undefined, fmtDate: (d?: string | null) => string) {
  switch (id) {
    case "metric-open": {
      const m = findMetric(dashboard, "Open tickets");
      return <MetricTile label="Open tickets" value={m?.value ?? 0} tone="neutral" />;
    }
    case "metric-unassigned": {
      const m = findMetric(dashboard, "Unassigned");
      return <MetricTile label="Unassigned" value={m?.value ?? 0} tone="neutral" />;
    }
    case "metric-overdue-tickets": {
      const m = findMetric(dashboard, "Overdue tickets");
      return <MetricTile label="Overdue tickets" value={m?.value ?? 0} tone={(m?.value ?? 0) > 0 ? "negative" : "positive"} />;
    }
    case "metric-overdue-tasks": {
      const m = findMetric(dashboard, "Overdue tasks");
      return <MetricTile label="Overdue tasks" value={m?.value ?? 0} tone={(m?.value ?? 0) > 0 ? "negative" : "positive"} />;
    }
    case "metric-unread": {
      const m = findMetric(dashboard, "Unread notifications");
      return <MetricTile label="Unread notifications" value={m?.value ?? 0} tone="neutral" />;
    }
    case "chart-tickets":
      return (
        <ChartCard icon={<PieChartIcon className="h-5 w-5 text-primary" />} title="Tickets breakdown">
          <TicketsBreakdownChart tickets={dashboard?.myTickets} />
        </ChartCard>
      );
    case "chart-trend":
      return (
        <ChartCard icon={<BarChart3 className="h-5 w-5 text-primary" />} title="Recent activity (7 days)">
          <TrendChart trend={dashboard?.ticketTrend} />
        </ChartCard>
      );
    case "my-tickets":
      return <MyTicketsTile tickets={dashboard?.myTickets} />;
    case "my-tasks":
      return <MyTasksTile tasks={dashboard?.myTasks} fmtDate={fmtDate} />;
    case "announcements":
      return <AnnouncementsTile items={dashboard?.announcements} fmtDate={fmtDate} />;
    case "checklist":
      return <ChecklistTile checklist={dashboard?.checklist} />;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

export default function Portal() {
  const { fmtDate } = useDateFormat();
  const queryClient = useQueryClient();
  const { data: dashboard, isLoading: dashboardLoading } = useGetDashboard();
  const { data: clockStatus, isLoading: clockLoading } = useGetTimeClockStatus();
  const { data: layout } = useGetDashboardLayout();
  const updateLayout = useUpdateDashboardLayout();
  const clockInMutation = useClockIn();
  const clockOutMutation = useClockOut();

  // The order being shown right now. Synced from the server when it arrives,
  // and replaced locally during edit-mode drags.
  const [order, setOrder] = useState<string[]>(DEFAULT_ORDER);
  // Snapshot of the order taken when the user enters edit mode, so Cancel
  // can restore exactly what they had before any drags.
  const [editing, setEditing] = useState(false);
  const [preEditOrder, setPreEditOrder] = useState<string[]>(DEFAULT_ORDER);

  useEffect(() => {
    if (!editing) {
      setOrder(reconcileOrder(layout?.tileOrder));
    }
  }, [layout?.tileOrder, editing]);

  const sensors = useSensors(
    // Require a small drag distance so clicking links inside cards (when not
    // in edit mode) never accidentally starts a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  const handleClockIn = () => {
    clockInMutation.mutate({ data: {} }, {
      onSuccess: (data) => {
        queryClient.setQueryData(getGetTimeClockStatusQueryKey(), data);
        queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
      },
    });
  };

  const handleClockOut = () => {
    clockOutMutation.mutate({ data: {} }, {
      onSuccess: (data) => {
        queryClient.setQueryData(getGetTimeClockStatusQueryKey(), data);
        queryClient.invalidateQueries({ queryKey: getGetDashboardQueryKey() });
        queryClient.invalidateQueries({
          predicate: (q) => {
            const k = q.queryKey?.[0];
            return typeof k === "string" && k.startsWith("/api/tickets");
          },
        });
      },
    });
  };

  const handleEnterEdit = () => {
    setPreEditOrder(order);
    setEditing(true);
  };

  const handleCancel = () => {
    setOrder(preEditOrder);
    setEditing(false);
  };

  const handleSave = () => {
    updateLayout.mutate(
      { data: { tileOrder: order } },
      {
        onSuccess: (data) => {
          queryClient.setQueryData(getGetDashboardLayoutQueryKey(), data);
          setEditing(false);
        },
      },
    );
  };

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setOrder((prev) => {
      const oldIndex = prev.indexOf(String(active.id));
      const newIndex = prev.indexOf(String(over.id));
      if (oldIndex < 0 || newIndex < 0) return prev;
      return arrayMove(prev, oldIndex, newIndex);
    });
  };

  // Allow Escape to dismiss edit mode (cancels changes) for keyboard users.
  useEffect(() => {
    if (!editing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") handleCancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, preEditOrder]);

  if (dashboardLoading) {
    return (
      <div className="space-y-6">
        <h1 className="text-2xl font-bold tracking-tight">Dashboard</h1>
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((i) => <Skeleton key={i} className="h-32 w-full rounded-xl" />)}
        </div>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <Skeleton className="h-96 col-span-2 rounded-xl" />
          <Skeleton className="h-96 rounded-xl" />
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="text-2xl font-bold tracking-tight text-gray-900 dark:text-white">Dashboard</h1>

        <div className="flex items-center gap-3 flex-wrap">
          {!editing ? (
            <Button
              size="sm"
              variant="outline"
              onClick={handleEnterEdit}
              className="h-9"
              data-testid="button-edit-dashboard"
            >
              <Pencil className="h-3.5 w-3.5 mr-1.5" /> Edit Dashboard
            </Button>
          ) : (
            <>
              <Button
                size="sm"
                variant="ghost"
                onClick={handleCancel}
                className="h-9"
                data-testid="button-cancel-dashboard-edit"
              >
                <X className="h-3.5 w-3.5 mr-1.5" /> Cancel
              </Button>
              <Button
                size="sm"
                onClick={handleSave}
                disabled={updateLayout.isPending}
                className="h-9"
                data-testid="button-save-dashboard-edit"
              >
                <Save className="h-3.5 w-3.5 mr-1.5" />
                {updateLayout.isPending ? "Saving..." : "Save"}
              </Button>
            </>
          )}

          <div className="bg-white dark:bg-gray-800 rounded-lg shadow-sm border border-gray-200 dark:border-gray-700 p-1 flex items-center">
            <div className="px-3 py-1.5 flex items-center gap-2 border-r border-gray-100 dark:border-gray-700">
              <Clock className="h-4 w-4 text-gray-500" />
              <span className="text-sm font-medium">
                {clockLoading ? "..." : clockStatus?.isClockedIn ? "Clocked In" : "Clocked Out"}
              </span>
            </div>
            <div className="px-1">
              {!clockStatus?.isClockedIn ? (
                <Button size="sm" onClick={handleClockIn} disabled={clockInMutation.isPending} className="h-7 text-xs bg-green-600 hover:bg-green-700 text-white">
                  <Play className="h-3 w-3 mr-1" /> Clock In
                </Button>
              ) : (
                <Button size="sm" variant="destructive" onClick={handleClockOut} disabled={clockOutMutation.isPending} className="h-7 text-xs">
                  <Square className="h-3 w-3 mr-1" /> Clock Out
                </Button>
              )}
            </div>
          </div>
        </div>
      </div>

      {editing && (
        <div className="rounded-md border border-dashed border-primary/40 bg-primary/5 px-3 py-2 text-xs text-muted-foreground">
          Drag the handle on each tile to rearrange your dashboard. Press <kbd className="px-1 py-0.5 rounded border bg-background text-[10px]">Esc</kbd> to cancel.
        </div>
      )}

      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={order} strategy={rectSortingStrategy}>
          <div className="grid grid-cols-12 gap-4 lg:gap-6 auto-rows-min">
            {order.map((id) => (
              <SortableTile
                key={id}
                id={id}
                editing={editing}
                span={TILE_SPAN[id] ?? "col-span-12"}
              >
                {renderTile(id, dashboard, fmtDate)}
              </SortableTile>
            ))}
          </div>
        </SortableContext>
      </DndContext>
    </div>
  );
}
