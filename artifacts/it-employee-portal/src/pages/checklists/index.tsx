import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetCurrentChecklist,
  useUpdateChecklistItem,
  useAddChecklistItem,
  useDeleteChecklistItem,
  useListChecklistHistory,
  useGetSession,
  getGetCurrentChecklistQueryKey,
  type DailyChecklist,
  type ChecklistItem,
  type ChecklistCadence,
  type UserRole,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  CalendarDays,
  CalendarRange,
  CalendarCheck,
  ListChecks,
  CheckCircle2,
  Loader2,
  History,
  PartyPopper,
  ChevronDown,
  ChevronRight,
  Plus,
  X,
  Trash2,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useDateFormat } from "@/hooks/use-date-format";
import { formatDate as libFmtDate, DEFAULT_DATE_TIME_FORMAT } from "@/lib/date-format";
import { format as dateFnsFormat } from "date-fns";
import type { DateTimeFormatSettings } from "@/lib/date-format";

const ROLE_LABELS: Record<UserRole | string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  sales: "Sales",
  billing: "Billing",
  read_only: "Read Only",
};

const CADENCE_LABEL: Record<ChecklistCadence, string> = {
  daily: "Today",
  weekly: "This Week",
  monthly: "This Month",
};

const CADENCE_EMPTY: Record<ChecklistCadence, string> = {
  daily: "No checklist items for today.",
  weekly: "No checklist items for this week.",
  monthly: "No checklist items for this month.",
};

const CADENCE_DONE: Record<ChecklistCadence, string> = {
  daily: "All done for today — nice work!",
  weekly: "All done for the week — nice work!",
  monthly: "All done for the month — nice work!",
};

function formatDate(d: string, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT) {
  try {
    const date = new Date(`${d}T00:00:00`);
    const weekday = dateFnsFormat(date, "EEE");
    return `${weekday}, ${libFmtDate(date, fmt)}`;
  } catch {
    return d;
  }
}

function formatPeriod(cl: DailyChecklist, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT) {
  if (cl.cadence === "weekly" && cl.periodKey?.includes("-W")) return `Week of ${cl.periodKey}`;
  if (cl.cadence === "monthly" && /^\d{4}-\d{2}$/.test(cl.periodKey)) {
    const [y, m] = cl.periodKey.split("-").map(Number);
    return dateFnsFormat(new Date(y, m - 1, 1), "MMMM yyyy");
  }
  return formatDate(cl.date, fmt);
}

