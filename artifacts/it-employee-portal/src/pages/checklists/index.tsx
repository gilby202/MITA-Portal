import { useState } from "react";
import {
  useGetTodayChecklist,
  useUpdateChecklistItem,
  useListChecklistHistory,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Progress } from "@/components/ui/progress";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { CalendarDays, ListChecks, CheckCircle2, Loader2, History } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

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
  onChanged,
}: {
  checklistId: string;
  item: { id: string; label: string; completed: boolean; notes: string };
  readOnly?: boolean;
  onChanged?: () => void;
}) {
  const { toast } = useToast();
  const [notes, setNotes] = useState(item.notes ?? "");
  const [showNotes, setShowNotes] = useState(Boolean(item.notes));
  const [savingNotes, setSavingNotes] = useState(false);
  const update = useUpdateChecklistItem();

  const toggle = async (checked: boolean) => {
    try {
      await update.mutateAsync({
        id: checklistId,
        itemId: item.id,
        data: { completed: checked, notes },
      });
      onChanged?.();
    } catch {
      toast({ title: "Could not update item", variant: "destructive" });
    }
  };

  const saveNotes = async () => {
    setSavingNotes(true);
    try {
      await update.mutateAsync({
        id: checklistId,
        itemId: item.id,
        data: { completed: item.completed, notes },
      });
      toast({ title: "Notes saved" });
      onChanged?.();
    } catch {
      toast({ title: "Could not save notes", variant: "destructive" });
    } finally {
      setSavingNotes(false);
    }
  };

  return (
    <div className="flex items-start gap-3 py-3 border-b last:border-b-0">
      <Checkbox
        checked={item.completed}
        disabled={readOnly}
        onCheckedChange={(v) => !readOnly && toggle(Boolean(v))}
        className="mt-1"
      />
      <div className="flex-1 min-w-0">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <span className={`text-sm ${item.completed ? "line-through text-muted-foreground" : "text-foreground"}`}>
            {item.label}
          </span>
          {!readOnly && (
            <Button variant="ghost" size="sm" onClick={() => setShowNotes((s) => !s)} className="h-7 text-xs">
              {showNotes ? "Hide notes" : item.notes ? "Edit notes" : "Add notes"}
            </Button>
          )}
        </div>
        {readOnly && item.notes && (
          <div className="mt-1 text-xs text-muted-foreground whitespace-pre-wrap break-words">{item.notes}</div>
        )}
        {!readOnly && showNotes && (
          <div className="mt-2 space-y-2">
            <Textarea
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Add a note about this item"
              rows={2}
              className="text-sm"
            />
            <div className="flex justify-end">
              <Button size="sm" onClick={saveNotes} disabled={savingNotes}>
                {savingNotes ? <Loader2 className="h-3 w-3 animate-spin mr-1" /> : null}
                Save notes
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function TodayPanel() {
  const { data: checklist, isLoading, refetch } = useGetTodayChecklist();

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-8 flex justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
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
  const allDone = done === total;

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
        <div className="mt-3">
          <Progress value={checklist.completionPercent} />
          <div className="text-xs text-muted-foreground mt-1">{checklist.completionPercent}%</div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="divide-y">
          {checklist.items.map((item) => (
            <ChecklistItemRow
              key={item.id}
              checklistId={checklist.id}
              item={item}
              onChanged={() => refetch()}
            />
          ))}
        </div>
      </CardContent>
    </Card>
  );
}

function HistoryPanel() {
  const { data: history, isLoading } = useListChecklistHistory({ limit: 30 });

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-8 flex justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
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
      {history.map((cl) => {
        const done = cl.items.filter((i) => i.completed).length;
        const total = cl.items.length;
        return (
          <Card key={cl.id}>
            <CardHeader className="pb-2">
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <CardTitle className="text-sm font-semibold">{formatDate(cl.date)}</CardTitle>
                <Badge variant={done === total && total > 0 ? "default" : "secondary"}>
                  {done} / {total} complete · {cl.completionPercent}%
                </Badge>
              </div>
            </CardHeader>
            <CardContent className="pt-0">
              <div className="divide-y">
                {cl.items.map((item) => (
                  <ChecklistItemRow key={item.id} checklistId={cl.id} item={item} readOnly />
                ))}
              </div>
            </CardContent>
          </Card>
        );
      })}
    </div>
  );
}

export default function Checklists() {
  return (
    <div className="space-y-6">
      <div className="flex items-start gap-4 pb-2 border-b">
        <div className="mt-1 p-2 rounded-lg bg-muted text-primary">
          <ListChecks className="h-5 w-5" />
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
            <ListChecks className="h-4 w-4 mr-2" />
            Today
          </TabsTrigger>
          <TabsTrigger value="history">
            <History className="h-4 w-4 mr-2" />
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
