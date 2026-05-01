import { useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
  customFetch,
  getListClientVaultItemsQueryKey,
  useCreateClientVaultItem,
  useDeleteClientVaultItem,
  useListClientVaultItems,
  useUpdateClientVaultItem,
  type NoteVisibility,
  type VaultItem,
} from "@workspace/api-client-react";
import { useCanPermission } from "@/hooks/use-can-permission";
import { useToast } from "@/hooks/use-toast";
import { useDateFormat } from "@/hooks/use-date-format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Plus,
  Eye,
  EyeOff,
  Pencil,
  Trash2,
  Copy,
  Check,
  Lock,
  Globe,
  User,
  StickyNote,
  ShieldAlert,
} from "lucide-react";

const VAULT_TYPES: { value: VaultItem["type"]; label: string }[] = [
  { value: "password", label: "Password" },
  { value: "vendor_account", label: "Vendor account" },
  { value: "network_note", label: "Network note" },
  { value: "configuration", label: "Configuration" },
  { value: "site_doc", label: "Site documentation" },
  { value: "equipment", label: "Equipment" },
  { value: "file", label: "File reference" },
];

const VISIBILITY_OPTIONS = [
  { value: "admin_only", label: "Admin only" },
  { value: "management_only", label: "Manager + admin" },
  { value: "general_internal", label: "All staff" },
];

// Only allow http(s) URLs to be rendered as clickable links — prevents
// javascript: / data: / vbscript: payloads from being smuggled into a
// vault entry by a user with vault.add and then triggered by anyone with
// vault.view who clicks the link in the list.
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

type FormState = {
  title: string;
  type: VaultItem["type"];
  visibility: NoteVisibility;
  username: string;
  url: string;
  password: string;
  notes: string;
};

const EMPTY_FORM: FormState = {
  title: "",
  type: "password",
  visibility: "admin_only",
  username: "",
  url: "",
  password: "",
  notes: "",
};

type RevealState = {
  password: string | null;
  username: string | null;
  url: string | null;
  notes: string | null;
};

