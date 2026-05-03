import { useState, useEffect } from "react";
import {
  useListTickets, useListClients, useListSlaLevels, useCreateTicket, useCreateClient,
  getListClientsQueryKey,
  useGetSession, customFetch,
  type UserRole,
} from "@workspace/api-client-react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { MentionInput } from "@/components/mention-input";
import { Search, Plus, Clock, Timer, AlertTriangle } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useQueryClient } from "@tanstack/react-query";
import { useDateFormat } from "@/hooks/use-date-format";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";

type TicketView = "open" | "all" | "unassigned" | "mine" | "overdue" | "highPriority";

const PRIORITY_COLORS: Record<string, string> = {
  Critical: "bg-red-100 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-400",
  High: "bg-orange-100 text-orange-700 border-orange-200 dark:bg-orange-900/30 dark:text-orange-400",
  Medium: "bg-yellow-100 text-yellow-700 border-yellow-200 dark:bg-yellow-900/30 dark:text-yellow-400",
  Low: "bg-green-100 text-green-700 border-green-200 dark:bg-green-900/30 dark:text-green-400",
};

const STATUS_COLORS: Record<string, string> = {
  New: "bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-400",
  "In Progress": "bg-indigo-100 text-indigo-700 border-indigo-200 dark:bg-indigo-900/30 dark:text-indigo-400",
  Waiting: "bg-yellow-100 text-yellow-700 border-yellow-200 dark:bg-yellow-900/30 dark:text-yellow-400",
  Resolved: "bg-green-100 text-green-700 border-green-200 dark:bg-green-900/30 dark:text-green-400",
  Closed: "bg-gray-100 text-gray-600 border-gray-200 dark:bg-gray-800 dark:text-gray-400",
};

const SLA_COLORS: Record<string, string> = {
  violet: "bg-violet-100 text-violet-700 border-violet-200 dark:bg-violet-900/30 dark:text-violet-400",
  amber: "bg-amber-100 text-amber-700 border-amber-200 dark:bg-amber-900/30 dark:text-amber-400",
  blue: "bg-blue-100 text-blue-700 border-blue-200 dark:bg-blue-900/30 dark:text-blue-400",
  green: "bg-green-100 text-green-700 border-green-200 dark:bg-green-900/30 dark:text-green-400",
  red: "bg-red-100 text-red-700 border-red-200 dark:bg-red-900/30 dark:text-red-400",
};

