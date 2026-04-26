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
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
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

export function ChecklistTemplatesCard() {
  const { toast } = useToast();
  const { data: templates, isLoading, refetch } = useListChecklistTemplates();
  const update = useUpdateChecklistTemplate();
  const [selectedRole, setSelectedRole] = useState<UserRoleType>(UserRole.technician);
  const [selectedCadence, setSelectedCadence] = useState<ChecklistCadence>("daily");
  const [items, setItems] = useState<string[]>([]);

  const templateMap = useMemo(() => {
    const m: Record<string, string[]> = {};
    for (const t of templates ?? []) {
      m[`${t.role}::${t.cadence}`] = t.items.map((i) => i.label);
    }
    return m;
  }, [templates]);

  useEffect(() => {
    setItems(templateMap[`${selectedRole}::${selectedCadence}`] ?? []);
  }, [selectedRole, selectedCadence, templateMap]);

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

  const save = async () => {
    const cleaned = items.map((s) => s.trim()).filter((s) => s.length > 0);
    try {
      await update.mutateAsync({ role: selectedRole, cadence: selectedCadence, data: { items: cleaned } });
      toast({
        title: "Template saved",
        description: CADENCE_HINT[selectedCadence],
      });
      refetch();
    } catch {
      toast({ title: "Could not save template", variant: "destructive" });
    }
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
    <Card>
      <CardContent className="p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-end gap-3">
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

        <div className="space-y-2">
          {items.length === 0 ? (
            <div className="text-sm text-muted-foreground text-center py-6 border border-dashed rounded">
              No items yet. Click "Add item" to create the first one.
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
  );
}