function ChecklistItemRow({
  checklistId,
  item,
  readOnly = false,
  optimisticUpdate,
  canRemove = false,
  onRemoved,
}: {
  checklistId: string;
  item: ChecklistItem;
  readOnly?: boolean;
  optimisticUpdate?: (next: ChecklistItem) => void;
  canRemove?: boolean;
  onRemoved?: () => void;
}) {
  const { toast } = useToast();
  const [notes, setNotes] = useState(item.notes ?? "");
  const [showNotes, setShowNotes] = useState(Boolean(item.notes));
  const [savingNotes, setSavingNotes] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const update = useUpdateChecklistItem();
  const remove = useDeleteChecklistItem();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialNotesRef = useRef(item.notes ?? "");
  const completedRef = useRef(item.completed);
  useEffect(() => {
    completedRef.current = item.completed;
  }, [item.completed]);

  useEffect(() => {
    setNotes(item.notes ?? "");
    initialNotesRef.current = item.notes ?? "";
  }, [item.id, item.notes]);

  const persist = async (nextCompleted: boolean, nextNotes: string) => {
    try {
      await update.mutateAsync({
        id: checklistId,
        itemId: item.id,
        data: { completed: nextCompleted, notes: nextNotes },
      });
    } catch {
      optimisticUpdate?.({ ...item });
      toast({ title: "Could not update item", variant: "destructive" });
    }
  };

  const toggle = (checked: boolean) => {
    completedRef.current = checked;
    optimisticUpdate?.({ ...item, completed: checked, notes });
    void persist(checked, notes);
  };

  const saveNotesNow = async (value: string) => {
    if (value === initialNotesRef.current) return;
    setSavingNotes(true);
    try {
      await update.mutateAsync({
        id: checklistId,
        itemId: item.id,
        data: { completed: completedRef.current, notes: value },
      });
      initialNotesRef.current = value;
      setSavedAt(Date.now());
      optimisticUpdate?.({ ...item, completed: completedRef.current, notes: value });
    } catch {
      toast({ title: "Could not save notes", variant: "destructive" });
    } finally {
      setSavingNotes(false);
    }
  };

  const onNotesChange = (value: string) => {
    setNotes(value);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => {
      void saveNotesNow(value);
    }, 800);
  };

  const onNotesBlur = () => {
    if (debounceRef.current) {
      clearTimeout(debounceRef.current);
      debounceRef.current = null;
    }
    void saveNotesNow(notes);
  };

  useEffect(() => () => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
  }, []);

  const handleRemove = async () => {
    try {
      await remove.mutateAsync({ id: checklistId, itemId: item.id });
      onRemoved?.();
    } catch {
      toast({ title: "Could not remove item", variant: "destructive" });
    }
  };

  const checkboxId = `checklist-item-${item.id}`;
  const notesId = `checklist-item-notes-${item.id}`;
  const labelText = item.label;

  return (
    <div className="flex items-start gap-3 py-3 border-b last:border-b-0">
      <Checkbox
        id={checkboxId}
        checked={item.completed}
        disabled={readOnly}
        onCheckedChange={(v) => !readOnly && toggle(Boolean(v))}
        aria-label={`Mark "${labelText}" as ${item.completed ? "incomplete" : "complete"}`}
        className="mt-1"
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <label
            htmlFor={checkboxId}
            className={`text-sm cursor-pointer ${item.completed ? "line-through text-muted-foreground" : "text-foreground"}`}
          >
            {labelText}
          </label>
          <div className="flex items-center gap-1">
            {!readOnly && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setShowNotes((s) => !s)}
                className="h-7 text-xs"
                aria-expanded={showNotes}
                aria-controls={notesId}
              >
                {showNotes ? "Hide notes" : item.notes ? "Edit notes" : "Add notes"}
              </Button>
            )}
            {!readOnly && canRemove && (
              <Button
                variant="ghost"
                size="icon"
                onClick={handleRemove}
                disabled={remove.isPending}
                className="h-7 w-7"
                aria-label={`Remove "${labelText}"`}
              >
                <Trash2 className="h-3.5 w-3.5 text-destructive" />
              </Button>
            )}
          </div>
        </div>
        {readOnly && item.notes && (
          <div className="mt-1 text-xs text-muted-foreground whitespace-pre-wrap break-words">{item.notes}</div>
        )}
        {!readOnly && showNotes && (
          <div className="mt-2 space-y-1" id={notesId}>
            <label htmlFor={`${notesId}-input`} className="sr-only">
              Notes for {labelText}
            </label>
            <Textarea
              id={`${notesId}-input`}
              value={notes}
              onChange={(e) => onNotesChange(e.target.value)}
              onBlur={onNotesBlur}
              placeholder="Add a note about this item (saves automatically)"
              rows={2}
              className="text-sm"
              aria-label={`Notes for ${labelText}`}
            />
            <div className="flex justify-end h-4 text-[11px] text-muted-foreground" aria-live="polite">
              {savingNotes ? (
                <span className="flex items-center gap-1">
                  <Loader2 className="h-3 w-3 animate-spin" />
                  Saving…
                </span>
              ) : savedAt ? (
                <span>Saved</span>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function AddItemForm({ checklistId, onAdded }: { checklistId: string; onAdded: () => void }) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const add = useAddChecklistItem();
  const { toast } = useToast();

  const submit = async () => {
    const trimmed = label.trim();
    if (!trimmed) return;
    try {
      await add.mutateAsync({ id: checklistId, data: { label: trimmed } });
      setLabel("");
      setOpen(false);
      onAdded();
    } catch {
      toast({ title: "Could not add item", variant: "destructive" });
    }
  };

  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} className="w-full">
        <Plus className="h-4 w-4 mr-1" /> Add item
      </Button>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <Input
        autoFocus
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void submit();
          }
          if (e.key === "Escape") {
            setOpen(false);
            setLabel("");
          }
        }}
        placeholder="New item label"
        className="flex-1"
      />
      <Button size="sm" onClick={submit} disabled={add.isPending || !label.trim()}>
        {add.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : "Add"}
      </Button>
      <Button variant="ghost" size="icon" onClick={() => { setOpen(false); setLabel(""); }} aria-label="Cancel">
        <X className="h-4 w-4" />
      </Button>
    </div>
  );
}

