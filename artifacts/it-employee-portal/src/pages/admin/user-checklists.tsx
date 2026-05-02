import { useState } from "react";
import {
  useListUsers,
  useGetUserChecklist,
  useAddUserChecklistItem,
  getGetUserChecklistQueryKey,
  type ChecklistCadence,
  type DailyChecklist,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Progress } from "@/components/ui/progress";
import {
  Loader2,
  Plus,
  X,
  CheckCircle2,
  CalendarDays,
  CalendarRange,
  CalendarCheck,
  User,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { format as dateFnsFormat } from "date-fns";

const CADENCE_OPTIONS: Array<{ value: ChecklistCadence; label: string; icon: React.ElementType }> = [
  { value: "daily", label: "Daily", icon: CalendarDays },
  { value: "weekly", label: "Weekly", icon: CalendarRange },
  { value: "monthly", label: "Monthly", icon: CalendarCheck },
];

function formatPeriod(cl: DailyChecklist): string {
  if (cl.cadence === "weekly" && cl.periodKey?.includes("-W")) return `Week of ${cl.periodKey}`;
  if (cl.cadence === "monthly" && /^\d{4}-\d{2}$/.test(cl.periodKey)) {
    const [y, m] = cl.periodKey.split("-").map(Number);
    return dateFnsFormat(new Date(y, m - 1, 1), "MMMM yyyy");
  }
  try {
    const date = new Date(`${cl.date}T00:00:00`);
    return `${dateFnsFormat(date, "EEE")}, ${dateFnsFormat(date, "MMM d, yyyy")}`;
  } catch {
    return cl.date;
  }
}

function AddItemForm({
  userId,
  cadence,
  onAdded,
}: {
  userId: string;
  cadence: ChecklistCadence;
  onAdded: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [label, setLabel] = useState("");
  const add = useAddUserChecklistItem();
  const { toast } = useToast();

  const submit = async () => {
    const trimmed = label.trim();
    if (!trimmed) return;
    try {
      await add.mutateAsync({ userId, data: { label: trimmed, cadence } });
      setLabel("");
      setOpen(false);
      toast({ title: "Item added", description: "The item will appear in the user's checklist." });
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
      <Button
        variant="ghost"
        size="icon"
        onClick={() => {
          setOpen(false);
          setLabel("");
        }}
        aria-label="Cancel"
      >
        <X className="h-4 w-4" />
      </Button>
    </div>
  );
}

function UserChecklistView({
  userId,
  cadence,
}: {
  userId: string;
  cadence: ChecklistCadence;
}) {
  const queryClient = useQueryClient();
  const { data: checklist, isLoading, refetch } = useGetUserChecklist(userId, { cadence });

  const refresh = () => {
    void queryClient.invalidateQueries({
      queryKey: getGetUserChecklistQueryKey(userId, { cadence }),
    });
    void refetch();
  };

  if (isLoading) {
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" aria-label="Loading checklist" />
      </div>
    );
  }

  if (!checklist) {
    return (
      <div className="text-center text-sm text-muted-foreground py-6 border border-dashed rounded">
        No checklist found for this period.
      </div>
    );
  }

  const done = checklist.items.filter((i) => i.completed).length;
  const total = checklist.items.length;
  const percent = total ? Math.round((done / total) * 100) : 0;
  const allDone = total > 0 && done === total;

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <div className="text-sm text-muted-foreground">{formatPeriod(checklist)}</div>
        <Badge variant={allDone ? "default" : "secondary"}>
          {allDone && <CheckCircle2 className="h-3 w-3 mr-1" />}
          {done} / {total} complete
        </Badge>
      </div>
      <div aria-live="polite">
        <Progress value={percent} aria-label={`${percent}% complete`} />
        <div className="text-xs text-muted-foreground mt-1">{percent}%</div>
      </div>
      {total === 0 ? (
        <div className="text-center text-sm text-muted-foreground py-4 border border-dashed rounded">
          No checklist items for this period yet. Add one below.
        </div>
      ) : (
        <div className="divide-y border rounded">
          {checklist.items.map((item) => (
            <div key={item.id} className="flex items-start gap-3 px-3 py-2">
              <div
                className={`mt-0.5 h-4 w-4 rounded-sm border flex-shrink-0 ${
                  item.completed ? "bg-primary border-primary" : "border-muted-foreground"
                }`}
                aria-label={item.completed ? "Completed" : "Not completed"}
              >
                {item.completed && (
                  <CheckCircle2 className="h-4 w-4 text-primary-foreground" />
                )}
              </div>
              <div className="flex-1 min-w-0">
                <span
                  className={`text-sm ${
                    item.completed ? "line-through text-muted-foreground" : "text-foreground"
                  }`}
                >
                  {item.label}
                </span>
                {item.notes && (
                  <div className="mt-0.5 text-xs text-muted-foreground whitespace-pre-wrap">
                    {item.notes}
                  </div>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
      <AddItemForm userId={userId} cadence={cadence} onAdded={refresh} />
    </div>
  );
}

export function UserChecklistsCard() {
  const { data: users, isLoading: usersLoading } = useListUsers();
  const [selectedUserId, setSelectedUserId] = useState<string>("");
  const [selectedCadence, setSelectedCadence] = useState<ChecklistCadence>("daily");

  const activeUsers = (users ?? []).filter((u) => u.status === "active");
  const selectedUser = activeUsers.find((u) => u.id === selectedUserId);

  const CadenceIcon = CADENCE_OPTIONS.find((c) => c.value === selectedCadence)?.icon ?? CalendarDays;

  if (usersLoading) {
    return (
      <Card>
        <CardContent className="p-8 flex justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <User className="h-4 w-4 text-primary" />
          User Checklists
        </CardTitle>
        <p className="text-sm text-muted-foreground">
          View a user's current checklist and add one-off items that appear immediately on their end.
        </p>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-col sm:flex-row gap-3">
          <div className="flex-1">
            <label className="text-xs font-medium text-muted-foreground mb-1 block">Employee</label>
            <Select value={selectedUserId} onValueChange={setSelectedUserId}>
              <SelectTrigger>
                <SelectValue placeholder="Select a user…" />
              </SelectTrigger>
              <SelectContent>
                {activeUsers.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name}
                    <span className="ml-1.5 text-xs text-muted-foreground capitalize">
                      ({u.role.replace(/_/g, " ")})
                    </span>
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex-1 max-w-xs">
            <label className="text-xs font-medium text-muted-foreground mb-1 block">Cadence</label>
            <Select
              value={selectedCadence}
              onValueChange={(v) => setSelectedCadence(v as ChecklistCadence)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {CADENCE_OPTIONS.map((c) => (
                  <SelectItem key={c.value} value={c.value}>
                    {c.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>

        {selectedUserId && selectedUser ? (
          <div className="pt-2 border-t space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              <CadenceIcon className="h-4 w-4 text-primary" />
              {selectedUser.name}'s {selectedCadence} checklist
            </div>
            <UserChecklistView userId={selectedUserId} cadence={selectedCadence} />
          </div>
        ) : (
          <div className="text-sm text-muted-foreground text-center py-6 border border-dashed rounded">
            Select a user above to view and manage their checklist.
          </div>
        )}
      </CardContent>
    </Card>
  );
}
