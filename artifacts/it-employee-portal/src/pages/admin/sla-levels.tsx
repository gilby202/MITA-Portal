import { useState } from "react";
import { useListSlaLevels, useCreateSlaLevel, useUpdateSlaLevel, useDeleteSlaLevel, useReorderSlaLevels, getListSlaLevelsQueryKey } from "@workspace/api-client-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { Plus, Pencil, Trash2, Zap, Clock, ChevronUp, ChevronDown } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";

const COLOR_OPTIONS = [
  { value: "violet", label: "Platinum", className: "bg-violet-100 text-violet-700 border-violet-200" },
  { value: "amber", label: "Gold", className: "bg-amber-100 text-amber-700 border-amber-200" },
  { value: "blue", label: "Silver", className: "bg-blue-100 text-blue-700 border-blue-200" },
  { value: "green", label: "Green", className: "bg-green-100 text-green-700 border-green-200" },
  { value: "red", label: "Red", className: "bg-red-100 text-red-700 border-red-200" },
];

const COLOR_MAP: Record<string, string> = {
  violet: "bg-violet-100 text-violet-700 border-violet-200 dark:bg-violet-900/30 dark:text-violet-400",
  amber: "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400",
  blue: "bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-400",
  green: "bg-green-100 text-green-700 border-green-200 dark:bg-green-900/30 dark:text-green-400",
  red: "bg-red-100 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-400",
};

interface FormState {
  name: string;
  responseHours: string;
  responseHoursMax: string;
  resolutionHours: string;
  resolutionHoursMax: string;
  color: string;
}

const EMPTY_FORM: FormState = {
  name: "",
  responseHours: "4",
  responseHoursMax: "",
  resolutionHours: "24",
  resolutionHoursMax: "",
  color: "blue",
};

// Render a min/optional-max pair as either "Xh" or "X-Yh" (with min/d
// formatting). Used in the card preview so the admin sees the same string
// the rest of the portal will show.
function formatHourRange(min: number, max: number | null | undefined, unit: "h" | "auto" = "auto") {
  const fmt = (h: number) => {
    if (unit === "h") return `${h}h`;
    if (h < 1) return `${Math.round(h * 60)}min`;
    if (h >= 24 && h % 24 === 0) return `${h / 24}d`;
    return `${h}h`;
  };
  if (max == null || max === min) return fmt(min);
  // Strip the trailing unit on the lower bound so "4-6h" reads cleanly when
  // both sides share the same unit.
  const a = fmt(min);
  const b = fmt(max);
  const sameUnit = a.replace(/^[\d.]+/, "") === b.replace(/^[\d.]+/, "");
  return sameUnit ? `${a.replace(/[a-z]+$/i, "")}-${b}` : `${a}-${b}`;
}

interface SlaLevelDialogProps {
  open: boolean;
  initial?: FormState & { id?: string };
  onClose: () => void;
}

