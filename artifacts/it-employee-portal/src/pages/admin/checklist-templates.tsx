import { useEffect, useMemo, useState } from "react";
import {
  useListChecklistTemplates,
  useUpdateChecklistTemplate,
  UserRole,
  type UserRole as UserRoleType,
  type ChecklistCadence,
} from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Loader2, Plus, Trash2, ArrowUp, ArrowDown, Save } from "lucide-react";
import { useToast } from "@/hooks/use-toast";

const ROLE_OPTIONS: Array<{ value: UserRoleType; label: string }> = [
  { value: UserRole.super_admin, label: "Super Admin" },
  { value: UserRole.admin, label: "Admin" },
  { value: UserRole.manager, label: "Manager" },
  { value: UserRole.technician, label: "Technician" },
  { value: UserRole.dispatcher, label: "Dispatcher" },
  { value: UserRole.sales, label: "Sales" },
  { value: UserRole.billing, label: "Billing" },
  { value: UserRole.read_only, label: "Read Only" },
];

const CADENCE_OPTIONS: Array<{ value: ChecklistCadence; label: string }> = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly" },
];

const CADENCE_HINT: Record<ChecklistCadence, string> = {
  daily: "New daily checklists for this role will use these items starting tomorrow.",
  weekly: "New weekly checklists for this role will use these items starting next week.",
  monthly: "New monthly checklists for this role will use these items starting next month.",
};

const CADENCE_NOUN: Record<ChecklistCadence, string> = {
  daily: "daily",
  weekly: "weekly",
  monthly: "monthly",
};

const CADENCE_DISABLED_TOAST: Record<ChecklistCadence, { title: string; description: string }> = {
  daily: {
    title: "Daily checklist disabled for this role",
    description: "New daily checklists for this role will be empty starting tomorrow.",
  },
  weekly: {
    title: "Weekly checklist disabled for this role",
    description: "New weekly checklists for this role will be empty starting next week.",
  },
  monthly: {
    title: "Monthly checklist disabled for this role",
    description: "New monthly checklists for this role will be empty starting next month.",
  },
};

