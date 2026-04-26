import { useState, useEffect, useMemo } from "react";
import { useRoute, Link } from "wouter";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  useGetSession,
  useGetUserPublicProfile,
  getGetUserPublicProfileQueryKey,
  customFetch,
  type PublicProfile,
  type ProfileAuditEntry,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { Separator } from "@/components/ui/separator";
import { UserAvatar } from "@/components/user-avatar";
import { useToast } from "@/hooks/use-toast";
import { Loader2, Pencil, Save, X, Eye, EyeOff, Mail, Phone, Briefcase, Building2, Globe, History, Shield, Ticket as TicketIcon, Timer, Clock, ListChecks } from "lucide-react";

const ROLE_LABELS: Record<string, string> = {
  super_admin: "Super Admin",
  admin: "Admin",
  manager: "Manager",
  technician: "Technician",
  dispatcher: "Dispatcher",
  sales: "Sales",
  billing: "Billing",
  read_only: "Read Only",
};

const HIDEABLE_FIELDS = ["jobTitle", "bio", "skills", "contactPhone", "contactLinks", "department", "email"] as const;
const HIDEABLE_LABELS: Record<string, string> = {
  jobTitle: "Job title",
  bio: "Bio",
  skills: "Skills",
  contactPhone: "Phone",
  contactLinks: "Links",
  department: "Department",
  email: "Email",
};

const STAT_LABELS: Record<string, string> = {
  ticketsClosed: "Tickets closed",
  activeTickets: "Active tickets",
  completedTickets: "Completed tickets",
  totalTimeWorked: "Time worked",
  totalAssignedAssets: "Assigned assets",
  avgResolutionTime: "Avg resolution",
};

function formatStat(key: string, value: number | null | undefined): string {
  if (value == null) return "—";
  if (key === "totalTimeWorked") {
    const h = Math.floor(value / 60);
    const m = Math.round(value % 60);
    return `${h}h ${m}m`;
  }
  if (key === "avgResolutionTime") {
    return `${value.toFixed(1)}h`;
  }
  return String(Math.round(value));
}

type ProfileMode = "public" | "internal";

