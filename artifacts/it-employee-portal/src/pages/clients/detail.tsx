import { useState } from "react";
import { useParams, Link, useLocation } from "wouter";
import {
  useGetClient,
  useUpdateClient,
  useArchiveClient,
  useDeleteClientPermanently,
  useListClientContacts,
  useCreateClientContact,
  useUpdateClientContact,
  useDeleteClientContact,
  useCreateClientNote,
  useGetSession,
} from "@workspace/api-client-react";
import { useCanPermission } from "@/hooks/use-can-permission";
import { useToast } from "@/hooks/use-toast";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { MentionInput } from "@/components/mention-input";
import { MentionText } from "@/components/mention-text";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  ArrowLeft,
  Building2,
  Phone,
  Mail,
  MapPin,
  Globe,
  Pencil,
  Save,
  X,
  Plus,
  Trash2,
  Star,
  Users,
  MessageSquare,
  Ticket,
  User,
  CheckCircle2,
  Clock,
  Archive,
  Lock,
  AlertTriangle,
  Calendar,
  ChevronRight,
  Tag,
  Timer,
} from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { VaultTab } from "./vault-tab";
import { useQueryClient } from "@tanstack/react-query";
import { useDateFormat } from "@/hooks/use-date-format";

const STATUS_COLORS: Record<string, string> = {
  active: "bg-green-100 text-green-700 border-green-200",
  inactive: "bg-yellow-100 text-yellow-700 border-yellow-200",
  archived: "bg-gray-100 text-gray-500 border-gray-200",
};

const TICKET_STATUS_COLORS: Record<string, string> = {
  New: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400",
  Open: "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-400",
  "In Progress": "bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400",
  Waiting: "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400",
  "Waiting on Client": "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400",
  Resolved: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
  Closed: "bg-gray-100 text-gray-600 dark:bg-gray-800 dark:text-gray-400",
};

const TICKET_PRIORITY_COLORS: Record<string, string> = {
  Critical: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
  High: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400",
  Medium: "bg-yellow-100 text-yellow-700 dark:bg-yellow-900/30 dark:text-yellow-400",
  Low: "bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400",
};

function formatWorkedMinutes(mins: number): string {
  if (!mins || mins <= 0) return "0m";
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  if (h && m) return `${h}h ${m}m`;
  if (h) return `${h}h`;
  return `${m}m`;
}