export function VaultTab({ clientId }: { clientId: string }) {
  const { fmtDateTime } = useDateFormat();
  const canView = useCanPermission("vault", "view");
  const canAdd = useCanPermission("vault", "add");
  const canEdit = useCanPermission("vault", "edit");
  const canDelete = useCanPermission("vault", "delete");

  const { data: items, isLoading, error } = useListClientVaultItems(clientId, {
    query: {
      queryKey: getListClientVaultItemsQueryKey(clientId),
      enabled: canView,
      staleTime: 10_000,
    },
  });
  const create = useCreateClientVaultItem();
  const update = useUpdateClientVaultItem();
  const remove = useDeleteClientVaultItem();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [editorOpen, setEditorOpen] = useState(false);
  const [editorItem, setEditorItem] = useState<VaultItem | null>(null);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [revealed, setRevealed] = useState<Record<string, RevealState>>({});
  const [showPassword, setShowPassword] = useState<Record<string, boolean>>({});
  const [revealing, setRevealing] = useState<Record<string, boolean>>({});
  const [reasonPrompt, setReasonPrompt] = useState<{ item: VaultItem } | null>(null);
  const [reason, setReason] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  const sorted = useMemo(() => {
    return (items ?? []).slice().sort((a, b) => a.title.localeCompare(b.title));
  }, [items]);

  function openCreate() {
    setEditorItem(null);
    setForm(EMPTY_FORM);
    setEditorOpen(true);
  }

  function openEdit(item: VaultItem) {
    setEditorItem(item);
    setForm({
      title: item.title,
      type: item.type,
      visibility: item.visibility,
      username: item.username ?? "",
      url: item.url ?? "",
      password: "",
      notes: "",
    });
    setEditorOpen(true);
  }

  async function handleSave() {
    const title = form.title.trim();
    if (!title) {
      toast({ title: "Title is required", variant: "destructive" });
      return;
    }
    try {
      if (editorItem) {
        await update.mutateAsync({
          id: clientId,
          itemId: editorItem.id,
          data: {
            title,
            type: form.type,
            visibility: form.visibility,
            username: form.username || null,
            url: form.url || null,
            ...(form.password ? { password: form.password } : {}),
            ...(form.notes ? { notes: form.notes } : {}),
          },
        });
        toast({ title: "Vault entry updated" });
      } else {
        await create.mutateAsync({
          id: clientId,
          data: {
            title,
            type: form.type,
            visibility: form.visibility,
            username: form.username || null,
            url: form.url || null,
            password: form.password || null,
            notes: form.notes || null,
          },
        });
        toast({ title: "Vault entry created" });
      }
      qc.invalidateQueries({ queryKey: getListClientVaultItemsQueryKey(clientId) });
      setEditorOpen(false);
    } catch (err: any) {
      toast({
        title: "Could not save vault entry",
        description: err?.body?.message ?? err?.message ?? "Try again.",
        variant: "destructive",
      });
    }
  }

  async function handleDelete(item: VaultItem) {
    if (!confirm(`Permanently delete "${item.title}"?\n\nThis cannot be undone.`)) return;
    try {
      await remove.mutateAsync({ id: clientId, itemId: item.id });
      qc.invalidateQueries({ queryKey: getListClientVaultItemsQueryKey(clientId) });
      setRevealed((r) => {
        const next = { ...r };
        delete next[item.id];
        return next;
      });
      toast({ title: "Vault entry deleted" });
    } catch (err: any) {
      toast({
        title: "Could not delete entry",
        description: err?.body?.message ?? err?.message ?? "Try again.",
        variant: "destructive",
      });
    }
  }

  async function performReveal(item: VaultItem, providedReason: string) {
    setRevealing((r) => ({ ...r, [item.id]: true }));
    try {
      const data = await customFetch<RevealState & { id: string }>(
        `/api/clients/${clientId}/vault/${item.id}/reveal`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: providedReason || undefined }),
        },
      );
      setRevealed((r) => ({
        ...r,
        [item.id]: {
          password: data.password,
          username: data.username,
          url: data.url,
          notes: data.notes,
        },
      }));
      setShowPassword((s) => ({ ...s, [item.id]: true }));
      qc.invalidateQueries({ queryKey: getListClientVaultItemsQueryKey(clientId) });
    } catch (err: any) {
      toast({
        title: "Could not reveal secret",
        description: err?.body?.message ?? err?.message ?? "You may not have permission.",
        variant: "destructive",
      });
    } finally {
      setRevealing((r) => ({ ...r, [item.id]: false }));
    }
  }

  function handleReveal(item: VaultItem) {
    if (revealed[item.id]) {
      // Already revealed — toggle visibility off
      setShowPassword((s) => ({ ...s, [item.id]: !s[item.id] }));
      return;
    }
    setReason("");
    setReasonPrompt({ item });
  }

  async function handleCopyPassword(item: VaultItem) {
    try {
      let password = revealed[item.id]?.password ?? null;
      if (password === null) {
        // Trigger a reveal silently with a "copy to clipboard" reason
        const data = await customFetch<RevealState & { id: string }>(
          `/api/clients/${clientId}/vault/${item.id}/reveal`,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ reason: "Copy to clipboard" }),
          },
        );
        setRevealed((r) => ({
          ...r,
          [item.id]: {
            password: data.password,
            username: data.username,
            url: data.url,
            notes: data.notes,
          },
        }));
        password = data.password ?? null;
        qc.invalidateQueries({ queryKey: getListClientVaultItemsQueryKey(clientId) });
      }
      if (!password) {
        toast({ title: "No password stored on this entry" });
        return;
      }
      await navigator.clipboard.writeText(password);
      setCopied(item.id);
      setTimeout(() => setCopied((c) => (c === item.id ? null : c)), 1500);
      toast({ title: "Password copied to clipboard" });
    } catch (err: any) {
      toast({
        title: "Copy failed",
        description: err?.body?.message ?? err?.message ?? "Try the reveal button instead.",
        variant: "destructive",
      });
    }
  }

  if (!canView) {
    return (
      <Card>
        <CardContent className="py-10 text-center space-y-2">
          <ShieldAlert className="h-8 w-8 mx-auto text-muted-foreground" />
          <p className="text-sm font-medium">Vault access required</p>
          <p className="text-xs text-muted-foreground">
            Ask a super admin to grant your role the <code className="font-mono">vault.view</code>{" "}
            permission to see this client's stored credentials.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">Client vault</p>
          <p className="text-xs text-muted-foreground">
            Encrypted credentials and sensitive notes. Every reveal is logged.
          </p>
        </div>
        {canAdd && (
          <Button size="sm" onClick={openCreate}>
            <Plus className="mr-1.5 h-4 w-4" /> Add Vault Entry
          </Button>
        )}
      </div>

      {isLoading && (
        <Card>
          <CardContent className="py-6 text-sm text-muted-foreground">Loading…</CardContent>
        </Card>
      )}
      {error && !isLoading && (
        <Card>
          <CardContent className="py-6 text-sm text-destructive">
            Could not load vault items.
          </CardContent>
        </Card>
      )}
      {!isLoading && !error && sorted.length === 0 && (
        <Card>
          <CardContent className="py-10 text-center space-y-2">
            <Lock className="h-8 w-8 mx-auto text-muted-foreground" />
            <p className="text-sm font-medium">No vault entries yet</p>
            {canAdd && (
              <p className="text-xs text-muted-foreground">
                Add your first credential to get started.
              </p>
            )}
          </CardContent>
        </Card>
      )}

      {sorted.map((item) => {
        const reveal = revealed[item.id];
        const visible = showPassword[item.id];
        const passwordText = reveal?.password ?? "";
        return (
          <Card key={item.id}>
            <CardContent className="py-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <Lock className="h-4 w-4 text-muted-foreground shrink-0" />
                    <span className="font-medium truncate">{item.title}</span>
                    <Badge variant="secondary" className="text-xs">
                      {VAULT_TYPES.find((t) => t.value === item.type)?.label ?? item.type}
                    </Badge>
                    <Badge variant="outline" className="text-xs">
                      {VISIBILITY_OPTIONS.find((v) => v.value === item.visibility)?.label ??
                        item.visibility}
                    </Badge>
                  </div>
                  {item.lastAccessedBy && (
                    <p className="text-xs text-muted-foreground mt-1">
                      Last revealed by {item.lastAccessedBy}
                      {item.lastAccessedAt
                        ? ` on ${fmtDateTime(new Date(item.lastAccessedAt))}`
                        : ""}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {canEdit && (
                    <Button size="sm" variant="ghost" onClick={() => openEdit(item)}>
                      <Pencil className="h-4 w-4" />
                    </Button>
                  )}
                  {canDelete && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleDelete(item)}
                      className="text-destructive hover:text-destructive"
                    >
                      <Trash2 className="h-4 w-4" />
                    </Button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-sm">
                {item.username && (
                  <div className="flex items-center gap-2 min-w-0">
                    <User className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="text-muted-foreground">Username:</span>
                    <code className="font-mono truncate">{item.username}</code>
                  </div>
                )}
                {item.url && (() => {
                  const href = safeHref(item.url);
                  return (
                    <div className="flex items-center gap-2 min-w-0">
                      <Globe className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                      <span className="text-muted-foreground">URL:</span>
                      {href ? (
                        <a
                          href={href}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-blue-600 hover:underline truncate"
                        >
                          {item.url}
                        </a>
                      ) : (
                        <span className="truncate" title="Non-http URL — click disabled for safety">
                          {item.url}
                        </span>
                      )}
                    </div>
                  );
                })()}
                {item.hasPassword && (
                  <div className="flex items-center gap-2 min-w-0 col-span-full">
                    <Lock className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <span className="text-muted-foreground">Password:</span>
                    <code className="font-mono truncate">
                      {reveal && visible ? passwordText : "••••••••••••"}
                    </code>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleReveal(item)}
                      disabled={revealing[item.id]}
                      title={visible && reveal ? "Hide" : "Reveal"}
                    >
                      {visible && reveal ? (
                        <EyeOff className="h-3.5 w-3.5" />
                      ) : (
                        <Eye className="h-3.5 w-3.5" />
                      )}
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => handleCopyPassword(item)}
                      title="Copy"
                    >
                      {copied === item.id ? (
                        <Check className="h-3.5 w-3.5 text-green-600" />
                      ) : (
                        <Copy className="h-3.5 w-3.5" />
                      )}
                    </Button>
                  </div>
                )}
                {item.hasNotes && (
                  <div className="col-span-full">
                    <div className="flex items-center gap-2 text-muted-foreground">
                      <StickyNote className="h-3.5 w-3.5" />
                      <span>Notes:</span>
                    </div>
                    {reveal?.notes ? (
                      <pre className="mt-1 whitespace-pre-wrap text-xs bg-muted/50 rounded p-2">
                        {reveal.notes}
                      </pre>
                    ) : (
                      <p className="text-xs italic text-muted-foreground mt-1">
                        Reveal the entry to view notes.
                      </p>
                    )}
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        );
      })}

      <Dialog open={editorOpen} onOpenChange={(o) => !o && setEditorOpen(false)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{editorItem ? "Edit vault entry" : "New vault entry"}</DialogTitle>
            <DialogDescription>
              Stored using AES-256-GCM. Only users with the right vault permission can decrypt.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1">
              <Label>Title *</Label>
              <Input
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                placeholder="Firewall admin login"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label>Type</Label>
                <Select
                  value={form.type}
                  onValueChange={(v) => setForm((f) => ({ ...f, type: v as VaultItem["type"] }))}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {VAULT_TYPES.map((t) => (
                      <SelectItem key={t.value} value={t.value}>{t.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="space-y-1">
                <Label>Visibility</Label>
                <Select
                  value={form.visibility}
                  onValueChange={(v) => setForm((f) => ({ ...f, visibility: v as NoteVisibility }))}
                >
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {VISIBILITY_OPTIONS.map((v) => (
                      <SelectItem key={v.value} value={v.value}>{v.label}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
            <div className="space-y-1">
              <Label>Username</Label>
              <Input
                value={form.username}
                onChange={(e) => setForm((f) => ({ ...f, username: e.target.value }))}
                placeholder="admin@acme.com"
              />
            </div>
            <div className="space-y-1">
              <Label>URL</Label>
              <Input
                value={form.url}
                onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                placeholder="https://firewall.acme.local"
              />
            </div>
            <div className="space-y-1">
              <Label>
                Password{" "}
                {editorItem && (
                  <span className="text-xs font-normal text-muted-foreground">
                    (leave blank to keep current)
                  </span>
                )}
              </Label>
              <Input
                type="text"
                value={form.password}
                onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))}
                placeholder="Enter or paste a password"
                autoComplete="new-password"
              />
            </div>
            <div className="space-y-1">
              <Label>
                Notes{" "}
                {editorItem && (
                  <span className="text-xs font-normal text-muted-foreground">
                    (leave blank to keep current)
                  </span>
                )}
              </Label>
              <Textarea
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                placeholder="Recovery codes, port numbers, vendor reference, etc."
                rows={4}
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setEditorOpen(false)}>Cancel</Button>
            <Button
              onClick={handleSave}
              disabled={create.isPending || update.isPending || !form.title.trim()}
            >
              {create.isPending || update.isPending ? "Saving…" : editorItem ? "Save changes" : "Create entry"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={!!reasonPrompt} onOpenChange={(o) => !o && setReasonPrompt(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Reveal vault secret</DialogTitle>
            <DialogDescription>
              This action is logged. Optionally record why you're accessing this credential.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2 py-2">
            <Label>Reason (optional)</Label>
            <Input
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. responding to ticket #1234"
              autoFocus
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReasonPrompt(null)}>Cancel</Button>
            <Button
              onClick={async () => {
                const item = reasonPrompt!.item;
                setReasonPrompt(null);
                await performReveal(item, reason);
              }}
            >
              Reveal
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