function ProfileHeader({ profile, isOnline }: { profile: PublicProfile; isOnline: boolean }) {
  return (
    <Card>
      <CardContent className="p-6">
        <div className="flex flex-col sm:flex-row sm:items-start gap-4">
          <div className="relative">
            <UserAvatar name={profile.name} avatarUrl={profile.avatarUrl ?? null} size="xl" />
            {isOnline && (
              <span
                className="absolute bottom-1 right-1 h-3.5 w-3.5 rounded-full bg-emerald-500 ring-2 ring-background"
                aria-label="Online"
              />
            )}
          </div>
          <div className="flex-1 min-w-0">
            <h1 className="text-2xl font-bold leading-tight">{profile.name}</h1>
            {profile.jobTitle && <div className="text-sm text-muted-foreground mt-0.5">{profile.jobTitle}</div>}
            <div className="mt-2 flex flex-wrap gap-2">
              <Badge variant="secondary">{ROLE_LABELS[profile.role] ?? profile.role}</Badge>
              {profile.department && (
                <Badge variant="outline">
                  <Building2 className="h-3 w-3 mr-1" />
                  {profile.department}
                </Badge>
              )}
              {isOnline ? (
                <Badge className="bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300 border-transparent">
                  Online now
                </Badge>
              ) : profile.lastSeenAt ? (
                <Badge variant="outline">Last seen {new Date(profile.lastSeenAt).toLocaleDateString()}</Badge>
              ) : null}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

function StatsCard({ profile }: { profile: PublicProfile }) {
  const entries = Object.entries(profile.stats ?? {});
  if (entries.length === 0) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Stats</CardTitle>
      </CardHeader>
      <CardContent>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          {entries.map(([k, v]) => {
            const hiddenInPublic = profile.statVisibilitySettings?.[k] === false;
            return (
              <div key={k} className="rounded-lg border p-3">
                <div className="text-xs text-muted-foreground flex items-center gap-1">
                  {STAT_LABELS[k] ?? k}
                  {hiddenInPublic && <EyeOff className="h-3 w-3" aria-label="Hidden from public" />}
                </div>
                <div className="text-lg font-semibold mt-1">{formatStat(k, v as number | null)}</div>
              </div>
            );
          })}
        </div>
      </CardContent>
    </Card>
  );
}

function ContactCard({ profile }: { profile: PublicProfile }) {
  const showAny = profile.email || profile.contactPhone || (profile.contactLinks && profile.contactLinks.length > 0);
  if (!showAny) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Contact</CardTitle>
      </CardHeader>
      <CardContent className="space-y-2 text-sm">
        {profile.email && (
          <a className="flex items-center gap-2 hover:underline" href={`mailto:${profile.email}`}>
            <Mail className="h-4 w-4 text-muted-foreground" />
            {profile.email}
          </a>
        )}
        {profile.contactPhone && (
          <a className="flex items-center gap-2 hover:underline" href={`tel:${profile.contactPhone}`}>
            <Phone className="h-4 w-4 text-muted-foreground" />
            {profile.contactPhone}
          </a>
        )}
        {profile.contactLinks?.map((l, i) => (
          <a
            key={i}
            href={l.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-2 hover:underline truncate"
          >
            <Globe className="h-4 w-4 text-muted-foreground" />
            {l.label || l.url}
          </a>
        ))}
      </CardContent>
    </Card>
  );
}

function AboutCard({ profile }: { profile: PublicProfile }) {
  if (!profile.bio && (!profile.skills || profile.skills.length === 0)) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">About</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {profile.bio && <p className="text-sm whitespace-pre-wrap">{profile.bio}</p>}
        {profile.skills && profile.skills.length > 0 && (
          <div className="flex flex-wrap gap-1.5">
            {profile.skills.map((s, i) => (
              <Badge key={i} variant="secondary">
                {s}
              </Badge>
            ))}
          </div>
        )}
      </CardContent>
    </Card>
  );
}

