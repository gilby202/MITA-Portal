import { useState, useEffect, useMemo, useRef } from "react";
import {
  useListTasks, useCreateTask, useUpdateTask, useListRecurringRules,
  useCreateRecurringRule, useUpdateRecurringRule, useDeleteRecurringRule,
  useRunRecurringRule, useListRecurringRuleRuns,
  useListClients, useListTickets, useGetSession, customFetch,
  getListTasksQueryKey, getListRecurringRulesQueryKey,
  getListRecurringRuleRunsQueryKey,
  useAddTaskToChecklist,
} from "@workspace/api-client-react";
import type {
  Task, TaskStatus, TicketPriority, UserRole, TaskInput, TaskUpdateInput,
  RecurringRule, RecurringRuleInput, RecurringRuleUpdateInput,
} from "@workspace/api-client-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { MentionInput } from "@/components/mention-input";
import { Checkbox } from "@/components/ui/checkbox";
import { Search, Plus, CheckCircle2, AlertTriangle, Repeat, Clock, Ticket as TicketIcon, MoreVertical, Pencil, Pause, Play, Trash2, ChevronRight, Zap, History, User as UserIcon, Calendar as CalendarIcon } from "lucide-react";
import {
  Popover, PopoverTrigger, PopoverContent,
} from "@/components/ui/popover";
import {
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem,
} from "@/components/ui/dropdown-menu";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { Link } from "wouter";
import { UserAvatar } from "@/components/user-avatar";
import { useDateFormat } from "@/hooks/use-date-format";
import { formatDate as libFmtDate, formatDateTime as libFmtDateTime, formatTime as libFmtTime, DEFAULT_DATE_TIME_FORMAT } from "@/lib/date-format";
import type { DateTimeFormatSettings } from "@/lib/date-format";

type TaskView = "dueToday" | "newlyAssigned" | "overdue" | "all" | "recurring";

const VIEW_TO_API: Record<TaskView, "mineToday" | "overdue" | "all"> = {
  dueToday: "mineToday",
  newlyAssigned: "all",
  overdue: "overdue",
  all: "all",
  recurring: "all",
};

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

