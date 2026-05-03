import { useEffect, useMemo, useState } from "react";
import { useParams } from "wouter";
import {
  useListSops,
  useCreateSop,
  useUpdateSop,
  useGetSession,
  useListSopRevisions,
  useRestoreSopRevision,
  deleteSop,
  getListSopsQueryKey,
  getListSopRevisionsQueryKey,
} from "@workspace/api-client-react";
import type { Sop, SopInput, SopRevision, UserRole } from "@workspace/api-client-react";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { History as HistoryIcon, ArrowLeft, RotateCcw } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Label } from "@/components/ui/label";
import { Checkbox } from "@/components/ui/checkbox";
import { MarkdownEditor, MarkdownView } from "@/components/markdown";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  Sheet, SheetContent, SheetHeader, SheetTitle,
} from "@/components/ui/sheet";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import {
  Plus, Search, BookOpen, AlertTriangle, Pencil, Trash2, Sparkles, X, Tag, Users, Clock, MoreVertical,
} from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { UserAvatar } from "@/components/user-avatar";
import { useDateFormat } from "@/hooks/use-date-format";
import { formatDate as libFmtDate, formatDateTime as libFmtDateTime, DEFAULT_DATE_TIME_FORMAT } from "@/lib/date-format";
import type { DateTimeFormatSettings } from "@/lib/date-format";

const ROLE_LABELS: Record<UserRole, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  sales: "Sales",
  billing: "Billing",
  read_only: "Read-only",
};

const ROLE_OPTIONS: UserRole[] = [
  "super_admin", "admin", "manager", "technician", "dispatcher", "sales", "billing", "read_only",
];

const RECENTLY_UPDATED_DAYS = 14;

function formatDate(iso: string, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffDay = Math.floor(diffMs / 86400000);
  if (diffDay < 1) return "Today";
  if (diffDay < 2) return "Yesterday";
  if (diffDay < 7) return `${diffDay}d ago`;
  return libFmtDate(d, fmt);
}

function isRecent(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return false;
  return Date.now() - d.getTime() < RECENTLY_UPDATED_DAYS * 86400000;
}

interface SopCardProps {
  sop: Sop;
  onOpen: (sop: Sop) => void;
}

