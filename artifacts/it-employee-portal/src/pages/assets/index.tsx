import { useEffect, useMemo, useRef, useState } from "react";
import { UserLink } from "@/components/user-link";
import Papa, { type ParseResult } from "papaparse";
import {
  useListAssets,
  useCreateAsset,
  useUpdateAsset,
  useDeleteAsset,
  useListUsers,
  useListClients,
  useListAssetHistory,
  useGetSession,
  useBulkImportAssets,
  useListAssetImportBatches,
  useGetAssetImportBatch,
  useUndoAssetImportBatch,
  type Asset,
  type AssetInput,
  type AssetHistoryEntry,
  type AssetImportBatch,
  type BulkImportAssetResultRow,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useCanPermission } from "@/hooks/use-can-permission";
import { useToast } from "@/hooks/use-toast";
import { useDateFormat } from "@/hooks/use-date-format";
import { formatDate as libFmtDate, formatDateTime as libFmtDateTime, DEFAULT_DATE_TIME_FORMAT, type DateTimeFormatSettings } from "@/lib/date-format";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { MentionInput } from "@/components/mention-input";
import { MentionText } from "@/components/mention-text";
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
  Upload,
  Download,
  AlertCircle,
  CheckCircle2,
  History,
  RotateCcw,
  FileText,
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

function formatDate(value: string | null | undefined, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT): string {
  return libFmtDate(value, fmt) || "—";
}

function dateInputValue(value: string | null | undefined): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().slice(0, 10);
}

