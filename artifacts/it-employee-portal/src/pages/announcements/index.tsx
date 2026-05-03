import { useEffect, useMemo, useState, useCallback } from "react";
import { useParams } from "wouter";
import { useDateFormat } from "@/hooks/use-date-format";
import { formatDateTime as fmtDateTimeUtil, formatDate as fmtDateUtil, DEFAULT_DATE_TIME_FORMAT } from "@/lib/date-format";
import {
  useListAnnouncements,
  useCreateAnnouncement,
  useGetSession,
  useListAnnouncementHistory,
  markAnnouncementRead,
  updateAnnouncement,
  deleteAnnouncement,
  getListAnnouncementsQueryKey,
} from "@workspace/api-client-react";
import type { Announcement, AnnouncementEdit, UserRole, AnnouncementInput, DateTimeFormatSettings } from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MentionInput } from "@/components/mention-input";
import { MentionText } from "@/components/mention-text";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription,
} from "@/components/ui/dialog";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Plus, Pin, PinOff, Search, Megaphone, AlertTriangle, MoreVertical, Archive, ArchiveRestore, Trash2, Clock, Pencil, History,
} from "lucide-react";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useToast } from "@/hooks/use-toast";
import { UserAvatar } from "@/components/user-avatar";
import { UserLink } from "@/components/user-link";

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

function formatPublished(iso: string, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  const diffMs = now.getTime() - d.getTime();
  const diffMin = Math.round(diffMs / 60000);
  if (diffMin < 1) return "Just now";
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `${diffH}h ago`;
  const diffD = Math.round(diffH / 24);
  if (diffD < 7) return `${diffD}d ago`;
  return fmtDateUtil(d, fmt);
}

function formatAutoArchive(iso: string, fmt: DateTimeFormatSettings = DEFAULT_DATE_TIME_FORMAT) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const now = new Date();
  const diffMs = d.getTime() - now.getTime();
  if (diffMs <= 0) return "expiring now";
  const diffMin = Math.round(diffMs / 60000);
  if (diffMin < 60) return `in ${diffMin}m`;
  const diffH = Math.round(diffMin / 60);
  if (diffH < 24) return `in ${diffH}h`;
  const diffD = Math.round(diffH / 24);
  if (diffD < 14) return `in ${diffD}d`;
  return fmtDateUtil(d, fmt);
}

function toLocalDatetimeInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const off = d.getTimezoneOffset();
  const local = new Date(d.getTime() - off * 60000);
  return local.toISOString().slice(0, 16);
}

function fromLocalDatetimeInput(value: string): string | null {
  if (!value) return null;
  return new Date(value).toISOString();
}

interface AnnouncementCardProps {
  a: Announcement;
  highlighted?: boolean;
  onMarkRead: (id: string) => void;
  onTogglePin: (a: Announcement) => void;
  onArchive: (a: Announcement, archived: boolean) => void;
  onSchedule: (a: Announcement) => void;
  onDelete: (a: Announcement) => void;
  onEdit: (a: Announcement) => void;
  onViewHistory: (a: Announcement) => void;
}