function formatMinutes(mins: number) {
  if (mins < 60) return `${mins}m`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

interface NewTicketDialogProps {
  open: boolean;
  onClose: () => void;
}

function NewTicketDialog({ open, onClose }: NewTicketDialogProps) {
  const { data: clients } = useListClients();
  const { data: slaLevels } = useListSlaLevels();
  const { data: employees } = useQuery<{ id: string; name: string; role: string }[]>({
    queryKey: ["employees"],
    queryFn: () => customFetch<{ id: string; name: string; role: string }[]>("/api/employees"),
  });
  const { data: session } = useGetSession();
  const qc = useQueryClient();
  const createTicket = useCreateTicket();
  const createClient = useCreateClient();

  const role = session?.user.role ?? "";
  const canSeeBilling = ["manager", "admin", "super_admin", "billing"].includes(role);

  const [form, setForm] = useState({
    title: "",
    description: "",
    clientId: "",
    category: "General",
    source: "Portal" as string,
    priority: "Medium" as string,
    status: "New" as string,
    assignedToId: "",
    slaLevelId: "",
    billingStatus: "Non-billable" as string,
    dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
    internalNotes: "",
  });
  const [allowedRoles, setAllowedRoles] = useState<UserRole[]>([]);

  const [addingClient, setAddingClient] = useState(false);
  const [newClientName, setNewClientName] = useState("");
  const [newClientContactFirst, setNewClientContactFirst] = useState("");
  const [newClientContactLast, setNewClientContactLast] = useState("");
  const [newClientEmail, setNewClientEmail] = useState("");
  const [newClientPhone, setNewClientPhone] = useState("");
  const [saving, setSaving] = useState(false);

  const selectedClient = clients?.find(c => c.id === form.clientId);

  useEffect(() => {
    if (selectedClient?.slaLevelId) {
      setForm(f => ({ ...f, slaLevelId: selectedClient.slaLevelId ?? "" }));
    }
  }, [selectedClient?.slaLevelId]);

  async function handleAddClient() {
    // Quick-add still requires SOMETHING identifying — either a business
    // name OR both first + last name — so the API's "business OR person"
    // validator can succeed.
    const hasBusiness = newClientName.trim().length > 0;
    const hasPerson = newClientContactFirst.trim().length > 0 && newClientContactLast.trim().length > 0;
    if (!hasBusiness && !hasPerson) return;
    try {
      const result = await createClient.mutateAsync({
        data: {
          businessName: newClientName,
          mainContactFirst: newClientContactFirst,
          mainContactLast: newClientContactLast,
          email: newClientEmail || "",
          phone: newClientPhone || "",
          address: "",
          tags: [],
        },
      });
      // Refresh client list so the newly created client appears in the dropdown immediately.
      await qc.invalidateQueries({ queryKey: getListClientsQueryKey() });
      setForm(f => ({ ...f, clientId: result.id }));
      setAddingClient(false);
      setNewClientName("");
      setNewClientContactFirst("");
      setNewClientContactLast("");
      setNewClientEmail("");
      setNewClientPhone("");
    } catch (_) {}
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title || !form.clientId) return;
    setSaving(true);
    try {
      await createTicket.mutateAsync({
        data: {
          title: form.title,
          description: form.description,
          clientId: form.clientId,
          category: form.category,
          source: form.source as any,
          priority: form.priority as any,
          status: form.status as any,
          assignedToId: form.assignedToId || undefined,
          slaLevelId: form.slaLevelId || undefined,
          billingStatus: form.billingStatus as any,
          dueDate: new Date(form.dueDate).toISOString(),
          internalNotes: form.internalNotes,
          allowedRoles: allowedRoles.length > 0 ? allowedRoles : undefined,
        },
      });
      qc.invalidateQueries({ queryKey: ["/api/tickets"] });
      onClose();
      setForm({
        title: "", description: "", clientId: "", category: "General", source: "Portal",
        priority: "Medium", status: "New", assignedToId: "", slaLevelId: "", billingStatus: "Non-billable",
        dueDate: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10), internalNotes: "",
      });
      setAllowedRoles([]);
    } finally {
      setSaving(false);
    }
  }

  function set(k: string, v: string) { setForm(f => ({ ...f, [k]: v })); }

  return (
    <Dialog open={open} onOpenChange={v => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New Ticket</DialogTitle>
          <DialogDescription>
            Open a support ticket. Provide a clear title, description, and any relevant priority or assignment details.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label>Title *</Label>
            <Input value={form.title} onChange={e => set("title", e.target.value)} placeholder="Brief issue description" required />
          </div>

          <div className="space-y-1.5">
            <Label>Description</Label>
            <MentionInput value={form.description} onChange={(next) => set("description", next)} placeholder="Detailed description of the issue… type @ to mention" rows={3} data-testid="input-ticket-description" />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between">
              <Label>Client *</Label>
              <button type="button" onClick={() => setAddingClient(true)} className="text-xs text-primary hover:underline">+ Add New Client</button>
            </div>
            {addingClient ? (
              <div className="border rounded-lg p-3 space-y-2 bg-gray-50 dark:bg-gray-900">
                <p className="text-xs font-medium text-gray-600 dark:text-gray-400">New Client</p>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  <Input placeholder="Business Name (optional)" value={newClientName} onChange={e => setNewClientName(e.target.value)} className="col-span-2" />
                  <Input placeholder="First Name *" value={newClientContactFirst} onChange={e => setNewClientContactFirst(e.target.value)} />
                  <Input placeholder="Last Name *" value={newClientContactLast} onChange={e => setNewClientContactLast(e.target.value)} />
                  <Input placeholder="Email" value={newClientEmail} onChange={e => setNewClientEmail(e.target.value)} />
                  <Input placeholder="Phone" value={newClientPhone} onChange={e => setNewClientPhone(e.target.value)} />
                </div>
                <p className="text-xs text-muted-foreground">Provide a Business Name OR both First + Last Name.</p>
                <div className="flex gap-2">
                  <Button
                    type="button"
                    size="sm"
                    onClick={handleAddClient}
                    disabled={createClient.isPending || (!newClientName.trim() && !(newClientContactFirst.trim() && newClientContactLast.trim()))}
                  >
                    {createClient.isPending ? "Adding..." : "Add Client"}
                  </Button>
                  <Button type="button" size="sm" variant="ghost" onClick={() => setAddingClient(false)}>Cancel</Button>
                </div>
              </div>
            ) : (
              <Select value={form.clientId} onValueChange={v => set("clientId", v)}>
                <SelectTrigger><SelectValue placeholder="Select client..." /></SelectTrigger>
                <SelectContent>
                  {clients?.map(c => {
                    const personName = `${(c.mainContactFirst ?? "").trim()} ${(c.mainContactLast ?? "").trim()}`.trim();
                    const label = (c.businessName ?? "").trim() || personName || c.mainContact || "(unnamed)";
                    return (
                      <SelectItem key={c.id} value={c.id}>
                        {label}
                        {c.slaLevelName && <span className="ml-2 text-xs text-gray-500">({c.slaLevelName})</span>}
                      </SelectItem>
                    );
                  })}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Source</Label>
              <Select value={form.source} onValueChange={v => set("source", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["Phone", "Email", "Portal", "Walk-in", "Chat"].map(s => (
                    <SelectItem key={s} value={s}>{s}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Category</Label>
              <Select value={form.category} onValueChange={v => set("category", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["General", "Hardware", "Software", "Network", "Security", "Email", "Account", "Other"].map(c => (
                    <SelectItem key={c} value={c}>{c}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>Priority</Label>
              <Select value={form.priority} onValueChange={v => set("priority", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["Low", "Medium", "High", "Critical"].map(p => (
                    <SelectItem key={p} value={p}>{p}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Status</Label>
              <Select value={form.status} onValueChange={v => set("status", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["New", "In Progress", "Waiting", "Resolved", "Closed"].map(s => (
                    <SelectItem key={s} value={s}>{s}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label>SLA Level {selectedClient?.slaLevelName && <span className="text-xs text-gray-500 font-normal">(from client: {selectedClient.slaLevelName})</span>}</Label>
              <Select value={form.slaLevelId || "none"} onValueChange={v => set("slaLevelId", v === "none" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="No SLA" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="none">No SLA</SelectItem>
                  {slaLevels?.map(s => (
                    <SelectItem key={s.id} value={s.id}>
                      {s.name} ({s.responseHoursMax && s.responseHoursMax !== s.responseHours ? `${s.responseHours}-${s.responseHoursMax}h` : `${s.responseHours}h`} response)
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>Assigned To</Label>
              <Select value={form.assignedToId || "unassigned"} onValueChange={v => set("assignedToId", v === "unassigned" ? "" : v)}>
                <SelectTrigger><SelectValue placeholder="Unassigned" /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="unassigned">Unassigned</SelectItem>
                  {employees?.map(e => (
                    <SelectItem key={e.id} value={e.id}>{e.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className="space-y-1.5">
            <Label>Due Date</Label>
            <Input type="date" value={form.dueDate} onChange={e => set("dueDate", e.target.value)} />
          </div>

          {canSeeBilling && (
            <div className="space-y-1.5">
              <Label>Billing Status</Label>
              <Select value={form.billingStatus} onValueChange={v => set("billingStatus", v)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {["Non-billable", "Billable", "Contract-covered", "Invoiced"].map(b => (
                    <SelectItem key={b} value={b}>{b}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}

          <div className="space-y-1.5">
            <Label>Internal Notes</Label>
            <MentionInput value={form.internalNotes} onChange={(next) => set("internalNotes", next)} placeholder="Internal notes (not visible to client) — type @ to mention" rows={2} data-testid="input-ticket-internal-notes" />
          </div>

          <div className="space-y-2 rounded-lg border border-gray-200 dark:border-gray-700 p-3">
            <div>
              <Label className="flex items-center gap-1.5 text-sm font-medium">
                <span>Who can see this ticket?</span>
              </Label>
              <p className="text-xs text-muted-foreground mt-0.5">
                {allowedRoles.length === 0 ? "Visible to all permitted users (default)." : "Only checked roles can view this ticket."}
              </p>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-4 gap-y-1.5">
              {([
                { value: "technician", label: "Technician" },
                { value: "dispatcher", label: "Dispatcher" },
                { value: "manager", label: "Manager" },
                { value: "sales", label: "Sales" },
                { value: "billing", label: "Billing" },
                { value: "admin", label: "Admin" },
              ] as { value: UserRole; label: string }[]).map(r => (
                <label key={r.value} className="flex items-center gap-2 cursor-pointer text-sm text-gray-700 dark:text-gray-300">
                  <input
                    type="checkbox"
                    className="rounded"
                    checked={allowedRoles.includes(r.value)}
                    onChange={e => {
                      if (e.target.checked) {
                        setAllowedRoles(prev => [...prev, r.value]);
                      } else {
                        setAllowedRoles(prev => prev.filter(x => x !== r.value));
                      }
                    }}
                  />
                  {r.label}
                </label>
              ))}
            </div>
            {allowedRoles.length > 0 && (
              <button
                type="button"
                className="text-xs text-gray-400 hover:text-gray-600 underline"
                onClick={() => setAllowedRoles([])}
              >
                Clear (visible to all)
              </button>
            )}
          </div>

          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving || !form.title || !form.clientId}>
              {saving ? "Creating..." : "Create Ticket"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export default function Tickets() {
  const { fmtDateTime } = useDateFormat();
  const [view, setView] = useState<TicketView>("open");
  const [search, setSearch] = useState("");
  const [newTicketOpen, setNewTicketOpen] = useState(false);
  const { data: session } = useGetSession();
  const currentUserId = session?.user?.id;
  // The "open" tab is a frontend-only view: fetch all tickets, exclude Closed,
  // and sort the current user's assigned tickets to the top.
  const apiView = view === "open" ? "all" : view;
  const { data: tickets, isLoading } = useListTickets({ view: apiView });

  const filtered = tickets
    ?.filter(t =>
      !search ||
      t.title.toLowerCase().includes(search.toLowerCase()) ||
      t.clientName.toLowerCase().includes(search.toLowerCase()) ||
      String(t.ticketNumber).includes(search)
    )
    .filter(t => view !== "open" || t.status !== "Closed");

  const sorted = view === "open" && currentUserId
    ? [...(filtered ?? [])].sort((a, b) => {
        const aMine = a.assignedToId === currentUserId ? 0 : 1;
        const bMine = b.assignedToId === currentUserId ? 0 : 1;
        return aMine - bMine;
      })
    : filtered;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">Tickets</h1>
        <Button onClick={() => setNewTicketOpen(true)}>
          <Plus className="mr-2 h-4 w-4" /> New Ticket
        </Button>
      </div>

      <Card>
        <div className="p-4 border-b border-gray-200 dark:border-gray-800 flex flex-col sm:flex-row gap-4 justify-between bg-white dark:bg-gray-950 rounded-t-xl">
          <Tabs value={view} onValueChange={(v) => setView(v as TicketView)}>
            <TabsList className="flex flex-wrap h-auto p-1 gap-0.5">
              <TabsTrigger value="open" className="text-xs sm:text-sm">Open</TabsTrigger>
              <TabsTrigger value="all" className="text-xs sm:text-sm">All</TabsTrigger>
              <TabsTrigger value="mine" className="text-xs sm:text-sm">Mine</TabsTrigger>
              <TabsTrigger value="unassigned" className="text-xs sm:text-sm">Unassigned</TabsTrigger>
              <TabsTrigger value="highPriority" className="text-xs sm:text-sm">High Priority</TabsTrigger>
              <TabsTrigger value="overdue" className="text-xs sm:text-sm">Overdue</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="relative w-full sm:w-64">
            <Search className="absolute left-2.5 top-2.5 h-4 w-4 text-gray-500" />
            <Input
              placeholder="Search by title, client, #..."
              className="pl-9 h-9"
              value={search}
              onChange={e => setSearch(e.target.value)}
            />
          </div>
        </div>

        <div>
          {isLoading ? (
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              {[1, 2, 3, 4, 5].map(i => (
                <div key={i} className="p-4 flex items-center gap-4">
                  <Skeleton className="h-5 w-16" />
                  <div className="space-y-2 flex-1">
                    <Skeleton className="h-5 w-2/3" />
                    <Skeleton className="h-4 w-1/3" />
                  </div>
                  <Skeleton className="h-6 w-20" />
                </div>
              ))}
            </div>
          ) : sorted?.length === 0 ? (
            <div className="text-center py-16 text-gray-500">
              <p className="font-medium">No tickets found</p>
              <p className="text-sm mt-1">Try a different filter or search term.</p>
            </div>
          ) : (
            <div className="divide-y divide-gray-100 dark:divide-gray-800">
              {sorted?.map(ticket => (
                <Link key={ticket.id} href={`/tickets/${ticket.id}`}>
                  <div className="p-4 hover:bg-gray-50 dark:hover:bg-gray-900/50 transition-colors cursor-pointer group">
                    <div className="flex flex-col sm:flex-row sm:items-start gap-3">
                      <div className="flex-shrink-0 text-xs font-mono text-gray-400 pt-0.5 w-28 text-right hidden sm:block">
                        {ticket.ticketCode ?? `#${ticket.ticketNumber}`}
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 mb-1.5">
                          <span className="text-xs font-mono text-gray-400 sm:hidden">{ticket.ticketCode ?? `#${ticket.ticketNumber}`}</span>
                          <span className="text-sm font-medium text-gray-900 dark:text-gray-100 group-hover:text-primary transition-colors">
                            {ticket.title}
                          </span>
                          <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium border ${STATUS_COLORS[ticket.status] ?? "bg-gray-100 text-gray-600"}`}>
                            {ticket.status}
                          </span>
                          {ticket.hasActiveWork && (
                            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-emerald-100 text-emerald-700 border border-emerald-200 dark:bg-emerald-900/30 dark:text-emerald-400">
                              <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" />
                              {ticket.activeWorkerNames?.length
                                ? ticket.activeWorkerNames.join(", ")
                                : "Active"}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-gray-500">
                          <span className="font-semibold text-gray-700 dark:text-gray-300">{ticket.clientName}</span>
                          <span>·</span>
                          <span>{ticket.category}</span>
                          {ticket.source !== "Portal" && (
                            <>
                              <span>·</span>
                              <span className="text-gray-400">{ticket.source}</span>
                            </>
                          )}
                          <span>·</span>
                          <span>{ticket.assignedToName ?? "Unassigned"}</span>
                          <span>·</span>
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className="flex items-center gap-1 cursor-default">
                                  <Clock className="h-3 w-3" />
                                  {formatDistanceToNow(new Date(ticket.updatedAt), { addSuffix: true })}
                                </span>
                              </TooltipTrigger>
                              <TooltipContent side="top">
                                {fmtDateTime(new Date(ticket.updatedAt))}
                              </TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                          {ticket.totalWorkedMinutes > 0 && (
                            <>
                              <span>·</span>
                              <span className="flex items-center gap-1 text-indigo-600 dark:text-indigo-400">
                                <Timer className="h-3 w-3" />
                                {formatMinutes(ticket.totalWorkedMinutes)}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {ticket.slaLevelName && (
                          <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium border ${SLA_COLORS[ticket.slaResponseHours !== null && ticket.slaResponseHours !== undefined ? (ticket.slaResponseHours <= 1 ? "violet" : ticket.slaResponseHours <= 4 ? "amber" : "blue") : "blue"]}`}>
                            {ticket.slaLevelName}
                          </span>
                        )}
                        <span className={`inline-flex items-center px-2 py-0.5 rounded text-[10px] font-medium border ${PRIORITY_COLORS[ticket.priority] ?? ""}`}>
                          {ticket.priority === "Critical" && <AlertTriangle className="h-2.5 w-2.5 mr-1" />}
                          {ticket.priority}
                        </span>
                      </div>
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          )}
        </div>
      </Card>

      <NewTicketDialog open={newTicketOpen} onClose={() => setNewTicketOpen(false)} />
    </div>
  );
}