export function ChecklistTemplatesCard() {
  const { toast } = useToast();
  const { data: templates, isLoading, refetch } = useListChecklistTemplates();
  const update = useUpdateChecklistTemplate();
  const [selectedRole, setSelectedRole] = useState<UserRoleType>(UserRole.technician);
  const [selectedCadence, setSelectedCadence] = useState<ChecklistCadence>("daily");
  const [items, setItems] = useState<string[]>([]);
  const [confirmEmptyOpen, setConfirmEmptyOpen] = useState(false);

  const templateMap = useMemo(() => {
    const m: Record<string, { items: string[]; configured: boolean }> = {};
    for (const t of templates ?? []) {
      m[`${t.role}::${t.cadence}`] = {
        items: t.items.map((i) => i.label),
        configured: t.configured,
      };
    }
    return m;
  }, [templates]);

  const currentKey = `${selectedRole}::${selectedCadence}`;

  useEffect(() => {
    setItems(templateMap[currentKey]?.items ?? []);
  }, [currentKey, templateMap]);

  const currentEntry = templateMap[currentKey];
  const isExplicitlyEmpty = currentEntry?.configured === true && currentEntry.items.length === 0;
  // The daily cadence is the only one that falls back to placeholder defaults
  // when nothing has been configured. For weekly/monthly, an unconfigured
  // template just yields an empty checklist, so there's no "defaults" message
  // to surface.
  const isUnconfiguredDailyDefault = !currentEntry?.configured && selectedCadence === "daily";

  type RoleSummaryState = "disabled" | "default" | "unset" | "configured";
  const roleSummary = useMemo(() => {
    return ROLE_OPTIONS.map((r) => {
      const entry = templateMap[`${r.value}::${selectedCadence}`];
      const itemCount = entry?.items.length ?? 0;
      let state: RoleSummaryState;
      if (entry?.configured && itemCount === 0) {
        state = "disabled";
      } else if (!entry?.configured) {
        state = selectedCadence === "daily" ? "default" : "unset";
      } else {
        state = "configured";
      }
      return { role: r.value, label: r.label, itemCount, state };
    });
  }, [templateMap, selectedCadence]);

  const renderSummaryBadge = (state: RoleSummaryState, itemCount: number) => {
    switch (state) {
      case "disabled":
        return <Badge variant="destructive">Disabled</Badge>;
      case "default":
        return <Badge variant="outline">Default placeholder</Badge>;
      case "unset":
        return <Badge variant="outline">Not set up</Badge>;
      case "configured":
        return (
          <Badge variant="secondary">
            {itemCount} {itemCount === 1 ? "item" : "items"}
          </Badge>
        );
    }
  };

  const move = (index: number, dir: -1 | 1) => {
    const target = index + dir;
    if (target < 0 || target >= items.length) return;
    const next = [...items];
    [next[index], next[target]] = [next[target], next[index]];
    setItems(next);
  };

  const removeAt = (index: number) => {
    setItems((prev) => prev.filter((_, i) => i !== index));
  };

  const updateAt = (index: number, value: string) => {
    setItems((prev) => prev.map((v, i) => (i === index ? value : v)));
  };

  const addItem = () => {
    setItems((prev) => [...prev, ""]);
  };

  const persist = async (cleaned: string[]) => {
    try {
      await update.mutateAsync({
        role: selectedRole,
        cadence: selectedCadence,
        data: { items: cleaned },
      });
      if (cleaned.length === 0) {
        const t = CADENCE_DISABLED_TOAST[selectedCadence];
        toast({ title: t.title, description: t.description });
      } else {
        toast({ title: "Template saved", description: CADENCE_HINT[selectedCadence] });
      }
      refetch();
    } catch {
      toast({ title: "Could not save template", variant: "destructive" });
    }
  };

  const save = async () => {
    const cleaned = items.map((s) => s.trim()).filter((s) => s.length > 0);
    if (cleaned.length === 0) {
      setConfirmEmptyOpen(true);
      return;
    }
    await persist(cleaned);
  };

  const confirmEmptySave = async () => {
    setConfirmEmptyOpen(false);
    await persist([]);
  };

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-8 flex justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  return (
    <>
      <Card>
        <CardContent className="p-6 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                {CADENCE_OPTIONS.find((c) => c.value === selectedCadence)?.label} checklist coverage
              </h3>
              <span className="text-xs text-muted-foreground">Click a role to edit</span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
              {roleSummary.map((r) => {
                const isActive = r.role === selectedRole;
                return (
                  <button
                    key={r.role}
                    type="button"
                    onClick={() => setSelectedRole(r.role)}
                    aria-pressed={isActive}
                    aria-label={`Edit ${r.label} ${selectedCadence} checklist`}
                    className={`flex items-center justify-between gap-2 rounded border px-3 py-2 text-left text-sm transition-colors hover-elevate ${
                      isActive ? "border-primary bg-accent" : "border-border"
                    }`}
                  >
                    <span className="font-medium truncate">{r.label}</span>
                    {renderSummaryBadge(r.state, r.itemCount)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-col sm:flex-row sm:items-end gap-3 pt-2 border-t">
            <div className="flex-1 max-w-xs">
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Role</label>
              <Select value={selectedRole} onValueChange={(v) => setSelectedRole(v as UserRoleType)}>
                <SelectTrigger>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {ROLE_OPTIONS.map((r) => (
                    <SelectItem key={r.value} value={r.value}>
                      {r.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="flex-1 max-w-xs">
              <label className="text-xs font-medium text-muted-foreground mb-1 block">Cadence</label>
              <Select value={selectedCadence} onValueChange={(v) => setSelectedCadence(v as ChecklistCadence)}>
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
            <Button variant="outline" onClick={addItem}>
              <Plus className="h-4 w-4 mr-1" /> Add item
            </Button>
          </div>

          {isExplicitlyEmpty && (
            <div className="text-sm rounded border border-amber-300 bg-amber-50 text-amber-900 px-3 py-2">
              {CADENCE_OPTIONS.find((c) => c.value === selectedCadence)?.label} checklists are
              disabled for this role. New checklists will be empty until you add items here.
            </div>
          )}
          {isUnconfiguredDailyDefault && items.length === 0 && (
            <div className="text-sm rounded border border-dashed px-3 py-2 text-muted-foreground">
              No template has been set for this role yet. New daily checklists will use generic placeholder items until you save a template here.
            </div>
          )}

          <div className="space-y-2">
            {items.length === 0 ? (
              <div className="text-sm text-muted-foreground text-center py-6 border border-dashed rounded">
                No items yet. Click "Add item" to create the first one, or save with no items to disable the {CADENCE_NOUN[selectedCadence]} checklist for this role.
              </div>
            ) : (
              items.map((value, idx) => (
                <div key={idx} className="flex items-center gap-2">
                  <div className="flex flex-col">
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      onClick={() => move(idx, -1)}
                      disabled={idx === 0}
                      aria-label="Move up"
                    >
                      <ArrowUp className="h-3 w-3" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-6 w-6"
                      onClick={() => move(idx, 1)}
                      disabled={idx === items.length - 1}
                      aria-label="Move down"
                    >
                      <ArrowDown className="h-3 w-3" />
                    </Button>
                  </div>
                  <Input
                    value={value}
                    onChange={(e) => updateAt(idx, e.target.value)}
                    placeholder="Checklist item label"
                    className="flex-1"
                  />
                  <Button
                    variant="ghost"
                    size="icon"
                    onClick={() => removeAt(idx)}
                    aria-label="Remove item"
                  >
                    <Trash2 className="h-4 w-4 text-destructive" />
                  </Button>
                </div>
              ))
            )}
          </div>

          <div className="flex justify-end pt-2 border-t">
            <Button onClick={save} disabled={update.isPending}>
              {update.isPending ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
              Save template
            </Button>
          </div>

          <p className="text-xs text-muted-foreground">
            Editing a template only affects checklists generated from now on. Active checklists are not changed.
          </p>
        </CardContent>
      </Card>

      <AlertDialog open={confirmEmptyOpen} onOpenChange={setConfirmEmptyOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Disable the {CADENCE_NOUN[selectedCadence]} checklist for this role?
            </AlertDialogTitle>
            <AlertDialogDescription>
              You're about to save an empty template. New {CADENCE_NOUN[selectedCadence]} checklists generated for this role will have no items until you add some back here. This will not affect any checklist that already exists.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmEmptySave}>Save empty template</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