function EditOwnProfileCard({ profile, canEdit, onSaved }: { profile: PublicProfile; canEdit: boolean; onSaved: () => void }) {
  const { toast } = useToast();
  const [open, setOpen] = useState(false);
  const [jobTitle, setJobTitle] = useState(profile.jobTitle ?? "");
  const [bio, setBio] = useState(profile.bio ?? "");
  const [skillsInput, setSkillsInput] = useState((profile.skills ?? []).join(", "));
  const [phone, setPhone] = useState(profile.contactPhone ?? "");
  const [links, setLinks] = useState<{ label: string; url: string }[]>(profile.contactLinks ?? []);

  useEffect(() => {
    if (open) return;
    setJobTitle(profile.jobTitle ?? "");
    setBio(profile.bio ?? "");
    setSkillsInput((profile.skills ?? []).join(", "));
    setPhone(profile.contactPhone ?? "");
    setLinks(profile.contactLinks ?? []);
  }, [profile, open]);

  const save = useMutation({
    mutationFn: async () => {
      await customFetch("/api/profile/me", {
        method: "PATCH",
        body: JSON.stringify({
          jobTitle,
          bio,
          skills: skillsInput.split(",").map((s) => s.trim()).filter(Boolean),
          contactPhone: phone,
          contactLinks: links.filter((l) => l.url.trim().length > 0),
        }),
      });
    },
    onSuccess: () => {
      toast({ title: "Profile saved" });
      setOpen(false);
      onSaved();
    },
    onError: (e: unknown) => {
      toast({ title: "Could not save", description: e instanceof Error ? e.message : "Unknown error", variant: "destructive" });
    },
  });

  if (!canEdit) return null;
  if (!open) {
    return (
      <Button variant="outline" size="sm" onClick={() => setOpen(true)} data-testid="edit-my-profile">
        <Pencil className="h-4 w-4 mr-2" />
        Edit profile
      </Button>
    );
  }
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Edit your profile</CardTitle>
        <CardDescription>Visible on your public profile page (subject to visibility settings).</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="space-y-1">
          <Label>Job title</Label>
          <Input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} maxLength={120} />
        </div>
        <div className="space-y-1">
          <Label>Bio</Label>
          <Textarea value={bio} onChange={(e) => setBio(e.target.value)} rows={4} maxLength={2000} />
        </div>
        <div className="space-y-1">
          <Label>Skills (comma-separated)</Label>
          <Input value={skillsInput} onChange={(e) => setSkillsInput(e.target.value)} />
        </div>
        <div className="space-y-1">
          <Label>Phone</Label>
          <Input value={phone} onChange={(e) => setPhone(e.target.value)} maxLength={40} />
        </div>
        <div className="space-y-1">
          <Label>Links</Label>
          <div className="space-y-2">
            {links.map((l, i) => (
              <div key={i} className="flex gap-2">
                <Input
                  placeholder="Label"
                  value={l.label}
                  onChange={(e) => setLinks((arr) => arr.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)))}
                  className="w-40"
                />
                <Input
                  placeholder="https://…"
                  value={l.url}
                  onChange={(e) => setLinks((arr) => arr.map((x, j) => (j === i ? { ...x, url: e.target.value } : x)))}
                />
                <Button variant="ghost" size="icon" onClick={() => setLinks((arr) => arr.filter((_, j) => j !== i))}>
                  <X className="h-4 w-4" />
                </Button>
              </div>
            ))}
            <Button variant="outline" size="sm" onClick={() => setLinks((arr) => [...arr, { label: "", url: "" }])}>
              Add link
            </Button>
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="save-my-profile">
            {save.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
            Save
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function FieldVisibilityCard({ profile, canEdit, onSaved }: { profile: PublicProfile; canEdit: boolean; onSaved: () => void }) {
  const { toast } = useToast();
  const [vis, setVis] = useState<Record<string, "visible" | "hidden">>(
    Object.fromEntries(Object.entries(profile.fieldVisibility ?? {}).filter(([, v]) => v === "hidden")) as Record<string, "visible" | "hidden">,
  );
  useEffect(() => {
    setVis(Object.fromEntries(Object.entries(profile.fieldVisibility ?? {}).filter(([, v]) => v === "hidden")) as Record<string, "visible" | "hidden">);
  }, [profile]);
  const save = useMutation({
    mutationFn: async () => {
      await customFetch("/api/profile/me/visibility", {
        method: "PATCH",
        body: JSON.stringify({ visibility: vis }),
      });
    },
    onSuccess: () => {
      toast({ title: "Visibility updated" });
      onSaved();
    },
    onError: () => toast({ title: "Could not update visibility", variant: "destructive" }),
  });
  if (!canEdit) return null;
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">Hide fields from public view</CardTitle>
        <CardDescription>Admins and managers can always see hidden fields.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <div className="grid sm:grid-cols-2 gap-2">
          {HIDEABLE_FIELDS.map((f) => {
            const hidden = vis[f] === "hidden";
            return (
              <label key={f} className="flex items-center justify-between rounded-md border p-2 text-sm cursor-pointer hover:bg-muted/40">
                <span>{HIDEABLE_LABELS[f]}</span>
                <Switch
                  checked={hidden}
                  onCheckedChange={(v) =>
                    setVis((s) => {
                      const next = { ...s };
                      if (v) next[f] = "hidden";
                      else delete next[f];
                      return next;
                    })
                  }
                  data-testid={`hide-${f}`}
                />
              </label>
            );
          })}
        </div>
        <div className="flex justify-end">
          <Button onClick={() => save.mutate()} disabled={save.isPending} data-testid="save-visibility">
            {save.isPending ? <Loader2 className="h-4 w-4 mr-2 animate-spin" /> : <Save className="h-4 w-4 mr-2" />}
            Save visibility
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

function formatMins(minutes: number | null | undefined): string {
  if (minutes == null) return "—";
  const h = Math.floor(minutes / 60);
  const m = Math.round(minutes % 60);
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

function InternalWorkloadCard({ profile }: { profile: PublicProfile }) {
  const active = profile.activeAssignedTickets ?? [];
  const recent = profile.recentWorkSessions ?? [];
  const tasks = profile.assignedTasks ?? [];
  const weekly = profile.weeklyHours;
  const monthly = profile.monthlyHours;
  const priorityClass: Record<string, string> = {
    Critical: "bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400",
    High: "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-400",
    Medium: "bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-400",
    Low: "bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300",
  };
  return (
    <Card data-testid="internal-workload-card">
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <Shield className="h-4 w-4" /> Workload &amp; time tracking
        </CardTitle>
        <CardDescription>Internal-only view of current assignments and recent activity.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {(weekly !== undefined || monthly !== undefined) && (
          <div className="grid grid-cols-2 gap-3">
            <div className="rounded-lg border p-3 bg-muted/30">
              <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" /> Hours this week
              </div>
              <div className="text-2xl font-semibold mt-1" data-testid="weekly-hours">
                {weekly !== undefined ? `${weekly}h` : "—"}
              </div>
            </div>
            <div className="rounded-lg border p-3 bg-muted/30">
              <div className="text-xs text-muted-foreground flex items-center gap-1.5">
                <Clock className="h-3.5 w-3.5" /> Hours this month
              </div>
              <div className="text-2xl font-semibold mt-1" data-testid="monthly-hours">
                {monthly !== undefined ? `${monthly}h` : "—"}
              </div>
            </div>
          </div>
        )}

        <div>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2 flex items-center gap-1.5">
            <TicketIcon className="h-3.5 w-3.5" />
            Active assigned tickets ({active.length})
          </div>
          {active.length === 0 ? (
            <div className="text-sm text-muted-foreground py-2">No active assignments.</div>
          ) : (
            <div className="space-y-1.5" data-testid="active-tickets-list">
              {active.slice(0, 10).map((t) => (
                <Link
                  key={t.id}
                  href={`/tickets/${t.id}`}
                  className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted transition-colors"
                  data-testid={`active-ticket-${t.id}`}
                >
                  <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${priorityClass[t.priority] ?? priorityClass.Low}`}>
                    {t.priority}
                  </span>
                  <span className="flex-1 truncate">{t.title}</span>
                  <span className="text-xs text-muted-foreground shrink-0">{t.status}</span>
                </Link>
              ))}
              {active.length > 10 && (
                <div className="text-xs text-muted-foreground pt-1">+{active.length - 10} more</div>
              )}
            </div>
          )}
        </div>

        <div>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2 flex items-center gap-1.5">
            <ListChecks className="h-3.5 w-3.5" />
            Active assigned tasks ({tasks.length})
          </div>
          {tasks.length === 0 ? (
            <div className="text-sm text-muted-foreground py-2">No active tasks.</div>
          ) : (
            <div className="space-y-1.5" data-testid="active-tasks-list">
              {tasks.slice(0, 10).map((task) => {
                const overdue = task.dueDate ? new Date(task.dueDate).getTime() < Date.now() : false;
                const row = (
                  <div className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted transition-colors" data-testid={`active-task-${task.id}`}>
                    <span className={`text-[10px] font-semibold px-1.5 py-0.5 rounded shrink-0 ${priorityClass[task.priority] ?? priorityClass.Low}`}>
                      {task.priority}
                    </span>
                    <span className="flex-1 truncate">{task.title}</span>
                    {task.dueDate && (
                      <span className={`text-xs shrink-0 ${overdue ? "text-red-600 dark:text-red-400 font-medium" : "text-muted-foreground"}`}>
                        {new Date(task.dueDate).toLocaleDateString()}
                      </span>
                    )}
                    <span className="text-xs text-muted-foreground shrink-0">{task.status}</span>
                  </div>
                );
                return task.ticketId ? (
                  <Link key={task.id} href={`/tickets/${task.ticketId}`}>{row}</Link>
                ) : (
                  <div key={task.id}>{row}</div>
                );
              })}
              {tasks.length > 10 && (
                <div className="text-xs text-muted-foreground pt-1">+{tasks.length - 10} more</div>
              )}
            </div>
          )}
        </div>

        <div>
          <div className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-2 flex items-center gap-1.5">
            <Timer className="h-3.5 w-3.5" />
            Recent work sessions ({recent.length})
          </div>
          {recent.length === 0 ? (
            <div className="text-sm text-muted-foreground py-2">No recent sessions.</div>
          ) : (
            <div className="space-y-1.5" data-testid="recent-sessions-list">
              {recent.map((s) => (
                <Link
                  key={s.id}
                  href={`/tickets/${s.ticketId}`}
                  className="flex items-center gap-2 rounded px-2 py-1.5 text-sm hover:bg-muted transition-colors"
                  data-testid={`recent-session-${s.id}`}
                >
                  <span className="flex-1 truncate">{s.ticketTitle}</span>
                  <span className="text-xs text-muted-foreground shrink-0">
                    {new Date(s.startedAt).toLocaleDateString()}
                  </span>
                  <span className="text-xs font-medium tabular-nums shrink-0 w-16 text-right">
                    {s.stoppedAt ? formatMins(s.durationMinutes ?? null) : <span className="text-emerald-600 dark:text-emerald-400">active</span>}
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      </CardContent>
    </Card>
  );
}

function AuditCard({ userId }: { userId: string }) {
  const { data, isLoading } = useQuery<ProfileAuditEntry[]>({
    queryKey: ["/api/users", userId, "profile/audit"],
    queryFn: () => customFetch<ProfileAuditEntry[]>(`/api/users/${userId}/profile/audit`),
  });
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <History className="h-4 w-4" />
          Profile change history
        </CardTitle>
        <CardDescription>Visible to admins and managers only.</CardDescription>
      </CardHeader>
      <CardContent>
        {isLoading ? (
          <div className="text-sm text-muted-foreground">Loading…</div>
        ) : (data ?? []).length === 0 ? (
          <p className="text-sm text-muted-foreground">No profile changes recorded.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {(data ?? []).slice(0, 50).map((it) => (
              <li key={it.id} className="border-b last:border-0 pb-2">
                <div>{it.summary}</div>
                <div className="text-xs text-muted-foreground">
                  {new Date(it.createdAt).toLocaleString()} • {it.actorName ?? it.actorId} • {it.scope}
                </div>
              </li>
            ))}
          </ul>
        )}
      </CardContent>
    </Card>
  );
}

export default function PublicProfilePage() {
  const [, params] = useRoute("/users/:userId");
  const userId = params?.userId ?? "";
  const { data: session } = useGetSession();
  const viewerRole = session?.user.role ?? "";
  const isAdminish = viewerRole === "super_admin" || viewerRole === "admin" || viewerRole === "manager";
  const isSelf = session?.user.id === userId;
  // Internal mode is admin/manager-only by design — it surfaces the full
  // privileged record (manager id, status, admin notes for admins). Self users
  // already see their own editable profile via the public view; they do not
  // get the internal mode toggle.
  const canSeeInternal = isAdminish && !isSelf;
  const [mode, setMode] = useState<ProfileMode>("public");
  const qc = useQueryClient();

  const publicQuery = useGetUserPublicProfile(userId, {
    query: { queryKey: getGetUserPublicProfileQueryKey(userId), retry: false, enabled: !!userId },
  });
  const internalQuery = useQuery<PublicProfile>({
    queryKey: ["/api/users", userId, "profile/internal"],
    queryFn: () => customFetch<PublicProfile>(`/api/users/${userId}/profile/internal`),
    enabled: !!userId && canSeeInternal && mode === "internal",
    retry: false,
  });

  const profile = mode === "internal" && internalQuery.data ? internalQuery.data : publicQuery.data;
  const error = publicQuery.error as { status?: number; message?: string } | null;
  const profileHidden = error?.status === 403;

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["/api/users", userId] });
    publicQuery.refetch();
    internalQuery.refetch();
  };

  const isOnline = useMemo(() => {
    if (!profile?.lastSeenAt) return false;
    return Date.now() - new Date(profile.lastSeenAt).getTime() < 5 * 60 * 1000;
  }, [profile?.lastSeenAt]);

  if (!userId) return null;
  if (publicQuery.isLoading) {
    return (
      <div className="flex items-center gap-2 text-sm text-muted-foreground p-6">
        <Loader2 className="h-4 w-4 animate-spin" /> Loading profile…
      </div>
    );
  }
  if (profileHidden && !isAdminish && !isSelf) {
    return (
      <Card className="max-w-xl mx-auto mt-10">
        <CardHeader>
          <CardTitle>Profile not available</CardTitle>
          <CardDescription>This user's public profile is currently hidden.</CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/team" className="text-primary hover:underline">
            Back to team
          </Link>
        </CardContent>
      </Card>
    );
  }
  if (!profile) {
    return (
      <Card className="max-w-xl mx-auto mt-10">
        <CardHeader>
          <CardTitle>User not found</CardTitle>
        </CardHeader>
      </Card>
    );
  }

  return (
    <div className="space-y-4 max-w-4xl mx-auto">
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <Link href="/team" className="text-sm text-muted-foreground hover:underline">
          ← Back to team
        </Link>
        <div className="flex items-center gap-2">
          {canSeeInternal && (
            <div className="flex items-center gap-2 text-xs text-muted-foreground">
              <Shield className="h-3.5 w-3.5" />
              <Tabs value={mode} onValueChange={(v) => setMode(v as ProfileMode)}>
                <TabsList className="h-8">
                  <TabsTrigger value="public" className="h-7 text-xs">
                    <Eye className="h-3 w-3 mr-1" />
                    Public view
                  </TabsTrigger>
                  <TabsTrigger value="internal" className="h-7 text-xs">
                    <EyeOff className="h-3 w-3 mr-1" />
                    Internal view
                  </TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
          )}
          {isSelf && <EditOwnProfileCard profile={profile} canEdit={true} onSaved={refresh} />}
        </div>
      </div>

      <ProfileHeader profile={profile} isOnline={isOnline} />

      <div className="grid md:grid-cols-3 gap-4">
        <div className="md:col-span-2 space-y-4">
          <AboutCard profile={profile} />
          <StatsCard profile={profile} />
          {mode === "internal" && profile.adminNotes !== undefined && profile.adminNotes !== "" && (
            <Card>
              <CardHeader>
                <CardTitle className="text-base flex items-center gap-2">
                  <Shield className="h-4 w-4" /> Private admin notes
                </CardTitle>
              </CardHeader>
              <CardContent className="text-sm whitespace-pre-wrap">{profile.adminNotes}</CardContent>
            </Card>
          )}
          {mode === "internal" && canSeeInternal && (
            <InternalWorkloadCard profile={profile} />
          )}
          {((mode === "internal" && canSeeInternal) || isSelf) && <AuditCard userId={userId} />}
        </div>
        <div className="space-y-4">
          <ContactCard profile={profile} />
          {isSelf && (
            <>
              <Separator />
              <FieldVisibilityCard profile={profile} canEdit={true} onSaved={refresh} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