function describeDue(dueIso: string, status: string, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT) {
  const due = new Date(dueIso);
  const now = new Date();
  const isDone = status === "Completed" || status === "Cancelled";
  const overdue = !isDone && due.getTime() < now.getTime();
  const sameDay = due.toDateString() === now.toDateString();
  let text: string;
  if (sameDay) {
    text = `Due today ${libFmtTime(due, fmt)}`;
  } else {
    const diffMs = due.getTime() - now.getTime();
    const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
    if (diffDays === 1) text = "Due tomorrow";
    else if (diffDays === -1) text = "Yesterday";
    else if (diffDays > 1 && diffDays < 7) text = `Due in ${diffDays} days`;
    else if (diffDays < 0 && diffDays > -7) text = `${Math.abs(diffDays)} days ago`;
    else text = libFmtDate(due, fmt);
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
  const addToChecklist = useAddTaskToChecklist();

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
    addToDailyChecklist: boolean;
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
    addToDailyChecklist: false,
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
        addToDailyChecklist: false,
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
        addToDailyChecklist: false,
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
          ...(form.addToDailyChecklist && assignedToId
            ? { addToDailyChecklist: true }
            : {}),
        };
        await createTask.mutateAsync({ data });
        toast({
          title: "Task created",
          description: form.addToDailyChecklist && assignedToId
            ? "Also added to today's checklist."
            : undefined,
        });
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
          <DialogDescription>
            {isEdit
              ? canEdit
                ? "Update task details, assignment, or status."
                : "Review the details of this task."
              : "Create a task with title, description, assignee, and due date."}
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label>Title *</Label>
            <Input value={form.title} onChange={e => set("title", e.target.value)} placeholder="What needs to be done?" required disabled={disabled} />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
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
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div className="space-y-1.5">
                <Label>Client (optional)</Label>
                <Select value={form.clientId || "none"} onValueChange={v => { set("clientId", v === "none" ? "" : v); set("ticketId", ""); }} disabled={disabled}>
                  <SelectTrigger><SelectValue placeholder="No client" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No client</SelectItem>
                    {clients?.map(c => {
                      const person = `${(c.mainContactFirst ?? "").trim()} ${(c.mainContactLast ?? "").trim()}`.trim();
                      return (
                        <SelectItem key={c.id} value={c.id}>
                          {(c.businessName ?? "").trim() || person || c.mainContact || "(unnamed)"}
                        </SelectItem>
                      );
                    })}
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

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="space-y-1.5">
              <Label>Due *</Label>
              <Input type="datetime-local" value={form.dueDate} onChange={e => set("dueDate", e.target.value)} required disabled={disabled} />
            </div>
            <div className="space-y-1.5">
              <Label>Priority</Label>
              <Select value={form.priority} onValueChange={v => set("priority", v as TicketPriority)} disabled={disabled}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PRIORITY_OPTIONS.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={form.status} onValueChange={v => set("status", v as TaskStatus)} disabled={disabled}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {STATUS_OPTIONS.map(s => <SelectItem key={s} value={s}>{s}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Notes</Label>
            <MentionInput value={form.notes} onChange={(next) => set("notes", next)} placeholder="Any context for this task… type @ to mention" rows={3} disabled={disabled} data-testid="input-task-notes" />
          </div>

          {canEdit && form.assignType === "employee" && form.assignedToId && (
            isEdit && task ? (
              <div className="rounded-md border border-dashed border-gray-300 dark:border-gray-700 p-3 flex items-center justify-between gap-3">
                <div className="text-sm">
                  <div className="font-medium">Add to assignee's daily checklist</div>
                  <div className="text-xs text-gray-500 mt-0.5">
                    Drops this task onto today's checklist for the selected employee.
                  </div>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={addToChecklist.isPending}
                  onClick={async () => {
                    try {
                      await addToChecklist.mutateAsync({ id: task.id });
                      // Refresh today-checklist views so the assignee (or
                      // any open viewer) sees the new item without a reload.
                      await qc.invalidateQueries({
                        predicate: q => typeof q.queryKey?.[0] === "string" && (q.queryKey[0] as string).startsWith("/api/checklists"),
                      });
                      toast({ title: "Added to today's checklist" });
                    } catch (err) {
                      const msg = err instanceof Error ? err.message : "Unknown error";
                      toast({ title: "Could not add to checklist", description: msg, variant: "destructive" });
                    }
                  }}
                >
                  {addToChecklist.isPending ? "Adding..." : "Add to today's checklist"}
                </Button>
              </div>
            ) : (
              <label className="flex items-start gap-2 cursor-pointer text-sm select-none">
                <Checkbox
                  checked={form.addToDailyChecklist}
                  onCheckedChange={(v) => set("addToDailyChecklist", v === true)}
                  className="mt-0.5"
                />
                <span>
                  <span className="font-medium">Also add to assignee's daily checklist (today)</span>
                  <span className="block text-xs text-gray-500 mt-0.5">
                    The task will appear on today's checklist for the selected employee.
                  </span>
                </span>
              </label>
            )
          )}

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

const CADENCE_OPTIONS = ["daily", "weekly", "monthly", "quarterly"] as const;
const DAY_OF_WEEK_LABELS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function describeSchedule(r: RecurringRule): string {
  const time = r.timeOfDay ? ` at ${r.timeOfDay}` : "";
  if (r.cadence === "daily") return `Daily${time}`;
  if (r.cadence === "weekly") return `Weekly on ${typeof r.dayOfWeek === "number" ? DAY_OF_WEEK_LABELS[r.dayOfWeek] : "—"}${time}`;
  if (r.cadence === "monthly") return `Monthly on day ${r.dayOfMonth ?? "—"}${time}`;
  if (r.cadence === "quarterly") return `Quarterly on day ${r.dayOfMonth ?? "—"}${time}`;
  return r.cadence;
}

interface RecurringRuleDialogProps {
  open: boolean;
  onClose: () => void;
  rule?: RecurringRule | null;
}

function RecurringRuleDialog({ open, onClose, rule }: RecurringRuleDialogProps) {
  const isEdit = !!rule;
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: clients } = useListClients();
  const { data: allTickets } = useListTickets({ view: "all" });
  const { data: employees } = useQuery<{ id: string; name: string; role: string }[]>({
    queryKey: ["employees"],
    queryFn: () => customFetch<{ id: string; name: string; role: string }[]>("/api/employees"),
  });
  const createRule = useCreateRecurringRule();
  const updateRule = useUpdateRecurringRule();

  type AssignType = "employee" | "role" | "team";
  type Cadence = typeof CADENCE_OPTIONS[number];
  const [form, setForm] = useState<{
    title: string;
    cadence: Cadence;
    assignmentType: AssignType;
    assignee: string;
    clientId: string;
    ticketId: string;
    dayOfWeek: string;
    dayOfMonth: string;
    timeOfDay: string;
    priority: TicketPriority;
    active: boolean;
  }>({
    title: "",
    cadence: "weekly",
    assignmentType: "role",
    assignee: "technician",
    clientId: "",
    ticketId: "",
    dayOfWeek: "1",
    dayOfMonth: "1",
    timeOfDay: "09:00",
    priority: "Medium",
    active: true,
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (rule) {
      setForm({
        title: rule.title,
        cadence: rule.cadence as Cadence,
        assignmentType: rule.assignmentType as AssignType,
        assignee: rule.assignee,
        clientId: rule.clientId ?? "",
        ticketId: rule.ticketId ?? "",
        dayOfWeek: typeof rule.dayOfWeek === "number" ? String(rule.dayOfWeek) : "1",
        dayOfMonth: typeof rule.dayOfMonth === "number" ? String(rule.dayOfMonth) : "1",
        timeOfDay: rule.timeOfDay ?? "09:00",
        priority: rule.priority,
        active: rule.active,
      });
    } else {
      setForm({
        title: "", cadence: "weekly", assignmentType: "role", assignee: "technician",
        clientId: "", ticketId: "", dayOfWeek: "1", dayOfMonth: "1",
        timeOfDay: "09:00", priority: "Medium", active: true,
      });
    }
  }, [open, rule]);

  const ticketsForClient = useMemo(() => {
    if (!form.clientId) return allTickets ?? [];
    return (allTickets ?? []).filter(t => t.clientId === form.clientId);
  }, [allTickets, form.clientId]);

  function set<K extends keyof typeof form>(k: K, v: (typeof form)[K]) {
    setForm(f => ({ ...f, [k]: v }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title || !form.assignee) return;
    setSaving(true);
    try {
      const dayOfWeek = form.cadence === "weekly" ? Number(form.dayOfWeek) : null;
      const dayOfMonth = form.cadence === "monthly" || form.cadence === "quarterly" ? Number(form.dayOfMonth) : null;
      const timeOfDay = form.timeOfDay || null;
      if (isEdit && rule) {
        const data: RecurringRuleUpdateInput = {
          title: form.title,
          cadence: form.cadence,
          assignmentType: form.assignmentType,
          assignee: form.assignee,
          clientId: form.clientId || null,
          ticketId: form.ticketId || null,
          dayOfWeek,
          dayOfMonth,
          timeOfDay,
          priority: form.priority,
          active: form.active,
        };
        await updateRule.mutateAsync({ id: rule.id, data });
        toast({ title: "Recurring rule updated" });
      } else {
        const data: RecurringRuleInput = {
          title: form.title,
          cadence: form.cadence,
          assignmentType: form.assignmentType,
          assignee: form.assignee,
          clientId: form.clientId || null,
          ticketId: form.ticketId || null,
          dayOfWeek,
          dayOfMonth,
          timeOfDay,
          priority: form.priority,
          active: form.active,
        };
        await createRule.mutateAsync({ data });
        toast({ title: "Recurring rule created" });
      }
      await qc.invalidateQueries({ queryKey: getListRecurringRulesQueryKey() });
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      toast({ title: isEdit ? "Could not update rule" : "Could not create rule", description: msg, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit Recurring Rule" : "New Recurring Rule"}</DialogTitle>
          <DialogDescription>
            Configure a schedule that automatically generates tasks at the chosen interval.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label>Title *</Label>
            <Input value={form.title} onChange={e => set("title", e.target.value)} placeholder="e.g. Weekly backup verification" required />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Cadence *</Label>
              <Select value={form.cadence} onValueChange={v => set("cadence", v as typeof CADENCE_OPTIONS[number])}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {CADENCE_OPTIONS.map(c => <SelectItem key={c} value={c}>{c[0].toUpperCase() + c.slice(1)}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Time of day</Label>
              <Input type="time" value={form.timeOfDay} onChange={e => set("timeOfDay", e.target.value)} />
            </div>
          </div>

          {form.cadence === "weekly" && (
            <div className="space-y-1.5">
              <Label>Day of week</Label>
              <Select value={form.dayOfWeek} onValueChange={v => set("dayOfWeek", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {DAY_OF_WEEK_LABELS.map((d, i) => <SelectItem key={i} value={String(i)}>{d}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}

          {(form.cadence === "monthly" || form.cadence === "quarterly") && (
            <div className="space-y-1.5">
              <Label>Day of month</Label>
              <Input type="number" min={1} max={31} value={form.dayOfMonth} onChange={e => set("dayOfMonth", e.target.value)} />
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Assign To *</Label>
              <Select value={form.assignmentType} onValueChange={v => { set("assignmentType", v as "employee" | "role" | "team"); set("assignee", v === "employee" ? "" : v === "role" ? "technician" : "service-desk"); }}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="employee">Specific employee</SelectItem>
                  <SelectItem value="role">Role</SelectItem>
                  <SelectItem value="team">Team</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>{form.assignmentType === "employee" ? "Employee" : form.assignmentType === "role" ? "Role" : "Team"} *</Label>
              {form.assignmentType === "employee" ? (
                <Select value={form.assignee} onValueChange={v => set("assignee", v)}>
                  <SelectTrigger><SelectValue placeholder="Pick an employee" /></SelectTrigger>
                  <SelectContent>
                    {employees?.map(emp => (
                      <SelectItem key={emp.id} value={emp.id}>{emp.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : form.assignmentType === "role" ? (
                <Select value={form.assignee} onValueChange={v => set("assignee", v)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ROLE_OPTIONS.map(r => <SelectItem key={r} value={r}>{ROLE_LABELS[r]}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : (
                <Input value={form.assignee} onChange={e => set("assignee", e.target.value)} placeholder="e.g. service-desk" />
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Client (optional)</Label>
              <Select value={form.clientId || "none"} onValueChange={v => { set("clientId", v === "none" ? "" : v); set("ticketId", ""); }}>
                <SelectTrigger><SelectValue placeholder="No client" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No client</SelectItem>
                  {clients?.map(c => {
                    const person = `${(c.mainContactFirst ?? "").trim()} ${(c.mainContactLast ?? "").trim()}`.trim();
                    return (
                      <SelectItem key={c.id} value={c.id}>
                        {(c.businessName ?? "").trim() || person || c.mainContact || "(unnamed)"}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Ticket (optional)</Label>
              <Select value={form.ticketId || "none"} onValueChange={v => set("ticketId", v === "none" ? "" : v)}>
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

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Priority</Label>
              <Select value={form.priority} onValueChange={v => set("priority", v as TicketPriority)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PRIORITY_OPTIONS.map(p => <SelectItem key={p} value={p}>{p}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={form.active ? "active" : "paused"} onValueChange={v => set("active", v === "active")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="active">Active</SelectItem>
                  <SelectItem value="paused">Paused</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving || !form.title || !form.assignee}>
              {saving ? (isEdit ? "Saving..." : "Creating...") : (isEdit ? "Save Changes" : "Create Rule")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function describeRelative(iso: string, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const diffMs = Date.now() - d.getTime();
  const minutes = Math.round(diffMs / 60000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days}d ago`;
  return libFmtDate(d, fmt);
}

type GeneratedTasksFilter = "all" | "open" | "overdue" | "completed";

const COMPLETED_STATUSES = new Set<string>(["Completed", "Cancelled"]);

function isOverdueTask(t: Task): boolean {
  if (COMPLETED_STATUSES.has(t.status)) return false;
  const due = new Date(t.dueDate).getTime();
  if (!Number.isFinite(due)) return false;
  return due < Date.now();
}

interface GeneratedTasksListProps {
  ruleId: string;
  onSelectTask: (task: Task) => void;
}

function GeneratedTasksList({ ruleId, onSelectTask }: GeneratedTasksListProps) {
  const { fmt } = useDateFormat();
  const { data: tasks, isLoading } = useListTasks({ sourceRuleId: ruleId });
  const [filter, setFilter] = useState<GeneratedTasksFilter>("all");
  if (isLoading) {
    return (
      <div className="space-y-2 p-4 bg-gray-50 dark:bg-gray-900/30">
        {[1, 2].map(i => <Skeleton key={i} className="h-9 w-full" />)}
      </div>
    );
  }
  if (!tasks || tasks.length === 0) {
    return (
      <div className="px-4 py-3 text-xs text-gray-500 italic bg-gray-50 dark:bg-gray-900/30">
        No tasks have been generated yet.
      </div>
    );
  }
  const sorted = [...tasks].sort((a, b) => new Date(b.dueDate).getTime() - new Date(a.dueDate).getTime());
  const filtered = sorted.filter(t => {
    if (filter === "open") return !COMPLETED_STATUSES.has(t.status);
    if (filter === "overdue") return isOverdueTask(t);
    if (filter === "completed") return COMPLETED_STATUSES.has(t.status);
    return true;
  });
  const filterOptions: { value: GeneratedTasksFilter; label: string }[] = [
    { value: "all", label: "All" },
    { value: "open", label: "Open" },
    { value: "overdue", label: "Overdue" },
    { value: "completed", label: "Completed" },
  ];
  return (
    <div className="bg-gray-50 dark:bg-gray-900/30 border-t border-gray-100 dark:border-gray-800">
      <div
        role="group"
        aria-label="Filter generated tasks"
        className="flex items-center gap-1 px-4 py-2 border-b border-gray-100 dark:border-gray-800"
      >
        {filterOptions.map(opt => {
          const isActive = filter === opt.value;
          return (
            <button
              key={opt.value}
              type="button"
              onClick={() => setFilter(opt.value)}
              aria-pressed={isActive}
              className={`text-xs px-2 py-1 rounded-md border transition-colors ${
                isActive
                  ? "bg-primary text-primary-foreground border-primary"
                  : "bg-white dark:bg-gray-900 text-gray-600 dark:text-gray-300 border-gray-200 dark:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-800"
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>
      {filtered.length === 0 ? (
        <div className="px-4 py-3 text-xs text-gray-500 italic">
          {filter === "open"
            ? "No open tasks."
            : filter === "overdue"
              ? "No overdue tasks."
              : "No completed tasks."}
        </div>
      ) : (
      <ul className="divide-y divide-gray-100 dark:divide-gray-800">
        {filtered.map(t => {
          const due = new Date(t.dueDate);
          const dueLabel = libFmtDate(due, fmt);
          const assigneeLabel = t.assignedToName ?? (t.assignedRole ? (ROLE_LABELS[t.assignedRole] ?? t.assignedRole) : "Unassigned");
          // For finished tasks we surface who closed it and when right next
          // to the status pill. The data piggybacks on the same /tasks query
          // so there's no extra round-trip per task.
          const isClosed = COMPLETED_STATUSES.has(t.status);
          const closerName = isClosed ? (t.completedByName ?? null) : null;
          const closedAt = isClosed ? (t.completedAt ?? null) : null;
          const closedAbsolute = closedAt ? libFmtDateTime(new Date(closedAt), fmt) : null;
          const closedRelative = closedAt ? describeRelative(closedAt, fmt) : null;
          const closedVerb = t.status === "Cancelled" ? "Cancelled" : "Completed";
          return (
            <li key={t.id}>
              <button
                type="button"
                onClick={() => onSelectTask(t)}
                className="w-full flex flex-col sm:flex-row sm:items-center gap-1 sm:gap-3 px-4 py-2 text-left hover:bg-white dark:hover:bg-gray-900 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-primary focus-visible:ring-inset"
              >
                <span className="flex-1 min-w-0 text-sm text-gray-900 dark:text-gray-100 truncate">{t.title}</span>
                <span className="inline-flex items-center gap-1.5 min-w-0">
                  <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${STATUS_COLORS[t.status] ?? "bg-gray-100 text-gray-600"}`}>
                    {t.status}
                  </span>
                  {isClosed && (closerName || closedRelative) ? (
                    <span
                      className="inline-flex items-center gap-1 text-[11px] text-gray-500 dark:text-gray-400 min-w-0"
                      title={
                        closedAbsolute
                          ? `${closedVerb} by ${closerName ?? "Unknown"} on ${closedAbsolute}`
                          : `${closedVerb} by ${closerName ?? "Unknown"}`
                      }
                    >
                      {closerName ? <UserAvatar name={closerName} size="xs" /> : null}
                      <span className="truncate">
                        {closerName ? `by ${closerName}` : `${closedVerb}`}
                        {closedRelative ? ` · ${closedRelative}` : ""}
                      </span>
                    </span>
                  ) : null}
                </span>
                <span className="text-xs text-gray-500 inline-flex items-center gap-1">
                  <Clock className="h-3 w-3" /> {dueLabel}
                </span>
                <span className="text-xs text-gray-600 dark:text-gray-300 inline-flex items-center gap-1.5 min-w-0">
                  {t.assignedToName ? <UserAvatar name={t.assignedToName} size="xs" /> : null}
                  <span className="truncate">{assigneeLabel}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
      )}
    </div>
  );
}

interface RunHistoryPopoverProps {
  ruleId: string;
  ruleTitle: string;
}

// Inline popover that surfaces the recent run history for a recurring rule
// (manual "Run now" clicks vs. scheduled runs, who, when), so a teammate can
// see at a glance who triggered the most recent task without leaving the
// Recurring tab for the global activity feed. The list is loaded lazily on
// first open to avoid fanning out one extra request per rule on page load.
function RunHistoryPopover({ ruleId, ruleTitle }: RunHistoryPopoverProps) {
  const { fmt } = useDateFormat();
  const [open, setOpen] = useState(false);
  const { data: runs, isLoading } = useListRecurringRuleRuns(ruleId, {
    query: { enabled: open },
  });
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          onClick={e => e.stopPropagation()}
          className="inline-flex items-center gap-1 text-xs text-primary hover:underline focus:outline-none focus-visible:ring-2 focus-visible:ring-primary rounded"
          aria-label={`Show recent runs for ${ruleTitle}`}
        >
          <History className="h-3 w-3" /> Run history
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-80 p-0"
        onClick={e => e.stopPropagation()}
      >
        <div className="px-3 py-2 border-b border-gray-100 dark:border-gray-800">
          <div className="text-xs font-semibold text-gray-700 dark:text-gray-200">Recent runs</div>
          <div className="text-[11px] text-gray-500 truncate" title={ruleTitle}>{ruleTitle}</div>
        </div>
        {isLoading ? (
          <div className="p-3 space-y-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-3/4" />
          </div>
        ) : !runs || runs.length === 0 ? (
          <div className="px-3 py-4 text-xs text-gray-500 italic">No runs yet.</div>
        ) : (
          <ul className="max-h-72 overflow-y-auto divide-y divide-gray-100 dark:divide-gray-800">
            {runs.map(run => {
              const isManual = run.source === "manual";
              const when = new Date(run.at);
              const absolute = libFmtDateTime(when, fmt);
              return (
                <li key={run.taskId} className="px-3 py-2 text-xs">
                  <div className="flex items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border text-[10px] font-medium ${
                        isManual
                          ? "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400 dark:border-amber-900/50"
                          : "bg-gray-100 text-gray-600 border-gray-200 dark:bg-gray-800 dark:text-gray-400 dark:border-gray-700"
                      }`}
                    >
                      {isManual ? (<><Zap className="h-3 w-3" /> Manual</>) : (<><CalendarIcon className="h-3 w-3" /> Scheduled</>)}
                    </span>
                    <span className="text-gray-500" title={absolute}>
                      {describeRelative(run.at, fmt)}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-1 text-gray-600 dark:text-gray-300">
                    <UserIcon className="h-3 w-3 text-gray-400" />
                    <span>{isManual ? (run.actorName ?? "Unknown user") : "Scheduler"}</span>
                  </div>
                  <div className="mt-0.5 text-[11px] text-gray-500" title={absolute}>{absolute}</div>
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}

interface RecurringTabProps {
  canManage: boolean;
  onNew: () => void;
  onEdit: (rule: RecurringRule) => void;
  onSelectTask: (task: Task) => void;
}

function RecurringTab({ canManage, onNew, onEdit, onSelectTask }: RecurringTabProps) {
  const { fmt } = useDateFormat();
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: rules, isLoading } = useListRecurringRules();
  const updateRule = useUpdateRecurringRule();
  const deleteRule = useDeleteRecurringRule();
  const runRule = useRunRecurringRule();
  const [confirmDelete, setConfirmDelete] = useState<RecurringRule | null>(null);
  const [confirmRun, setConfirmRun] = useState<RecurringRule | null>(null);
  const [expandedRuleId, setExpandedRuleId] = useState<string | null>(null);
  const [runningRuleId, setRunningRuleId] = useState<string | null>(null);

  async function togglePause(r: RecurringRule) {
    try {
      await updateRule.mutateAsync({ id: r.id, data: { active: !r.active } });
      await qc.invalidateQueries({ queryKey: getListRecurringRulesQueryKey() });
      toast({ title: r.active ? "Recurring rule paused" : "Recurring rule resumed" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      toast({ title: "Could not update rule", description: msg, variant: "destructive" });
    }
  }

  async function handleRunNow(r: RecurringRule) {
    setRunningRuleId(r.id);
    try {
      const task = await runRule.mutateAsync({ id: r.id });
      // Refresh the rule list so Last run / generated count / who-ran-it
      // update without a full reload, refresh task lists in case the new task
      // should appear, and refresh this rule's run history so the popover
      // shows the new manual run on next open.
      await Promise.all([
        qc.invalidateQueries({ queryKey: getListRecurringRulesQueryKey() }),
        qc.invalidateQueries({ queryKey: getListTasksQueryKey() }),
        qc.invalidateQueries({ queryKey: getListRecurringRuleRunsQueryKey(r.id) }),
      ]);
      toast({
        title: "Task generated",
        description: `Created "${task.title}" from "${r.title}".`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      toast({ title: "Could not run rule", description: msg, variant: "destructive" });
    } finally {
      setRunningRuleId(null);
    }
  }

  async function handleDelete() {
    if (!confirmDelete) return;
    try {
      await deleteRule.mutateAsync({ id: confirmDelete.id });
      await qc.invalidateQueries({ queryKey: getListRecurringRulesQueryKey() });
      toast({ title: "Recurring rule deleted" });
      setConfirmDelete(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      toast({ title: "Could not delete rule", description: msg, variant: "destructive" });
    }
  }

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
        <p className="text-sm mt-1">{canManage ? "Click New Recurring Rule to set one up." : "Recurring task rules will show here once configured."}</p>
        {canManage && (
          <Button className="mt-4" onClick={onNew}><Plus className="mr-2 h-4 w-4" /> New Recurring Rule</Button>
        )}
      </div>
    );
  }
  return (
    <>
      <div className="divide-y divide-gray-100 dark:divide-gray-800">
        {rules.map(r => {
          const assigneeLabel = r.assignmentType === "employee"
            ? (r.assigneeName ?? r.assignee)
            : r.assignmentType === "role"
              ? (ROLE_LABELS[r.assignee] ?? r.assignee)
              : r.assignee;
          const isExpanded = expandedRuleId === r.id;
          const generatedCount = r.generatedCount ?? 0;
          const openCount = r.openCount ?? 0;
          const completedCount = r.completedCount ?? 0;
          const overdueCount = r.overdueCount ?? 0;
          const lastRunLabel = r.lastRunAt ? `Last run ${describeRelative(r.lastRunAt, fmt)}` : "Never run";
          const lastRunIsManual = r.lastRunSource === "manual";
          const lastRunByLabel = lastRunIsManual ? (r.lastRunByName ?? "a teammate") : null;
          const generatedLabel = generatedCount === 0
            ? "0 tasks generated"
            : `${generatedCount} task${generatedCount === 1 ? "" : "s"} generated`;
          const breakdownLabel = generatedCount === 0 ? null : `${openCount} open · ${completedCount} completed`;
          const headingId = `rule-${r.id}-heading`;
          const panelId = `rule-${r.id}-tasks`;
          return (
            <div key={r.id}>
              <div className="p-4 flex flex-col sm:flex-row sm:items-center gap-2 sm:gap-4">
                <div
                  role="button"
                  tabIndex={0}
                  onClick={() => setExpandedRuleId(isExpanded ? null : r.id)}
                  onKeyDown={e => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setExpandedRuleId(isExpanded ? null : r.id);
                    }
                  }}
                  aria-expanded={isExpanded}
                  aria-controls={panelId}
                  id={headingId}
                  className="flex-1 min-w-0 text-left rounded -m-1 p-1 cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-900/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                  <div className="flex flex-wrap items-center gap-2">
                    <ChevronRight className={`h-3.5 w-3.5 text-gray-400 transition-transform ${isExpanded ? "rotate-90" : ""}`} />
                    <span className="text-sm font-medium text-gray-900 dark:text-gray-100">{r.title}</span>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${r.active ? "bg-emerald-100 text-emerald-700 border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-400" : "bg-gray-100 text-gray-500 border-gray-200 dark:bg-gray-800 dark:text-gray-400"}`}>
                      {r.active ? "Active" : "Paused"}
                    </span>
                    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${PRIORITY_COLORS[r.priority] ?? "bg-gray-100 text-gray-600"}`}>
                      {r.priority}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 mt-1 pl-5">
                    <span>{describeSchedule(r)}</span>
                    <span>·</span>
                    <span>{r.assignmentType === "employee" ? "Employee" : r.assignmentType === "role" ? "Role" : "Team"}: <span className="text-gray-700 dark:text-gray-300">{assigneeLabel}</span></span>
                    {r.clientName && (<><span>·</span><span>{r.clientName}</span></>)}
                    {r.ticketId && r.ticketNumber != null && (
                      <>
                        <span>·</span>
                        <Link
                          href={`/tickets/${r.ticketId}`}
                          onClick={e => e.stopPropagation()}
                          className="inline-flex items-center gap-1 text-primary hover:underline"
                        >
                          <TicketIcon className="h-3 w-3" />
                          #{r.ticketNumber} {r.ticketTitle ?? ""}
                        </Link>
                      </>
                    )}
                    <span>·</span>
                    <span>Next run {libFmtDate(new Date(r.nextRunAt), fmt)}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500 mt-1 pl-5">
                    <span className="inline-flex items-center gap-1">
                      <Clock className="h-3 w-3" /> {lastRunLabel}
                    </span>
                    {lastRunIsManual && (
                      <span
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400 dark:border-amber-900/50 text-[10px] font-medium"
                        title={`Manually triggered by ${lastRunByLabel}`}
                      >
                        <Zap className="h-3 w-3" /> Run now by {lastRunByLabel}
                      </span>
                    )}
                    {r.lastRunAt && !lastRunIsManual && (
                      <span
                        className="inline-flex items-center gap-1 text-[10px] text-gray-400"
                        title="Generated automatically by the scheduler"
                      >
                        Scheduled
                      </span>
                    )}
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      <Repeat className="h-3 w-3" /> {generatedLabel}
                    </span>
                    {breakdownLabel && (
                      <>
                        <span>·</span>
                        <span className="text-gray-700 dark:text-gray-300">{breakdownLabel}</span>
                      </>
                    )}
                    {overdueCount > 0 && (
                      <>
                        <span>·</span>
                        <span
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full border bg-red-50 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-400 dark:border-red-900/50 text-[10px] font-medium"
                          title={`${overdueCount} open task${overdueCount === 1 ? "" : "s"} past their due date`}
                        >
                          <AlertTriangle className="h-3 w-3" /> {overdueCount} overdue
                        </span>
                      </>
                    )}
                    {generatedCount > 0 && (
                      <>
                        <span>·</span>
                        <RunHistoryPopover ruleId={r.id} ruleTitle={r.title} />
                      </>
                    )}
                  </div>
                </div>
                {canManage && (
                  <div className="flex items-center gap-1 self-start sm:self-auto">
                    <Button size="sm" variant="outline" onClick={() => onEdit(r)}>
                      <Pencil className="mr-1.5 h-3.5 w-3.5" /> Edit
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="sm" variant="ghost" aria-label={`Actions for ${r.title}`}>
                          <MoreVertical className="h-4 w-4" />
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem
                          onClick={() => setConfirmRun(r)}
                          disabled={runningRuleId === r.id}
                        >
                          <Zap className="mr-2 h-4 w-4" /> {runningRuleId === r.id ? "Running…" : "Run now"}
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => togglePause(r)}>
                          {r.active ? <><Pause className="mr-2 h-4 w-4" /> Pause</> : <><Play className="mr-2 h-4 w-4" /> Resume</>}
                        </DropdownMenuItem>
                        <DropdownMenuItem className="text-red-600 focus:text-red-600" onClick={() => setConfirmDelete(r)}>
                          <Trash2 className="mr-2 h-4 w-4" /> Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                )}
              </div>
              {isExpanded && (
                <div id={panelId} role="region" aria-labelledby={headingId}>
                  <GeneratedTasksList ruleId={r.id} onSelectTask={onSelectTask} />
                </div>
              )}
            </div>
          );
        })}
      </div>
      <AlertDialog open={!!confirmDelete} onOpenChange={v => !v && setConfirmDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete recurring rule?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmDelete ? `"${confirmDelete.title}" will stop generating future tasks. This cannot be undone.` : null}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleDelete} className="bg-red-600 hover:bg-red-700">Delete</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <AlertDialog open={!!confirmRun} onOpenChange={v => !v && setConfirmRun(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Run this recurring rule now?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              {confirmRun ? (
                <div className="space-y-2">
                  <div>
                    <span className="font-medium text-gray-900 dark:text-gray-100">{confirmRun.title}</span>
                    <span className="text-gray-500"> · Assignee: </span>
                    <span className="text-gray-900 dark:text-gray-100">
                      {confirmRun.assignmentType === "employee"
                        ? (confirmRun.assigneeName ?? confirmRun.assignee)
                        : confirmRun.assignmentType === "role"
                          ? (ROLE_LABELS[confirmRun.assignee] ?? confirmRun.assignee)
                          : confirmRun.assignee}
                    </span>
                  </div>
                  <div>A new task will be created and the assignee will be notified.</div>
                </div>
              ) : <span />}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (confirmRun) {
                  const rule = confirmRun;
                  setConfirmRun(null);
                  void handleRunNow(rule);
                }
              }}
            >
              Run now
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

export default function Tasks() {
  const { fmt } = useDateFormat();
  const [view, setView] = useState<TaskView>("dueToday");
  const [search, setSearch] = useState("");
  const [newOpen, setNewOpen] = useState(false);
  const [editing, setEditing] = useState<Task | null>(null);
  const [confirmingComplete, setConfirmingComplete] = useState<Task | null>(null);
  const [newRuleOpen, setNewRuleOpen] = useState(false);
  const [editingRule, setEditingRule] = useState<RecurringRule | null>(null);
  const qc = useQueryClient();
  const { toast } = useToast();
  const { data: session } = useGetSession();
  const currentUserId = session?.user?.id;
  const currentRole = session?.user?.role;
  const permissions = session?.permissions ?? [];
  const hasPerm = (p: string) => permissions.includes("*") || permissions.includes(p);
  const canCreateTasks = hasPerm("manage_tasks");
  const canManage = hasPerm("manage_tasks") || hasPerm("manage_team");

  const apiView = VIEW_TO_API[view];
  const { data: tasks, isLoading } = useListTasks({ view: apiView }, { query: { enabled: view !== "recurring" } });
  // Always-on query feeding the "Newly Assigned" tab and its badge count,
  // even when the user is viewing a different tab.
  const { data: allTasks } = useListTasks({ view: "all" });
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

  const seenStorageKey = currentUserId ? `tasks_seen:${currentUserId}` : null;
  const [seenIds, setSeenIds] = useState<Set<string>>(() => new Set());
  const didSeedRef = useRef<string | null>(null);

  useEffect(() => {
    if (!seenStorageKey) return;
    try {
      const raw = localStorage.getItem(seenStorageKey);
      setSeenIds(raw ? new Set(JSON.parse(raw)) : new Set());
    } catch {
      setSeenIds(new Set());
    }
    didSeedRef.current = null;
  }, [seenStorageKey]);

  const isAssignedToMe = (t: Task) =>
    (t.assignedToId && t.assignedToId === currentUserId) ||
    (t.assignedRole && currentRole && t.assignedRole === currentRole);

  // Open the task editor when arriving from global search via `?id=…`.
  // Looks across `allTasks` so the deep-link works regardless of the
  // currently-selected view (e.g. Due Today vs. All). Strips the param
  // from the URL once consumed so back-navigation behaves.
  useEffect(() => {
    if (!allTasks) return;
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const targetId = url.searchParams.get("id");
    if (!targetId) return;
    const target = allTasks.find((t) => t.id === targetId);
    if (target) setEditing(target);
    url.searchParams.delete("id");
    window.history.replaceState({}, "", url.toString());
  }, [allTasks]);

  // Seed the "seen" set on first ever load so existing assignments don't all
  // show up as newly assigned. Keyed by storage key so it re-runs cleanly if
  // the signed-in user changes within the same session.
  useEffect(() => {
    if (!seenStorageKey || !allTasks || !currentUserId) return;
    if (didSeedRef.current === seenStorageKey) return;
    if (localStorage.getItem(seenStorageKey) !== null) {
      didSeedRef.current = seenStorageKey;
      return;
    }
    const initial = new Set<string>();
    for (const t of allTasks) if (isAssignedToMe(t)) initial.add(t.id);
    try { localStorage.setItem(seenStorageKey, JSON.stringify([...initial])); } catch { /* ignore */ }
    setSeenIds(initial);
    didSeedRef.current = seenStorageKey;
  }, [seenStorageKey, allTasks, currentUserId, currentRole]);

  const newlyAssignedTasks = useMemo(() => {
    if (!allTasks || !currentUserId) return [] as Task[];
    return allTasks
      .filter(t =>
        isAssignedToMe(t) &&
        t.status !== "Completed" &&
        t.status !== "Cancelled" &&
        !seenIds.has(t.id),
      )
      .sort((a, b) => {
        const ac = a.createdAt ? new Date(a.createdAt).getTime() : 0;
        const bc = b.createdAt ? new Date(b.createdAt).getTime() : 0;
        return bc - ac;
      });
  }, [allTasks, currentUserId, currentRole, seenIds]);

  // When the user navigates away from the Newly Assigned tab, mark anything
  // they had visible there as seen so the badge clears.
  const newlyAssignedSnapshotRef = useRef<string[]>([]);
  useEffect(() => {
    if (view === "newlyAssigned") {
      newlyAssignedSnapshotRef.current = newlyAssignedTasks.map(t => t.id);
    }
  }, [view, newlyAssignedTasks]);

  const prevViewRef = useRef<TaskView>(view);
  useEffect(() => {
    const prev = prevViewRef.current;
    if (prev === "newlyAssigned" && view !== "newlyAssigned" && seenStorageKey) {
      const ids = newlyAssignedSnapshotRef.current;
      if (ids.length > 0) {
        setSeenIds(prevSet => {
          const next = new Set(prevSet);
          for (const id of ids) next.add(id);
          try { localStorage.setItem(seenStorageKey, JSON.stringify([...next])); } catch { /* ignore */ }
          return next;
        });
      }
      newlyAssignedSnapshotRef.current = [];
    }
    prevViewRef.current = view;
  }, [view, seenStorageKey]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const source = view === "newlyAssigned" ? newlyAssignedTasks : (tasks ?? []);
    const list = source.filter(t => {
      if (!q) return true;
      return (
        t.title.toLowerCase().includes(q) ||
        (t.clientName ?? "").toLowerCase().includes(q) ||
        (t.assignedToName ?? "").toLowerCase().includes(q)
      );
    });
    if (view === "newlyAssigned") return list;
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
  }, [tasks, search, currentUserId, view, newlyAssignedTasks]);

  function isOthersTask(t: Task): boolean {
    if (t.assignedToId && t.assignedToId !== currentUserId) return true;
    if (t.assignedRole && currentRole && t.assignedRole !== currentRole) return true;
    return false;
  }

  async function doComplete(t: Task) {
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

  function handleCompleteClick(t: Task, e: React.MouseEvent) {
    e.stopPropagation();
    if (canManage && isOthersTask(t)) {
      setConfirmingComplete(t);
    } else {
      void doComplete(t);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Tasks</h1>
        <div className="flex flex-wrap gap-2">
          {view === "recurring" && canManage && (
            <Button onClick={() => setNewRuleOpen(true)}>
              <Plus className="mr-2 h-4 w-4" /> New Recurring Rule
            </Button>
          )}
          {view !== "recurring" && canCreateTasks && (
            <Button onClick={() => setNewOpen(true)}>
              <Plus className="mr-2 h-4 w-4" /> New Task
            </Button>
          )}
        </div>
      </div>

      <Card>
        <div className="p-4 border-b border-gray-200 dark:border-gray-800 flex flex-col sm:flex-row gap-4 justify-between bg-white dark:bg-gray-950 rounded-t-xl">
          <Tabs value={view} onValueChange={v => setView(v as TaskView)}>
            <TabsList className="flex flex-wrap h-auto p-1 gap-0.5">
              <TabsTrigger value="dueToday" className="text-xs sm:text-sm">Due Today</TabsTrigger>
              <TabsTrigger value="newlyAssigned" className="text-xs sm:text-sm relative">
                Newly Assigned
                {newlyAssignedTasks.length > 0 && view !== "newlyAssigned" && (
                  <span
                    className="ml-1.5 inline-flex items-center justify-center min-w-[1.25rem] h-5 px-1.5 rounded-full text-[10px] font-semibold bg-primary text-primary-foreground"
                    aria-label={`${newlyAssignedTasks.length} newly assigned tasks`}
                  >
                    {newlyAssignedTasks.length > 99 ? "99+" : newlyAssignedTasks.length}
                  </span>
                )}
              </TabsTrigger>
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
            <RecurringTab canManage={canManage} onNew={() => setNewRuleOpen(true)} onEdit={r => setEditingRule(r)} onSelectTask={t => setEditing(t)} />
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
                const due = describeDue(t.dueDate, t.status, fmt);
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
                          {t.sourceRuleId && (
                            <Link
                              href="/tasks?view=recurring"
                              onClick={e => e.stopPropagation()}
                              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-300 hover:underline"
                              title={t.sourceRuleTitle ? `From rule: ${t.sourceRuleTitle}` : "From recurring rule"}
                            >
                              <Repeat className="h-2.5 w-2.5" /> From rule{t.sourceRuleTitle ? `: ${t.sourceRuleTitle}` : ""}
                            </Link>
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
                          onClick={e => handleCompleteClick(t, e)}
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
      {canManage && (
        <>
          <RecurringRuleDialog open={newRuleOpen} onClose={() => setNewRuleOpen(false)} />
          <RecurringRuleDialog open={!!editingRule} onClose={() => setEditingRule(null)} rule={editingRule} />
        </>
      )}
      <AlertDialog open={!!confirmingComplete} onOpenChange={v => !v && setConfirmingComplete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Complete someone else's task?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirmingComplete && (
                <>
                  &quot;{confirmingComplete.title}&quot; is assigned to{" "}
                  <span className="font-medium text-gray-900 dark:text-gray-100">
                    {confirmingComplete.assignedToName ??
                      (confirmingComplete.assignedRole
                        ? `the ${ROLE_LABELS[confirmingComplete.assignedRole] ?? confirmingComplete.assignedRole} role`
                        : "another user")}
                  </span>
                  . Are you sure you want to mark it complete on their behalf?
                </>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const t = confirmingComplete;
                setConfirmingComplete(null);
                if (t) void doComplete(t);
              }}
            >
              Yes, complete it
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