function AnnouncementCard({ a, highlighted, onMarkRead, onTogglePin, onArchive, onSchedule, onDelete, onEdit, onViewHistory }: AnnouncementCardProps) {
  const { fmt, fmtDateTime } = useDateFormat();
  const accent = a.archived
    ? "border-l-gray-300"
    : a.pinned
      ? "border-l-amber-400"
      : a.read
        ? "border-l-transparent"
        : "border-l-blue-500";

  function handleClick() {
    if (!a.read && !a.archived) onMarkRead(a.id);
  }

  return (
    <Card
      id={`announcement-${a.id}`}
      onClick={handleClick}
      className={`border-l-4 ${accent} transition hover:shadow-sm ${!a.read && !a.archived ? "bg-blue-50/40 dark:bg-blue-950/10 cursor-pointer" : "cursor-default"} ${a.archived ? "opacity-70" : ""} ${highlighted ? "ring-2 ring-blue-400 ring-offset-2" : ""}`}
    >
      <CardContent className="p-5 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              {a.pinned && !a.archived && (
                <Badge variant="outline" className="border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-400">
                  <Pin className="h-3 w-3 mr-1" /> Pinned
                </Badge>
              )}
              {a.archived && (
                <Badge variant="outline" className="text-gray-600">
                  <Archive className="h-3 w-3 mr-1" /> Archived
                </Badge>
              )}
              {!a.read && !a.archived && (
                <Badge className="bg-blue-600 text-white hover:bg-blue-600">New</Badge>
              )}
              <h3 className="text-base font-semibold text-gray-900 dark:text-gray-100 truncate">
                {a.title}
              </h3>
            </div>
          </div>
          {a.canManage && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                <Button variant="ghost" size="icon" className="h-8 w-8 -mr-2 -mt-1">
                  <MoreVertical className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" onClick={(e) => e.stopPropagation()}>
                <DropdownMenuItem onClick={() => onEdit(a)}>
                  <Pencil className="h-4 w-4 mr-2" /> Edit
                </DropdownMenuItem>
                {!a.archived && (
                  <DropdownMenuItem onClick={() => onTogglePin(a)}>
                    {a.pinned ? <><PinOff className="h-4 w-4 mr-2" /> Unpin</> : <><Pin className="h-4 w-4 mr-2" /> Pin to top</>}
                  </DropdownMenuItem>
                )}
                {!a.archived && (
                  <DropdownMenuItem onClick={() => onSchedule(a)}>
                    <Clock className="h-4 w-4 mr-2" />
                    {a.autoArchiveAt ? "Change auto-archive" : "Set auto-archive"}
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem onClick={() => onArchive(a, !a.archived)}>
                  {a.archived ? <><ArchiveRestore className="h-4 w-4 mr-2" /> Unarchive</> : <><Archive className="h-4 w-4 mr-2" /> Archive</>}
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => onViewHistory(a)}>
                  <History className="h-4 w-4 mr-2" /> View edit history
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="text-red-600 focus:text-red-600 focus:bg-red-50 dark:focus:bg-red-950/30"
                  onClick={() => onDelete(a)}
                >
                  <Trash2 className="h-4 w-4 mr-2" /> Delete
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        <p className="text-sm text-gray-700 dark:text-gray-300">
          <MentionText body={a.body} />
        </p>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 pt-1 text-xs">
          <div className="flex items-center gap-2">
            <UserLink
              userId={a.publishedById}
              name={a.publishedByName}
              showAvatar
              avatarSize="xs"
              className="text-gray-600 dark:text-gray-400"
            />
            <span className="text-gray-400">·</span>
            <span className="text-gray-500">{formatPublished(a.publishedAt, fmt)}</span>
            {a.updatedAt && (
              <>
                <span className="text-gray-400">·</span>
                {a.canManage ? (
                  <button
                    type="button"
                    onClick={(e) => { e.stopPropagation(); onViewHistory(a); }}
                    className="text-gray-500 italic hover:text-blue-600 hover:underline focus:outline-none focus-visible:underline"
                    title={`Last edited ${fmtDateTime(a.updatedAt)} — click for history`}
                  >
                    edited {formatPublished(a.updatedAt, fmt)}
                  </button>
                ) : (
                  <span
                    className="text-gray-500 italic"
                    title={`Last edited ${fmtDateTime(a.updatedAt)}`}
                  >
                    edited {formatPublished(a.updatedAt, fmt)}
                  </span>
                )}
              </>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-1">
            {a.targetRoles.length === 0 ? (
              <Badge variant="outline" className="text-[10px] font-normal">Everyone</Badge>
            ) : (
              a.targetRoles.map((r) => (
                <Badge key={r} variant="outline" className="text-[10px] font-normal">
                  {ROLE_LABELS[r] ?? r}
                </Badge>
              ))
            )}
          </div>
          {a.autoArchiveAt && !a.archived && (
            <span className="inline-flex items-center gap-1 text-amber-700 dark:text-amber-400">
              <Clock className="h-3 w-3" />
              Auto-archives {formatAutoArchive(a.autoArchiveAt, fmt)}
            </span>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

interface NewAnnouncementDialogProps {
  open: boolean;
  onClose: () => void;
}

function NewAnnouncementDialog({ open, onClose }: NewAnnouncementDialogProps) {
  const { toast } = useToast();
  const qc = useQueryClient();
  const create = useCreateAnnouncement();
  const [form, setForm] = useState<AnnouncementInput>({
    title: "",
    body: "",
    pinned: false,
    targetRoles: [],
    autoArchiveAt: null,
    sendPush: false,
    pushRoles: [],
  });
  const [autoArchive, setAutoArchive] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (open) {
      setForm({ title: "", body: "", pinned: false, targetRoles: [], autoArchiveAt: null, sendPush: false, pushRoles: [] });
      setAutoArchive("");
    }
  }, [open]);

  // The push picker is constrained to the current audience. When the audience
  // is "everyone" (no roles selected) the picker offers all roles. Whenever
  // the audience or the sendPush toggle changes we re-default pushRoles to
  // the full allowed set, so adding a role to the audience automatically
  // includes it in the push selection (and the user can then narrow it).
  // Manual deselections inside the push picker are preserved until the next
  // audience change.
  const pushAllowed: UserRole[] = form.targetRoles.length > 0 ? form.targetRoles : ROLE_OPTIONS;
  useEffect(() => {
    setForm((f) => {
      if (!f.sendPush) {
        // Push off — keep state out of pushRoles so a stale list doesn't
        // re-appear if the user toggles back on after changing the audience.
        if ((f.pushRoles ?? []).length === 0) return f;
        return { ...f, pushRoles: [] };
      }
      const allowed = f.targetRoles.length > 0 ? f.targetRoles : ROLE_OPTIONS;
      // Always re-seed to the full allowed set on audience/toggle changes.
      // The reducer comparison below avoids a setState loop when the value
      // hasn't actually changed.
      const seeded = allowed;
      const cur = f.pushRoles ?? [];
      if (seeded.length === cur.length && seeded.every((r, i) => r === cur[i])) {
        return f;
      }
      return { ...f, pushRoles: seeded };
    });
    // We intentionally only react to audience/toggle changes — picker clicks
    // are handled by togglePushRole and must not be clobbered by this effect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.targetRoles, form.sendPush]);

  function toggleRole(role: UserRole) {
    setForm((f) => ({
      ...f,
      targetRoles: f.targetRoles.includes(role)
        ? f.targetRoles.filter((r) => r !== role)
        : [...f.targetRoles, role],
    }));
  }

  function togglePushRole(role: UserRole) {
    setForm((f) => {
      const cur = f.pushRoles ?? [];
      return {
        ...f,
        pushRoles: cur.includes(role) ? cur.filter((r) => r !== role) : [...cur, role],
      };
    });
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.title.trim() || !form.body.trim()) return;
    setSaving(true);
    try {
      await create.mutateAsync({
        data: {
          ...form,
          autoArchiveAt: fromLocalDatetimeInput(autoArchive),
          // Don't ship pushRoles when push is off — keeps the request body
          // tight and avoids confusing the audit metadata with stale picks.
          ...(form.sendPush ? {} : { pushRoles: [] }),
        },
      });
      await qc.invalidateQueries({ queryKey: getListAnnouncementsQueryKey() });
      toast({ title: "Announcement published" });
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      toast({ title: "Could not publish", description: msg, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New Announcement</DialogTitle>
          <DialogDescription>
            Publish a message to the team. Leave roles empty to send to everyone.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="ann-title">Title *</Label>
            <Input
              id="ann-title"
              value={form.title}
              onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
              placeholder="e.g. Service desk standup"
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ann-body">Body *</Label>
            <MentionInput
              id="ann-body"
              rows={5}
              value={form.body}
              onChange={(next) => setForm((f) => ({ ...f, body: next }))}
              placeholder="What do you need the team to know? Type @ to mention a teammate."
              data-testid="ann-create-body"
            />
          </div>
          <div className="flex items-center justify-between rounded-md border p-3">
            <div>
              <Label htmlFor="ann-pinned" className="font-medium">Pin to top</Label>
              <p className="text-xs text-gray-500 mt-0.5">
                Pinned announcements always appear above others.
              </p>
            </div>
            <Switch
              id="ann-pinned"
              checked={form.pinned}
              onCheckedChange={(v) => setForm((f) => ({ ...f, pinned: v }))}
            />
          </div>
          <div className="space-y-1.5 rounded-md border p-3">
            <Label htmlFor="ann-archive-at" className="font-medium flex items-center gap-1.5">
              <Clock className="h-4 w-4" /> Auto-archive on
            </Label>
            <p className="text-xs text-gray-500">
              Optional — the announcement will be archived automatically at this time.
            </p>
            <Input
              id="ann-archive-at"
              type="datetime-local"
              value={autoArchive}
              onChange={(e) => setAutoArchive(e.target.value)}
              className="mt-1"
            />
          </div>
          <div className="space-y-2">
            <Label>Target audience</Label>
            <p className="text-xs text-gray-500">
              Select roles that should see this. Leave all unchecked to send to everyone.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {ROLE_OPTIONS.map((r) => {
                const checked = form.targetRoles.includes(r);
                return (
                  <label
                    key={r}
                    className="flex items-center gap-2 rounded-md border p-2 text-sm cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-900"
                  >
                    <Checkbox
                      checked={checked}
                      onCheckedChange={() => toggleRole(r)}
                    />
                    <span>{ROLE_LABELS[r]}</span>
                  </label>
                );
              })}
            </div>
          </div>
          <div className="space-y-2 rounded-md border p-3">
            <div className="flex items-center justify-between">
              <div>
                <Label htmlFor="ann-send-push" className="font-medium">Send a push notification</Label>
                <p className="text-xs text-gray-500 mt-0.5">
                  Buzz selected roles immediately. Bypasses each user's announcement push preference but still respects their quiet hours.
                </p>
              </div>
              <Switch
                id="ann-send-push"
                checked={form.sendPush ?? false}
                onCheckedChange={(v) => setForm((f) => ({ ...f, sendPush: v }))}
                data-testid="ann-create-send-push"
              />
            </div>
            {form.sendPush && (
              <div className="space-y-1.5 pt-2">
                <Label>Push to</Label>
                <p className="text-xs text-gray-500">
                  Must be a subset of the target audience. Pick at least one role.
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {pushAllowed.map((r) => {
                    const checked = (form.pushRoles ?? []).includes(r);
                    return (
                      <label
                        key={r}
                        className="flex items-center gap-2 rounded-md border p-2 text-sm cursor-pointer hover:bg-gray-50 dark:hover:bg-gray-900"
                      >
                        <Checkbox
                          checked={checked}
                          onCheckedChange={() => togglePushRole(r)}
                          data-testid={`ann-create-push-role-${r}`}
                        />
                        <span>{ROLE_LABELS[r]}</span>
                      </label>
                    );
                  })}
                </div>
              </div>
            )}
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button
              type="submit"
              disabled={
                saving ||
                !form.title.trim() ||
                !form.body.trim() ||
                (!!form.sendPush && (form.pushRoles ?? []).length === 0)
              }
              data-testid="ann-create-submit"
            >
              {saving ? "Publishing..." : "Publish"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

interface EditAnnouncementDialogProps {
  announcement: Announcement | null;
  onClose: () => void;
  onSaved: () => Promise<void> | void;
}

function EditAnnouncementDialog({ announcement, onClose, onSaved }: EditAnnouncementDialogProps) {
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [targetRoles, setTargetRoles] = useState<UserRole[]>([]);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (announcement) {
      setTitle(announcement.title);
      setBody(announcement.body);
      setTargetRoles(announcement.targetRoles);
    }
  }, [announcement]);

  if (!announcement) return null;

  function toggleRole(role: UserRole) {
    setTargetRoles((rs) => rs.includes(role) ? rs.filter((r) => r !== role) : [...rs, role]);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!announcement) return;
    if (!title.trim() || !body.trim()) return;
    setSaving(true);
    try {
      await updateAnnouncement(announcement.id, {
        title: title.trim(),
        body: body.trim(),
        targetRoles,
      });
      await onSaved();
      toast({ title: "Announcement updated" });
      onClose();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Couldn't update", description: msg, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Edit Announcement</DialogTitle>
          <DialogDescription>
            Update the title, body, or audience. Changes are visible to the team immediately.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="space-y-4 py-2">
          <div className="space-y-1.5">
            <Label htmlFor="ann-edit-title">Title *</Label>
            <Input
              id="ann-edit-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ann-edit-body">Body *</Label>
            <MentionInput
              id="ann-edit-body"
              rows={5}
              value={body}
              onChange={setBody}
              data-testid="ann-edit-body"
            />
          </div>
          <div className="space-y-2">
            <Label>Target audience</Label>
            <p className="text-xs text-gray-500">
              Select roles that should see this. Leave all unchecked to send to everyone.
            </p>
            <div className="grid grid-cols-2 gap-2">
              {ROLE_OPTIONS.map((r) => {
                const checked = targetRoles.includes(r);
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
            <Button type="button" variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button type="submit" disabled={saving || !title.trim() || !body.trim()}>
              {saving ? "Saving..." : "Save changes"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const HISTORY_FIELD_LABELS: Record<string, string> = {
  title: "Title",
  body: "Body",
  targetRoles: "Audience",
  pinned: "Pinned",
  archived: "Archived",
  autoArchiveAt: "Auto-archive",
};

function formatHistoryValue(field: string, value: string | null, fmt?: DateTimeFormatSettings): string {
  if (value === null || value === "") return "—";
  if (field === "targetRoles") {
    try {
      const arr = JSON.parse(value) as string[];
      if (!Array.isArray(arr) || arr.length === 0) return "Everyone";
      return arr.map((r) => ROLE_LABELS[r as UserRole] ?? r).join(", ");
    } catch {
      return value;
    }
  }
  if (field === "pinned" || field === "archived") {
    return value === "true" ? "Yes" : "No";
  }
  if (field === "autoArchiveAt") {
    const d = new Date(value);
    if (!isNaN(d.getTime())) return fmtDateTimeUtil(d, fmt ?? DEFAULT_DATE_TIME_FORMAT);
    return value;
  }
  return value;
}

interface HistoryDialogProps {
  announcement: Announcement | null;
  onClose: () => void;
}

function HistoryDialog({ announcement, onClose }: HistoryDialogProps) {
  const { fmt, fmtDateTime } = useDateFormat();
  const { data, isLoading, isError, refetch } = useListAnnouncementHistory(
    announcement?.id ?? "",
    { query: { enabled: !!announcement } },
  );

  if (!announcement) return null;

  const edits: AnnouncementEdit[] = data ?? [];

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-2xl max-h-[85vh] flex flex-col">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <History className="h-4 w-4" /> Edit history
          </DialogTitle>
          <DialogDescription>
            Every change to "{announcement.title}", newest first.
          </DialogDescription>
        </DialogHeader>
        <ScrollArea className="flex-1 -mx-6 px-6">
          {isLoading && (
            <div className="space-y-3 py-2">
              {[1, 2, 3].map((i) => (
                <Skeleton key={i} className="h-16 w-full" />
              ))}
            </div>
          )}
          {isError && !isLoading && (
            <div className="py-6 text-center text-sm text-gray-500">
              <AlertTriangle className="mx-auto h-6 w-6 text-red-400 mb-2" />
              Couldn't load history.
              <div className="mt-2">
                <Button size="sm" variant="outline" onClick={() => refetch()}>Try again</Button>
              </div>
            </div>
          )}
          {!isLoading && !isError && edits.length === 0 && (
            <p className="py-6 text-center text-sm text-gray-500">
              No edits yet.
            </p>
          )}
          {!isLoading && !isError && edits.length > 0 && (
            <ol className="space-y-3 py-2">
              {edits.map((edit) => (
                <li
                  key={edit.id}
                  className="rounded-md border p-3 text-sm bg-white dark:bg-gray-950"
                  data-testid="ann-history-entry"
                >
                  <div className="flex items-center justify-between gap-3 mb-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <UserLink
                        userId={edit.editorId}
                        name={edit.editorName}
                        showAvatar
                        avatarSize="xs"
                        className="font-medium text-gray-900 dark:text-gray-100 truncate"
                      />
                      <span className="text-gray-500">
                        changed {HISTORY_FIELD_LABELS[edit.field] ?? edit.field}
                      </span>
                    </div>
                    <span
                      className="text-xs text-gray-500 shrink-0"
                      title={fmtDateTime(edit.editedAt)}
                    >
                      {formatPublished(edit.editedAt, fmt)}
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                    <div className="rounded border bg-red-50/50 dark:bg-red-950/10 p-2">
                      <div className="font-semibold text-red-700 dark:text-red-400 mb-1">From</div>
                      <div className="whitespace-pre-wrap break-words text-gray-700 dark:text-gray-300">
                        {formatHistoryValue(edit.field, edit.oldValue, fmt)}
                      </div>
                    </div>
                    <div className="rounded border bg-green-50/50 dark:bg-green-950/10 p-2">
                      <div className="font-semibold text-green-700 dark:text-green-400 mb-1">To</div>
                      <div className="whitespace-pre-wrap break-words text-gray-700 dark:text-gray-300">
                        {formatHistoryValue(edit.field, edit.newValue, fmt)}
                      </div>
                    </div>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </ScrollArea>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Close</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

interface ScheduleDialogProps {
  announcement: Announcement | null;
  onClose: () => void;
  onSave: (id: string, autoArchiveAt: string | null) => Promise<void>;
}

function ScheduleDialog({ announcement, onClose, onSave }: ScheduleDialogProps) {
  const [value, setValue] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (announcement) {
      setValue(toLocalDatetimeInput(announcement.autoArchiveAt));
    }
  }, [announcement]);

  if (!announcement) return null;

  async function handleSave(clear = false) {
    if (!announcement) return;
    setSaving(true);
    try {
      await onSave(announcement.id, clear ? null : fromLocalDatetimeInput(value));
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open onOpenChange={(v) => !v && onClose()}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>Auto-archive timer</DialogTitle>
          <DialogDescription>
            Pick when "{announcement.title}" should be archived automatically.
          </DialogDescription>
        </DialogHeader>
        <div className="py-2">
          <Input
            type="datetime-local"
            value={value}
            onChange={(e) => setValue(e.target.value)}
          />
        </div>
        <DialogFooter className="flex-col-reverse sm:flex-row sm:justify-between gap-2">
          <Button
            variant="ghost"
            onClick={() => handleSave(true)}
            disabled={saving || !announcement.autoArchiveAt}
          >
            Clear timer
          </Button>
          <div className="flex gap-2">
            <Button variant="outline" onClick={onClose} disabled={saving}>Cancel</Button>
            <Button onClick={() => handleSave(false)} disabled={saving || !value}>
              {saving ? "Saving..." : "Save"}
            </Button>
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export default function Announcements() {
  const { data: session } = useGetSession();
  const permissions = session?.permissions ?? [];
  const canPublish = permissions.includes("*") || permissions.includes("publish");

  const { data: announcements, isLoading, isError, refetch } = useListAnnouncements();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [search, setSearch] = useState("");
  const [showArchived, setShowArchived] = useState(false);
  const [newOpen, setNewOpen] = useState(false);
  const [scheduleTarget, setScheduleTarget] = useState<Announcement | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Announcement | null>(null);
  const [editTarget, setEditTarget] = useState<Announcement | null>(null);
  const [historyTarget, setHistoryTarget] = useState<Announcement | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);

  // Jump to + briefly highlight an announcement when navigating to
  // `/announcements/:id` from global search. Switches Active/Archived
  // tab if needed so the matching card is in the rendered list.
  const routeParams = useParams<{ id?: string }>();
  const routeAnnId = routeParams.id ?? null;
  useEffect(() => {
    if (!announcements || !routeAnnId) return;
    const target = announcements.find((a) => a.id === routeAnnId);
    if (!target) return;
    if (target.archived !== showArchived) setShowArchived(target.archived);
    setHighlightId(routeAnnId);
    requestAnimationFrame(() => {
      const el = document.getElementById(`announcement-${routeAnnId}`);
      if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    const t = setTimeout(() => setHighlightId(null), 2500);
    return () => clearTimeout(t);
  }, [announcements, routeAnnId, showArchived]);

  const archivedCount = useMemo(
    () => (announcements ?? []).filter((a) => a.archived).length,
    [announcements],
  );

  const { pinned, others } = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (announcements ?? []).filter((a) => {
      if (a.archived !== showArchived) return false;
      if (!q) return true;
      return a.title.toLowerCase().includes(q) || a.body.toLowerCase().includes(q);
    });
    return {
      pinned: list.filter((a) => a.pinned),
      others: list.filter((a) => !a.pinned),
    };
  }, [announcements, search, showArchived]);

  async function handleMarkRead(id: string) {
    qc.setQueryData<Announcement[] | undefined>(getListAnnouncementsQueryKey(), (prev) =>
      prev ? prev.map((a) => (a.id === id ? { ...a, read: true } : a)) : prev,
    );
    try {
      await markAnnouncementRead(id);
      await Promise.all([
        qc.invalidateQueries({ queryKey: getListAnnouncementsQueryKey() }),
        qc.invalidateQueries({
          predicate: (q) => typeof q.queryKey?.[0] === "string" && (q.queryKey[0] as string).startsWith("/api/dashboard"),
        }),
      ]);
    } catch (err) {
      qc.invalidateQueries({ queryKey: getListAnnouncementsQueryKey() });
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Couldn't mark as read", description: msg, variant: "destructive" });
    }
  }

  async function refreshAll() {
    await Promise.all([
      qc.invalidateQueries({ queryKey: getListAnnouncementsQueryKey() }),
      qc.invalidateQueries({
        predicate: (q) => typeof q.queryKey?.[0] === "string" && (q.queryKey[0] as string).startsWith("/api/dashboard"),
      }),
    ]);
  }

  async function handleTogglePin(a: Announcement) {
    try {
      await updateAnnouncement(a.id, { pinned: !a.pinned });
      await refreshAll();
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Couldn't update pin", description: msg, variant: "destructive" });
    }
  }

  async function handleArchive(a: Announcement, archived: boolean) {
    try {
      await updateAnnouncement(a.id, { archived });
      await refreshAll();
      toast({ title: archived ? "Announcement archived" : "Announcement restored" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Couldn't update", description: msg, variant: "destructive" });
    }
  }

  async function handleSaveSchedule(announcementId: string, autoArchiveAt: string | null) {
    try {
      await updateAnnouncement(announcementId, { autoArchiveAt });
      await refreshAll();
      toast({ title: autoArchiveAt ? "Timer set" : "Timer cleared" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Couldn't update timer", description: msg, variant: "destructive" });
    }
  }

  async function handleConfirmDelete() {
    if (!deleteTarget) return;
    const target = deleteTarget;
    setDeleteTarget(null);
    try {
      await deleteAnnouncement(target.id);
      await refreshAll();
      toast({ title: "Announcement deleted" });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Please try again.";
      toast({ title: "Couldn't delete", description: msg, variant: "destructive" });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">Announcements</h1>
          <p className="text-sm text-gray-500 mt-1">
            Company updates, reminders, and operational notices.
          </p>
        </div>
        {canPublish && (
          <Button onClick={() => setNewOpen(true)}>
            <Plus className="mr-2 h-4 w-4" /> New Announcement
          </Button>
        )}
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="relative max-w-md flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-gray-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search announcements..."
            className="pl-9"
          />
        </div>
        <div className="flex gap-1 rounded-md border p-1 self-start sm:self-auto">
          <Button
            type="button"
            size="sm"
            variant={showArchived ? "ghost" : "secondary"}
            onClick={() => setShowArchived(false)}
            className="h-8"
          >
            Active
          </Button>
          <Button
            type="button"
            size="sm"
            variant={showArchived ? "secondary" : "ghost"}
            onClick={() => setShowArchived(true)}
            className="h-8"
          >
            Archived{archivedCount > 0 ? ` (${archivedCount})` : ""}
          </Button>
        </div>
      </div>

      {isLoading && (
        <div className="space-y-3">
          {[1, 2, 3].map((i) => (
            <Card key={i}>
              <CardContent className="p-5 space-y-3">
                <Skeleton className="h-5 w-1/2" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      {isError && !isLoading && (
        <Card>
          <CardContent className="p-8 text-center">
            <AlertTriangle className="mx-auto h-8 w-8 text-red-400 mb-2" />
            <p className="font-medium text-gray-900 dark:text-gray-100">Couldn't load announcements</p>
            <Button variant="outline" size="sm" className="mt-3" onClick={() => refetch()}>
              Try again
            </Button>
          </CardContent>
        </Card>
      )}

      {!isLoading && !isError && pinned.length === 0 && others.length === 0 && (
        <Card>
          <CardContent className="p-12 text-center text-gray-500">
            <Megaphone className="mx-auto h-10 w-10 text-gray-300 mb-3" />
            <p className="font-medium text-gray-900 dark:text-gray-100">
              {search
                ? "No announcements match your search"
                : showArchived
                  ? "No archived announcements"
                  : "No announcements yet"}
            </p>
            <p className="text-sm mt-1">
              {search
                ? "Try a different search term."
                : showArchived
                  ? "Archived items will show up here."
                  : canPublish
                    ? "Publish the first one to get started."
                    : "Check back soon."}
            </p>
          </CardContent>
        </Card>
      )}

      {pinned.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500 flex items-center gap-1.5">
            <Pin className="h-3.5 w-3.5" /> Pinned
          </h2>
          {pinned.map((a) => (
            <AnnouncementCard
              key={a.id}
              a={a}
              highlighted={highlightId === a.id}
              onMarkRead={handleMarkRead}
              onTogglePin={handleTogglePin}
              onArchive={handleArchive}
              onSchedule={setScheduleTarget}
              onDelete={setDeleteTarget}
              onEdit={setEditTarget}
              onViewHistory={setHistoryTarget}
            />
          ))}
        </section>
      )}

      {others.length > 0 && (
        <section className="space-y-3">
          {pinned.length > 0 && (
            <h2 className="text-xs font-semibold uppercase tracking-wide text-gray-500">
              {showArchived ? "Archived" : "Recent"}
            </h2>
          )}
          {others.map((a) => (
            <AnnouncementCard
              key={a.id}
              a={a}
              highlighted={highlightId === a.id}
              onMarkRead={handleMarkRead}
              onTogglePin={handleTogglePin}
              onArchive={handleArchive}
              onSchedule={setScheduleTarget}
              onDelete={setDeleteTarget}
              onEdit={setEditTarget}
              onViewHistory={setHistoryTarget}
            />
          ))}
        </section>
      )}

      <NewAnnouncementDialog open={newOpen} onClose={() => setNewOpen(false)} />

      <EditAnnouncementDialog
        announcement={editTarget}
        onClose={() => setEditTarget(null)}
        onSaved={refreshAll}
      />

      <ScheduleDialog
        announcement={scheduleTarget}
        onClose={() => setScheduleTarget(null)}
        onSave={handleSaveSchedule}
      />

      <HistoryDialog
        announcement={historyTarget}
        onClose={() => setHistoryTarget(null)}
      />

      <AlertDialog open={!!deleteTarget} onOpenChange={(v) => !v && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this announcement?</AlertDialogTitle>
            <AlertDialogDescription>
              "{deleteTarget?.title}" will be permanently removed. This can't be undone.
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
