import { useEffect, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  useGetTodayChecklist,
  useUpdateChecklistItem,
  useListChecklistHistory,
  getGetTodayChecklistQueryKey,
  type DailyChecklist,
  type ChecklistItem,
  type UserRole,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import {
  CalendarDays,
  ListChecks,
  CheckCircle2,
  Loader2,
  History,
  PartyPopper,
  ChevronDown,
  ChevronRight,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";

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

function formatDate(d: string) {
  try {
    const date = new Date(`${d}T00:00:00`);
    return date.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  } catch {
    return d;
  }
}

function ChecklistItemRow({
  checklistId,
  item,
  readOnly = false,
  optimisticUpdate,
}: {
  checklistId: string;
  item: ChecklistItem;
  readOnly?: boolean;
  optimisticUpdate?: (next: ChecklistItem) => void;
}) {
  const { toast } = useToast();
  const [notes, setNotes] = useState(item.notes ?? "");
  const [showNotes, setShowNotes] = useState(Boolean(item.notes));
  const [savingNotes, setSavingNotes] = useState(false);
  const [savedAt, setSavedAt] = useState<number | null>(null);
  const update = useUpdateChecklistItem();
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const initialNotesRef = useRef(item.notes ?? "");
  // Always reflects the latest known completed state so debounced notes
  // saves never overwrite a newer checkbox toggle with stale data.
  const completedRef = useRef(item.completed);
  useEffect(() => {
    completedRef.current = item.completed;
  }, [item.completed]);

  // Reset local state when the underlying item changes (e.g. after refetch).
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
      // Roll back optimistic UI on failure.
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

function TodayPanel() {
  const { data: serverChecklist, isLoading } = useGetTodayChecklist();
  const queryClient = useQueryClient();
  const queryKey = getGetTodayChecklistQueryKey();

  // Local optimistic copy so checkbox state updates immediately and the percent
  // bar moves with the user before the server round-trip completes.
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

  if (!checklist || checklist.items.length === 0) {
    return (
      <Card>
        <CardContent className="p-8 text-center text-sm text-muted-foreground">
          No checklist items for today.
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
      // Mirror into the query cache so other widgets reading getTodayChecklist
      // (e.g. the dashboard widget) stay consistent until the next refetch.
      queryClient.setQueryData(queryKey, updated);
      return updated;
    });
  };

  return (
    <Card>
      <CardHeader className="pb-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div>
            <CardTitle className="flex items-center gap-2 text-base">
              <CalendarDays className="h-4 w-4 text-primary" />
              {formatDate(checklist.date)}
            </CardTitle>
            <div className="text-xs text-muted-foreground mt-1">
              {ROLE_LABELS[checklist.role] ?? checklist.role} checklist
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
      <CardContent>
        {allDone && (
          <div className="mb-4 flex items-center gap-3 rounded-md border border-green-200 bg-green-50 dark:border-green-900 dark:bg-green-950/40 px-3 py-2 text-sm text-green-800 dark:text-green-200">
            <PartyPopper className="h-4 w-4 shrink-0" aria-hidden="true" />
            <span>All done for today — nice work!</span>
          </div>
        )}
        <div className="divide-y">
          {checklist.items.map((item) => (
            <ChecklistItemRow
              key={item.id}
              checklistId={checklist.id}
              item={item}
              optimisticUpdate={updateItemLocally}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function HistoryRow({ cl }: { cl: DailyChecklist }) {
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
                  <CardTitle className="text-sm font-semibold">{formatDate(cl.date)}</CardTitle>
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
  const { data: history, isLoading } = useListChecklistHistory({ limit: 30 });

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-8 flex justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Loading history" />
        </CardContent>
      </Card>
    );
  }

  if (!history || history.length === 0) {
    return (
      <Card>
        <CardContent className="p-8 text-center text-sm text-muted-foreground">
          No past checklists yet. Your daily checklists will show up here.
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      {history.map((cl) => (
        <HistoryRow key={cl.id} cl={cl} />
      ))}
    </div>
  );
}

export default function Checklists() {
  return (
    <div className="space-y-6">
      <div className="flex items-start gap-4 pb-2 border-b">
        <div className="mt-1 p-2 rounded-lg bg-muted text-primary">
          <ListChecks className="h-5 w-5" aria-hidden="true" />
        </div>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Daily Checklist</h1>
          <p className="text-sm text-muted-foreground mt-0.5 max-w-xl">
            Work through today's items, leave notes for handoff, and review past days.
          </p>
        </div>
      </div>

      <Tabs defaultValue="today">
        <TabsList>
          <TabsTrigger value="today">
            <ListChecks className="h-4 w-4 mr-2" aria-hidden="true" />
            Today
          </TabsTrigger>
          <TabsTrigger value="history">
            <History className="h-4 w-4 mr-2" aria-hidden="true" />
            History
          </TabsTrigger>
        </TabsList>
        <TabsContent value="today" className="mt-4">
          <TodayPanel />
        </TabsContent>
        <TabsContent value="history" className="mt-4">
          <HistoryPanel />
        </TabsContent>
      </Tabs>
    </div>
  );
}