function warrantyHealth(value: string | null | undefined, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT): {
  label: string;
  className: string;
} {
  if (!value) return { label: "No warranty", className: "text-muted-foreground" };
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return { label: "—", className: "text-muted-foreground" };
  const now = new Date();
  const days = Math.round((d.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));
  if (days < 0) return { label: `Expired ${formatDate(value, fmt)}`, className: "text-red-600 dark:text-red-400 font-medium" };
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
            <MentionInput
              id="asset-notes"
              value={form.notes}
              onChange={(next) => update_("notes", next)}
              placeholder="Anything noteworthy about this asset — type @ to mention"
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
  const { fmt, fmtDate } = useDateFormat();
  if (!asset) return null;
  const warranty = warrantyHealth(asset.warrantyDate, fmt);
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
          <DetailRow label="Purchase Date" value={fmtDate(asset.purchaseDate)} />
          <DetailRow label="Warranty Expires" value={fmtDate(asset.warrantyDate)} />
          {asset.notes && (
            <div>
              <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-1">
                Notes
              </div>
              <p className="text-sm"><MentionText body={asset.notes} /></p>
            </div>
          )}
          <AssetHistorySection assetId={asset.id} open={open} />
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

function describePrev(entry: AssetHistoryEntry): string {
  if (entry.prevUserName) return describeParty(entry.prevUserName, "user");
  if (entry.prevClientName) return describeParty(entry.prevClientName, "client");
  if (entry.prevUserId) return "a former teammate";
  if (entry.prevClientId) return "a former client";
  return "Unassigned";
}

function describeNext(entry: AssetHistoryEntry): string {
  if (entry.newUserName) return describeParty(entry.newUserName, "user");
  if (entry.newClientName) return describeParty(entry.newClientName, "client");
  if (entry.newUserId) return "a former teammate";
  if (entry.newClientId) return "a former client";
  return "Unassigned";
}

function summarizeAssignmentChange(entry: AssetHistoryEntry): string {
  const hadPrev = !!(entry.prevUserId || entry.prevClientId);
  const hasNext = !!(entry.newUserId || entry.newClientId);
  if (!hadPrev && hasNext) return `Assigned to ${describeNext(entry)}`;
  if (hadPrev && !hasNext) return `Unassigned from ${describePrev(entry)}`;
  return `Reassigned from ${describePrev(entry)} to ${describeNext(entry)}`;
}

// Friendly label for the field-history "field" column. Currently only
// status and location are tracked; this map keeps the rendered copy
// nicely capitalized ("Status" / "Location") while still letting the
// fallback show whatever the server sends if we ever extend the set.
const FIELD_LABELS: Record<string, string> = {
  status: "Status",
  location: "Location",
};

function fieldLabel(field: string | null | undefined): string {
  if (!field) return "Field";
  return FIELD_LABELS[field] ?? field.charAt(0).toUpperCase() + field.slice(1);
}

function summarizeFieldChange(entry: AssetHistoryEntry): string {
  const label = fieldLabel(entry.field);
  const prev = (entry.prevValue ?? "").trim();
  const next = (entry.newValue ?? "").trim();
  // Treat empty-string prev/next as "(empty)" so admins can see when a
  // location was first filled in vs. cleared out instead of an awkward
  // "from  to Rack 4". Both sides shouldn't normally be empty, but we
  // still render gracefully if they are.
  const display = (v: string) => (v === "" ? "(empty)" : v);
  if (prev === "" && next !== "") return `${label} set to ${display(next)}`;
  if (prev !== "" && next === "") return `${label} cleared (was ${display(prev)})`;
  return `${label} changed from ${display(prev)} to ${display(next)}`;
}

function summarizeHistoryEntry(entry: AssetHistoryEntry): string {
  if (entry.kind === "field") return summarizeFieldChange(entry);
  return summarizeAssignmentChange(entry);
}

function formatHistoryDate(value: string | null | undefined, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT): string {
  return libFmtDateTime(value, fmt);
}

function AssetHistorySection({ assetId, open }: { assetId: string; open: boolean }) {
  const { fmtDateTime } = useDateFormat();
  // Only fetch while the sheet is actually open so we don't hammer the API
  // when the user just hovers over the assets list.
  const { data, isLoading, isError } = useListAssetHistory(assetId, {
    query: { enabled: open && !!assetId },
  });
  return (
    <div data-testid="asset-history">
      <div className="text-xs font-medium text-muted-foreground uppercase tracking-wide mb-2">
        History
      </div>
      {isLoading && (
        <p className="text-sm text-muted-foreground">Loading history…</p>
      )}
      {isError && (
        <p className="text-sm text-red-600">Couldn't load asset history.</p>
      )}
      {!isLoading && !isError && (data?.length ?? 0) === 0 && (
        <p className="text-sm text-muted-foreground">No changes recorded yet.</p>
      )}
      {!isLoading && !isError && (data?.length ?? 0) > 0 && (
        <ul className="space-y-2">
          {data!.map((entry) => (
            <li
              key={entry.id}
              className="rounded-md border bg-muted/30 px-3 py-2 text-sm"
              data-testid={`asset-history-row-${entry.id}`}
              data-history-kind={entry.kind}
            >
              <div className="text-xs text-muted-foreground">
                {fmtDateTime(entry.changedAt)}
                {entry.changedByName ? ` • by ${entry.changedByName}` : ""}
              </div>
              <div>{summarizeHistoryEntry(entry)}</div>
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

const IMPORT_COLUMNS = [
  "assetTag",
  "category",
  "assignedUserEmail",
  "assignedClientName",
  "serialNumber",
  "purchaseDate",
  "warrantyDate",
  "status",
  "location",
  "notes",
] as const;

type ImportColumn = (typeof IMPORT_COLUMNS)[number];

type ImportPreviewRow = {
  rowNumber: number;
  raw: Partial<Record<ImportColumn, string>>;
  errors: string[];
  include: boolean;
  result?: BulkImportAssetResultRow | null;
};

// Validates a single CSV row against the same constraints the server applies
// so admins see "missing required field" / "invalid date" / "unknown email"
// in the preview without paying a network round-trip first. The server still
// re-validates on submit.
function validateImportRow(
  raw: Partial<Record<ImportColumn, string>>,
  ctx: { userEmails: Set<string>; clientNames: Set<string> },
): string[] {
  const errors: string[] = [];
  if (!(raw.assetTag ?? "").trim()) errors.push("assetTag is required");
  if (!(raw.category ?? "").trim()) errors.push("category is required");
  if (!(raw.serialNumber ?? "").trim()) errors.push("serialNumber is required");
  const status = (raw.status ?? "").trim();
  if (!status) errors.push("status is required");
  else if (!STATUS_OPTIONS.includes(status as typeof STATUS_OPTIONS[number])) {
    errors.push(`status must be one of ${STATUS_OPTIONS.join(", ")}`);
  }
  if (!(raw.location ?? "").trim()) errors.push("location is required");
  for (const field of ["purchaseDate", "warrantyDate"] as const) {
    const v = (raw[field] ?? "").trim();
    if (!v) continue;
    const ok = /^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isNaN(new Date(v).getTime());
    if (!ok) errors.push(`${field} "${v}" is not a valid date`);
  }
  const email = (raw.assignedUserEmail ?? "").trim().toLowerCase();
  if (email && !ctx.userEmails.has(email)) errors.push(`unknown user email "${raw.assignedUserEmail}"`);
  const client = (raw.assignedClientName ?? "").trim().toLowerCase();
  if (client && !ctx.clientNames.has(client)) errors.push(`unknown client "${raw.assignedClientName}"`);
  return errors;
}

function AssetImportDialog({
  open,
  onClose,
  userEmails,
  clientNames,
}: {
  open: boolean;
  onClose: () => void;
  userEmails: string[];
  clientNames: string[];
}) {
  const qc = useQueryClient();
  const { toast } = useToast();
  const bulkImport = useBulkImportAssets();
  const [text, setText] = useState("");
  const [rows, setRows] = useState<ImportPreviewRow[]>([]);
  const [parseError, setParseError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  // Captured so the server-side audit / import-history view can show "Avery
  // imported 47 assets from inventory.csv". Cleared when the user pastes
  // text directly because we don't have a real filename in that case.
  const [filename, setFilename] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Reset form state every time the dialog opens so the next import starts
  // from a clean slate (otherwise re-opening would show last run's results).
  useEffect(() => {
    if (open) {
      setText("");
      setRows([]);
      setParseError(null);
      setSubmitted(false);
      setFilename(null);
    }
  }, [open]);

  const ctx = useMemo(
    () => ({
      userEmails: new Set(userEmails.map((e) => e.toLowerCase())),
      clientNames: new Set(clientNames.map((c) => c.toLowerCase())),
    }),
    [userEmails, clientNames],
  );

  function reparse(input: string, source: { filename?: string | null } = {}) {
    setSubmitted(false);
    if (source.filename !== undefined) {
      setFilename(source.filename);
    }
    if (!input.trim()) {
      setRows([]);
      setParseError(null);
      return;
    }
    Papa.parse<Record<string, string>>(input, {
      header: true,
      skipEmptyLines: true,
      transformHeader: (h) => h.trim(),
      complete: (res: ParseResult<Record<string, string>>) => {
        const fields = (res.meta.fields ?? []).map((f) => f.trim());
        const unknown = fields.filter((f) => !IMPORT_COLUMNS.includes(f as ImportColumn));
        const missingRequired = ["assetTag", "category", "serialNumber", "status", "location"].filter(
          (req) => !fields.includes(req),
        );
        if (missingRequired.length > 0) {
          setParseError(
            `Missing required column${missingRequired.length === 1 ? "" : "s"}: ${missingRequired.join(", ")}. Expected columns: ${IMPORT_COLUMNS.join(", ")}.`,
          );
        } else {
          setParseError(unknown.length > 0 ? `Ignoring unknown column${unknown.length === 1 ? "" : "s"}: ${unknown.join(", ")}` : null);
        }
        const previewRows: ImportPreviewRow[] = res.data.map((data, i) => {
          const raw: Partial<Record<ImportColumn, string>> = {};
          for (const col of IMPORT_COLUMNS) {
            const value = data[col];
            if (typeof value === "string") raw[col] = value;
          }
          const errors = validateImportRow(raw, ctx);
          return { rowNumber: i + 1, raw, errors, include: errors.length === 0 };
        });
        setRows(previewRows);
      },
      error: (err: Error) => {
        setRows([]);
        setParseError(`Could not parse CSV: ${err.message}`);
      },
    });
  }

  function handleFile(file: File) {
    const reader = new FileReader();
    reader.onload = () => {
      const content = String(reader.result ?? "");
      setText(content);
      reparse(content, { filename: file.name });
    };
    reader.onerror = () => setParseError("Could not read file");
    reader.readAsText(file);
  }

  function toggleRow(rowNumber: number) {
    setRows((rs) => rs.map((r) => (r.rowNumber === rowNumber ? { ...r, include: !r.include } : r)));
  }

  function selectAll(value: boolean) {
    setRows((rs) => rs.map((r) => (r.errors.length === 0 ? { ...r, include: value } : r)));
  }

  const includable = rows.filter((r) => r.errors.length === 0);
  const selectedCount = includable.filter((r) => r.include).length;
  const errorCount = rows.length - includable.length;

  async function handleSubmit() {
    const toImport = rows.filter((r) => r.include && r.errors.length === 0);
    if (toImport.length === 0) {
      toast({ title: "Nothing to import", description: "Select at least one valid row.", variant: "destructive" });
      return;
    }
    try {
      const response = await bulkImport.mutateAsync({
        data: {
          rows: toImport.map((r) => ({
            rowNumber: r.rowNumber,
            assetTag: (r.raw.assetTag ?? "").trim(),
            category: (r.raw.category ?? "").trim(),
            assignedUserEmail: (r.raw.assignedUserEmail ?? "").trim() || null,
            assignedClientName: (r.raw.assignedClientName ?? "").trim() || null,
            serialNumber: (r.raw.serialNumber ?? "").trim(),
            purchaseDate: (r.raw.purchaseDate ?? "").trim() || null,
            warrantyDate: (r.raw.warrantyDate ?? "").trim() || null,
            status: (r.raw.status ?? "").trim(),
            location: (r.raw.location ?? "").trim(),
            notes: r.raw.notes ?? "",
          })),
          // Round-trip the filename so the import-history view can label
          // this batch with the original source file. Pasted CSVs send null
          // and surface as "Pasted CSV" in the listing.
          filename,
        },
      });
      const byRow = new Map(response.results.map((res) => [res.rowNumber, res]));
      setRows((rs) => rs.map((r) => ({ ...r, result: byRow.get(r.rowNumber) ?? r.result ?? null })));
      setSubmitted(true);
      qc.invalidateQueries({ queryKey: ["/api/assets"] });
      qc.invalidateQueries({ queryKey: ["listAssets"] });
      qc.invalidateQueries({ queryKey: ["/api/assets/import-batches"] });
      qc.invalidateQueries({ queryKey: ["listAssetImportBatches"] });
      toast({
        title: response.skipped > 0 ? `Imported ${response.imported}, skipped ${response.skipped}` : `Imported ${response.imported}`,
        description: response.skipped > 0 ? "Server rejected some rows — see the preview for details." : "Inventory updated.",
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Import failed", description: msg, variant: "destructive" });
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-4xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Bulk Import Assets</DialogTitle>
          <DialogDescription>
            Upload a CSV (or paste rows below) using the same column names as the Add Asset form.
            Required: <span className="font-mono text-xs">assetTag, category, serialNumber, status, location</span>.
            Optional: <span className="font-mono text-xs">assignedUserEmail, assignedClientName, purchaseDate, warrantyDate, notes</span>.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              data-testid="input-import-file"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleFile(file);
                e.target.value = "";
              }}
            />
            <Button
              variant="outline"
              size="sm"
              onClick={() => fileInputRef.current?.click()}
              data-testid="button-import-pick-file"
            >
              <Upload className="h-4 w-4 mr-1.5" /> Choose CSV file
            </Button>
            {rows.length > 0 && (
              <span className="text-xs text-muted-foreground">
                {rows.length} row{rows.length === 1 ? "" : "s"} parsed
                {errorCount > 0 ? ` · ${errorCount} with errors` : ""}
              </span>
            )}
          </div>

          <div className="space-y-1">
            <Label htmlFor="import-textarea" className="text-xs">Or paste CSV text</Label>
            <Textarea
              id="import-textarea"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                reparse(e.target.value);
              }}
              placeholder={`assetTag,category,serialNumber,status,location,assignedUserEmail\nMITA-LT-200,Company laptop,DLT200,Available,Service desk,`}
              rows={6}
              className="font-mono text-xs"
              data-testid="input-import-text"
            />
          </div>

          {parseError && (
            <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-xs text-amber-700 dark:text-amber-400">
              <AlertCircle className="h-4 w-4 mt-0.5 shrink-0" />
              <span>{parseError}</span>
            </div>
          )}

          {rows.length > 0 && (
            <div className="rounded-xl border overflow-hidden">
              <div className="flex items-center justify-between px-3 py-2 bg-muted/40 text-xs">
                <div className="flex items-center gap-3">
                  <span className="text-muted-foreground">
                    Selected <span className="font-medium text-foreground">{selectedCount}</span> of {includable.length} valid rows
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={() => selectAll(true)}
                    className="text-primary hover:underline"
                    data-testid="button-import-select-all"
                  >
                    Select all valid
                  </button>
                  <span className="text-muted-foreground">·</span>
                  <button
                    onClick={() => selectAll(false)}
                    className="text-muted-foreground hover:underline"
                    data-testid="button-import-deselect-all"
                  >
                    None
                  </button>
                </div>
              </div>
              <div className="max-h-[40vh] overflow-auto">
                <table className="w-full text-xs">
                  <thead className="bg-muted/20 text-muted-foreground sticky top-0">
                    <tr>
                      <th className="text-left font-medium px-2 py-1.5 w-8"></th>
                      <th className="text-left font-medium px-2 py-1.5 w-10">#</th>
                      <th className="text-left font-medium px-2 py-1.5">Tag</th>
                      <th className="text-left font-medium px-2 py-1.5">Category</th>
                      <th className="text-left font-medium px-2 py-1.5">Status</th>
                      <th className="text-left font-medium px-2 py-1.5">User email</th>
                      <th className="text-left font-medium px-2 py-1.5">Client</th>
                      <th className="text-left font-medium px-2 py-1.5">Issues</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y">
                    {rows.map((r) => {
                      const hasErrors = r.errors.length > 0;
                      const result = r.result;
                      const submittedOk = submitted && result?.ok === true;
                      const submittedFail = submitted && result?.ok === false;
                      return (
                        <tr
                          key={r.rowNumber}
                          className={
                            submittedOk
                              ? "bg-green-50 dark:bg-green-950/20"
                              : submittedFail || hasErrors
                              ? "bg-red-50 dark:bg-red-950/20"
                              : ""
                          }
                          data-testid={`row-import-${r.rowNumber}`}
                        >
                          <td className="px-2 py-1.5">
                            <Checkbox
                              checked={r.include}
                              disabled={hasErrors || submitted}
                              onCheckedChange={() => toggleRow(r.rowNumber)}
                              aria-label={`Include row ${r.rowNumber}`}
                            />
                          </td>
                          <td className="px-2 py-1.5 text-muted-foreground tabular-nums">{r.rowNumber}</td>
                          <td className="px-2 py-1.5 font-medium">{r.raw.assetTag || <span className="text-red-500">—</span>}</td>
                          <td className="px-2 py-1.5">{r.raw.category || "—"}</td>
                          <td className="px-2 py-1.5">{r.raw.status || "—"}</td>
                          <td className="px-2 py-1.5 truncate max-w-[160px]">{r.raw.assignedUserEmail || ""}</td>
                          <td className="px-2 py-1.5 truncate max-w-[140px]">{r.raw.assignedClientName || ""}</td>
                          <td className="px-2 py-1.5 text-xs">
                            {submittedOk ? (
                              <span className="inline-flex items-center gap-1 text-green-700 dark:text-green-400">
                                <CheckCircle2 className="h-3 w-3" /> Imported
                              </span>
                            ) : (result?.errors.length ?? 0) > 0 ? (
                              <span className="text-red-600 dark:text-red-400">{result!.errors.join("; ")}</span>
                            ) : hasErrors ? (
                              <span className="text-red-600 dark:text-red-400">{r.errors.join("; ")}</span>
                            ) : (
                              <span className="text-muted-foreground">Ready</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {submitted ? "Close" : "Cancel"}
          </Button>
          <Button
            onClick={handleSubmit}
            disabled={bulkImport.isPending || selectedCount === 0 || submitted}
            data-testid="button-import-submit"
          >
            {bulkImport.isPending
              ? "Importing..."
              : submitted
              ? "Done"
              : `Import ${selectedCount} ${selectedCount === 1 ? "row" : "rows"}`}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function formatBatchTimestamp(value: string, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT): string {
  return libFmtDateTime(value, fmt);
}

function batchSourceLabel(batch: AssetImportBatch): string {
  if (batch.filename && batch.filename.trim().length > 0) return batch.filename;
  return "Pasted CSV";
}

// Detail panel inside the Import History sheet. Pulls the per-asset
// breakdown for one batch on demand so the listing query stays slim.
function ImportBatchDetailPanel({
  batchId,
  onUndone,
  canUndo,
}: {
  batchId: string;
  onUndone: () => void;
  canUndo: boolean;
}) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading, isError } = useGetAssetImportBatch(batchId);
  const undoMutation = useUndoAssetImportBatch();
  const [confirmOpen, setConfirmOpen] = useState(false);

  if (isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 4 }).map((_, i) => (
          <div key={i} className="h-10 bg-muted/40 animate-pulse rounded" />
        ))}
      </div>
    );
  }
  if (isError || !data) {
    return <p className="text-sm text-destructive">Could not load this import.</p>;
  }

  const batch = data.batch;
  const assets = data.assets;
  const liveCount = assets.filter((a) => !a.deleted && a.status !== "Retired").length;
  const undoneAlready = batch.undoneAt != null;
  const undoDisabled = undoneAlready || liveCount === 0 || undoMutation.isPending;

  async function handleUndo() {
    try {
      const result = await undoMutation.mutateAsync({ id: batchId });
      qc.invalidateQueries({ queryKey: ["/api/assets"] });
      qc.invalidateQueries({ queryKey: ["listAssets"] });
      qc.invalidateQueries({ queryKey: ["/api/assets/import-batches"] });
      qc.invalidateQueries({ queryKey: ["listAssetImportBatches"] });
      qc.invalidateQueries({ queryKey: ["/api/assets/import-batches", batchId] });
      qc.invalidateQueries({ queryKey: ["getAssetImportBatch", batchId] });
      toast({
        title: `Undid import (retired ${result.retired})`,
        description:
          result.skipped > 0
            ? `${result.skipped} asset${result.skipped === 1 ? "" : "s"} were already retired or deleted and were left alone.`
            : "Every asset from this batch was moved to Retired.",
      });
      setConfirmOpen(false);
      onUndone();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Undo failed", description: msg, variant: "destructive" });
    }
  }

  return (
    <div className="space-y-3">
      <div className="rounded-md border bg-muted/30 p-3 text-xs space-y-1">
        <div className="flex justify-between gap-2">
          <span className="text-muted-foreground">Imported</span>
          <span className="font-medium tabular-nums">{batch.importedCount}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-muted-foreground">Skipped at upload</span>
          <span className="font-medium tabular-nums">{batch.skippedCount}</span>
        </div>
        <div className="flex justify-between gap-2">
          <span className="text-muted-foreground">Still live (not retired/deleted)</span>
          <span className="font-medium tabular-nums">{liveCount}</span>
        </div>
        {undoneAlready && (
          <div className="flex justify-between gap-2 pt-1 border-t">
            <span className="text-muted-foreground">Undone</span>
            <span className="font-medium">
              {batch.undoneByName ?? "Someone"} • retired {batch.undoneCount}
            </span>
          </div>
        )}
      </div>

      {canUndo && (
        <div className="flex justify-end">
          <Button
            variant="outline"
            size="sm"
            disabled={undoDisabled}
            onClick={() => setConfirmOpen(true)}
            data-testid={`button-undo-import-${batchId}`}
            className="text-destructive hover:text-destructive"
          >
            <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
            {undoneAlready
              ? "Already undone"
              : liveCount === 0
              ? "Nothing left to undo"
              : `Undo this import (${liveCount})`}
          </Button>
        </div>
      )}

      <div className="rounded-md border overflow-hidden">
        <table className="w-full text-xs">
          <thead className="bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
            <tr>
              <th className="text-left font-medium px-2 py-1.5">Tag</th>
              <th className="text-left font-medium px-2 py-1.5 hidden sm:table-cell">Category</th>
              <th className="text-left font-medium px-2 py-1.5">Status</th>
              <th className="text-left font-medium px-2 py-1.5 hidden sm:table-cell">Location</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {assets.length === 0 && (
              <tr>
                <td colSpan={4} className="px-2 py-4 text-center text-muted-foreground">
                  No assets recorded for this batch.
                </td>
              </tr>
            )}
            {assets.map((a) => (
              <tr
                key={a.id}
                className={a.deleted ? "text-muted-foreground/70" : ""}
                data-testid={`row-import-asset-${a.id}`}
              >
                <td className="px-2 py-1.5 font-medium">
                  {a.assetTag ?? <span className="italic">(deleted)</span>}
                </td>
                <td className="px-2 py-1.5 hidden sm:table-cell">{a.category ?? "—"}</td>
                <td className="px-2 py-1.5">
                  {a.deleted ? (
                    <Badge variant="outline" className="text-[10px]">Deleted</Badge>
                  ) : (
                    <Badge className={`border ${STATUS_COLORS[a.status ?? ""] ?? ""}`}>{a.status}</Badge>
                  )}
                </td>
                <td className="px-2 py-1.5 hidden sm:table-cell text-muted-foreground">{a.location ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <AlertDialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo this import?</AlertDialogTitle>
            <AlertDialogDescription>
              {`We'll move ${liveCount} asset${liveCount === 1 ? "" : "s"} from this batch to status `}
              <span className="font-mono">Retired</span>
              {" and tag the notes so you can recognise the rollback. Already-retired or deleted assets are left alone. This action is reversible — you can change status back manually."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleUndo}
              disabled={undoMutation.isPending}
              data-testid={`button-confirm-undo-${batchId}`}
            >
              {undoMutation.isPending ? "Undoing…" : "Undo import"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function ImportHistorySheet({
  open,
  onClose,
  initialBatchId,
  canUndo,
}: {
  open: boolean;
  onClose: () => void;
  initialBatchId?: string | null;
  canUndo: boolean;
}) {
  const { fmtDateTime } = useDateFormat();
  const { data: batches, isLoading, isError } = useListAssetImportBatches({
    query: { enabled: open },
  });
  const [expanded, setExpanded] = useState<string | null>(null);

  // Auto-expand a batch when the sheet was opened from a deep-link
  // (?importBatch=<id>) or the activity-log entry-link.
  useEffect(() => {
    if (open) setExpanded(initialBatchId ?? null);
  }, [open, initialBatchId]);

  return (
    <Sheet open={open} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="w-full sm:max-w-2xl overflow-y-auto">
        <SheetHeader>
          <SheetTitle>Import History</SheetTitle>
          <SheetDescription>
            Every CSV import that produced at least one asset. Drill in to see the rows it created or to undo the whole batch.
          </SheetDescription>
        </SheetHeader>

        <div className="mt-4 space-y-3">
          {isLoading && (
            <div className="space-y-2">
              {Array.from({ length: 3 }).map((_, i) => (
                <div key={i} className="h-16 bg-muted/40 animate-pulse rounded" />
              ))}
            </div>
          )}
          {isError && (
            <p className="text-sm text-destructive">Could not load import history.</p>
          )}
          {!isLoading && !isError && (batches?.length ?? 0) === 0 && (
            <div className="text-center py-12 text-muted-foreground">
              <Upload className="h-8 w-8 mx-auto mb-2 opacity-30" />
              <p className="text-sm">No bulk imports yet.</p>
            </div>
          )}
          {batches?.map((b) => {
            const isExpanded = expanded === b.id;
            return (
              <div
                key={b.id}
                className="rounded-lg border bg-card overflow-hidden"
                data-testid={`row-import-batch-${b.id}`}
              >
                <button
                  type="button"
                  className="w-full text-left px-4 py-3 flex items-start justify-between gap-3 hover:bg-muted/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  onClick={() => setExpanded(isExpanded ? null : b.id)}
                  aria-expanded={isExpanded}
                  data-testid={`button-toggle-import-${b.id}`}
                >
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <FileText className="h-4 w-4 text-muted-foreground shrink-0" />
                      <span className="font-medium truncate">{batchSourceLabel(b)}</span>
                      {b.undoneAt && (
                        <Badge variant="outline" className="text-[10px]">Undone</Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground mt-1">
                      {b.actorName ?? "Someone"} imported {b.importedCount}{" "}
                      {b.importedCount === 1 ? "asset" : "assets"}
                      {b.skippedCount > 0 ? ` (${b.skippedCount} skipped)` : ""} •{" "}
                      {fmtDateTime(b.createdAt)}
                    </p>
                  </div>
                  <Badge variant="secondary" className="shrink-0 tabular-nums">
                    {b.assetCount}
                  </Badge>
                </button>
                {isExpanded && (
                  <div className="border-t px-4 py-3 bg-muted/20">
                    <ImportBatchDetailPanel
                      batchId={b.id}
                      canUndo={canUndo}
                      onUndone={() => {
                        // keep panel expanded; the batch listing refreshes via invalidation
                      }}
                    />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default function Assets() {
  const { fmt } = useDateFormat();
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
  const canExport = useCanPermission("assets", "export");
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
  const [importOpen, setImportOpen] = useState(false);
  // Initialise from `?importBatch=<id>` so the activity log can deep-link
  // straight into a specific batch's detail panel.
  const [historyOpen, setHistoryOpen] = useState<boolean>(() => {
    if (typeof window === "undefined") return false;
    return new URLSearchParams(window.location.search).has("importBatch");
  });
  const [historyInitial, setHistoryInitial] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get("importBatch");
  });
  const [exporting, setExporting] = useState(false);

  useEffect(() => {
    syncMineToUrl(mineOnly);
  }, [mineOnly]);

  // Open the asset detail sheet when arriving from global search via `?id=…`.
  // Strips the param from the URL once consumed so back-navigation behaves.
  useEffect(() => {
    if (!assets) return;
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    const targetId = url.searchParams.get("id");
    if (!targetId) return;
    const target = assets.find((a) => a.id === targetId);
    if (target) setDetail(target);
    url.searchParams.delete("id");
    window.history.replaceState({}, "", url.toString());
  }, [assets]);

  // Strip ?importBatch from the URL when the sheet closes so back-navigation
  // doesn't pop it open again. Keeps `?mine=1` and other params intact.
  function closeHistory() {
    setHistoryOpen(false);
    setHistoryInitial(null);
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      if (url.searchParams.has("importBatch")) {
        url.searchParams.delete("importBatch");
        window.history.replaceState({}, "", url.toString());
      }
    }
  }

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
    () => (users ?? []).filter((u) => u.status !== "disabled").map((u) => ({ id: u.id, name: u.name })),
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

  // Lookup tables for the import dialog's per-row validation. We scope to
  // active users + non-archived clients so the preview surfaces the same
  // "user is inactive" / "client is archived" rejections the server applies.
  const importUserEmails = useMemo(
    () => (users ?? []).filter((u) => u.status !== "disabled").map((u) => u.email),
    [users],
  );
  const importClientNames = useMemo(
    () => clientOptions.map((c) => c.displayName),
    [clientOptions],
  );

  async function handleExport() {
    setExporting(true);
    try {
      // Pass the currently filtered IDs so the export honors search +
      // category/status filters + the "Mine only" / "Show retired" toggles.
      // The button is disabled when there are no filtered rows, so we always
      // have at least one ID here.
      const ids = filtered.map((a) => a.id);
      const url = `/api/assets/export.csv?ids=${encodeURIComponent(ids.join(","))}`;
      const res = await fetch(url, { credentials: "include" });
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new Error(text || `Export failed (${res.status})`);
      }
      const blob = await res.blob();
      const a = document.createElement("a");
      const objectUrl = URL.createObjectURL(blob);
      a.href = objectUrl;
      a.download = `assets-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(objectUrl);
      toast({
        title: "Export ready",
        description: `Downloaded ${ids.length} ${ids.length === 1 ? "asset" : "assets"}.`,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Export failed", description: msg, variant: "destructive" });
    } finally {
      setExporting(false);
    }
  }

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
        <div className="flex items-center gap-2 flex-wrap">
          {canExport && (
            <Button
              variant="outline"
              onClick={handleExport}
              disabled={exporting || !assets || filtered.length === 0}
              data-testid="button-export-assets"
            >
              <Download className="mr-2 h-4 w-4" />
              {exporting ? "Exporting..." : "Export"}
            </Button>
          )}
          {canAdd && (
            <Button
              variant="outline"
              onClick={() => setImportOpen(true)}
              data-testid="button-import-assets"
            >
              <Upload className="mr-2 h-4 w-4" /> Import
            </Button>
          )}
          {canAdd && (
            <Button
              variant="outline"
              onClick={() => {
                setHistoryInitial(null);
                setHistoryOpen(true);
              }}
              data-testid="button-import-history"
            >
              <History className="mr-2 h-4 w-4" /> Import History
            </Button>
          )}
          {canAdd && (
            <Button onClick={openAdd} data-testid="button-add-asset">
              <Plus className="mr-2 h-4 w-4" /> Add Asset
            </Button>
          )}
        </div>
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
                  const warranty = warrantyHealth(a.warrantyDate, fmt);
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
              const warranty = warrantyHealth(a.warrantyDate, fmt);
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

      <AssetImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        userEmails={importUserEmails}
        clientNames={importClientNames}
      />

      <ImportHistorySheet
        open={historyOpen}
        onClose={closeHistory}
        initialBatchId={historyInitial}
        canUndo={canDelete}
      />
    </div>
  );
}