function SopCard({ sop, onOpen }: SopCardProps) {
  const { fmt } = useDateFormat();
  const recent = isRecent(sop.lastUpdatedAt);
  return (
    <Card
      role="button"
      tabIndex={0}
      onClick={() => onOpen(sop)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(sop);
        }
      }}
      aria-label={`Open SOP ${sop.title}`}
      className="cursor-pointer transition hover:shadow-md hover:border-gray-300 dark:hover:border-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
    >
      <CardContent className="p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 mb-1.5">
              <Badge variant="outline" className="text-[10px] font-normal">
                <Tag className="h-3 w-3 mr-1" />
                {sop.category}
              </Badge>
              <Badge variant="outline" className="text-[10px] font-normal text-gray-500">
                v{sop.version}
              </Badge>
              {recent && (
                <Badge className="bg-green-600 text-white hover:bg-green-600 text-[10px]">
                  <Sparkles className="h-3 w-3 mr-1" /> Updated
                </Badge>
              )}
            </div>
            <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100">
              {sop.title}
            </h3>
            <p className="mt-1 text-sm text-gray-600 dark:text-gray-400 line-clamp-2">
              {sop.description}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-xs">
          <div className="flex items-center gap-2">
            <UserAvatar name={sop.ownerName} size="xs" />
            <span className="text-gray-600 dark:text-gray-400">{sop.ownerName}</span>
            <span className="text-gray-400">·</span>
            <span className="text-gray-500 inline-flex items-center gap-1">
              <Clock className="h-3 w-3" /> Updated {formatDate(sop.lastUpdatedAt, fmt)}
            </span>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <Users className="h-3 w-3 text-gray-400" />
            {sop.allowedRoles.length === 0 ? (
              <Badge variant="outline" className="text-[10px] font-normal">Everyone</Badge>
            ) : sop.allowedRoles.length <= 3 ? (
              sop.allowedRoles.map((r) => (
                <Badge key={r} variant="outline" className="text-[10px] font-normal">
                  {ROLE_LABELS[r] ?? r}
                </Badge>
              ))
            ) : (
              <>
                {sop.allowedRoles.slice(0, 2).map((r) => (
                  <Badge key={r} variant="outline" className="text-[10px] font-normal">
                    {ROLE_LABELS[r] ?? r}
                  </Badge>
                ))}
                <Badge variant="outline" className="text-[10px] font-normal text-gray-500">
                  +{sop.allowedRoles.length - 2}
                </Badge>
              </>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

interface SopFormDialogProps {
  open: boolean;
  onClose: () => void;
  initial: Sop | null;
  categories: string[];
}

function SopFormDialog({ open, onClose, initial, categories }: SopFormDialogProps) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const create = useCreateSop();
  const update = useUpdateSop();
  const isEdit = !!initial;

  const [form, setForm] = useState<SopInput>({
    title: "",
    description: "",
    content: "",
    category: "",
    version: "1.0",
    allowedRoles: [],
  });
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      if (initial) {
        setForm({
          title: initial.title,
          description: initial.description,
          content: initial.content,
          category: initial.category,
          version: initial.version,
          allowedRoles: initial.allowedRoles,
        });
      } else {
        setForm({
          title: "",
          description: "",
          content: "## Purpose\n\n## Steps\n1. \n\n## Notes\n",
          category: "",
          version: "1.0",
          allowedRoles: [],
        });
      }
    }
  }, [open, initial]);

  function toggleRole(role: UserRole) {
    setForm((f) => ({
      ...f,
      allowedRoles: f.allowedRoles.includes(role)
        ? f.allowedRoles.filter((r) => r !== role)
        : [...f.allowedRoles, role],
    }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim() || !form.description.trim() || !form.content.trim() || !form.category.trim() || !form.version.trim()) return;
    setSaving(true);
    try {
      if (isEdit && initial) {
        await update.mutateAsync({ id: initial.id, data: form });
        await qc.invalidateQueries({ queryKey: getListSopRevisionsQueryKey(initial.id) });
        toast({ title: "SOP updated" });
      } else {
        await create.mutateAsync({ data: form });
        toast({ title: "SOP published" });
      }
      await qc.invalidateQueries({ queryKey: getListSopsQueryKey() });
      onClose();
    } catch (err) {
      const status = (err as { status?: number } | undefined)?.status;
      const description =
        status === 403 || status === 404
          ? "You don't have permission to do that."
          : err instanceof Error ? err.message : "Please try again.";
      toast({ title: isEdit ? "Couldn't update SOP" : "Couldn't publish SOP", description, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-5xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{isEdit ? "Edit SOP" : "New SOP"}</DialogTitle>
          <DialogDescription>
            Standard Operating Procedure documentation. The body editor supports full Markdown — headings, lists, tables, fenced code blocks, links, and inline formatting.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="sop-title">Title *</Label>
            <Input
              id="sop-title"
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="e.g. Backup verification"
              required
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <Label htmlFor="sop-category">Category *</Label>
              <Input
                id="sop-category"
                list="sop-category-options"
                value={form.category}
                onChange={(e) => setForm((f) => ({ ...f, category: e.target.value }))}
                placeholder="Support, Billing, Security..."
                required
              />
              <datalist id="sop-category-options">
                {categories.map((c) => <option key={c} value={c} />)}
              </datalist>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="sop-version">Version *</Label>
              <Input
                id="sop-version"
                value={form.version}
                onChange={(e) => setForm((f) => ({ ...f, version: e.target.value }))}
                placeholder="1.0"
                required
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sop-description">Short description *</Label>
            <Input
              id="sop-description"
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="One-line summary shown in the list"
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="sop-content">Body *</Label>
            <MarkdownEditor
              id="sop-content"
              value={form.content}
              onChange={(v) => setForm((f) => ({ ...f, content: v }))}
              height={420}
              preview="live"
            />
            <p className="text-xs text-gray-500">
              Markdown supported: headings, lists, tables, code blocks, links, and inline formatting. Use the toggle above the editor to switch between Write, Split (live preview), and Preview-only views.
            </p>
          </div>
          <div className="space-y-2">
            <Label>Allowed roles</Label>
            <p className="text-xs text-gray-500">
              Pick which roles may read this SOP. Leave all unchecked to make it visible to everyone with view access.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {ROLE_OPTIONS.map((r) => {
                const checked = form.allowedRoles.includes(r);
                return (
                  <label
                    key={r}
                    className="flex items-center gap-2 rounded-md border p-2 text-sm cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-900"
                  >
                    <Checkbox checked={checked} onCheckedChange={() => toggleRole(r)} />
                    <span>{ROLE_LABELS[r]}</span>
                  </label>
                );
              })}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={saving}>
              {saving ? (isEdit ? "Saving..." : "Publishing...") : (isEdit ? "Save changes" : "Publish SOP")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface SopReaderProps {
  sop: Sop | null;
  onClose: () => void;
  onEdit: (sop: Sop) => void;
  onDelete: (sop: Sop) => void;
}

const CHANGED_FIELD_LABELS: Record<string, string> = {
  created: "Created",
  title: "Title",
  description: "Description",
  content: "Body",
  category: "Category",
  version: "Version",
  allowedRoles: "Allowed roles",
};

function formatDateTime(iso: string, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT) {
  return libFmtDateTime(iso, fmt);
}

function HistoryTab({ sopId, canManage }: { sopId: string; canManage: boolean }) {
  const { fmt } = useDateFormat();
  const { toast } = useToast();
  const qc = useQueryClient();
  const { data, isLoading, isError, refetch } = useListSopRevisions(sopId);
  const restore = useRestoreSopRevision();
  const [viewing, setViewing] = useState<SopRevision | null>(null);
  const [confirmRestore, setConfirmRestore] = useState<SopRevision | null>(null);

  async function handleRestore(rev: SopRevision) {
    setConfirmRestore(null);
    try {
      await restore.mutateAsync({ id: sopId, revId: rev.id });
      await Promise.all([
        qc.invalidateQueries({ queryKey: getListSopsQueryKey() }),
        qc.invalidateQueries({ queryKey: getListSopRevisionsQueryKey(sopId) }),
      ]);
      setViewing(null);
      toast({ title: `Restored v${rev.version}` });
    } catch (err) {
      const status = (err as { status?: number } | undefined)?.status;
      const description =
        status === 403 || status === 404
          ? "You don't have permission to restore this version."
          : err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Couldn't restore version", description, variant: "destructive" });
    }
  }

  if (isLoading) {
    return (
      <div className="space-y-2">
        {[1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-16 w-full" />
        ))}
      </div>
    );
  }

  if (isError) {
    return (
      <div className="rounded-md border p-4 text-sm text-center">
        <AlertTriangle className="mx-auto h-6 w-6 text-red-400 mb-2" />
        <p>Couldn't load history.</p>
        <Button variant="outline" size="sm" className="mt-2" onClick={() => refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const revisions = data ?? [];

  if (revisions.length === 0) {
    return (
      <div className="rounded-md border p-6 text-center text-sm text-gray-500">
        <HistoryIcon className="mx-auto h-6 w-6 text-gray-300 mb-2" />
        No revisions recorded yet.
      </div>
    );
  }

  const restoreConfirmDialog = (
    <AlertDialog open={!!confirmRestore} onOpenChange={(v) => !v && setConfirmRestore(null)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Restore v{confirmRestore?.version}?</AlertDialogTitle>
          <AlertDialogDescription>
            The current SOP fields will be replaced with this version's title, description, body, category, version label, and allowed roles. A new revision is added to history so nothing is lost.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={() => confirmRestore && handleRestore(confirmRestore)}
          >
            Restore
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  if (viewing) {
    const revisions = data ?? [];
    const isCurrentRevision = revisions[0]?.id === viewing.id;
    return (
      <div className="space-y-4">
        <div className="flex items-center justify-between gap-2">
          <Button variant="ghost" size="sm" onClick={() => setViewing(null)} className="-ml-2">
            <ArrowLeft className="h-4 w-4 mr-1" /> Back to history
          </Button>
          <div className="flex items-center gap-2">
            {canManage && !isCurrentRevision && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => setConfirmRestore(viewing)}
                disabled={restore.isPending}
              >
                <RotateCcw className="h-3.5 w-3.5 mr-1.5" />
                Restore this version
              </Button>
            )}
            <Badge variant="outline" className="text-[10px] font-normal text-gray-500">
              v{viewing.version}
            </Badge>
          </div>
        </div>
        <div className="text-xs text-gray-500">
          Edited by <span className="font-medium text-gray-700 dark:text-gray-300">{viewing.editedByName}</span>{" "}
          · {formatDateTime(viewing.editedAt, fmt)}
        </div>
        {viewing.changedFields.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {viewing.changedFields.map((f) => (
              <Badge key={f} variant="outline" className="text-[10px] font-normal">
                {CHANGED_FIELD_LABELS[f] ?? f}
              </Badge>
            ))}
          </div>
        )}
        <div>
          <div className="text-xs text-gray-500 mb-1">Title</div>
          <div className="text-sm font-medium">{viewing.title}</div>
        </div>
        <div>
          <div className="text-xs text-gray-500 mb-1">Description</div>
          <div className="text-sm">{viewing.description}</div>
        </div>
        <div>
          <div className="text-xs text-gray-500 mb-1">Body at this revision</div>
          <div className="rounded-md border bg-gray-50 dark:bg-gray-900/40 p-4">
            <MarkdownView text={viewing.content || "_No content._"} />
          </div>
        </div>
        {restoreConfirmDialog}
      </div>
    );
  }

  return (
    <>
      <ol className="space-y-3">
        {revisions.map((rev, idx) => {
          const isCurrent = idx === 0;
          return (
            <li key={rev.id}>
              <button
                type="button"
                onClick={() => setViewing(rev)}
                className="w-full text-left rounded-md border p-3 transition hover:border-gray-300 dark:hover:border-gray-700 hover:bg-gray-50 dark:hover:bg-gray-900/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
              >
                <div className="flex items-start justify-between gap-2 mb-1.5">
                  <div className="flex items-center gap-2">
                    <Badge variant="outline" className="text-[10px] font-normal text-gray-500">
                      v{rev.version}
                    </Badge>
                    {isCurrent && (
                      <Badge className="bg-blue-600 text-white hover:bg-blue-600 text-[10px]">Current</Badge>
                    )}
                  </div>
                  <span className="text-xs text-gray-500 whitespace-nowrap">
                    {formatDateTime(rev.editedAt, fmt)}
                  </span>
                </div>
                <div className="flex items-center gap-2 text-xs text-gray-600 dark:text-gray-400 mb-1.5">
                  <UserAvatar name={rev.editedByName} size="xs" />
                  <span>{rev.editedByName}</span>
                </div>
                {rev.changedFields.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {rev.changedFields.map((f) => (
                      <Badge key={f} variant="outline" className="text-[10px] font-normal">
                        {CHANGED_FIELD_LABELS[f] ?? f}
                      </Badge>
                    ))}
                  </div>
                )}
              </button>
            </li>
          );
        })}
      </ol>
      {restoreConfirmDialog}
    </>
  );
}

function SopReader({ sop, onClose, onEdit, onDelete }: SopReaderProps) {
  const { fmt } = useDateFormat();
  const [tab, setTab] = useState("content");
  useEffect(() => {
    if (sop) setTab("content");
  }, [sop?.id]);

  if (!sop) return null;
  return (
    <Sheet open={!!sop} onOpenChange={(v) => !v && onClose()}>
      <SheetContent
        side="right"
        className="w-full sm:max-w-2xl overflow-y-auto p-0"
      >
        <div className="border-b p-6 pb-4 sticky top-0 bg-background z-10">
          <SheetHeader>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 mb-2">
                  <Badge variant="outline" className="text-[10px] font-normal">
                    <Tag className="h-3 w-3 mr-1" /> {sop.category}
                  </Badge>
                  <Badge variant="outline" className="text-[10px] font-normal text-gray-500">
                    v{sop.version}
                  </Badge>
                  {isRecent(sop.lastUpdatedAt) && (
                    <Badge className="bg-green-600 text-white hover:bg-green-600 text-[10px]">
                      <Sparkles className="h-3 w-3 mr-1" /> Recently updated
                    </Badge>
                  )}
                </div>
                <SheetTitle className="text-xl pr-2">{sop.title}</SheetTitle>
                <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">
                  {sop.description}
                </p>
              </div>
              {sop.canManage && (
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon" className="h-8 w-8">
                      <MoreVertical className="h-4 w-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem onClick={() => onEdit(sop)}>
                      <Pencil className="h-4 w-4 mr-2" /> Edit
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem
                      className="text-red-600 focus:text-red-600 focus:bg-red-50 dark:focus:bg-red-950/30"
                      onClick={() => onDelete(sop)}
                    >
                      <Trash2 className="h-4 w-4 mr-2" /> Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          </SheetHeader>
        </div>

        <div className="p-6">
          <Tabs value={tab} onValueChange={setTab} className="space-y-4">
            <TabsList className="grid w-full grid-cols-2">
              <TabsTrigger value="content">Content</TabsTrigger>
              <TabsTrigger value="history">
                <HistoryIcon className="h-3.5 w-3.5 mr-1.5" /> History
              </TabsTrigger>
            </TabsList>

            <TabsContent value="content" className="space-y-6 mt-4">
              <div className="rounded-md border bg-gray-50 dark:bg-gray-900/40 p-4">
                <MarkdownView text={sop.content || "_No content yet._"} />
              </div>

              <div className="space-y-3 text-sm">
                <div className="flex items-center gap-3">
                  <UserAvatar name={sop.ownerName} size="sm" />
                  <div>
                    <div className="text-xs text-gray-500">Owner</div>
                    <div className="font-medium">{sop.ownerName}</div>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-4 pt-2 border-t">
                  <div>
                    <div className="text-xs text-gray-500">Last updated</div>
                    <div>{formatDate(sop.lastUpdatedAt, fmt)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-gray-500">Created</div>
                    <div>{formatDate(sop.createdAt, fmt)}</div>
                  </div>
                </div>
                <div className="pt-2 border-t">
                  <div className="text-xs text-gray-500 mb-1.5">Allowed roles</div>
                  <div className="flex flex-wrap gap-1">
                    {sop.allowedRoles.length === 0 ? (
                      <Badge variant="outline" className="text-[10px] font-normal">Everyone</Badge>
                    ) : (
                      sop.allowedRoles.map((r) => (
                        <Badge key={r} variant="outline" className="text-[10px] font-normal">
                          {ROLE_LABELS[r] ?? r}
                        </Badge>
                      ))
                    )}
                  </div>
                </div>
              </div>
            </TabsContent>

            <TabsContent value="history" className="mt-4">
              <HistoryTab sopId={sop.id} canManage={sop.canManage} />
            </TabsContent>
          </Tabs>
        </div>
      </SheetContent>
    </Sheet>
  );
}

export default function SOPs() {
  const { data: session } = useGetSession();
  const permissions = session?.permissions ?? [];
  const canPublish = permissions.includes("*") || permissions.includes("publish");

  const { data: sops, isLoading, isError, refetch } = useListSops();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [search, setSearch] = useState("");
  const [category, setCategory] = useState<string | null>(null);
  const [readerSop, setReaderSop] = useState<Sop | null>(null);
  const [editorSop, setEditorSop] = useState<Sop | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Sop | null>(null);

  // Keep readerSop in sync with the latest server data after edits.
  useEffect(() => {
    if (!readerSop || !sops) return;
    const fresh = sops.find((s) => s.id === readerSop.id);
    if (fresh && fresh !== readerSop) setReaderSop(fresh);
  }, [sops, readerSop]);

  // Auto-open a SOP when navigating to `/sops/:id` (used by the global
  // search "open" link). Runs once per id change, after the list loads.
  const routeParams = useParams<{ id?: string }>();
  const routeSopId = routeParams.id ?? null;
  useEffect(() => {
    if (!sops || !routeSopId) return;
    const target = sops.find((s) => s.id === routeSopId);
    if (target) setReaderSop(target);
  }, [sops, routeSopId]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    (sops ?? []).forEach((s) => set.add(s.category));
    return Array.from(set).sort();
  }, [sops]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (sops ?? []).filter((s) => {
      if (category && s.category !== category) return false;
      if (!q) return true;
      return (
        s.title.toLowerCase().includes(q) ||
        s.description.toLowerCase().includes(q) ||
        s.content.toLowerCase().includes(q)
      );
    });
  }, [sops, search, category]);

  const grouped = useMemo(() => {
    const map = new Map<string, Sop[]>();
    filtered.forEach((s) => {
      const list = map.get(s.category) ?? [];
      list.push(s);
      map.set(s.category, list);
    });
    return Array.from(map.entries()).sort(([a], [b]) => a.localeCompare(b));
  }, [filtered]);

  function openCreate() {
    setEditorSop(null);
    setEditorOpen(true);
  }

  function openEdit(sop: Sop) {
    setEditorSop(sop);
    setEditorOpen(true);
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await deleteSop(target.id);
      await qc.invalidateQueries({ queryKey: getListSopsQueryKey() });
      if (readerSop?.id === target.id) setReaderSop(null);
      toast({ title: "SOP deleted" });
    } catch (err) {
      const status = (err as { status?: number } | undefined)?.status;
      const description =
        status === 403 || status === 404
          ? "You don't have permission to delete this SOP."
          : err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Couldn't delete SOP", description, variant: "destructive" });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">SOP Library</h1>
          <p className="text-sm text-gray-500 mt-1">
            Standard Operating Procedures for the team. Click any SOP to read.
          </p>
        </div>
        {canPublish && (
          <Button onClick={openCreate}>
            <Plus className="mr-2 h-4 w-4" /> New SOP
          </Button>
        )}
      </div>

      <div className="space-y-3">
        <div className="relative max-w-md">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search SOPs by title, description, or body..."
            className="pl-9"
          />
        </div>
        {categories.length > 0 && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              size="sm"
              variant={category === null ? "secondary" : "outline"}
              onClick={() => setCategory(null)}
              className="h-7 rounded-full text-xs"
            >
              All categories
            </Button>
            {categories.map((c) => (
              <Button
                key={c}
                type="button"
                size="sm"
                variant={category === c ? "secondary" : "outline"}
                onClick={() => setCategory(c)}
                className="h-7 rounded-full text-xs"
              >
                {c}
              </Button>
            ))}
            {category && (
              <Button
                type="button"
                size="sm"
                variant="ghost"
                onClick={() => setCategory(null)}
                className="h-7 px-2 text-xs text-gray-500"
              >
                <X className="h-3 w-3 mr-1" /> Clear
              </Button>
            )}
          </div>
        )}
      </div>

      {isLoading && (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Card key={i}>
              <CardContent className="p-5 space-y-3">
                <Skeleton className="h-4 w-24" />
                <Skeleton className="h-5 w-2/3" />
                <Skeleton className="h-4 w-full" />
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {isError && !isLoading && (
        <Card>
          <CardContent className="p-8 text-center">
            <AlertTriangle className="mx-auto h-8 w-8 text-red-400 mb-2" />
            <p className="font-medium text-gray-900 dark:text-gray-100">Couldn't load SOPs</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => refetch()}>
              Try again
            </Button>
          </CardContent>
        </Card>
      )}

      {!isLoading && !isError && filtered.length === 0 && (
        <Card>
          <CardContent className="p-12 text-center text-gray-500">
            <BookOpen className="mx-auto h-10 w-10 text-gray-300 mb-3" />
            <p className="font-medium text-gray-900 dark:text-gray-100">
              {search || category ? "No SOPs match your filters" : "No SOPs yet"}
            </p>
            <p className="text-sm mt-1">
              {search || category
                ? "Try a different search or clear the category filter."
                : canPublish
                  ? "Publish the first SOP to start your library."
                  : "Check back once your team adds some."}
            </p>
          </CardContent>
        </Card>
      )}

      {grouped.length > 0 && (
        <div className="space-y-6">
          {grouped.map(([cat, items]) => (
            <section key={cat} className="space-y-3">
              <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500 flex items-center gap-1.5">
                <Tag className="h-3.5 w-3.5" /> {cat}
                <span className="text-gray-400 font-normal normal-case tracking-normal">
                  · {items.length}
                </span>
              </h2>
              <div className="space-y-3">
                {items.map((sop) => (
                  <SopCard key={sop.id} sop={sop} onOpen={setReaderSop} />
                ))}
              </div>
            </section>
          ))}
        </div>
      )}

      <SopReader
        sop={readerSop}
        onClose={() => setReaderSop(null)}
        onEdit={(s) => { setReaderSop(null); openEdit(s); }}
        onDelete={(s) => setDeleteTarget(s)}
      />

      <SopFormDialog
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        initial={editorSop}
        categories={categories}
      />

      <AlertDialog open={!!deleteTarget} onOpenChange={(v) => !v && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this SOP?</AlertDialogTitle>
            <AlertDialogDescription>
              "{deleteTarget?.title}" will be permanently removed from the library. This can't be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-red-600 hover:bg-red-700 focus:ring-red-600"
              onClick={handleConfirmDelete}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