function ChecklistPanel({ cadence, canManage }: { cadence: ChecklistCadence; canManage: boolean }) {
  const { fmt } = useDateFormat();
  const { data: serverChecklist, isLoading, refetch } = useGetCurrentChecklist({ cadence });
  const queryClient = useQueryClient();
  const queryKey = getGetCurrentChecklistQueryKey({ cadence });

  const [optimistic, setOptimistic] = useState<DailyChecklist | null>(null);

  useEffect(() => {
    if (serverChecklist) setOptimistic(serverChecklist);
  }, [serverChecklist]);

  const checklist = optimistic ?? serverChecklist;

  if (isLoading && !checklist) {
    return (
      <Card>
        <CardContent className="p-8 flex justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Loading checklist" />
        </CardContent>
      </Card>
    );
  }

  if (!checklist) {
    return (
      <Card>
        <CardContent className="p-8 text-center text-sm text-muted-foreground">
          {CADENCE_EMPTY[cadence]}
        </CardContent>
      </Card>
    );
  }

  const done = checklist.items.filter((i) => i.completed).length;
  const total = checklist.items.length;
  const percent = total ? Math.round((done / total) * 100) : 0;
  const allDone = total > 0 && done === total;

  const updateItemLocally = (next: ChecklistItem) => {
    setOptimistic((prev) => {
      if (!prev) return prev;
      const items = prev.items.map((it) => (it.id === next.id ? next : it));
      const localDone = items.filter((i) => i.completed).length;
      const updated: DailyChecklist = {
        ...prev,
        items,
        completionPercent: items.length ? Math.round((localDone / items.length) * 100) : 0,
      };
      queryClient.setQueryData(queryKey, updated);
      return updated;
    });
  };

  const refresh = () => {
    void refetch();
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <CalendarDays className="h-4 w-4 text-primary" />
              {formatPeriod(checklist, fmt)}
            </CardTitle>
            <div className="text-xs text-muted-foreground mt-1">
              {ROLE_LABELS[checklist.role] ?? checklist.role} {cadence} checklist
            </div>
          </div>
          <Badge variant={allDone ? "default" : "secondary"}>
            {allDone ? <CheckCircle2 className="h-3 w-3 mr-1" /> : null}
            {done} / {total} complete
          </Badge>
        </div>
        <div className="mt-3" aria-live="polite">
          <Progress value={percent} aria-label={`${percent}% complete`} />
          <div className="text-xs text-muted-foreground mt-1">{percent}%</div>
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {allDone && (
          <div className="flex items-center gap-3 rounded-md border border-green-200 bg-green-50 dark:border-green-900 dark:bg-green-950/40 px-3 py-2 text-sm text-green-800 dark:text-green-200">
            <PartyPopper className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>{CADENCE_DONE[cadence]}</span>
          </div>
        )}
        {total === 0 ? (
          <div className="text-center text-sm text-muted-foreground py-6 border border-dashed rounded">
            {CADENCE_EMPTY[cadence]}
          </div>
        ) : (
          <div className="divide-y">
            {checklist.items.map((item) => (
              <ChecklistItemRow
                key={item.id}
                checklistId={checklist.id}
                item={item}
                optimisticUpdate={updateItemLocally}
                canRemove={canManage}
                onRemoved={refresh}
              />
            ))}
          </div>
        )}
        {canManage && <AddItemForm checklistId={checklist.id} onAdded={refresh} />}
      </CardContent>
    </Card>
  );
}