function SlaLevelDialog({ open, initial, onClose }: SlaLevelDialogProps) {
  const qc = useQueryClient();
  const createSla = useCreateSlaLevel();
  const updateSla = useUpdateSlaLevel();
  const [form, setForm] = useState<FormState>(initial ?? EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function set(k: keyof FormState, v: string) {
    setForm(f => ({ ...f, [k]: v }));
    setError(null);
  }

  // Mirror the server validation so the form gives instant feedback before
  // we round-trip a 400.
  const responseMin = Number(form.responseHours);
  const responseMax = form.responseHoursMax.trim() === "" ? null : Number(form.responseHoursMax);
  const resolutionMin = Number(form.resolutionHours);
  const resolutionMax = form.resolutionHoursMax.trim() === "" ? null : Number(form.resolutionHoursMax);
  const responseRangeInvalid = responseMax != null && Number.isFinite(responseMax) && responseMax < responseMin;
  const resolutionRangeInvalid = resolutionMax != null && Number.isFinite(resolutionMax) && resolutionMax < resolutionMin;

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.name) return;
    if (responseRangeInvalid) {
      setError("Response max must be greater than or equal to response min.");
      return;
    }
    if (resolutionRangeInvalid) {
      setError("Resolution max must be greater than or equal to resolution min.");
      return;
    }
    setSaving(true);
    try {
      const data = {
        name: form.name,
        responseHours: responseMin,
        responseHoursMax: responseMax,
        resolutionHours: resolutionMin,
        resolutionHoursMax: resolutionMax,
        color: form.color,
      };
      if (initial?.id) {
        await updateSla.mutateAsync({ id: initial.id, data });
      } else {
        await createSla.mutateAsync({ data });
      }
      qc.invalidateQueries({ queryKey: getListSlaLevelsQueryKey() });
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't save SLA level.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{initial?.id ? "Edit SLA Level" : "New SLA Level"}</DialogTitle>
          <DialogDescription>
            Define the response and resolution time targets for tickets at this SLA tier.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label>Name *</Label>
            <Input value={form.name} onChange={e => set("name", e.target.value)} placeholder="e.g. Platinum, Gold, Silver..." required />
          </div>
          <div className="space-y-1.5">
            <Label>Response Time (hours) *</Label>
            <div className="grid grid-cols-[1fr,auto,1fr] gap-2 items-center">
              <Input
                type="number"
                min="0.5"
                step="0.5"
                value={form.responseHours}
                onChange={e => set("responseHours", e.target.value)}
                placeholder="Min"
                required
                data-testid="input-response-hours-min"
              />
              <span className="text-gray-400 text-sm">to</span>
              <Input
                type="number"
                min="0.5"
                step="0.5"
                value={form.responseHoursMax}
                onChange={e => set("responseHoursMax", e.target.value)}
                placeholder="Max (optional)"
                data-testid="input-response-hours-max"
              />
            </div>
            <p className="text-xs text-gray-500">
              First response SLA. Leave Max empty for a single value, or enter both for a range like 4–6h.
            </p>
          </div>
          <div className="space-y-1.5">
            <Label>Resolution Time (hours) *</Label>
            <div className="grid grid-cols-[1fr,auto,1fr] gap-2 items-center">
              <Input
                type="number"
                min="1"
                step="1"
                value={form.resolutionHours}
                onChange={e => set("resolutionHours", e.target.value)}
                placeholder="Min"
                required
                data-testid="input-resolution-hours-min"
              />
              <span className="text-gray-400 text-sm">to</span>
              <Input
                type="number"
                min="1"
                step="1"
                value={form.resolutionHoursMax}
                onChange={e => set("resolutionHoursMax", e.target.value)}
                placeholder="Max (optional)"
                data-testid="input-resolution-hours-max"
              />
            </div>
            <p className="text-xs text-gray-500">
              Resolution target. Leave Max empty for a single value, or enter both for a range like 12–24h.
            </p>
          </div>
          <div className="space-y-2">
            <Label>Badge Color</Label>
            <div className="flex flex-wrap gap-2">
              {COLOR_OPTIONS.map(c => (
                <button
                  key={c.value}
                  type="button"
                  onClick={() => set("color", c.value)}
                  className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-all ${c.className} ${form.color === c.value ? "ring-2 ring-offset-1 ring-gray-400 scale-105" : "opacity-70 hover:opacity-100"}`}
                >
                  {c.label}
                </button>
              ))}
            </div>
            <div className="mt-2">
              <span className="text-xs text-gray-500">Preview: </span>
              <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium border ${COLOR_MAP[form.color] ?? ""}`}>
                <Zap className="h-3 w-3" /> {form.name || "SLA Level"}
              </span>
            </div>
          </div>
          {error && (
            <p className="text-sm text-red-600 dark:text-red-400" data-testid="sla-form-error">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button
              type="submit"
              disabled={saving || !form.name || responseRangeInvalid || resolutionRangeInvalid}
            >
              {saving ? "Saving..." : initial?.id ? "Update" : "Create"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function SlaLevelsAdmin() {
  const { data: levels, isLoading } = useListSlaLevels();
  const deleteSla = useDeleteSlaLevel();
  const reorderSla = useReorderSlaLevels();
  const qc = useQueryClient();
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<(FormState & { id: string }) | undefined>();
  const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null);

  async function handleDelete(id: string) {
    await deleteSla.mutateAsync({ id });
    qc.invalidateQueries({ queryKey: getListSlaLevelsQueryKey() });
    setDeleteConfirm(null);
  }

  // Move the SLA at `index` up or down by one slot. We send the entire id list
  // so the server's sort_order numbering stays compact (1..N).
  async function handleMove(index: number, delta: -1 | 1) {
    if (!levels) return;
    const target = index + delta;
    if (target < 0 || target >= levels.length) return;
    const ids = levels.map((l) => l.id);
    [ids[index], ids[target]] = [ids[target], ids[index]];
    await reorderSla.mutateAsync({ data: { ids } });
    qc.invalidateQueries({ queryKey: getListSlaLevelsQueryKey() });
  }

  function openEdit(level: any) {
    setEditing({
      id: level.id,
      name: level.name,
      responseHours: String(level.responseHours),
      responseHoursMax: level.responseHoursMax == null ? "" : String(level.responseHoursMax),
      resolutionHours: String(level.resolutionHours),
      resolutionHoursMax: level.resolutionHoursMax == null ? "" : String(level.resolutionHoursMax),
      color: level.color,
    });
    setDialogOpen(true);
  }

  function closeDialog() {
    setDialogOpen(false);
    setEditing(undefined);
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-gray-900 dark:text-white">SLA Levels</h2>
          <p className="text-sm text-gray-500 mt-0.5">Configure service level agreements for clients and tickets</p>
        </div>
        <Button size="sm" onClick={() => { setEditing(undefined); setDialogOpen(true); }}>
          <Plus className="mr-2 h-4 w-4" /> New SLA Level
        </Button>
      </div>

      {isLoading ? (
        <div className="space-y-3">
          {[1, 2, 3].map(i => <Skeleton key={i} className="h-24 w-full" />)}
        </div>
      ) : levels?.length === 0 ? (
        <div className="text-center py-16 border-2 border-dashed rounded-xl text-gray-500">
          <Zap className="h-8 w-8 mx-auto mb-2 opacity-30" />
          <p className="font-medium">No SLA Levels configured</p>
          <p className="text-sm mt-1">Create SLA levels to assign to clients and tickets.</p>
          <Button size="sm" className="mt-4" onClick={() => setDialogOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> Create First SLA Level
          </Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {levels?.map((level, index) => (
            <div key={level.id} className="bg-white dark:bg-gray-950 rounded-xl border border-gray-200 dark:border-gray-800 p-5 hover:shadow-md transition-shadow" data-testid={`sla-card-${level.id}`}>
              <div className="flex items-start justify-between mb-3">
                <span className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-sm font-semibold border ${COLOR_MAP[level.color] ?? ""}`}>
                  <Zap className="h-3.5 w-3.5" /> {level.name}
                </span>
                <div className="flex gap-1">
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    onClick={() => handleMove(index, -1)}
                    disabled={index === 0 || reorderSla.isPending}
                    title="Move up"
                    data-testid={`button-sla-move-up-${level.id}`}
                  >
                    <ChevronUp className="h-3.5 w-3.5" />
                  </Button>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-7 w-7"
                    onClick={() => handleMove(index, 1)}
                    disabled={!levels || index === levels.length - 1 || reorderSla.isPending}
                    title="Move down"
                    data-testid={`button-sla-move-down-${level.id}`}
                  >
                    <ChevronDown className="h-3.5 w-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7" onClick={() => openEdit(level)} title="Edit">
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button variant="ghost" size="icon" className="h-7 w-7 text-red-500 hover:text-red-700 hover:bg-red-50" onClick={() => setDeleteConfirm(level.id)} title="Delete">
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              </div>
              <div className="space-y-2 text-sm">
                <div className="flex items-center justify-between">
                  <span className="text-gray-500 flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" /> Response</span>
                  <span className="font-semibold text-gray-900 dark:text-white" data-testid={`sla-response-${level.id}`}>
                    {formatHourRange(level.responseHours, level.responseHoursMax)}
                  </span>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-gray-500 flex items-center gap-1.5"><Clock className="h-3.5 w-3.5" /> Resolution</span>
                  <span className="font-semibold text-gray-900 dark:text-white" data-testid={`sla-resolution-${level.id}`}>
                    {formatHourRange(level.resolutionHours, level.resolutionHoursMax)}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      <SlaLevelDialog
        key={editing?.id ?? "new"}
        open={dialogOpen}
        initial={editing}
        onClose={closeDialog}
      />

      {deleteConfirm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-6 w-full max-w-sm mx-4 shadow-xl">
            <h3 className="font-semibold mb-2">Delete SLA Level?</h3>
            <p className="text-sm text-gray-500 mb-4">
              This will remove the SLA level from all assigned clients and tickets. This cannot be undone.
            </p>
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setDeleteConfirm(null)}>Cancel</Button>
              <Button size="sm" variant="destructive" onClick={() => handleDelete(deleteConfirm)} disabled={deleteSla.isPending}>
                {deleteSla.isPending ? "Deleting..." : "Delete"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
