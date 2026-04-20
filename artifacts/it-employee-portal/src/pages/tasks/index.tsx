import { useState, useEffect, useMemo } from "react";
import {
  useListTasks, useCreateTask, useUpdateTask, useListRecurringRules,
  useListClients, useListTickets, useGetSession, customFetch,
  getListTasksQueryKey,
} from "@workspace/api-client-react";
import type { Task, TaskStatus, TicketPriority, UserRole, TaskInput, TaskUpdateInput } from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Search, Plus, CheckCircle2, AlertTriangle, Repeat, Clock, Ticket as TicketIcon } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { Link } from "wouter";
import { UserAvatar } from "@/components/user-avatar";

type TaskView = "mineToday" | "overdue" | "all" | "recurring";

const PRIORITY_COLORS: Record<string, string> = {
  Critical: "bg-red-100 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-400",
  High: "bg-orange-100 text-orange-700 border-orange-200 dark:bg-orange-900/30 dark:text-orange-400",
  Medium: "bg-yellow-100 text-yellow-700 border-yellow-200 dark:bg-yellow-900/30 dark:text-yellow-400",
  Low: "bg-green-100 text-green-700 border-green-200 dark:bg-green-900/30 dark:text-green-400",
};
const PRIORITY_RANK: Record<string, number> = { Critical: 0, High: 1, Medium: 2, Low: 3 };

const STATUS_COLORS: Record<string, string> = {
  "Pending": "bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-400",
  "In Progress": "bg-indigo-100 text-indigo-700 border-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-400",
  "Waiting": "bg-yellow-100 text-yellow-700 border-yellow-200 dark:bg-yellow-900/30 dark:text-yellow-400",
  "Completed": "bg-green-100 text-green-700 border-green-200 dark:bg-green-900/30 dark:text-green-400",
  "Cancelled": "bg-gray-100 text-gray-600 border-gray-200 dark:bg-gray-800 dark:text-gray-400",
};

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  sales: "Sales",
  billing: "Billing",
  read_only: "Read-only",
};

const STATUS_OPTIONS = ["Pending", "In Progress", "Waiting", "Completed", "Cancelled"] as const;
const PRIORITY_OPTIONS = ["Low", "Medium", "High", "Critical"] as const;
const ROLE_OPTIONS = ["technician", "dispatcher", "manager", "sales", "billing", "admin"] as const;

function startOfToday() { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }

function describeDue(dueIso: string, status: string) {
  const due = new Date(dueIso);
  const now = new Date();
  const isDone = status === "Completed" || status === "Cancelled";
  const overdue = !isDone && due.getTime() < now.getTime();
  const sameDay = due.toDateString() === now.toDateString();
  let text: string;
  if (sameDay) {
    text = `Due today ${due.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
  } else {
    const diffMs = due.getTime() - now.getTime();
    const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
    if (diffDays === 1) text = "Due tomorrow";
    else if (diffDays === -1) text = "Yesterday";
    else if (diffDays > 1 && diffDays < 7) text = `Due in ${diffDays} days`;
    else if (diffDays < 0 && diffDays > -7) text = `${Math.abs(diffDays)} days ago`;
    else text = due.toLocaleDateString([], { month: "short", day: "numeric", year: due.getFullYear() === now.getFullYear() ? undefined : "numeric" });
  }
  return { text, overdue };
}

function toDateTimeLocal(iso: string | undefined) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

interface TaskDialogProps {
  open: boolean;
  onClose: () => void;
  task?: Task | null;
  canEdit: boolean;
}

function TaskDialog({ open, onClose, task, canEdit }: TaskDialogProps) {
  const isEdit = !!task;
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: clients } = useListClients();
  const { data: allTickets } = useListTickets({ view: "all" });
  const { data: employees } = useQuery<{ id: string; name: string; role: string }[]>({
    queryKey: ["employees"],
    queryFn: () => customFetch<{ id: string; name: string; role: string }[]>("/api/employees"),
  });
  const createTask = useCreateTask();
  const updateTask = useUpdateTask();

  const defaultDue = useMemo(() => {
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(17, 0, 0, 0);
    return toDateTimeLocal(d.toISOString());
  }, []);

  type AssignType = "employee" | "role" | "unassigned";
  const [form, setForm] = useState<{
    title: string;
    assignType: AssignType;
    assignedToId: string;
    assignedRole: "" | UserRole;
    clientId: string;
    ticketId: string;
    dueDate: string;
    priority: TicketPriority;
    status: TaskStatus;
    notes: string;
  }>({
    title: "",
    assignType: "employee",
    assignedToId: "",
    assignedRole: "",
    clientId: "",
    ticketId: "",
    dueDate: defaultDue,
    priority: "Medium",
    status: "Pending",
    notes: "",
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (task) {
      setForm({
        title: task.title,
        assignType: task.assignedToId ? "employee" : task.assignedRole ? "role" : "unassigned",
        assignedToId: task.assignedToId ?? "",
        assignedRole: task.assignedRole ?? "",
        clientId: task.clientId ?? "",
        ticketId: task.ticketId ?? "",
        dueDate: toDateTimeLocal(task.dueDate),
        priority: task.priority,
        status: task.status,
        notes: task.notes ?? "",
      });
    } else {
      setForm({
        title: "",
        assignType: "employee",
        assignedToId: "",
        assignedRole: "",
        clientId: "",
        ticketId: "",
        dueDate: defaultDue,
        priority: "Medium",
        status: "Pending",
        notes: "",
      });
    }
  }, [open, task, defaultDue]);

  const ticketsForClient = useMemo(() => {
    if (!form.clientId) return allTickets ?? [];
    return (allTickets ?? []).filter(t => t.clientId === form.clientId);
  }, [allTickets, form.clientId]);

  function set<K extends keyof typeof form>(k: K, v: (typeof form)[K]) {
    setForm(f => ({ ...f, [k]: v }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title || !form.dueDate) return;
    setSaving(true);
    try {
      const dueIso = new Date(form.dueDate).toISOString();
      const assignedToId = form.assignType === "employee" ? (form.assignedToId || null) : null;
      const assignedRole: UserRole | null =
        form.assignType === "role" && form.assignedRole ? form.assignedRole : null;
      if (isEdit && task) {
        const data: TaskUpdateInput = {
          title: form.title,
          assignedToId,
          assignedRole,
          dueDate: dueIso,
          priority: form.priority,
          status: form.status,
          notes: form.notes,
        };
        await updateTask.mutateAsync({ id: task.id, data });
        toast({ title: "Task updated" });
      } else {
        const data: TaskInput = {
          title: form.title,
          assignedToId,
          assignedRole,
          clientId: form.clientId || null,
          ticketId: form.ticketId || null,
          dueDate: dueIso,
          priority: form.priority,
          status: form.status,
          notes: form.notes,
        };
        await createTask.mutateAsync({ data });
        toast({ title: "Task created" });
      }
      await qc.invalidateQueries({
        predicate: q => typeof q.queryKey?.[0] === "string" && (q.queryKey[0] as string).startsWith("/api/tasks"),
      });
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      toast({ title: isEdit ? "Could not update task" : "Could not create task", description: msg, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  const disabled = !canEdit;

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? (canEdit ? "Edit Task" : "View Task") : "New Task"}</DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label>Title *</Label>
            <Input value={form.title} onChange={e => set("title", e.target.value)} placeholder="What needs to be done?" required disabled={disabled} />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Assign To</Label>
              <Select value={form.assignType} onValueChange={v => set("assignType", v as AssignType)} disabled={disabled}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="employee">Specific employee</SelectItem>
                  <SelectItem value="role">Role / team</SelectItem>
                  <SelectItem value="unassigned">Unassigned</SelectItem>
                </SelectContent>
              </Select>
            </div>
            {form.assignType === "employee" && (
              <div className="space-y-1.5">
                <Label>Employee</Label>
                <Select value={form.assignedToId || "unassigned"} onValueChange={v => set("assignedToId", v === "unassigned" ? "" : v)} disabled={disabled}>
                  <SelectTrigger><SelectValue placeholder="Pick an employee" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="unassigned">Unassigned</SelectItem>
                    {employees?.map(e => (
                      <SelectItem key={e.id} value={e.id}>{e.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
            {form.assignType === "role" && (
              <div className="space-y-1.5">
                <Label>Role</Label>
                <Select value={form.assignedRole || "none"} onValueChange={v => set("assignedRole", v === "none" ? "" : (v as UserRole))} disabled={disabled}>
                  <SelectTrigger><SelectValue placeholder="Pick a role" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">None</SelectItem>
                    {ROLE_OPTIONS.map(r => (
                      <SelectItem key={r} value={r}>{ROLE_LABELS[r]}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}
          </div>

          {!isEdit && (
            <div className="grid grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Client (optional)</Label>
                <Select value={form.clientId || "none"} onValueChange={v => { set("clientId", v === "none" ? "" : v); set("ticketId", ""); }} disabled={disabled}>
                  <SelectTrigger><SelectValue placeholder="No client" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No client</SelectItem>
                    {clients?.map(c => (
                      <SelectItem key={c.id} value={c.id}>{c.businessName}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1.5">
                <Label>Ticket (optional)</Label>
                <Select value={form.ticketId || "none"} onValueChange={v => set("ticketId", v === "none" ? "" : v)} disabled={disabled}>
                  <SelectTrigger><SelectValue placeholder="No ticket" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No ticket</SelectItem>
                    {ticketsForClient.slice(0, 100).map(t => (
                      <SelectItem key={t.id} value={t.id}>#{t.ticketNumber} {t.title}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          <div className="grid grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label>Due *</Label>
              <Input type="datetime-local" value={form.dueDate} onChange={e => set("dueDate", e.target.value)} required disabled={disabled} />
            </div>
            <div className="space-y-1.5">
              <Label>Priority</Label>
              <Select value={form.priority} onValueChange={v => set("priority", v)} disabled={disabled}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PRIORITY_OPTIONS.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={form.status} onValueChange={v => set("status", v)} disabled={disabled}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Notes</Label>
            <Textarea value={form.notes} onChange={e => set("notes", e.target.value)} placeholder="Any context for this task..." rows={3} disabled={disabled} />
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>{canEdit ? "Cancel" : "Close"}</Button>
            {canEdit && (
              <Button type="submit" disabled={saving || !form.title || !form.dueDate}>
                {saving ? (isEdit ? "Saving..." : "Creating...") : (isEdit ? "Save Changes" : "Create Task")}
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RecurringTab() {
  const { data: rules, isLoading } = useListRecurringRules();
  if (isLoading) {
    return (
      <div className="divide-y divide-gray-100 dark:divide-gray-800">
        {[1, 2, 3].map(i => (
          <div key={i} className="p-4"><Skeleton className="h-5 w-2/3 mb-2" /><Skeleton className="h-4 w-1/3" /></div>
        ))}
      </div>
    );
  }
  if (!rules || rules.length === 0) {
    return (
      <div className="text-center py-16 text-gray-500">
        <Repeat className="mx-auto h-8 w-8 text-gray-300 mb-2" />
        <p className="font-medium">No recurring rules yet</p>
        <p className="text-sm mt-1">Recurring task rules will show here once configured.</p>
      </div>
    );
  }
  return (
    <div className="divide-y divide-gray-100 dark:divide-gray-800">
      {rules.map(r => (
        <div key={r.id} className="p-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-medium text-gray-900 dark:text-gray-100">{r.title}</span>
              <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${r.active ? "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-400" : "bg-gray-100 text-gray-500 border-gray-200 dark:bg-gray-800 dark:text-gray-400"}`}>
                {r.active ? "Active" : "Paused"}
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 mt-1">
              <span className="capitalize">{r.cadence}</span>
              <span>·</span>
              <span>{r.assignmentType === "employee" ? "Employee" : r.assignmentType === "role" ? "Role" : "Team"}: <span className="text-gray-700 dark:text-gray-300">{ROLE_LABELS[r.assignee] ?? r.assignee}</span></span>
              <span>·</span>
              <span>Next run {new Date(r.nextRunAt).toLocaleDateString([], { month: "short", day: "numeric" })}</span>
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export default function Tasks() {
  const [view, setView] = useState<TaskView>("mineToday");
  const [search, setSearch] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: session } = useGetSession();
  const currentUserId = session?.user?.id;
  const currentRole = session?.user?.role;
  const permissions = session?.permissions ?? [];
  const hasPerm = (p: string) => permissions.includes("*") || permissions.includes(p);
  const canCreateTasks = hasPerm("manage_tasks");
  const canManage = hasPerm("manage_tasks") || hasPerm("manage_team");

  const apiView = view === "recurring" ? "all" : view;
  const { data: tasks, isLoading } = useListTasks({ view: apiView }, { query: { enabled: view !== "recurring" } });
  const { data: allTickets } = useListTickets({ view: "all" });
  const ticketLookup = useMemo(() => {
    const m = new Map<string, { ticketNumber: number; title: string }>();
    (allTickets ?? []).forEach(t => m.set(t.id, { ticketNumber: t.ticketNumber, title: t.title }));
    return m;
  }, [allTickets]);
  const updateTask = useUpdateTask();

  function canEditTask(t: Task): boolean {
    if (canManage) return true;
    if (t.assignedToId && t.assignedToId === currentUserId) return true;
    if (t.assignedRole && currentRole && t.assignedRole === currentRole) return true;
    return false;
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (tasks ?? []).filter(t => {
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        (t.clientName ?? "").toLowerCase().includes(q) ||
        (t.assignedToName ?? "").toLowerCase().includes(q)
      );
    });
    const now = Date.now();
    const today0 = startOfToday().getTime();
    return [...list].sort((a, b) => {
      const aMine = (a.assignedToId && a.assignedToId === currentUserId) ? 0 : 1;
      const bMine = (b.assignedToId && b.assignedToId === currentUserId) ? 0 : 1;
      if (aMine !== bMine) return aMine - bMine;
      const aDone = a.status === "Completed" || a.status === "Cancelled";
      const bDone = b.status === "Completed" || b.status === "Cancelled";
      if (aDone !== bDone) return aDone ? 1 : -1;
      const aDue = new Date(a.dueDate).getTime();
      const bDue = new Date(b.dueDate).getTime();
      const aOver = !aDone && aDue < now ? 0 : 1;
      const bOver = !bDone && bDue < now ? 0 : 1;
      if (aOver !== bOver) return aOver - bOver;
      if (aDue !== bDue) return aDue - bDue;
      return (PRIORITY_RANK[a.priority] ?? 9) - (PRIORITY_RANK[b.priority] ?? 9);
    });
  }, [tasks, search, currentUserId]);

  async function quickComplete(t: Task, e: React.MouseEvent) {
    e.stopPropagation();
    try {
      await updateTask.mutateAsync({ id: t.id, data: { status: "Completed" } });
      await qc.invalidateQueries({ queryKey: getListTasksQueryKey({ view: apiView }) });
      await qc.invalidateQueries({
        predicate: q => typeof q.queryKey?.[0] === "string" && (q.queryKey[0] as string).startsWith("/api/tasks"),
      });
      toast({ title: "Task completed" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      toast({ title: "Could not complete task", description: msg, variant: "destructive" });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Tasks</h1>
        {canCreateTasks && (
          <Button onClick={() => setNewOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> New Task
          </Button>
        )}
      </div>

      <Card>
        <div className="p-4 border-b border-gray-200 dark:border-gray-800 flex flex-col sm:flex-row gap-4 justify-between bg-white dark:bg-gray-950 rounded-t-xl">
          <Tabs value={view} onValueChange={v => setView(v as TaskView)}>
            <TabsList className="flex flex-wrap h-auto p-1 gap-0.5">
              <TabsTrigger value="mineToday" className="text-xs sm:text-sm">Mine Today</TabsTrigger>
              <TabsTrigger value="overdue" className="text-xs sm:text-sm">Overdue</TabsTrigger>
              <TabsTrigger value="all" className="text-xs sm:text-sm">All</TabsTrigger>
              <TabsTrigger value="recurring" className="text-xs sm:text-sm">Recurring</TabsTrigger>
            </TabsList>
          </Tabs>
          {view !== "recurring" && (
            <div className="relative w-full sm:w-64">
              <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-500" />
              <Input
                placeholder="Search title, client, assignee..."
                className="pl-9 h-9"
                value={search}
                onChange={e => setSearch(e.target.value)}
              />
            </div>
          )}
        </div>

        <div>
          {view === "recurring" ? (
            <RecurringTab />
          ) : isLoading ? (
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              {[1, 2, 3, 4, 5].map(i => (
                <div key={i} className="p-4 flex items-center gap-4">
                  <Skeleton className="h-5 w-16" />
                  <div className="space-y-2 flex-1">
                    <Skeleton className="h-5 w-2/3" />
                    <Skeleton className="h-4 w-1/3" />
                  </div>
                  <Skeleton className="h-6 w-20" />
                </div>
              ))}
            </div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-16 text-gray-500">
              <p className="font-medium">No tasks found</p>
              <p className="text-sm mt-1">Try a different filter or search term.</p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              {filtered.map(t => {
                const due = describeDue(t.dueDate, t.status);
                const isDone = t.status === "Completed" || t.status === "Cancelled";
                const editable = canEditTask(t);
                return (
                  <div
                    key={t.id}
                    role="button"
                    tabIndex={0}
                    onClick={() => setEditing(t)}
                    onKeyDown={e => {
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setEditing(t);
                      }
                    }}
                    aria-label={`Open task ${t.title}`}
                    className="p-4 hover:bg-gray-50 dark:hover:bg-gray-900/50 transition-colors cursor-pointer group focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
                  >
                    <div className="flex flex-col sm:flex-row sm:items-start gap-3">
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 mb-1.5">
                          <span className={`text-sm font-medium group-hover:text-primary transition-colors ${isDone ? "text-gray-400 line-through" : "text-gray-900 dark:text-gray-100"}`}>
                            {t.title}
                          </span>
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${PRIORITY_COLORS[t.priority] ?? "bg-gray-100 text-gray-600"}`}>
                            {t.priority}
                          </span>
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${STATUS_COLORS[t.status] ?? "bg-gray-100 text-gray-600"}`}>
                            {t.status}
                          </span>
                          {t.recurring && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-violet-100 text-violet-700 border border-violet-200 dark:bg-violet-900/30 dark:text-violet-400">
                              <Repeat className="h-2.5 w-2.5" /> Recurring
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
                          <span className={`inline-flex items-center gap-1 ${due.overdue ? "text-red-600 dark:text-red-400 font-medium" : ""}`}>
                            {due.overdue ? <AlertTriangle className="h-3 w-3" /> : <Clock className="h-3 w-3" />}
                            {due.overdue ? `Overdue · ${due.text}` : due.text}
                          </span>
                          <span>·</span>
                          {t.assignedToName ? (
                            <span className="inline-flex items-center gap-1.5 text-gray-700 dark:text-gray-300">
                              <UserAvatar name={t.assignedToName} size="xs" />
                              {t.assignedToName}
                            </span>
                          ) : t.assignedRole ? (
                            <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300">{ROLE_LABELS[t.assignedRole] ?? t.assignedRole}</span>
                          ) : (
                            <span className="italic text-gray-400">Unassigned</span>
                          )}
                          {t.clientName && (<><span>·</span><span>{t.clientName}</span></>)}
                          {t.ticketId && (() => {
                            const tk = ticketLookup.get(t.ticketId);
                            return (
                              <>
                                <span>·</span>
                                <Link
                                  href={`/tickets/${t.ticketId}`}
                                  onClick={e => e.stopPropagation()}
                                  className="inline-flex items-center gap-1 text-primary hover:underline"
                                >
                                  <TicketIcon className="h-3 w-3" />
                                  {tk ? `#${tk.ticketNumber} ${tk.title}` : "Linked ticket"}
                                </Link>
                              </>
                            );
                          })()}
                        </div>
                      </div>
                      {editable && !isDone && (
                        <Button
                          size="sm"
                          variant="outline"
                          className="self-start"
                          onClick={e => quickComplete(t, e)}
                        >
                          <CheckCircle2 className="mr-1.5 h-3.5 w-3.5" /> Complete
                        </Button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </Card>

      {canManage && (
        <TaskDialog open={newOpen} onClose={() => setNewOpen(false)} canEdit={true} />
      )}
      <TaskDialog
        open={!!editing}
        onClose={() => setEditing(null)}
        task={editing}
        canEdit={editing ? canEditTask(editing) : false}
      />
    </div>
  );
}
