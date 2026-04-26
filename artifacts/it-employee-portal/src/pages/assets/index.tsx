import { useEffect, useMemo, useState } from "react";
import { UserLink } from "@/components/user-link";
import {
  useListAssets,
  useCreateAsset,
  useUpdateAsset,
  useDeleteAsset,
  useListUsers,
  useListClients,
  useListAssetAssignmentHistory,
  useGetSession,
  type Asset,
  type AssetInput,
  type AssetAssignmentHistory,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useCanPermission } from "@/hooks/use-can-permission";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Checkbox } from "@/components/ui/checkbox";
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
import {
  Search,
  Plus,
  Monitor,
  Pencil,
  Trash2,
  Filter,
  X,
  ShieldAlert,
  UserCircle2,
} from "lucide-react";

// Persisted in the URL as `?mine=1` so notifications about a freshly-assigned
// asset can deep-link straight into the user's own list. Read once at mount;
// after that, toggling the pill rewrites the URL via history.replaceState.
function readMineFromUrl(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("mine") === "1";
}

function syncMineToUrl(mine: boolean) {
  if (typeof window === "undefined") return;
  const url = new URL(window.location.href);
  if (mine) url.searchParams.set("mine", "1");
  else url.searchParams.delete("mine");
  window.history.replaceState({}, "", url.toString());
}

const STATUS_OPTIONS = [
  "Available",
  "Assigned",
  "In Service",
  "In Repair",
  "Retired",
] as const;

const CATEGORY_SUGGESTIONS = [
  "Company laptop",
  "Client network gear",
  "Tool kit",
  "Mobile device",
  "Server",
  "Peripheral",
  "Software license",
  "Other",
];

const STATUS_COLORS: Record<string, string> = {
  Available: "bg-green-100 text-green-700 border-green-200 dark:bg-green-950 dark:text-green-300 dark:border-green-900",
  Assigned: "bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-950 dark:text-blue-300 dark:border-blue-900",
  "In Service": "bg-indigo-100 text-indigo-700 border-indigo-200 dark:bg-indigo-950 dark:text-indigo-300 dark:border-indigo-900",
  "In Repair": "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-950 dark:text-amber-300 dark:border-amber-900",
  Retired: "bg-gray-100 text-gray-500 border-gray-200 dark:bg-gray-900 dark:text-gray-400 dark:border-gray-800",
};

function formatDate(value: string | null | undefined): string {
  if (!value) return "—";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleDateString(undefined, { year: "numeric", month: "short", day: "numeric" });
}

function dateInputValue(value: string | null | undefined): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

