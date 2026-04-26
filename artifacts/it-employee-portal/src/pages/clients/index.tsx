import { useState, useMemo } from "react";
import { Link } from "wouter";
import {
  useListClients,
  useCreateClient,
  useArchiveClient,
  useDeleteClientPermanently,
  useGetSession,
} from "@workspace/api-client-react";
import { useCanPermission } from "@/hooks/use-can-permission";
import { useToast } from "@/hooks/use-toast";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import {
  Search,
  Plus,
  Building2,
  Phone,
  Mail,
  Globe,
  LayoutGrid,
  List,
  MoreVertical,
  Archive,
  Trash2,
  Pencil,
  Ticket,
  Monitor,
  Download,
  User,
} from "lucide-react";
import { serializeCsv, downloadCsv } from "@/lib/csv";
import { listAllContacts, getListClientsQueryKey, logClientExport, logContactExport } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";

const STATUS_COLORS: Record<string, string> = {
  active: "bg-green-100 text-green-700 border-green-200",
  inactive: "bg-yellow-100 text-yellow-700 border-yellow-200",
  archived: "bg-gray-100 text-gray-500 border-gray-200",
};

function AddClientDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const create = useCreateClient();
  const { toast } = useToast();
  const emptyForm = {
    businessName: "",
    mainContactFirst: "",
    mainContactLast: "",
    phone: "",
    email: "",
    address: "",
    website: "",
    industry: "",
    accountManager: "",
  };
  const [form, setForm] = useState(emptyForm);

  function handleChange(k: string, v: string) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  // Submit is gated on the same fields the API enforces: a complete primary
  // contact (first + last), plus phone/email/address. Business name is
  // optional so individual / sole-trader clients can be added.
  const isReady = Boolean(
    form.mainContactFirst.trim() &&
    form.mainContactLast.trim() &&
    form.email.trim() &&
    form.phone.trim() &&
    form.address.trim()
  );

  async function handleSubmit() {
    if (!isReady) return;
    try {
      await create.mutateAsync({ data: form });
      qc.invalidateQueries({ queryKey: ["listClients"] });
      onClose();
      setForm(emptyForm);
    } catch (err: any) {
      const message = err?.body?.message ?? err?.message ?? "Could not create client.";
      toast({ title: "Failed to create client", description: message, variant: "destructive" });
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Add New Client</DialogTitle>
        </DialogHeader>
        <div className="grid grid-cols-2 gap-4 py-2">
          <div className="col-span-2 space-y-1">
            <Label>Business Name <span className="text-xs text-muted-foreground font-normal">(optional)</span></Label>
            <Input value={form.businessName} onChange={(e) => handleChange("businessName", e.target.value)} placeholder="Acme Corp (leave blank for individuals)" />
          </div>
          <div className="space-y-1">
            <Label>First Name *</Label>
            <Input value={form.mainContactFirst} onChange={(e) => handleChange("mainContactFirst", e.target.value)} placeholder="Jane" />
          </div>
          <div className="space-y-1">
            <Label>Last Name *</Label>
            <Input value={form.mainContactLast} onChange={(e) => handleChange("mainContactLast", e.target.value)} placeholder="Smith" />
          </div>
          <div className="space-y-1">
            <Label>Phone *</Label>
            <Input value={form.phone} onChange={(e) => handleChange("phone", e.target.value)} placeholder="(555) 123-4567" />
          </div>
          <div className="col-span-2 space-y-1">
            <Label>Email *</Label>
            <Input value={form.email} onChange={(e) => handleChange("email", e.target.value)} type="email" placeholder="contact@acme.com" />
          </div>
          <div className="col-span-2 space-y-1">
            <Label>Address *</Label>
            <Input value={form.address} onChange={(e) => handleChange("address", e.target.value)} placeholder="123 Main St, City, ST 00000" />
          </div>
          <div className="space-y-1">
            <Label>Website</Label>
            <Input value={form.website} onChange={(e) => handleChange("website", e.target.value)} placeholder="https://acme.com" />
          </div>
          <div className="space-y-1">
            <Label>Industry</Label>
            <Input value={form.industry} onChange={(e) => handleChange("industry", e.target.value)} placeholder="Manufacturing" />
          </div>
          <div className="col-span-2 space-y-1">
            <Label>Account Manager</Label>
            <Input value={form.accountManager} onChange={(e) => handleChange("accountManager", e.target.value)} placeholder="John Doe" />
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={create.isPending}>
            {create.isPending ? "Creating..." : "Create Client"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function clientDisplayName(c: { businessName?: string; mainContactFirst?: string; mainContactLast?: string; mainContact?: string }): string {
  const biz = (c.businessName ?? "").trim();
  if (biz) return biz;
  const full = `${(c.mainContactFirst ?? "").trim()} ${(c.mainContactLast ?? "").trim()}`.trim();
  return full || (c.mainContact ?? "").trim() || "(unnamed client)";
}

export default function Clients() {
  const { data: session } = useGetSession();
  const { data: clients, isLoading } = useListClients();
  const archive = useArchiveClient();
  const deletePermanently = useDeleteClientPermanently();
  const isSuperAdmin = session?.user.role === "super_admin";
  const qc = useQueryClient();

  const [search, setSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState("all");
  const [viewMode, setViewMode] = useState<"grid" | "list">("grid");
  const [addOpen, setAddOpen] = useState(false);

  const { toast } = useToast();
  const role = session?.user.role ?? "";
  const canManage = ["super_admin", "admin", "manager"].includes(role);
  // CSV exports + the audit-log endpoints are gated server-side by the
  // `manage_clients` static permission, which only super_admin and admin
  // hold (see rolePermissions in artifacts/api-server/src/routes/portal.ts).
  // Mirror that here so the export buttons never appear for managers — they
  // would otherwise download the local Clients CSV but get a silent 403 on
  // the audit log POST and on /contacts.
  const canExportClientData = ["super_admin", "admin"].includes(role);
  const canArchive = useCanPermission("clients", "delete");

  const filtered = useMemo(() => {
    if (!clients) return [];
    let result = clients;
    if (statusFilter !== "all") result = result.filter((c) => c.status === statusFilter);
    if (search.trim()) {
      const q = search.toLowerCase();
      result = result.filter((c) => {
        const first = (c.mainContactFirst ?? "").toLowerCase();
        const last = (c.mainContactLast ?? "").toLowerCase();
        return (
          (c.businessName ?? "").toLowerCase().includes(q) ||
          first.includes(q) ||
          last.includes(q) ||
          `${first} ${last}`.trim().includes(q) ||
          (c.mainContact ?? "").toLowerCase().includes(q) ||
          c.email.toLowerCase().includes(q) ||
          (c.industry ?? "").toLowerCase().includes(q)
        );
      });
    }
    return result;
  }, [clients, search, statusFilter]);

  async function handleDeletePermanently(e: React.MouseEvent, clientId: string, businessName: string) {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm(`Permanently delete "${businessName}"?\n\nThis removes the client AND all related tickets, tasks, notes, contacts, and vault items. This cannot be undone.`)) return;
    const typed = prompt(`Type the client name to confirm:\n\n${businessName}`);
    if (typed !== businessName) {
      if (typed !== null) toast({ title: "Name didn't match", description: "Permanent delete cancelled.", variant: "destructive" });
      return;
    }
    try {
      await deletePermanently.mutateAsync({ id: clientId });
      qc.invalidateQueries({ queryKey: ["listClients"] });
      toast({ title: "Client deleted", description: `${businessName} was permanently removed.` });
    } catch {
      toast({ title: "Failed to delete", description: "Only super admins can permanently delete clients.", variant: "destructive" });
    }
  }

  async function handleArchive(e: React.MouseEvent, clientId: string) {
    e.preventDefault();
    e.stopPropagation();
    if (!confirm("Archive this client? They will no longer appear in active lists.")) return;
    try {
      await archive.mutateAsync({ id: clientId });
      qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
      toast({ title: "Client archived", description: "The client has been archived successfully." });
    } catch {
      toast({ title: "Failed to archive", description: "You may not have permission to archive this client.", variant: "destructive" });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Clients</h1>
          <p className="text-sm text-muted-foreground mt-0.5">
            {filtered.length} {filtered.length === 1 ? "client" : "clients"}
            {statusFilter !== "all" ? ` · ${statusFilter}` : ""}
          </p>
        </div>
        {canManage && (
          <div className="flex flex-wrap items-center gap-2">
            {canExportClientData && (
            <Button
              variant="outline"
              onClick={async () => {
                if (!clients || clients.length === 0) {
                  toast({ title: "Nothing to export", description: "There are no clients yet." });
                  return;
                }
                try {
                  // Column order matches the contract in task #78 exactly:
                  // Business Name, First Name, Last Name, Email, Phone,
                  // Address, Website, Industry, Account Manager, Status,
                  // Tags (joined ;), SLA Level, Open Tickets, Device Count,
                  // Created At, Updated At.
                  const headers = [
                    "Business Name",
                    "First Name",
                    "Last Name",
                    "Email",
                    "Phone",
                    "Address",
                    "Website",
                    "Industry",
                    "Account Manager",
                    "Status",
                    "Tags",
                    "SLA Level",
                    "Open Tickets",
                    "Device Count",
                    "Created At",
                    "Updated At",
                  ];
                  const rows = clients.map((c) => [
                    c.businessName ?? "",
                    c.mainContactFirst ?? "",
                    c.mainContactLast ?? "",
                    c.email ?? "",
                    c.phone ?? "",
                    c.address ?? "",
                    c.website ?? "",
                    c.industry ?? "",
                    c.accountManager ?? "",
                    c.status ?? "",
                    Array.isArray(c.tags) ? c.tags.join(";") : "",
                    c.slaLevelName ?? "",
                    c.openTickets ?? 0,
                    c.deviceCount ?? 0,
                    c.createdAt ?? "",
                    c.updatedAt ?? "",
                  ]);
                  const csv = serializeCsv(headers, rows);
                  const stamp = new Date().toISOString().slice(0, 10);
                  downloadCsv(`clients-${stamp}.csv`, csv);
                  // Fire-and-forget the audit log; the user has already
                  // received their file regardless of whether the audit
                  // write succeeds.
                  logClientExport({ count: rows.length }).catch(() => {});
                  toast({ title: "Clients exported", description: `${rows.length} ${rows.length === 1 ? "client" : "clients"} written to CSV.` });
                } catch (err: any) {
                  toast({ title: "Export failed", description: err?.message ?? "Could not generate CSV.", variant: "destructive" });
                }
              }}
            >
              <Download className="mr-2 h-4 w-4" /> Export Clients
            </Button>
            )}
            {canExportClientData && (
            <Button
              variant="outline"
              onClick={async () => {
                try {
                  const contacts = await listAllContacts();
                  if (!contacts || contacts.length === 0) {
                    toast({ title: "Nothing to export", description: "There are no contacts yet." });
                    return;
                  }
                  // Column order matches the contract in task #78 exactly:
                  // Client Business Name, Client First Name, Client Last
                  // Name, Contact First Name, Contact Last Name, Title,
                  // Email, Phone, Is Primary, Notes, Created At.
                  const headers = [
                    "Client Business Name",
                    "Client First Name",
                    "Client Last Name",
                    "Contact First Name",
                    "Contact Last Name",
                    "Title",
                    "Email",
                    "Phone",
                    "Is Primary",
                    "Notes",
                    "Created At",
                  ];
                  const rows = contacts.map((c) => [
                    c.clientBusinessName ?? "",
                    c.clientFirstName ?? "",
                    c.clientLastName ?? "",
                    c.firstName ?? "",
                    c.lastName ?? "",
                    c.title ?? "",
                    c.email ?? "",
                    c.phone ?? "",
                    c.isPrimary ? "yes" : "no",
                    c.notes ?? "",
                    c.createdAt ?? "",
                  ]);
                  const csv = serializeCsv(headers, rows);
                  const stamp = new Date().toISOString().slice(0, 10);
                  downloadCsv(`contacts-${stamp}.csv`, csv);
                  logContactExport({ count: rows.length }).catch(() => {});
                  toast({ title: "Contacts exported", description: `${rows.length} ${rows.length === 1 ? "contact" : "contacts"} written to CSV.` });
                } catch (err: any) {
                  const msg = err?.body?.message ?? err?.message ?? "Could not load contacts.";
                  toast({ title: "Export failed", description: msg, variant: "destructive" });
                }
              }}
            >
              <User className="mr-2 h-4 w-4" /> Export Contacts
            </Button>
            )}
            <Button onClick={() => setAddOpen(true)}>
              <Plus className="mr-2 h-4 w-4" /> Add Client
            </Button>
          </div>
        )}
      </div>

      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-400" />
          <Input
            placeholder="Search clients..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-9 h-9 bg-white dark:bg-gray-950"
          />
        </div>
        <Select value={statusFilter} onValueChange={setStatusFilter}>
          <SelectTrigger className="h-9 w-36 bg-white dark:bg-gray-950">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All Statuses</SelectItem>
            <SelectItem value="active">Active</SelectItem>
            <SelectItem value="inactive">Inactive</SelectItem>
            <SelectItem value="archived">Archived</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex border rounded-lg overflow-hidden">
          <button
            onClick={() => setViewMode("grid")}
            className={`p-2 ${viewMode === "grid" ? "bg-primary text-primary-foreground" : "bg-white dark:bg-gray-950 text-gray-500 hover:bg-gray-50"}`}
          >
            <LayoutGrid className="h-4 w-4" />
          </button>
          <button
            onClick={() => setViewMode("list")}
            className={`p-2 ${viewMode === "list" ? "bg-primary text-primary-foreground" : "bg-white dark:bg-gray-950 text-gray-500 hover:bg-gray-50"}`}
          >
            <List className="h-4 w-4" />
          </button>
        </div>
      </div>

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-48 rounded-xl bg-gray-100 dark:bg-gray-800 animate-pulse" />
          ))}
        </div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-20 text-muted-foreground">
          <Building2 className="h-10 w-10 mx-auto mb-3 opacity-30" />
          <p className="font-medium">No clients found</p>
          <p className="text-sm">Try adjusting your filters or search term</p>
        </div>
      ) : viewMode === "grid" ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((client) => (
            <Link key={client.id} href={`/clients/${client.id}`}>
              <Card className="hover:border-primary/50 transition-colors cursor-pointer h-full group">
                <CardContent className="p-5">
                  <div className="flex items-start justify-between gap-2 mb-3">
                    <div className="flex items-start gap-3 min-w-0">
                      <div className="w-10 h-10 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0">
                        <Building2 className="h-5 w-5" />
                      </div>
                      <div className="min-w-0">
                        <h3 className="font-semibold text-base truncate">{clientDisplayName(client)}</h3>
                        <p className="text-xs text-muted-foreground truncate">{client.industry || `${(client.mainContactFirst ?? "").trim()} ${(client.mainContactLast ?? "").trim()}`.trim() || client.mainContact}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <Badge className={`text-xs capitalize border ${STATUS_COLORS[client.status] ?? ""}`}>
                        {client.status}
                      </Badge>
                      {canManage && (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
                            <button className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 opacity-0 group-hover:opacity-100 transition-opacity">
                              <MoreVertical className="h-3.5 w-3.5" />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem asChild>
                              <Link href={`/clients/${client.id}`} onClick={(e) => e.stopPropagation()}>
                                <Pencil className="mr-2 h-4 w-4" /> Edit
                              </Link>
                            </DropdownMenuItem>
                            {canArchive && (
                              <DropdownMenuItem
                                className="text-red-600"
                                onClick={(e) => handleArchive(e, client.id)}
                              >
                                <Archive className="mr-2 h-4 w-4" /> Archive
                              </DropdownMenuItem>
                            )}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      )}
                    </div>
                  </div>

                  <div className="space-y-1.5 text-sm text-muted-foreground">
                    <div className="flex items-center gap-2">
                      <Phone className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{client.phone}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Mail className="h-3.5 w-3.5 shrink-0" />
                      <span className="truncate">{client.email}</span>
                    </div>
                    {client.website && (
                      <div className="flex items-center gap-2">
                        <Globe className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{client.website.replace(/^https?:\/\//, "")}</span>
                      </div>
                    )}
                  </div>

                  <div className="mt-4 pt-3 border-t flex justify-between text-xs font-medium text-muted-foreground">
                    <div className="flex items-center gap-1">
                      <Ticket className="h-3.5 w-3.5" />
                      <span>{client.openTickets} tickets</span>
                    </div>
                    <div className="flex items-center gap-1">
                      <Monitor className="h-3.5 w-3.5" />
                      <span>{client.deviceCount} devices</span>
                    </div>
                  </div>
                </CardContent>
              </Card>
            </Link>
          ))}
        </div>
      ) : (
        <div className="bg-white dark:bg-gray-950 rounded-xl border divide-y">
          {filtered.map((client) => (
            <Link key={client.id} href={`/clients/${client.id}`}>
              <div className="flex items-center gap-4 px-5 py-3.5 hover:bg-gray-50 dark:hover:bg-gray-900 transition-colors cursor-pointer group">
                <div className="w-9 h-9 rounded-lg bg-primary/10 flex items-center justify-center text-primary shrink-0">
                  <Building2 className="h-4 w-4" />
                </div>
                <div className="flex-1 min-w-0 grid grid-cols-4 gap-2 items-center">
                  <div className="col-span-1 min-w-0">
                    <p className="font-medium text-sm truncate">{clientDisplayName(client)}</p>
                    <p className="text-xs text-muted-foreground truncate">{`${(client.mainContactFirst ?? "").trim()} ${(client.mainContactLast ?? "").trim()}`.trim() || client.mainContact}</p>
                  </div>
                  <div className="col-span-1 min-w-0 hidden sm:block">
                    <p className="text-sm text-muted-foreground truncate">{client.email}</p>
                    <p className="text-xs text-muted-foreground truncate">{client.phone}</p>
                  </div>
                  <div className="col-span-1 hidden md:block">
                    <p className="text-sm text-muted-foreground truncate">{client.industry || "—"}</p>
                    <p className="text-xs text-muted-foreground truncate">{client.accountManager || "—"}</p>
                  </div>
                  <div className="col-span-1 flex items-center justify-end gap-3">
                    <div className="hidden sm:flex items-center gap-3 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1"><Ticket className="h-3 w-3" />{client.openTickets}</span>
                      <span className="flex items-center gap-1"><Monitor className="h-3 w-3" />{client.deviceCount}</span>
                    </div>
                    <Badge className={`text-xs capitalize border shrink-0 ${STATUS_COLORS[client.status] ?? ""}`}>
                      {client.status}
                    </Badge>
                    {canArchive && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild onClick={(e) => { e.preventDefault(); e.stopPropagation(); }}>
                          <button className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800 opacity-0 group-hover:opacity-100 transition-opacity">
                            <MoreVertical className="h-3.5 w-3.5" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          <DropdownMenuItem className="text-red-600" onClick={(e) => handleArchive(e, client.id)}>
                            <Archive className="mr-2 h-4 w-4" /> Archive
                          </DropdownMenuItem>
                          {isSuperAdmin && (
                            <DropdownMenuItem
                              className="text-red-700 focus:bg-red-50 focus:text-red-700 dark:focus:bg-red-950"
                              onClick={(e) => handleDeletePermanently(e, client.id, clientDisplayName(client))}
                            >
                              <Trash2 className="mr-2 h-4 w-4" /> Delete permanently
                            </DropdownMenuItem>
                          )}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </div>
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}

      <AddClientDialog open={addOpen} onClose={() => setAddOpen(false)} />
    </div>
  );
}