function safeHref(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function ContactDialog({
  open,
  clientId,
  contact,
  onClose,
}: {
  open: boolean;
  clientId: string;
  contact?: { id: string; name: string; title: string; phone: string; email: string; isPrimary: boolean; notes: string };
  onClose: () => void;
}) {
  const qc = useQueryClient();
  const create = useCreateClientContact();
  const update = useUpdateClientContact();
  const [form, setForm] = useState({
    name: contact?.name ?? "",
    title: contact?.title ?? "",
    phone: contact?.phone ?? "",
    email: contact?.email ?? "",
    isPrimary: contact?.isPrimary ?? false,
    notes: contact?.notes ?? "",
  });

  function handleChange(k: string, v: string | boolean) {
    setForm((f) => ({ ...f, [k]: v }));
  }

  async function handleSubmit() {
    if (!form.name) return;
    if (contact) {
      await update.mutateAsync({ id: clientId, contactId: contact.id, data: form });
    } else {
      await create.mutateAsync({ id: clientId, data: form });
    }
    qc.invalidateQueries({ queryKey: ["listClientContacts", clientId] });
    qc.invalidateQueries({ queryKey: ["getClient", clientId] });
    onClose();
  }

  return (
    <Dialog open={open} onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{contact ? "Edit Contact" : "Add Contact"}</DialogTitle>
          <DialogDescription>
            {contact
              ? "Update this contact's name, role, and contact information."
              : "Add a new contact for this client with their role and contact details."}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3 py-2">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="col-span-2 space-y-1">
              <Label>Full Name *</Label>
              <Input value={form.name} onChange={(e) => handleChange("name", e.target.value)} placeholder="Jane Smith" />
            </div>
            <div className="space-y-1">
              <Label>Title</Label>
              <Input value={form.title} onChange={(e) => handleChange("title", e.target.value)} placeholder="IT Director" />
            </div>
            <div className="space-y-1">
              <Label>Phone</Label>
              <Input value={form.phone} onChange={(e) => handleChange("phone", e.target.value)} placeholder="(555) 123-4567" />
            </div>
            <div className="col-span-2 space-y-1">
              <Label>Email</Label>
              <Input value={form.email} onChange={(e) => handleChange("email", e.target.value)} type="email" placeholder="jane@company.com" />
            </div>
            <div className="col-span-2 space-y-1">
              <Label>Notes</Label>
              <Textarea value={form.notes} onChange={(e) => handleChange("notes", e.target.value)} rows={2} placeholder="Additional notes..." />
            </div>
            <div className="col-span-2 flex items-center gap-2">
              <input
                type="checkbox"
                id="isPrimary"
                checked={form.isPrimary}
                onChange={(e) => handleChange("isPrimary", e.target.checked)}
                className="rounded"
              />
              <Label htmlFor="isPrimary">Set as primary contact</Label>
            </div>
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button onClick={handleSubmit} disabled={create.isPending || update.isPending}>
            {contact ? "Save Changes" : "Add Contact"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function ClientDetail() {
  const { fmtDate, fmtDateTime } = useDateFormat();
  const { id } = useParams<{ id: string }>();
  const { data: session } = useGetSession();
  const { data: client, isLoading } = useGetClient(id || "");
  const { data: contacts } = useListClientContacts(id || "");
  const deleteContact = useDeleteClientContact();
  const addNote = useCreateClientNote();
  const updateClient = useUpdateClient();
  const qc = useQueryClient();

  const archiveClient = useArchiveClient();
  const deleteClientPermanently = useDeleteClientPermanently();
  const canArchive = useCanPermission("clients", "delete");
  const [, navigate] = useLocation();
  const { toast } = useToast();

  const role = session?.user.role ?? "";
  const canManage = ["super_admin", "admin", "manager"].includes(role);

  const [editMode, setEditMode] = useState(false);
  const [editForm, setEditForm] = useState<Record<string, string>>({});
  const [contactDialog, setContactDialog] = useState<{ open: boolean; contact?: any }>({ open: false });
  const [noteText, setNoteText] = useState("");
  const [noteVis, setNoteVis] = useState("general_internal");
  const [addingNote, setAddingNote] = useState(false);

  if (isLoading) {
    return (
      <div className="space-y-4 max-w-5xl mx-auto p-4">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (!client) return <div className="p-8 text-muted-foreground">Client not found</div>;

  function startEdit() {
    setEditForm({
      businessName: client!.businessName,
      mainContactFirst: client!.mainContactFirst ?? "",
      mainContactLast: client!.mainContactLast ?? "",
      phone: client!.phone,
      email: client!.email,
      address: client!.address,
      website: client!.website ?? "",
      industry: client!.industry ?? "",
      accountManager: client!.accountManager ?? "",
      status: client!.status,
    });
    setEditMode(true);
  }

  async function saveEdit() {
    try {
      await updateClient.mutateAsync({ id: id!, data: editForm });
      qc.invalidateQueries({ queryKey: ["getClient", id] });
      setEditMode(false);
    } catch (err: any) {
      toast({ title: "Failed to save", description: err?.body?.message ?? err?.message ?? "Could not update client.", variant: "destructive" });
    }
  }

  const displayName = (() => {
    const biz = (client.businessName ?? "").trim();
    if (biz) return biz;
    const full = `${(client.mainContactFirst ?? "").trim()} ${(client.mainContactLast ?? "").trim()}`.trim();
    return full || (client.mainContact ?? "").trim() || "(unnamed client)";
  })();

  async function handleArchiveClient() {
    if (!confirm(`Archive ${displayName}? They'll no longer appear in active lists.`)) return;
    try {
      await archiveClient.mutateAsync({ id: id! });
      toast({ title: "Client archived", description: `${displayName} has been archived.` });
      navigate("/clients");
    } catch {
      toast({ title: "Failed to archive", description: "You may not have permission to archive this client.", variant: "destructive" });
    }
  }

  async function handleDeleteClientPermanently() {
    const name = displayName;
    const first = confirm(`Permanently delete "${name}"?\n\nThis will remove the client AND all related tickets, tasks, notes, contacts, and vault items. This cannot be undone.`);
    if (!first) return;
    const typed = prompt(`Type the client name to confirm permanent deletion:\n\n${name}`);
    if (typed !== name) {
      if (typed !== null) toast({ title: "Name didn't match", description: "Permanent delete cancelled.", variant: "destructive" });
      return;
    }
    try {
      await deleteClientPermanently.mutateAsync({ id: id! });
      toast({ title: "Client deleted", description: `${name} and all related records were permanently removed.` });
      navigate("/clients");
    } catch {
      toast({ title: "Failed to delete", description: "Only super admins can permanently delete clients.", variant: "destructive" });
    }
  }

  async function handleDeleteContact(contactId: string) {
    if (!confirm("Delete this contact?")) return;
    await deleteContact.mutateAsync({ id: id!, contactId });
    qc.invalidateQueries({ queryKey: ["listClientContacts", id] });
    qc.invalidateQueries({ queryKey: ["getClient", id] });
  }

  async function handleAddNote() {
    if (!noteText.trim()) return;
    setAddingNote(true);
    await addNote.mutateAsync({ id: id!, data: { body: noteText, visibility: noteVis as any } });
    qc.invalidateQueries({ queryKey: ["getClient", id] });
    setNoteText("");
    setAddingNote(false);
  }

  const displayContacts = contacts ?? client.contacts ?? [];

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      <div>
        <Link href="/clients" className="inline-flex items-center text-sm text-muted-foreground hover:text-foreground mb-4 gap-1">
          <ArrowLeft className="h-4 w-4" /> Back to Clients
        </Link>
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex items-start gap-4">
            <div className="w-14 h-14 rounded-xl bg-primary/10 flex items-center justify-center text-primary shrink-0">
              <Building2 className="h-7 w-7" />
            </div>
            <div>
              {editMode ? (
                <div className="space-y-1.5">
                  <Input
                    value={editForm.businessName ?? ""}
                    onChange={(e) => setEditForm((f) => ({ ...f, businessName: e.target.value }))}
                    className="text-2xl font-bold h-auto mb-1"
                    placeholder="Business name (optional)"
                  />
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <Input
                      value={editForm.mainContactFirst ?? ""}
                      onChange={(e) => setEditForm((f) => ({ ...f, mainContactFirst: e.target.value }))}
                      className="h-8 text-sm"
                      placeholder="First name"
                    />
                    <Input
                      value={editForm.mainContactLast ?? ""}
                      onChange={(e) => setEditForm((f) => ({ ...f, mainContactLast: e.target.value }))}
                      className="h-8 text-sm"
                      placeholder="Last name"
                    />
                  </div>
                </div>
              ) : (
                <h1 className="text-2xl font-bold tracking-tight">{displayName}</h1>
              )}
              <div className="flex items-center gap-2 mt-1 flex-wrap">
                <Badge className={`text-xs capitalize border ${STATUS_COLORS[client.status] ?? ""}`}>
                  {client.status}
                </Badge>
                {client.industry && (
                  <span className="text-sm text-muted-foreground">{client.industry}</span>
                )}
                {client.slaLevelName && (
                  <Badge variant="outline" className="text-xs">SLA: {client.slaLevelName}</Badge>
                )}
              </div>
            </div>
          </div>
          {(canManage || canArchive) && (
            <div className="flex gap-2">
              {editMode ? (
                <>
                  <Button size="sm" variant="outline" onClick={() => setEditMode(false)}>
                    <X className="mr-1 h-4 w-4" /> Cancel
                  </Button>
                  <Button size="sm" onClick={saveEdit} disabled={updateClient.isPending}>
                    <Save className="mr-1 h-4 w-4" /> Save
                  </Button>
                </>
              ) : (
                <>
                  {canArchive && client.status !== "archived" && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="text-red-600 border-red-200 hover:bg-red-50 hover:border-red-300 dark:border-red-900 dark:hover:bg-red-950"
                      onClick={handleArchiveClient}
                      disabled={archiveClient.isPending}
                    >
                      <Archive className="mr-1 h-4 w-4" /> Archive
                    </Button>
                  )}
                  {role === "super_admin" && (
                    <Button
                      size="sm"
                      variant="destructive"
                      onClick={handleDeleteClientPermanently}
                      disabled={deleteClientPermanently.isPending}
                    >
                      <Trash2 className="mr-1 h-4 w-4" /> Delete permanently
                    </Button>
                  )}
                  {canManage && (
                    <Button size="sm" variant="outline" onClick={startEdit}>
                      <Pencil className="mr-1 h-4 w-4" /> Edit
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <Tabs defaultValue="overview" className="space-y-4">
        <TabsList className="bg-white dark:bg-gray-950 border">
          <TabsTrigger value="overview">Overview</TabsTrigger>
          <TabsTrigger value="contacts">
            Contacts
            {displayContacts.length > 0 && (
              <span className="ml-1.5 text-xs bg-primary/10 text-primary rounded-full px-1.5 py-0.5">
                {displayContacts.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="notes">
            Notes
            {client.notes?.length > 0 && (
              <span className="ml-1.5 text-xs bg-primary/10 text-primary rounded-full px-1.5 py-0.5">
                {client.notes.length}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="tickets">
            Tickets
            {client.openTickets > 0 && (
              <span className="ml-1.5 text-xs bg-blue-100 text-blue-700 rounded-full px-1.5 py-0.5">
                {client.openTickets}
              </span>
            )}
          </TabsTrigger>
          <TabsTrigger value="vault">
            <Lock className="mr-1 h-3.5 w-3.5" />
            Vault
          </TabsTrigger>
        </TabsList>

        <TabsContent value="overview" className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Contact Information</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <InfoRow icon={<User className="h-4 w-4" />} label="Primary Contact">
                  {editMode ? (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <Input value={editForm.mainContactFirst ?? ""} onChange={(e) => setEditForm((f) => ({ ...f, mainContactFirst: e.target.value }))} className="h-7 text-sm" placeholder="First" />
                      <Input value={editForm.mainContactLast ?? ""} onChange={(e) => setEditForm((f) => ({ ...f, mainContactLast: e.target.value }))} className="h-7 text-sm" placeholder="Last" />
                    </div>
                  ) : (`${(client.mainContactFirst ?? "").trim()} ${(client.mainContactLast ?? "").trim()}`.trim() || client.mainContact || "—")}
                </InfoRow>
                <InfoRow icon={<Phone className="h-4 w-4" />} label="Phone">
                  {editMode ? (
                    <Input value={editForm.phone ?? ""} onChange={(e) => setEditForm((f) => ({ ...f, phone: e.target.value }))} className="h-7 text-sm" />
                  ) : client.phone}
                </InfoRow>
                <InfoRow icon={<Mail className="h-4 w-4" />} label="Email">
                  {editMode ? (
                    <Input value={editForm.email ?? ""} onChange={(e) => setEditForm((f) => ({ ...f, email: e.target.value }))} className="h-7 text-sm" />
                  ) : (
                    <a href={`mailto:${client.email}`} className="text-primary hover:underline">{client.email}</a>
                  )}
                </InfoRow>
                <InfoRow icon={<MapPin className="h-4 w-4" />} label="Address">
                  {editMode ? (
                    <Input value={editForm.address ?? ""} onChange={(e) => setEditForm((f) => ({ ...f, address: e.target.value }))} className="h-7 text-sm" />
                  ) : client.address}
                </InfoRow>
                {(editMode || client.website) && (
                  <InfoRow icon={<Globe className="h-4 w-4" />} label="Website">
                    {editMode ? (
                      <Input value={editForm.website ?? ""} onChange={(e) => setEditForm((f) => ({ ...f, website: e.target.value }))} className="h-7 text-sm" placeholder="https://" />
                    ) : (
                      <a href={safeHref(client.website) ?? "#"} target="_blank" rel="noreferrer" className="text-primary hover:underline truncate">
                        {client.website?.replace(/^https?:\/\//, "")}
                      </a>
                    )}
                  </InfoRow>
                )}
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-3">
                <CardTitle className="text-sm font-semibold text-muted-foreground uppercase tracking-wider">Account Details</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                <InfoRow label="Industry">
                  {editMode ? (
                    <Input value={editForm.industry ?? ""} onChange={(e) => setEditForm((f) => ({ ...f, industry: e.target.value }))} className="h-7 text-sm" />
                  ) : client.industry || <span className="text-muted-foreground">—</span>}
                </InfoRow>
                <InfoRow label="Account Manager">
                  {editMode ? (
                    <Input value={editForm.accountManager ?? ""} onChange={(e) => setEditForm((f) => ({ ...f, accountManager: e.target.value }))} className="h-7 text-sm" />
                  ) : client.accountManager || <span className="text-muted-foreground">—</span>}
                </InfoRow>
                {editMode && (
                  <InfoRow label="Status">
                    <Select value={editForm.status ?? client.status} onValueChange={(v) => setEditForm((f) => ({ ...f, status: v }))}>
                      <SelectTrigger className="h-7 text-sm">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value="active">Active</SelectItem>
                        <SelectItem value="inactive">Inactive</SelectItem>
                        <SelectItem value="archived">Archived</SelectItem>
                      </SelectContent>
                    </Select>
                  </InfoRow>
                )}
                <InfoRow label="SLA Level">
                  {client.slaLevelName || <span className="text-muted-foreground">None</span>}
                </InfoRow>
                <InfoRow label="Tags">
                  {client.tags?.length > 0
                    ? <div className="flex flex-wrap gap-1">{client.tags.map((t) => <Badge key={t} variant="secondary" className="text-xs">{t}</Badge>)}</div>
                    : <span className="text-muted-foreground">—</span>}
                </InfoRow>
                <InfoRow label="Open Tickets">
                  <span className="font-medium text-blue-600">{client.openTickets}</span>
                </InfoRow>
                <InfoRow label="Devices">
                  <span className="font-medium">{client.deviceCount}</span>
                </InfoRow>
              </CardContent>
            </Card>
          </div>
        </TabsContent>

        <TabsContent value="contacts" className="space-y-4">
          <div className="flex justify-between items-center">
            <p className="text-sm text-muted-foreground">{displayContacts.length} contact{displayContacts.length !== 1 ? "s" : ""}</p>
            {canManage && (
              <Button size="sm" onClick={() => setContactDialog({ open: true })}>
                <Plus className="mr-1.5 h-4 w-4" /> Add Contact
              </Button>
            )}
          </div>
          {displayContacts.length === 0 ? (
            <div className="text-center py-12 text-muted-foreground">
              <Users className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="font-medium">No contacts yet</p>
              {canManage && <p className="text-sm">Add the first contact for this client</p>}
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {displayContacts.map((c: any) => (
                <Card key={c.id} className="relative group">
                  <CardContent className="p-4">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-3">
                        <div className="w-9 h-9 rounded-full bg-primary/10 flex items-center justify-center text-primary shrink-0 text-sm font-semibold">
                          {c.name.charAt(0).toUpperCase()}
                        </div>
                        <div>
                          <div className="flex items-center gap-1.5">
                            <p className="font-medium text-sm">{c.name}</p>
                            {c.isPrimary && <Star className="h-3.5 w-3.5 text-yellow-500 fill-yellow-500" />}
                          </div>
                          {c.title && <p className="text-xs text-muted-foreground">{c.title}</p>}
                        </div>
                      </div>
                      {canManage && (
                        <div className="flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                          <button
                            className="p-1 rounded hover:bg-gray-100 dark:hover:bg-gray-800"
                            onClick={() => setContactDialog({ open: true, contact: c })}
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            className="p-1 rounded hover:bg-red-50 text-red-600"
                            onClick={() => handleDeleteContact(c.id)}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      )}
                    </div>
                    <div className="mt-3 space-y-1 text-xs text-muted-foreground">
                      {c.phone && (
                        <div className="flex items-center gap-1.5">
                          <Phone className="h-3 w-3" />
                          <span>{c.phone}</span>
                        </div>
                      )}
                      {c.email && (
                        <div className="flex items-center gap-1.5">
                          <Mail className="h-3 w-3" />
                          <a href={`mailto:${c.email}`} className="hover:text-foreground">{c.email}</a>
                        </div>
                      )}
                      {c.notes && <p className="mt-1 text-xs text-muted-foreground italic">{c.notes}</p>}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="notes" className="space-y-4">
          {canManage && (
            <Card>
              <CardContent className="p-4 space-y-3">
                <MentionInput
                  value={noteText}
                  onChange={setNoteText}
                  placeholder="Add a note… type @ to mention"
                  rows={3}
                  data-testid="input-client-note"
                />
                <div className="flex items-center justify-between">
                  <Select value={noteVis} onValueChange={setNoteVis}>
                    <SelectTrigger className="h-8 w-48 text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="general_internal">General Internal</SelectItem>
                      <SelectItem value="management_only">Management Only</SelectItem>
                      <SelectItem value="sales_only">Sales Only</SelectItem>
                    </SelectContent>
                  </Select>
                  <Button size="sm" onClick={handleAddNote} disabled={!noteText.trim() || addingNote}>
                    <Plus className="mr-1.5 h-3.5 w-3.5" /> Add Note
                  </Button>
                </div>
              </CardContent>
            </Card>
          )}
          {!client.notes?.length ? (
            <div className="text-center py-12 text-muted-foreground">
              <MessageSquare className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="font-medium">No notes yet</p>
            </div>
          ) : (
            <div className="space-y-3">
              {client.notes.map((note: any) => (
                <Card key={note.id}>
                  <CardContent className="p-4">
                    <p className="text-sm"><MentionText body={note.body} /></p>
                    <div className="mt-3 flex items-center gap-2 text-xs text-muted-foreground">
                      <span>{note.createdByName}</span>
                      <span>·</span>
                      <Badge variant="outline" className="text-xs capitalize">{note.visibility.replace(/_/g, " ")}</Badge>
                      <span>·</span>
                      <span>{fmtDate(note.updatedAt)}</span>
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </TabsContent>

        <TabsContent value="tickets" className="space-y-3">
          {!client.tickets?.length ? (
            <div className="text-center py-12 text-muted-foreground">
              <Ticket className="h-10 w-10 mx-auto mb-3 opacity-30" />
              <p className="font-medium">No tickets</p>
            </div>
          ) : (
            <div className="bg-white dark:bg-gray-950 rounded-xl border divide-y">
              {client.tickets.map((t: any) => {
                const isDone = t.status === "Resolved" || t.status === "Closed";
                const dueDate = t.dueDate ? new Date(t.dueDate) : null;
                const isOverdue = !isDone && dueDate ? dueDate.getTime() < Date.now() : false;
                const updatedAt = t.updatedAt ? new Date(t.updatedAt) : null;
                const ticketLabel = t.ticketNumber
                  ? `#${t.ticketNumber}`
                  : `#${String(t.id ?? "").slice(-6)}`;
                return (
                  <Link
                    key={t.id}
                    href={`/tickets/${t.id}`}
                    className="block px-5 py-4 hover:bg-gray-50 dark:hover:bg-gray-900/40 transition-colors group"
                    data-testid={`client-ticket-${t.id}`}
                  >
                    <div className="flex items-start gap-4">
                      <div className="mt-0.5 shrink-0">
                        {isDone ? (
                          <CheckCircle2 className="h-5 w-5 text-green-500" />
                        ) : (
                          <Clock className="h-5 w-5 text-blue-500" />
                        )}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-medium text-sm text-gray-900 dark:text-gray-100 truncate group-hover:text-blue-600 dark:group-hover:text-blue-400">
                              {t.title || t.subject || "Untitled ticket"}
                            </p>
                            <p className="text-[11px] font-mono text-muted-foreground mt-0.5">
                              {ticketLabel}
                            </p>
                          </div>
                          <div className="flex items-center gap-2 shrink-0">
                            <Badge className={`text-xs ${TICKET_STATUS_COLORS[t.status] ?? "bg-gray-100 text-gray-600"}`}>
                              {t.status}
                            </Badge>
                            {t.priority && (
                              <Badge
                                variant="outline"
                                className={`text-xs inline-flex items-center gap-1 ${TICKET_PRIORITY_COLORS[t.priority] ?? ""}`}
                              >
                                {t.priority === "Critical" && <AlertTriangle className="h-3 w-3" />}
                                {t.priority}
                              </Badge>
                            )}
                            <ChevronRight className="h-4 w-4 text-muted-foreground opacity-0 group-hover:opacity-100 transition-opacity" />
                          </div>
                        </div>

                        {t.description && (
                          <p className="mt-1.5 text-xs text-muted-foreground line-clamp-2">
                            {t.description}
                          </p>
                        )}

                        <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
                          {t.category && (
                            <span className="inline-flex items-center gap-1">
                              <Tag className="h-3 w-3" />
                              {t.category}
                            </span>
                          )}
                          <span className="inline-flex items-center gap-1">
                            <User className="h-3 w-3" />
                            {t.assignedToName || t.assigneeName || "Unassigned"}
                          </span>
                          {dueDate && (
                            <span
                              className={`inline-flex items-center gap-1 ${isOverdue ? "text-red-600 dark:text-red-400 font-medium" : ""}`}
                            >
                              <Calendar className="h-3 w-3" />
                              {isOverdue ? "Overdue · " : "Due "}
                              {fmtDate(dueDate)}
                            </span>
                          )}
                          {typeof t.totalWorkedMinutes === "number" && t.totalWorkedMinutes > 0 && (
                            <span className="inline-flex items-center gap-1">
                              <Timer className="h-3 w-3" />
                              {formatWorkedMinutes(t.totalWorkedMinutes)} logged
                            </span>
                          )}
                          {t.hasActiveWork && (
                            <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400 font-medium">
                              <span className="relative flex h-2 w-2">
                                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-green-400 opacity-75" />
                                <span className="relative inline-flex rounded-full h-2 w-2 bg-green-500" />
                              </span>
                              {Array.isArray(t.activeWorkerNames) && t.activeWorkerNames.length > 0
                                ? `${t.activeWorkerNames[0]} working`
                                : "Timer running"}
                            </span>
                          )}
                          {updatedAt && (
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <span className="ml-auto text-[11px] cursor-default">
                                    Updated {formatDistanceToNow(updatedAt, { addSuffix: true })}
                                  </span>
                                </TooltipTrigger>
                                <TooltipContent side="top">{fmtDateTime(updatedAt)}</TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          )}
                        </div>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </TabsContent>

        <TabsContent value="vault" className="space-y-4">
          <VaultTab clientId={id!} />
        </TabsContent>
      </Tabs>

      <ContactDialog
        open={contactDialog.open}
        clientId={id!}
        contact={contactDialog.contact}
        onClose={() => setContactDialog({ open: false })}
      />
    </div>
  );
}

function InfoRow({
  icon,
  label,
  children,
}: {
  icon?: React.ReactNode;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-start gap-3 text-sm">
      {icon && <span className="text-muted-foreground mt-0.5 shrink-0">{icon}</span>}
      <span className="text-muted-foreground w-28 shrink-0">{label}</span>
      <span className="flex-1 min-w-0 font-medium text-foreground">{children}</span>
    </div>
  );
}