function warrantyHealth(value: string | null | undefined): {
  label: string;
  className: string;
} {
  if (!value) return { label: "No warranty", className: "text-muted-foreground" };
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return { label: "—", className: "text-muted-foreground" };
  const now = new Date();
  const days = Math.round((d.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
  if (days < 0) return { label: `Expired ${formatDate(value)}`, className: "text-red-600 dark:text-red-400 font-medium" };
  if (days < 30) return { label: `Expires in ${days}d`, className: "text-red-600 dark:text-red-400 font-medium" };
  if (days <= 90) return { label: `Expires in ${Math.round(days / 30)} mo`, className: "text-amber-600 dark:text-amber-400 font-medium" };
  if (days < 365) return { label: `Expires in ${Math.round(days / 30)} mo`, className: "text-green-600 dark:text-green-400" };
  const years = Math.floor(days / 365);
  const months = Math.round((days % 365) / 30);
  return { label: `Expires in ${years}y${months ? ` ${months}mo` : ""}`, className: "text-green-600 dark:text-green-400" };
}

const NONE = "__none__";

type FormState = {
  assetTag: string;
  category: string;
  serialNumber: string;
  status: string;
  location: string;
  notes: string;
  purchaseDate: string;
  warrantyDate: string;
  assignedUserId: string;
  assignedClientId: string;
};

const EMPTY_FORM: FormState = {
  assetTag: "",
  category: "",
  serialNumber: "",
  status: "Available",
  location: "",
  notes: "",
  purchaseDate: "",
  warrantyDate: "",
  assignedUserId: NONE,
  assignedClientId: NONE,
};

function assetToForm(a: Asset): FormState {
  return {
    assetTag: a.assetTag,
    category: a.category ?? "",
    serialNumber: a.serialNumber ?? "",
    status: a.status,
    location: a.location ?? "",
    notes: a.notes ?? "",
    purchaseDate: dateInputValue(a.purchaseDate),
    warrantyDate: dateInputValue(a.warrantyDate),
    assignedUserId: a.assignedUserId ?? NONE,
    assignedClientId: a.assignedClientId ?? NONE,
  };
}

function formToInput(form: FormState): AssetInput {
  return {
    assetTag: form.assetTag.trim(),
    category: form.category.trim(),
    serialNumber: form.serialNumber.trim(),
    status: form.status,
    location: form.location.trim(),
    notes: form.notes,
    purchaseDate: form.purchaseDate || null,
    warrantyDate: form.warrantyDate || null,
    assignedUserId: form.assignedUserId === NONE ? null : form.assignedUserId,
    assignedClientId: form.assignedClientId === NONE ? null : form.assignedClientId,
  };
}

function MultiFilter({
  label,
  options,
  selected,
  onChange,
}: {
  label: string;
  options: string[];
  selected: string[];
  onChange: (next: string[]) => void;
}) {
  const allSelected = selected.length === 0;
  function toggle(value: string) {
    if (selected.includes(value)) onChange(selected.filter((v) => v !== value));
    else onChange([...selected, value]);
  }
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm" className="h-9" data-testid={`button-filter-${label.toLowerCase()}`}>
          <Filter className="h-3.5 w-3.5 mr-1.5" />
          {label}
          {!allSelected && (
            <Badge variant="secondary" className="ml-2 h-5 px-1.5">
              {selected.length}
            </Badge>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-56 p-2" align="start">
        <div className="text-xs font-medium text-muted-foreground px-2 py-1.5 flex items-center justify-between">
          <span>Filter by {label.toLowerCase()}</span>
          {!allSelected && (
            <button onClick={() => onChange([])} className="text-primary hover:underline">
              Clear
            </button>
          )}
        </div>
        <div className="max-h-64 overflow-auto">
          {options.length === 0 ? (
            <div className="text-xs text-muted-foreground px-2 py-3">No options</div>
          ) : (
            options.map((opt) => (
              <label
                key={opt}
                className="flex items-center gap-2 px-2 py-1.5 rounded hover:bg-accent cursor-pointer"
              >
                <Checkbox
                  checked={selected.includes(opt)}
                  onCheckedChange={() => toggle(opt)}
                  aria-label={`Toggle ${opt}`}
                />
                <span className="text-sm">{opt}</span>
              </label>
            ))
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}

function AssetFormDialog({
  open,
  onClose,
  asset,
  users,
  clients,
}: {
  open: boolean;
  onClose: () => void;
  asset: Asset | null;
  users: Array<{ id: string; name: string }>;
  clients: Array<{ id: string; displayName: string }>;
}) {
  const qc = useQueryClient();
  const create = useCreateAsset();
  const update = useUpdateAsset();
  const { toast } = useToast();
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const isEdit = !!asset;

  // Sync the form whenever the dialog opens or the target asset changes.
  // Without this, programmatically opening the dialog (which doesn't fire
  // Radix's onOpenChange) leaves the form blank instead of pre-filled.
  useEffect(() => {
    if (open) setForm(asset ? assetToForm(asset) : EMPTY_FORM);
  }, [open, asset]);

  function reset(a?: Asset | null) {
    setForm(a ? assetToForm(a) : EMPTY_FORM);
  }

  function update_<K extends keyof FormState>(k: K, v: FormState[K]) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  const valid = form.assetTag.trim() && form.category.trim() && form.serialNumber.trim() && form.status && form.location.trim();

  async function handleSubmit() {
    if (!valid) {
      toast({ title: "Missing required fields", description: "Tag, category, serial, status, and location are required.", variant: "destructive" });
      return;
    }
    try {
      const data = formToInput(form);
      if (asset) {
        await update.mutateAsync({ id: asset.id, data });
        toast({ title: "Asset updated", description: `${data.assetTag} saved.` });
      } else {
        await create.mutateAsync({ data });
        toast({ title: "Asset created", description: `${data.assetTag} added to inventory.` });
      }
      qc.invalidateQueries({ queryKey: ["/api/assets"] });
      qc.invalidateQueries({ queryKey: ["listAssets"] });
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: isEdit ? "Failed to update" : "Failed to create", description: msg, variant: "destructive" });
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose();
        else reset(asset);
      }}
    >
      <DialogContent className="sm:max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit Asset" : "Add Asset"}</DialogTitle>
          <DialogDescription>
            {isEdit ? "Update details for this asset." : "Add a new piece of equipment to the inventory."}
          </DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 py-2">
          <div className="space-y-1">
            <Label htmlFor="asset-tag">Asset Tag *</Label>
            <Input
              id="asset-tag"
              value={form.assetTag}
              onChange={(e) => update_("assetTag", e.target.value)}
              placeholder="MITA-LT-104"
              data-testid="input-asset-tag"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="asset-category">Category *</Label>
            <Input
              id="asset-category"
              value={form.category}
              onChange={(e) => update_("category", e.target.value)}
              placeholder="Company laptop"
              list="asset-category-suggestions"
              data-testid="input-asset-category"
            />
            <datalist id="asset-category-suggestions">
              {CATEGORY_SUGGESTIONS.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </div>
          <div className="space-y-1">
            <Label htmlFor="asset-serial">Serial Number *</Label>
            <Input
              id="asset-serial"
              value={form.serialNumber}
              onChange={(e) => update_("serialNumber", e.target.value)}
              placeholder="DLT104908"
              data-testid="input-asset-serial"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="asset-status">Status *</Label>
            <Select value={form.status} onValueChange={(v) => update_("status", v)}>
              <SelectTrigger id="asset-status" data-testid="select-asset-status">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {STATUS_OPTIONS.map((s) => (
                  <SelectItem key={s} value={s}>
                    {s}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="asset-location">Location *</Label>
            <Input
              id="asset-location"
              value={form.location}
              onChange={(e) => update_("location", e.target.value)}
              placeholder="Service desk"
              data-testid="input-asset-location"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="asset-purchase">Purchase Date</Label>
            <Input
              id="asset-purchase"
              type="date"
              value={form.purchaseDate}
              onChange={(e) => update_("purchaseDate", e.target.value)}
              data-testid="input-asset-purchase-date"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="asset-warranty">Warranty Expiration</Label>
            <Input
              id="asset-warranty"
              type="date"
              value={form.warrantyDate}
              onChange={(e) => update_("warrantyDate", e.target.value)}
              data-testid="input-asset-warranty-date"
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="asset-user">Assigned User</Label>
            <Select value={form.assignedUserId} onValueChange={(v) => update_("assignedUserId", v)}>
              <SelectTrigger id="asset-user" data-testid="select-asset-user">
                <SelectValue placeholder="Unassigned" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>Unassigned</SelectItem>
                {users.map((u) => (
                  <SelectItem key={u.id} value={u.id}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="asset-client">Assigned Client</Label>
            <Select
              value={form.assignedClientId}
              onValueChange={(v) => update_("assignedClientId", v)}
            >
              <SelectTrigger id="asset-client" data-testid="select-asset-client">
                <SelectValue placeholder="No client" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>No client</SelectItem>
                {clients.map((c) => (
                  <SelectItem key={c.id} value={c.id}>
                    {c.displayName}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1 sm:col-span-2">
            <Label htmlFor="asset-notes">Notes</Label>
            <Textarea
              id="asset-notes"
              value={form.notes}
              onChange={(e) => update_("notes", e.target.value)}
              placeholder="Anything noteworthy about this asset"
              rows={3}
              data-testid="input-asset-notes"
            />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={create.isPending || update.isPending || !valid}
            data-testid="button-save-asset"
          >
            {create.isPending || update.isPending ? "Saving..." : isEdit ? "Save Changes" : "Create Asset"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AssetDetailSheet({
  asset,
  open,
  onClose,
  canEdit,
  canDelete,
  onEdit,
  onDelete,
}: {
  asset: Asset | null;
  open: boolean;
  onClose: () => void;
  canEdit: boolean;
  canDelete: boolean;
  onEdit: (a: Asset) => void;
  onDelete: (a: Asset) => void;
}) {
  if (!asset) return null;
  const warranty = warrantyHealth(asset.warrantyDate);
  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="sm:max-w-md overflow-y-auto">
        <SheetHeader>
          <SheetTitle className="flex items-center gap-2">
            <Monitor className="h-5 w-5 text-primary" />
            {asset.assetTag}
          </SheetTitle>
          <SheetDescription>{asset.category}</SheetDescription>
        </SheetHeader>
        <div className="mt-6 space-y-5 px-1">
          <div className="flex flex-wrap gap-2">
            <Badge className={`border ${STATUS_COLORS[asset.status] ?? ""}`}>{asset.status}</Badge>
            <Badge variant="outline" className={warranty.className}>
              {warranty.label}
            </Badge>
          </div>
          <DetailRow label="Serial Number" value={asset.serialNumber || "—"} />
          <DetailRow label="Location" value={asset.location || "—"} />
          <DetailRow
            label="Assigned To"
            value={
              asset.assignedUserName
                ? `${asset.assignedUserName} (user)`
                : asset.assignedClientName
                  ? `${asset.assignedClientName} (client)`
                  : "Unassigned"
            }
          />
          <DetailRow label="Purchase Date" value={formatDate(asset.purchaseDate)} />
          <DetailRow label="Warranty Expires" value={formatDate(asset.warrantyDate)} />
          {asset.notes && (
            <div>
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">
                Notes
              </div>
              <p className="text-sm whitespace-pre-wrap">{asset.notes}</p>
            </div>
          )}
          <AssignmentHistorySection assetId={asset.id} open={open} />
        </div>
        {(canEdit || canDelete) && (
          <div className="mt-8 flex gap-2">
            {canEdit && (
              <Button variant="outline" className="flex-1" onClick={() => onEdit(asset)} data-testid="button-edit-asset">
                <Pencil className="h-4 w-4 mr-2" /> Edit
              </Button>
            )}
            {canDelete && (
              <Button
                variant="outline"
                className="text-red-600 hover:text-red-700"
                onClick={() => onDelete(asset)}
                data-testid="button-delete-asset"
              >
                <Trash2 className="h-4 w-4 mr-2" /> Delete
              </Button>
            )}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}

function describeParty(name: string | null | undefined, kind: "user" | "client"): string {
  if (!name) return "Unassigned";
  return kind === "user" ? name : `${name} (client)`;
}

function describePrev(entry: AssetAssignmentHistory): string {
  if (entry.prevUserName) return describeParty(entry.prevUserName, "user");
  if (entry.prevClientName) return describeParty(entry.prevClientName, "client");
  if (entry.prevUserId) return "a former teammate";
  if (entry.prevClientId) return "a former client";
  return "Unassigned";
}

function describeNext(entry: AssetAssignmentHistory): string {
  if (entry.newUserName) return describeParty(entry.newUserName, "user");
  if (entry.newClientName) return describeParty(entry.newClientName, "client");
  if (entry.newUserId) return "a former teammate";
  if (entry.newClientId) return "a former client";
  return "Unassigned";
}

function summarizeAssignmentChange(entry: AssetAssignmentHistory): string {
  const hadPrev = !!(entry.prevUserId || entry.prevClientId);
  const hasNext = !!(entry.newUserId || entry.newClientId);
  if (!hadPrev && hasNext) return `Assigned to ${describeNext(entry)}`;
  if (hadPrev && !hasNext) return `Unassigned from ${describePrev(entry)}`;
  return `Reassigned from ${describePrev(entry)} to ${describeNext(entry)}`;
}

function formatHistoryDate(value: string | null | undefined): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
}

function AssignmentHistorySection({ assetId, open }: { assetId: string; open: boolean }) {
  // Only fetch while the sheet is actually open so we don't hammer the API
  // when the user just hovers over the assets list.
  const { data, isLoading, isError } = useListAssetAssignmentHistory(assetId, {
    query: { enabled: open && !!assetId },
  });
  return (
    <div data-testid="asset-assignment-history">
      <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
        Assignment history
      </div>
      {isLoading && (
        <p className="text-sm text-muted-foreground">Loading history…</p>
      )}
      {isError && (
        <p className="text-sm text-red-600">Couldn't load assignment history.</p>
      )}
      {!isLoading && !isError && (data?.length ?? 0) === 0 && (
        <p className="text-sm text-muted-foreground">No assignment changes yet.</p>
      )}
      {!isLoading && !isError && (data?.length ?? 0) > 0 && (
        <ul className="space-y-2">
          {data!.map((entry) => (
            <li
              key={entry.id}
              className="rounded-md border bg-muted/30 px-3 py-2 text-sm"
              data-testid={`asset-assignment-history-row-${entry.id}`}
            >
              <div className="text-xs text-muted-foreground">
                {formatHistoryDate(entry.changedAt)}
                {entry.changedByName ? ` • by ${entry.changedByName}` : ""}
              </div>
              <div>{summarizeAssignmentChange(entry)}</div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 py-2 border-b last:border-b-0">
      <span className="text-xs font-medium text-muted-foreground uppercase tracking-wide">{label}</span>
      <span className="text-sm text-right">{value}</span>
    </div>
  );
}

export default function Assets() {
  const { data: assets, isLoading } = useListAssets();
  const { data: users } = useListUsers();
  const { data: clients } = useListClients();
  const { data: session } = useGetSession();
  const del = useDeleteAsset();
  const qc = useQueryClient();
  const { toast } = useToast();
  const canAdd = useCanPermission("assets", "add");
  const canEdit = useCanPermission("assets", "edit");
  const canDelete = useCanPermission("assets", "delete");
  const canManage = canAdd || canEdit || canDelete;
  const currentUserId = session?.user?.id ?? null;

  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState<string[]>([]);
  const [statusFilter, setStatusFilter] = useState<string[]>([]);
  const [showRetired, setShowRetired] = useState(false);
  // `mineOnly` initializes from `?mine=1` so notifications can deep-link
  // straight into the user's own list. We hold it in component state and
  // mirror writes back to the URL via syncMineToUrl().
  const [mineOnly, setMineOnly] = useState<boolean>(() => readMineFromUrl());
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Asset | null>(null);
  const [detail, setDetail] = useState<Asset | null>(null);
  const [pendingDelete, setPendingDelete] = useState<Asset | null>(null);

  useEffect(() => {
    syncMineToUrl(mineOnly);
  }, [mineOnly]);

  // Count what's currently assigned to me (independent of other filters) so
  // we can label the pill with a tally and decide whether to even show it.
  const mineCount = useMemo(() => {
    if (!currentUserId || !assets) return 0;
    return assets.filter((a) => a.assignedUserId === currentUserId).length;
  }, [assets, currentUserId]);

  const allCategories = useMemo(() => {
    const s = new Set<string>();
    for (const a of assets ?? []) if (a.category) s.add(a.category);
    return Array.from(s).sort();
  }, [assets]);

  const allStatuses = useMemo(() => {
    const s = new Set<string>(STATUS_OPTIONS);
    for (const a of assets ?? []) if (a.status) s.add(a.status);
    return Array.from(s).sort();
  }, [assets]);

  const filtered = useMemo(() => {
    if (!assets) return [];
    let result = assets;
    if (!showRetired) result = result.filter((a) => a.status !== "Retired");
    if (mineOnly && currentUserId) {
      result = result.filter((a) => a.assignedUserId === currentUserId);
    }
    if (categoryFilter.length > 0) result = result.filter((a) => categoryFilter.includes(a.category));
    if (statusFilter.length > 0) result = result.filter((a) => statusFilter.includes(a.status));
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter(
        (a) =>
          a.assetTag.toLowerCase().includes(q) ||
          (a.serialNumber ?? "").toLowerCase().includes(q) ||
          (a.notes ?? "").toLowerCase().includes(q) ||
          (a.assignedUserName ?? "").toLowerCase().includes(q) ||
          (a.assignedClientName ?? "").toLowerCase().includes(q) ||
          (a.location ?? "").toLowerCase().includes(q),
      );
    }
    return result;
  }, [assets, search, categoryFilter, statusFilter, showRetired, mineOnly, currentUserId]);

  const userOptions = useMemo(
    () => (users ?? []).filter((u) => u.status !== "inactive").map((u) => ({ id: u.id, name: u.name })),
    [users],
  );
  const clientOptions = useMemo(
    () => (clients ?? []).filter((c) => c.status !== "archived").map((c) => {
      const person = `${(c.mainContactFirst ?? "").trim()} ${(c.mainContactLast ?? "").trim()}`.trim();
      const displayName = (c.businessName ?? "").trim() || person || c.mainContact || "(unnamed)";
      return { id: c.id, displayName };
    }),
    [clients],
  );

  const filtersActive =
    categoryFilter.length > 0 || statusFilter.length > 0 || !!search.trim() || showRetired || mineOnly;

  // Used to pick the empty-state copy: when only "Mine only" is on, we want
  // a friendlier "Nothing is currently assigned to you" instead of the
  // generic "No assets match your filters".
  function filtersActiveExceptMine(): boolean {
    return categoryFilter.length > 0 || statusFilter.length > 0 || !!search.trim() || showRetired;
  }

  function clearFilters() {
    setCategoryFilter([]);
    setStatusFilter([]);
    setSearch("");
    setShowRetired(false);
    setMineOnly(false);
  }

  function openAdd() {
    setEditing(null);
    setFormOpen(true);
  }

  function openEdit(a: Asset) {
    setDetail(null);
    setEditing(a);
    setFormOpen(true);
  }

  async function confirmDelete() {
    if (!pendingDelete) return;
    try {
      await del.mutateAsync({ id: pendingDelete.id });
      qc.invalidateQueries({ queryKey: ["/api/assets"] });
      qc.invalidateQueries({ queryKey: ["listAssets"] });
      toast({ title: "Asset deleted", description: `${pendingDelete.assetTag} removed.` });
      setPendingDelete(null);
      setDetail(null);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Failed to delete", description: msg, variant: "destructive" });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Asset Inventory</h1>
          <p className="text-sm text-muted-foreground mt-0.5" data-testid="text-asset-count">
            {assets ? `Showing ${filtered.length} of ${assets.length} ${assets.length === 1 ? "asset" : "assets"}` : "Loading..."}
          </p>
        </div>
        {canAdd && (
          <Button onClick={openAdd} data-testid="button-add-asset">
            <Plus className="mr-2 h-4 w-4" /> Add Asset
          </Button>
        )}
      </div>

      <div className="flex items-center gap-2 flex-wrap">
        <div className="relative flex-1 min-w-[220px] max-w-sm">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
          <Input
            placeholder="Search tag, serial, location, assignee…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-9"
            aria-label="Search assets"
            data-testid="input-asset-search"
          />
        </div>
        {currentUserId && (
          <Button
            variant={mineOnly ? "default" : "outline"}
            size="sm"
            className="h-9"
            onClick={() => setMineOnly((v) => !v)}
            aria-pressed={mineOnly}
            data-testid="button-filter-mine"
          >
            <UserCircle2 className="h-3.5 w-3.5 mr-1.5" />
            Mine only
            <Badge variant="secondary" className="ml-2 h-5 px-1.5">
              {mineCount}
            </Badge>
          </Button>
        )}
        <MultiFilter
          label="Category"
          options={allCategories}
          selected={categoryFilter}
          onChange={setCategoryFilter}
        />
        <MultiFilter
          label="Status"
          options={allStatuses}
          selected={statusFilter}
          onChange={setStatusFilter}
        />
        <div className="flex items-center gap-2 px-3 h-9 rounded-md border bg-background">
          <Switch
            id="show-retired"
            checked={showRetired}
            onCheckedChange={setShowRetired}
            aria-label="Show retired assets"
            data-testid="switch-show-retired"
          />
          <Label htmlFor="show-retired" className="text-sm cursor-pointer">
            Show retired
          </Label>
        </div>
        {filtersActive && (
          <Button variant="ghost" size="sm" onClick={clearFilters} className="h-9 text-muted-foreground">
            <X className="h-3.5 w-3.5 mr-1" /> Clear
          </Button>
        )}
      </div>

      {isLoading ? (
        <Card>
          <CardContent className="p-0 divide-y">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="h-14 bg-muted/40 animate-pulse" />
            ))}
          </CardContent>
        </Card>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20 text-muted-foreground">
          <Monitor className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">
            {mineOnly && !filtersActiveExceptMine()
              ? "Nothing is currently assigned to you"
              : `No assets ${filtersActive ? "match your filters" : "yet"}`}
          </p>
          {filtersActive ? (
            <button onClick={clearFilters} className="text-sm text-primary hover:underline mt-2">
              Clear filters
            </button>
          ) : (
            canAdd && (
              <p className="text-sm">Click "Add Asset" to start tracking inventory.</p>
            )
          )}
        </div>
      ) : (
        <>
          {/* Desktop / tablet table */}
          <div className="hidden md:block rounded-xl border bg-card overflow-hidden">
            <table className="w-full text-sm">
              <thead className="bg-muted/40 text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="text-left font-medium px-4 py-2.5">Tag</th>
                  <th className="text-left font-medium px-4 py-2.5">Category</th>
                  <th className="text-left font-medium px-4 py-2.5">Status</th>
                  <th className="text-left font-medium px-4 py-2.5">Assigned To</th>
                  <th className="text-left font-medium px-4 py-2.5 hidden lg:table-cell">Serial</th>
                  <th className="text-left font-medium px-4 py-2.5 hidden xl:table-cell">Location</th>
                  <th className="text-left font-medium px-4 py-2.5">Warranty</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {filtered.map((a) => {
                  const warranty = warrantyHealth(a.warrantyDate);
                  return (
                    <tr
                      key={a.id}
                      onClick={() => setDetail(a)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setDetail(a);
                        }
                      }}
                      role="button"
                      tabIndex={0}
                      aria-label={`Open details for ${a.assetTag}`}
                      className="hover:bg-muted/40 cursor-pointer transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      data-testid={`row-asset-${a.id}`}
                    >
                      <td className="px-4 py-2.5 font-medium">{a.assetTag}</td>
                      <td className="px-4 py-2.5 text-muted-foreground">{a.category || "—"}</td>
                      <td className="px-4 py-2.5">
                        <Badge className={`border ${STATUS_COLORS[a.status] ?? ""}`}>{a.status}</Badge>
                      </td>
                      <td className="px-4 py-2.5">
                        {a.assignedUserName && a.assignedUserId ? (
                          <span onClick={(e) => e.stopPropagation()}>
                            <UserLink userId={a.assignedUserId} name={a.assignedUserName} showAvatar avatarSize="xs" />
                          </span>
                        ) : a.assignedClientName ? (
                          <span className="text-muted-foreground">{a.assignedClientName}</span>
                        ) : (
                          <span className="text-muted-foreground italic">—</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 hidden lg:table-cell text-muted-foreground font-mono text-xs">
                        {a.serialNumber || "—"}
                      </td>
                      <td className="px-4 py-2.5 hidden xl:table-cell text-muted-foreground">
                        {a.location || "—"}
                      </td>
                      <td className={`px-4 py-2.5 ${warranty.className}`}>{warranty.label}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile card list */}
          <div className="md:hidden space-y-3">
            {filtered.map((a) => {
              const warranty = warrantyHealth(a.warrantyDate);
              return (
                <Card
                  key={a.id}
                  onClick={() => setDetail(a)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setDetail(a);
                    }
                  }}
                  role="button"
                  tabIndex={0}
                  aria-label={`Open details for ${a.assetTag}`}
                  className="cursor-pointer hover:border-primary/50 transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  data-testid={`card-asset-${a.id}`}
                >
                  <CardContent className="p-4 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="font-medium">{a.assetTag}</div>
                        <div className="text-xs text-muted-foreground">{a.category || "—"}</div>
                      </div>
                      <Badge className={`border shrink-0 ${STATUS_COLORS[a.status] ?? ""}`}>{a.status}</Badge>
                    </div>
                    <div className="text-xs text-muted-foreground space-y-0.5">
                      <div>
                        Assigned to:{" "}
                        {a.assignedUserName && a.assignedUserId ? (
                          <span className="text-foreground" onClick={(e) => e.stopPropagation()}>
                            <UserLink userId={a.assignedUserId} name={a.assignedUserName} />
                          </span>
                        ) : (
                          <span className="text-foreground">{a.assignedClientName ?? "—"}</span>
                        )}
                      </div>
                      <div>Location: <span className="text-foreground">{a.location || "—"}</span></div>
                      <div className={warranty.className}>{warranty.label}</div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>
        </>
      )}

      <AssetFormDialog
        open={formOpen}
        onClose={() => {
          setFormOpen(false);
          setEditing(null);
        }}
        asset={editing}
        users={userOptions}
        clients={clientOptions}
      />

      <AssetDetailSheet
        asset={detail}
        open={!!detail}
        onClose={() => setDetail(null)}
        canEdit={canEdit}
        canDelete={canDelete}
        onEdit={openEdit}
        onDelete={(a) => setPendingDelete(a)}
      />

      <AlertDialog open={!!pendingDelete} onOpenChange={(o) => !o && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="flex items-center gap-2">
              <ShieldAlert className="h-5 w-5 text-red-600" />
              Delete asset?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This permanently removes <span className="font-medium">{pendingDelete?.assetTag}</span> from
              the inventory. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={confirmDelete}
              className="bg-red-600 hover:bg-red-700"
              data-testid="button-confirm-delete-asset"
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