function HistoryRow({ cl }: { cl: DailyChecklist }) {
  const { fmt } = useDateFormat();
  const [open, setOpen] = useState(false);
  const done = cl.items.filter((i) => i.completed).length;
  const total = cl.items.length;
  const allDone = total > 0 && done === total;

  return (
    <Card>
      <Collapsible open={open} onOpenChange={setOpen}>
        <CollapsibleTrigger asChild>
          <button
            type="button"
            className="w-full text-left"
            aria-expanded={open}
            aria-controls={`checklist-history-${cl.id}`}
          >
            <CardHeader className="pb-3 hover:bg-muted/40 transition rounded-t-md">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  {open ? (
                    <ChevronDown className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
                  ) : (
                    <ChevronRight className="h-4 w-4 text-muted-foreground shrink-0" aria-hidden="true" />
                  )}
                  <CardTitle className="text-sm font-semibold">{formatPeriod(cl, fmt)}</CardTitle>
                  <Badge variant="outline" className="ml-1 capitalize">
                    {cl.cadence}
                  </Badge>
                  <Badge variant="outline" className="ml-1">
                    {ROLE_LABELS[cl.role] ?? cl.role}
                  </Badge>
                </div>
                <Badge variant={allDone ? "default" : "secondary"}>
                  {done} / {total} complete · {cl.completionPercent}%
                </Badge>
              </div>
            </CardHeader>
          </button>
        </CollapsibleTrigger>
        <CollapsibleContent>
          <CardContent className="pt-0" id={`checklist-history-${cl.id}`}>
            <div className="divide-y">
              {cl.items.map((item) => (
                <ChecklistItemRow key={item.id} checklistId={cl.id} item={item} readOnly />
              ))}
            </div>
          </CardContent>
        </CollapsibleContent>
      </Collapsible>
    </Card>
  );
}

function HistoryPanel() {
  const [cadence, setCadence] = useState<ChecklistCadence | "all">("all");
  const { data: history, isLoading } = useListChecklistHistory(
    cadence === "all" ? { limit: 30 } : { limit: 30, cadence },
  );

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-1">
        {(["all", "daily", "weekly", "monthly"] as const).map((c) => (
          <Button
            key={c}
            variant={cadence === c ? "default" : "outline"}
            size="sm"
            onClick={() => setCadence(c)}
            className="capitalize"
          >
            {c === "all" ? "All" : c}
          </Button>
        ))}
      </div>
      {isLoading ? (
        <Card>
          <CardContent className="p-8 flex justify-center">
            <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Loading history" />
          </CardContent>
        </Card>
      ) : !history || history.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center text-sm text-muted-foreground">
            No past checklists yet.
          </CardContent>
        </Card>
      ) : (
        history.map((cl) => <HistoryRow key={cl.id} cl={cl} />)
      )}
    </div>
  );
}

export default function Checklists() {
  const { data: session } = useGetSession();
  const permissions = session?.permissions ?? [];
  const canManage =
    permissions.includes("*") ||
    permissions.includes("manage_users") ||
    permissions.includes("manage_team");

  return (
    <div className="space-y-6">
      <div className="flex items-start gap-4 pb-2 border-b">
        <div className="mt-1 p-2 rounded-lg bg-muted text-primary">
          <ListChecks className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Checklists</h1>
          <p className="text-sm text-muted-foreground mt-0.5 max-w-xl">
            Work through your daily, weekly, and monthly items. Leave notes for handoff and review past periods.
          </p>
        </div>
      </div>

      <Tabs defaultValue="daily">
        <TabsList>
          <TabsTrigger value="daily">
            <CalendarDays className="h-4 w-4 mr-2" aria-hidden="true" />
            {CADENCE_LABEL.daily}
          </TabsTrigger>
          <TabsTrigger value="weekly">
            <CalendarRange className="h-4 w-4 mr-2" aria-hidden="true" />
            {CADENCE_LABEL.weekly}
          </TabsTrigger>
          <TabsTrigger value="monthly">
            <CalendarCheck className="h-4 w-4 mr-2" aria-hidden="true" />
            {CADENCE_LABEL.monthly}
          </TabsTrigger>
          <TabsTrigger value="history">
            <History className="h-4 w-4 mr-2" aria-hidden="true" />
            History
          </TabsTrigger>
        </TabsList>
        <TabsContent value="daily" className="mt-4">
          <ChecklistPanel cadence="daily" canManage={canManage} />
        </TabsContent>
        <TabsContent value="weekly" className="mt-4">
          <ChecklistPanel cadence="weekly" canManage={canManage} />
        </TabsContent>
        <TabsContent value="monthly" className="mt-4">
          <ChecklistPanel cadence="monthly" canManage={canManage} />
        </TabsContent>
        <TabsContent value="history" className="mt-4">
          <HistoryPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}
