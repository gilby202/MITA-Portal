import { useEffect, useMemo, useState } from "react";
import {
  useListChecklistTemplates,
  useUpdateChecklistTemplate,
  useResetChecklistTemplate,
  useListChecklistDefaults,
  useUpdateChecklistDefault,
  useResetChecklistDefault,
  UserRole,
  type UserRole as UserRoleType,
  type ChecklistCadence,
} from "@workspace/api-client-react";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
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
import { Loader2, Plus, Trash2, ArrowUp, ArrowDown, Save, RotateCcw } from "lucide-react";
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

// Stable module-level fallback — avoids creating a new object on every render
// which would make the useEffect dependency array see a changed reference each
// time and trigger an infinite setState → re-render loop.
const EMPTY_CHECKLIST_ENTRY: { items: string[]; configured: boolean } = {
  items: [],
  configured: false,
};

const CADENCE_HINT: Record<ChecklistCadence, string> = {
  daily: "New daily checklists for this role will use these items starting tomorrow.",
  weekly: "New weekly checklists for this role will use these items starting next week.",
  monthly: "New monthly checklists for this role will use these items starting next month.",
};

const CADENCE_DEFAULT_HINT: Record<ChecklistCadence, string> = {
  daily: "When this role's active template is empty, new daily checklists will inherit these default items.",
  weekly: "When this role's active template is empty, new weekly checklists will inherit these default items.",
  monthly: "When this role's active template is empty, new monthly checklists will inherit these default items.",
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

type EditMode = "active" | "default";

export function ChecklistTemplatesCard() {
  const { toast } = useToast();
  const { data: templates, isLoading: templatesLoading, refetch: refetchTemplates } =
    useListChecklistTemplates();
  const { data: defaults, isLoading: defaultsLoading, refetch: refetchDefaults } =
    useListChecklistDefaults();
  const update = useUpdateChecklistTemplate();
  const reset = useResetChecklistTemplate();
  const updateDefault = useUpdateChecklistDefault();
  const resetDefault = useResetChecklistDefault();

  const [mode, setMode] = useState<EditMode>("active");
  const [selectedRole, setSelectedRole] = useState<UserRoleType>(UserRole.technician);
  const [selectedCadence, setSelectedCadence] = useState<ChecklistCadence>("daily");
  const [items, setItems] = useState<string[]>([]);
  const [confirmEmptyOpen, setConfirmEmptyOpen] = useState(false);
  const [confirmResetOpen, setConfirmResetOpen] = useState(false);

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

  const defaultsMap = useMemo(() => {
    const m: Record<string, { items: string[]; configured: boolean }> = {};
    for (const d of defaults ?? []) {
      m[`${d.role}::${d.cadence}`] = {
        items: d.items.map((i) => i.label),
        configured: d.configured,
      };
    }
    return m;
  }, [defaults]);

  const currentKey = `${selectedRole}::${selectedCadence}`;
  const currentActiveEntry = templateMap[currentKey];
  // Stable fallback — never create a new object inline in render so that
  // useEffect's dependency check doesn't see a new reference every time.
  const currentDefaultEntry = defaultsMap[currentKey] ?? EMPTY_CHECKLIST_ENTRY;
  const currentEntry = mode === "default" ? currentDefaultEntry : currentActiveEntry;

  // Pull items from whichever entry is currently bound to the editor.
  // Switching role / cadence / mode refreshes the buffer.
  useEffect(() => {
    if (mode === "default") {
      setItems(currentDefaultEntry.items);
    } else {
      setItems(currentActiveEntry?.items ?? []);
    }
  }, [mode, currentKey, currentDefaultEntry, currentActiveEntry]);

  const isExplicitlyEmpty = currentEntry?.configured === true && currentEntry.items.length === 0;
  const adminDefaultActive = currentDefaultEntry.configured && currentDefaultEntry.items.length > 0;
  const adminDefaultExplicitlyEmpty =
    currentDefaultEntry.configured && currentDefaultEntry.items.length === 0;
  const isUnconfiguredActive = mode === "active" && !currentActiveEntry?.configured;

  type RoleSummaryState = "disabled" | "admin_default" | "default" | "unset" | "configured";
  const roleSummary = useMemo(() => {
    return ROLE_OPTIONS.map((r) => {
      const key = `${r.value}::${selectedCadence}`;
      const active = templateMap[key];
      const def = defaultsMap[key] ?? { items: [], configured: false };
      const itemCount = active?.items.length ?? 0;
      let state: RoleSummaryState;
      if (active?.configured && itemCount === 0) {
        state = "disabled";
      } else if (!active?.configured) {
        // Unconfigured roles inherit from this role's own default. If it's
        // admin-set with items, we surface the count. Empty-on-purpose is
        // "unset". Otherwise daily falls back to built-in placeholders, and
        // weekly/monthly fall back to nothing.
        if (def.configured && def.items.length > 0) {
          state = "admin_default";
        } else if (def.configured && def.items.length === 0) {
          state = "unset";
        } else {
          state = selectedCadence === "daily" ? "default" : "unset";
        }
      } else {
        state = "configured";
      }
      return { role: r.value, label: r.label, itemCount, state, defaultCount: def.items.length };
    });
  }, [templateMap, defaultsMap, selectedCadence]);

  const renderSummaryBadge = (state: RoleSummaryState, itemCount: number, defaultCount: number) => {
    switch (state) {
      case "disabled":
        return <Badge variant="destructive">Disabled</Badge>;
      case "admin_default":
        return (
          <Badge variant="outline">
            Default · {defaultCount} {defaultCount === 1 ? "item" : "items"}
          </Badge>
        );
      case "default":
        return <Badge variant="outline">Built-in placeholder</Badge>;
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

  const persistActive = async (cleaned: string[]) => {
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
      refetchTemplates();
    } catch {
      toast({ title: "Could not save template", variant: "destructive" });
    }
  };

  const persistDefault = async (cleaned: string[]) => {
    try {
      await updateDefault.mutateAsync({
        role: selectedRole,
        cadence: selectedCadence,
        data: { items: cleaned },
      });
      if (cleaned.length === 0) {
        toast({
          title: `Cleared ${CADENCE_NOUN[selectedCadence]} default for this role`,
          description: `New ${CADENCE_NOUN[selectedCadence]} checklists for this role will be empty until the active template or default is set up.`,
        });
      } else {
        toast({
          title: "Default saved",
          description: CADENCE_DEFAULT_HINT[selectedCadence],
        });
      }
      refetchDefaults();
      // Role badges show "Default · N items" — refresh so the count reflects
      // the new default for unconfigured roles.
      refetchTemplates();
    } catch {
      toast({ title: "Could not save default", variant: "destructive" });
    }
  };

  const persist = (cleaned: string[]) =>
    mode === "default" ? persistDefault(cleaned) : persistActive(cleaned);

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

  const confirmReset = async () => {
    setConfirmResetOpen(false);
    if (mode === "default") {
      try {
        await resetDefault.mutateAsync({ role: selectedRole, cadence: selectedCadence });
        toast({
          title: "Default reset",
          description:
            selectedCadence === "daily"
              ? "Built-in daily placeholder items are in effect again for this role's default."
              : `This role's ${CADENCE_NOUN[selectedCadence]} default is back to empty.`,
        });
        setItems([]);
        refetchDefaults();
        refetchTemplates();
      } catch {
        toast({ title: "Could not reset default", variant: "destructive" });
      }
      return;
    }
    try {
      await reset.mutateAsync({ role: selectedRole, cadence: selectedCadence });
      toast({
        title: "Reset to defaults",
        description: adminDefaultActive
          ? `New ${CADENCE_NOUN[selectedCadence]} checklists for this role will use this role's default again.`
          : selectedCadence === "daily" && !currentDefaultEntry.configured
          ? `New ${CADENCE_NOUN[selectedCadence]} checklists for this role will use the built-in placeholders again.`
          : `New ${CADENCE_NOUN[selectedCadence]} checklists for this role will be empty until you set up a template again.`,
      });
      // Clear the local edit buffer so the editor reflects the post-reset
      // state right away. The list refetch updates the badges.
      setItems([]);
      refetchTemplates();
    } catch {
      toast({ title: "Could not reset template", variant: "destructive" });
    }
  };

  const isLoading = templatesLoading || defaultsLoading;
  const isMutating =
    update.isPending || reset.isPending || updateDefault.isPending || resetDefault.isPending;
  const isResetting = mode === "default" ? resetDefault.isPending : reset.isPending;
  const isSaving = mode === "default" ? updateDefault.isPending : update.isPending;

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-8 flex justify-center">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  const activeCadenceLabel = CADENCE_OPTIONS.find((c) => c.value === selectedCadence)?.label;
  const activeRoleLabel = ROLE_OPTIONS.find((r) => r.value === selectedRole)?.label;

  return (
    <>
      <Card>
        <CardContent className="p-6 space-y-4">
          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold">
                {activeCadenceLabel} checklist coverage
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
                    {renderSummaryBadge(r.state, r.itemCount, r.defaultCount)}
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

          {/* Active vs Default tabs — both are scoped to the currently
              selected role+cadence. Active is what new checklists use right
              now; Default is the placeholder this role falls back to when
              the active template hasn't been configured. */}
          <Tabs value={mode} onValueChange={(v) => setMode(v as EditMode)}>
            <TabsList className="grid grid-cols-2 w-full max-w-md">
              <TabsTrigger value="active">
                Active template
                {currentActiveEntry?.configured && (
                  <Badge variant="secondary" className="ml-2">
                    {currentActiveEntry.items.length}
                  </Badge>
                )}
              </TabsTrigger>
              <TabsTrigger value="default">
                Default placeholder
                {currentDefaultEntry.configured && (
                  <Badge variant="secondary" className="ml-2">
                    {currentDefaultEntry.items.length}
                  </Badge>
                )}
              </TabsTrigger>
            </TabsList>
          </Tabs>

          {mode === "default" && (
            <div className="text-sm rounded border border-dashed px-3 py-2 text-muted-foreground">
              Editing <strong>{activeRoleLabel}</strong>'s {CADENCE_NOUN[selectedCadence]} default
              placeholder. {CADENCE_DEFAULT_HINT[selectedCadence]} Save with no items to make new
              checklists empty when the active template is also empty.
            </div>
          )}
          {mode === "active" && isExplicitlyEmpty && (
            <div className="text-sm rounded border border-amber-300 bg-amber-50 text-amber-900 px-3 py-2">
              {activeCadenceLabel} checklists are disabled for this role. New checklists will be empty
              until you add items here.
            </div>
          )}
          {mode === "active" && isUnconfiguredActive && items.length === 0 && (
            <div className="text-sm rounded border border-dashed px-3 py-2 text-muted-foreground">
              No active template for this role yet. New {CADENCE_NOUN[selectedCadence]} checklists
              will use{" "}
              {adminDefaultActive
                ? `this role's ${currentDefaultEntry.items.length}-item default placeholder`
                : adminDefaultExplicitlyEmpty
                ? "an empty list (you cleared the default placeholder)"
                : selectedCadence === "daily"
                ? "the built-in placeholder items"
                : "an empty list"}{" "}
              until you save a template here. You can also tailor the default in the "Default
              placeholder" tab above.
            </div>
          )}

          <div className="space-y-2">
            {items.length === 0 ? (
              <div className="text-sm text-muted-foreground text-center py-6 border border-dashed rounded">
                No items yet. Click "Add item" to create the first one
                {mode === "default"
                  ? ", or save with no items to clear this role's default placeholder."
                  : `, or save with no items to disable the ${CADENCE_NOUN[selectedCadence]} checklist for this role.`}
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

          <div className="flex flex-col-reverse sm:flex-row sm:justify-between sm:items-center gap-2 pt-2 border-t">
            {currentEntry?.configured ? (
              <Button
                variant="outline"
                onClick={() => setConfirmResetOpen(true)}
                disabled={isMutating}
              >
                {isResetting ? (
                  <Loader2 className="h-4 w-4 mr-1 animate-spin" />
                ) : (
                  <RotateCcw className="h-4 w-4 mr-1" />
                )}
                {mode === "default" ? "Reset default to built-in" : "Reset to defaults"}
              </Button>
            ) : (
              <span />
            )}
            <Button onClick={save} disabled={isMutating}>
              {isSaving ? <Loader2 className="h-4 w-4 mr-1 animate-spin" /> : <Save className="h-4 w-4 mr-1" />}
              {mode === "default" ? "Save default" : "Save template"}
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
              {mode === "default"
                ? `Clear ${activeRoleLabel}'s ${CADENCE_NOUN[selectedCadence]} default?`
                : `Disable the ${CADENCE_NOUN[selectedCadence]} checklist for this role?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {mode === "default"
                ? `You're about to save an empty default placeholder for ${activeRoleLabel}'s ${CADENCE_NOUN[selectedCadence]} checklist. New checklists will be empty when the active template is also empty. This will not affect any checklist that already exists, and it won't affect this role's active template.`
                : `You're about to save an empty template. New ${CADENCE_NOUN[selectedCadence]} checklists generated for this role will have no items until you add some back here. This will not affect any checklist that already exists.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmEmptySave}>
              {mode === "default" ? "Save empty default" : "Save empty template"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={confirmResetOpen} onOpenChange={setConfirmResetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {mode === "default"
                ? `Reset ${activeRoleLabel}'s ${CADENCE_NOUN[selectedCadence]} default to built-in?`
                : `Reset the ${CADENCE_NOUN[selectedCadence]} checklist for this role?`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {mode === "default"
                ? selectedCadence === "daily"
                  ? `Your saved default items will be removed and the built-in daily placeholder items will be in effect again for ${activeRoleLabel}'s default. This will not affect any checklist that already exists, and it won't affect this role's active template.`
                  : `Your saved default items will be removed. ${activeRoleLabel}'s ${CADENCE_NOUN[selectedCadence]} default will be empty again. This will not affect any checklist that already exists.`
                : adminDefaultActive
                ? `Your saved items will be removed and new ${CADENCE_NOUN[selectedCadence]} checklists for this role will fall back to this role's default placeholder (${currentDefaultEntry.items.length} ${currentDefaultEntry.items.length === 1 ? "item" : "items"}). This will not affect any checklist that already exists.`
                : selectedCadence === "daily" && !currentDefaultEntry.configured
                ? "Your saved items will be removed and new daily checklists for this role will fall back to the built-in placeholders. This will not affect any checklist that already exists."
                : `Your saved items will be removed. New ${CADENCE_NOUN[selectedCadence]} checklists for this role will be empty until you set up a template again. This will not affect any checklist that already exists.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={confirmReset}>
              {mode === "default" ? "Reset to built-in" : "Reset to defaults"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
