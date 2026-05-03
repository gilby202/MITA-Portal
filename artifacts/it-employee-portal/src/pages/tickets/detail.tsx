import { useState, useEffect, useRef } from "react";
import { useParams, Link, useLocation } from "wouter";
import {
  useGetTicket, useUpdateTicket, useAddTicketComment, useStartTicketWork, useStopTicketWork, useListTicketWork,
  useGetSession, useGetTimeClockStatus, customFetch,
} from "@workspace/api-client-react";
import { UserAvatar } from "@/components/user-avatar";
import { UserLink } from "@/components/user-link";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip";
import { Textarea } from "@/components/ui/textarea";
import { MentionInput } from "@/components/mention-input";
import { MentionText } from "@/components/mention-text";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { useToast } from "@/hooks/use-toast";
import { ArrowLeft, Timer, StopCircle, Clock, MessageSquare, Activity, DollarSign, User, CalendarDays, Tag, Zap, Save, RotateCcw, Trash2, ShieldCheck, Lock } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useDateFormat } from "@/hooks/use-date-format";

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

const BILLING_COLORS: Record<string, string> = {
  "Non-billable": "bg-gray-100 text-gray-600",
  Billable: "bg-green-100 text-green-700",
  "Contract-covered": "bg-blue-100 text-blue-700",
  Invoiced: "bg-violet-100 text-violet-700",
};

function formatMinutes(mins: number) {
  const totalSeconds = Math.max(0, Math.floor(mins * 60));
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  if (h > 0) return `${h}h ${m}m ${String(s).padStart(2, "0")}s`;
  if (m > 0) return `${m}m ${String(s).padStart(2, "0")}s`;
  return `${s}s`;
}

function ElapsedTimer({ startedAt }: { startedAt: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const start = new Date(startedAt).getTime();
    const update = () => setElapsed(Math.floor((Date.now() - start) / 1000));
    update();
    const id = setInterval(update, 1000);
    return () => clearInterval(id);
  }, [startedAt]);
  const h = Math.floor(elapsed / 3600);
  const m = Math.floor((elapsed % 3600) / 60);
  const s = elapsed % 60;
  return (
    <span className="font-mono text-sm tabular-nums">
      {h > 0 && `${h}h `}{String(m).padStart(2, "0")}m {String(s).padStart(2, "0")}s
    </span>
  );
}

export default function TicketDetail() {
  const { fmtDate, fmtTime, fmtDateTime } = useDateFormat();
  const { id } = useParams<{ id: string }>();
  const { data: session } = useGetSession();
  const { data: ticket, isLoading, error, refetch } = useGetTicket(id || "");
  const { data: workData, refetch: refetchWork } = useListTicketWork(id || "");
  const qc = useQueryClient();

  const updateTicket = useUpdateTicket();
  const addComment = useAddTicketComment();
  const startWork = useStartTicketWork();
  const stopWork = useStopTicketWork();

  const { toast } = useToast();
  const [tab, setTab] = useState("activity");
  const [comment, setComment] = useState("");
  const [submittingComment, setSubmittingComment] = useState(false);
  const [workingTimer, setWorkingTimer] = useState(false);
  const [stopNotes, setStopNotes] = useState("");
  const [showStopModal, setShowStopModal] = useState(false);
  const [showSaveConfirm, setShowSaveConfirm] = useState(false);
  const [saving, setSaving] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [, navigate] = useLocation();

  const [draftStatus, setDraftStatus] = useState("");
  const [draftPriority, setDraftPriority] = useState("");
  const [draftAssignedToId, setDraftAssignedToId] = useState<string | null>(null);
  const [draftSlaLevelId, setDraftSlaLevelId] = useState<string | null>(null);
  const [draftBillingStatus, setDraftBillingStatus] = useState("");
  const [draftAllowedRoles, setDraftAllowedRoles] = useState<string[]>([]);

  useEffect(() => {
    if (ticket) {
      setDraftStatus(ticket.status);
      setDraftPriority(ticket.priority);
      setDraftAssignedToId(ticket.assignedToId ?? null);
      setDraftSlaLevelId(ticket.slaLevelId ?? null);
      setDraftBillingStatus(ticket.billingStatus);
      setDraftAllowedRoles(ticket.allowedRoles ?? []);
    }
  }, [ticket]);

  const isDirty = ticket ? (
    draftStatus !== ticket.status ||
    draftPriority !== ticket.priority ||
    draftAssignedToId !== (ticket.assignedToId ?? null) ||
    draftSlaLevelId !== (ticket.slaLevelId ?? null) ||
    draftBillingStatus !== ticket.billingStatus ||
    JSON.stringify([...draftAllowedRoles].sort()) !== JSON.stringify([...(ticket.allowedRoles ?? [])].sort())
  ) : false;

  async function handleSaveConfirmed() {
    if (!ticket) return;
    setSaving(true);
    try {
      const isClosing = draftStatus === "Closed" && ticket.status !== "Closed";
      let timerAutoStopped = false;
      if (isClosing && myActiveSession) {
        try {
          await stopWork.mutateAsync({ id: id!, data: { notes: "Auto-stopped when ticket closed" } });
          timerAutoStopped = true;
        } catch (err) {
          const msg = err instanceof Error ? err.message : "Unknown error";
          toast({
            title: "Couldn't stop your timer",
            description: `${msg} Please stop your timer manually before closing the ticket.`,
            variant: "destructive",
          });
          return;
        }
      }
      const updates: Record<string, unknown> = {};
      if (draftStatus !== ticket.status) updates.status = draftStatus;
      if (draftPriority !== ticket.priority) updates.priority = draftPriority;
      if (draftAssignedToId !== (ticket.assignedToId ?? null)) updates.assignedToId = draftAssignedToId;
      if (draftSlaLevelId !== (ticket.slaLevelId ?? null)) updates.slaLevelId = draftSlaLevelId;
      if (draftBillingStatus !== ticket.billingStatus) updates.billingStatus = draftBillingStatus;
      if (JSON.stringify([...draftAllowedRoles].sort()) !== JSON.stringify([...(ticket.allowedRoles ?? [])].sort())) updates.allowedRoles = draftAllowedRoles;
      await updateTicket.mutateAsync({ id: id!, data: updates as any });
      refetch();
      refetchWork();
      qc.invalidateQueries({ queryKey: ["/api/tickets"] });
      toast({
        title: "Ticket updated",
        description: timerAutoStopped
          ? "Changes saved. Your timer was stopped automatically."
          : "Changes saved successfully.",
      });
    } finally {
      setSaving(false);
      setShowSaveConfirm(false);
    }
  }

  function handleDiscard() {
    if (ticket) {
      setDraftStatus(ticket.status);
      setDraftPriority(ticket.priority);
      setDraftAssignedToId(ticket.assignedToId ?? null);
      setDraftSlaLevelId(ticket.slaLevelId ?? null);
      setDraftBillingStatus(ticket.billingStatus);
      setDraftAllowedRoles(ticket.allowedRoles ?? []);
    }
  }

  async function handleDeleteConfirmed() {
    if (!ticket) return;
    setDeleting(true);
    try {
      try {
        await customFetch(`/api/tickets/${id}`, { method: "DELETE" });
      } catch (e) {
        const message = e instanceof Error ? e.message : "Failed to delete ticket";
        toast({ title: "Delete failed", description: message, variant: "destructive" });
        return;
      }
      qc.invalidateQueries({ queryKey: ["/api/tickets"] });
      toast({ title: "Ticket deleted", description: `"${ticket.title}" has been permanently removed.` });
      navigate("/tickets");
    } finally {
      setDeleting(false);
      setShowDeleteConfirm(false);
    }
  }

  const { data: clockStatus } = useGetTimeClockStatus();
  const isClockedIn = Boolean(clockStatus?.isClockedIn);

  const { data: employees } = useQuery<{ id: string; name: string; role: string }[]>({
    queryKey: ["employees"],
    queryFn: () => customFetch<{ id: string; name: string; role: string }[]>("/api/employees"),
  });
  const { data: slaLevels } = useQuery<{ id: string; name: string; responseHours: number; responseHoursMax?: number | null; resolutionHours: number; resolutionHoursMax?: number | null; color: string }[]>({
    queryKey: ["/api/sla-levels"],
    queryFn: () => customFetch<{ id: string; name: string; responseHours: number; responseHoursMax?: number | null; resolutionHours: number; resolutionHoursMax?: number | null; color: string }[]>("/api/sla-levels"),
  });
  const fmtHourRange = (min: number, max: number | null | undefined) =>
    max == null || max === min ? `${min}h` : `${min}-${max}h`;

  const role = session?.user.role ?? "";
  const canManage = ["manager", "admin", "super_admin", "dispatcher"].includes(role);
  const canSeeBilling = ["manager", "admin", "super_admin", "billing"].includes(role);
  const canDelete = role === "super_admin";

  const userId = session?.user.id ?? "";
  const activeSession = workData?.activeSession;
  const myActiveSession = activeSession?.userId === userId ? activeSession : null;

  async function handleToggleWork() {
    if (myActiveSession) {
      setShowStopModal(true);
    } else {
      setWorkingTimer(true);
      try {
        await startWork.mutateAsync({ id: id! });
        refetch();
        refetchWork();
        qc.invalidateQueries({ queryKey: ["/api/tickets"] });
      } finally {
        setWorkingTimer(false);
      }
    }
  }

  async function handleStopWork() {
    setWorkingTimer(true);
    try {
      await stopWork.mutateAsync({ id: id!, data: { notes: stopNotes || undefined } });
      setShowStopModal(false);
      setStopNotes("");
      refetch();
      refetchWork();
      qc.invalidateQueries({ queryKey: ["/api/tickets"] });
    } finally {
      setWorkingTimer(false);
    }
  }

  async function submitComment() {
    if (!comment.trim()) return;
    setSubmittingComment(true);
    try {
      await addComment.mutateAsync({ id: id!, data: { body: comment } });
      setComment("");
      refetch();
    } finally {
      setSubmittingComment(false);
    }
  }

  async function handleComment(e: React.FormEvent) {
    e.preventDefault();
    await submitComment();
  }

  async function handlePatch(updates: Record<string, unknown>) {
    await updateTicket.mutateAsync({ id: id!, data: updates as any });
    refetch();
    qc.invalidateQueries({ queryKey: ["listTickets"] });
  }

  const isAccessDenied = (error as any)?.status === 403 || (error as any)?.message?.includes("Access denied");

  if (isLoading) return (
    <div className="space-y-4 max-w-5xl mx-auto">
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-32 w-full" />
      <Skeleton className="h-64 w-full" />
    </div>
  );

  if (isAccessDenied || (!ticket && error)) return (
    <div className="max-w-5xl mx-auto">
      <Link href="/tickets" className="inline-flex items-center text-sm text-gray-500 hover:text-gray-900 dark:hover:text-gray-100 mb-6">
        <ArrowLeft className="mr-1 h-4 w-4" /> Back to tickets
      </Link>
      <div className="flex flex-col items-center justify-center py-20 gap-4 text-center bg-white dark:bg-gray-950 rounded-xl border border-red-200 dark:border-red-900">
        <div className="h-16 w-16 rounded-full bg-red-100 dark:bg-red-900/30 flex items-center justify-center">
          <Lock className="h-8 w-8 text-red-500" />
        </div>
        <h2 className="text-xl font-bold text-gray-900 dark:text-white">Access Denied</h2>
        <p className="text-sm text-gray-500 max-w-sm">
          You don't have permission to view this ticket. It may be restricted to specific roles. Contact your manager or admin if you believe this is an error.
        </p>
        <Link href="/tickets">
          <button className="mt-2 px-4 py-2 rounded-lg bg-primary text-primary-foreground text-sm font-medium hover:opacity-90 transition-opacity">
            Return to Tickets
          </button>
        </Link>
      </div>
    </div>
  );

  if (!ticket) return <div className="p-8 text-center text-gray-500">Ticket not found</div>;

  const sessions = workData?.sessions ?? [];
  const totalMinutes = workData?.totalMinutes ?? 0;

  return (
    <div className="max-w-5xl mx-auto space-y-6">
      <div className="flex items-center justify-between">
        <Link href="/tickets" className="inline-flex items-center text-sm text-gray-500 hover:text-gray-900 dark:hover:text-gray-100">
          <ArrowLeft className="mr-1 h-4 w-4" /> Back to tickets
        </Link>
        {canDelete && (
          <Button
            variant="outline"
            size="sm"
            className="border-red-200 text-red-600 hover:bg-red-50 hover:border-red-300 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-900/20"
            onClick={() => setShowDeleteConfirm(true)}
          >
            <Trash2 className="mr-1.5 h-3.5 w-3.5" /> Delete Ticket
          </Button>
        )}
      </div>

      <div className="bg-white dark:bg-gray-950 rounded-xl border border-gray-200 dark:border-gray-800 p-6">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2 mb-2">
              <span className="text-xs font-mono text-gray-400 bg-gray-100 dark:bg-gray-800 px-2 py-0.5 rounded">
                {ticket.ticketCode ?? `#${ticket.ticketNumber}`}
              </span>
              <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${STATUS_COLORS[ticket.status] ?? ""}`}>
                {ticket.status}
              </span>
              <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium border ${PRIORITY_COLORS[ticket.priority] ?? ""}`}>
                {ticket.priority}
              </span>
              {ticket.slaLevelName && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-medium bg-violet-100 text-violet-700 border border-violet-200 dark:bg-violet-900/30 dark:text-violet-400">
                  <Zap className="h-3 w-3" /> {ticket.slaLevelName}
                </span>
              )}
            </div>
            <h1 className="text-xl font-bold text-gray-900 dark:text-white">{ticket.title}</h1>
            <p className="text-sm text-gray-500 mt-1">
              {ticket.clientName} · {ticket.category} · via {ticket.source}
            </p>
          </div>

          <div className="flex flex-col items-end gap-2 shrink-0">
            {myActiveSession ? (
              <div className="flex flex-col items-end gap-1">
                <div className="flex items-center gap-2 text-emerald-600 dark:text-emerald-400">
                  <span className="h-2 w-2 rounded-full bg-emerald-500 animate-pulse" />
                  <span className="text-xs font-medium">Timer running</span>
                  <ElapsedTimer startedAt={myActiveSession.startedAt} />
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  className="border-red-200 text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400"
                  onClick={handleToggleWork}
                  disabled={workingTimer}
                >
                  <StopCircle className="mr-1.5 h-4 w-4" /> Stop Timer
                </Button>
              </div>
            ) : (
              <TooltipProvider>
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span>
                      <Button
                        size="sm"
                        onClick={handleToggleWork}
                        disabled={workingTimer || ticket.status === "Closed" || !isClockedIn}
                      >
                        <Timer className="mr-1.5 h-4 w-4" /> Start Timer
                      </Button>
                    </span>
                  </TooltipTrigger>
                  {!isClockedIn && (
                    <TooltipContent>
                      <p>You must clock in before logging work on a ticket</p>
                    </TooltipContent>
                  )}
                </Tooltip>
              </TooltipProvider>
            )}
            {activeSession && activeSession.userId !== userId && (
              <p className="text-xs text-amber-600 dark:text-amber-400">
                {activeSession.userName} is working on this
              </p>
            )}
            {totalMinutes > 0 && (
              <span className="text-xs text-gray-500 flex items-center gap-1">
                <Clock className="h-3 w-3" /> Total: {formatMinutes(totalMinutes)}
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-4">
          {ticket.description && (
            <div className="bg-white dark:bg-gray-950 rounded-xl border border-gray-200 dark:border-gray-800 p-5">
              <h3 className="font-semibold text-sm mb-3 text-gray-700 dark:text-gray-300">Description</h3>
              <p className="text-sm text-gray-700 dark:text-gray-300 leading-relaxed"><MentionText body={ticket.description} /></p>
            </div>
          )}

          <div className="bg-white dark:bg-gray-950 rounded-xl border border-gray-200 dark:border-gray-800">
            <Tabs value={tab} onValueChange={setTab}>
              <div className="px-5 pt-4 border-b border-gray-100 dark:border-gray-800">
                <TabsList className="h-auto bg-transparent p-0 gap-1">
                  <TabsTrigger value="activity" className="text-xs data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-3 pb-3 pt-1">
                    <MessageSquare className="h-3.5 w-3.5 mr-1.5" /> Activity
                  </TabsTrigger>
                  <TabsTrigger value="worklog" className="text-xs data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-3 pb-3 pt-1">
                    <Timer className="h-3.5 w-3.5 mr-1.5" /> Work Log
                    {totalMinutes > 0 && (
                      <span className="ml-1.5 text-[10px] bg-indigo-100 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-400 px-1.5 py-0.5 rounded-full font-medium">
                        {formatMinutes(totalMinutes)}
                      </span>
                    )}
                  </TabsTrigger>
                  <TabsTrigger value="history" className="text-xs data-[state=active]:border-b-2 data-[state=active]:border-primary rounded-none px-3 pb-3 pt-1">
                    <Activity className="h-3.5 w-3.5 mr-1.5" /> History
                  </TabsTrigger>
                </TabsList>
              </div>

              <TabsContent value="activity" className="p-5">
                <div className="space-y-3 mb-5">
                  {ticket.comments.length === 0 ? (
                    <p className="text-sm text-gray-500 text-center py-4">No comments yet. Be the first to comment.</p>
                  ) : ticket.comments.map(c => (
                    <div key={c.id} className="flex gap-3">
                      <div className="shrink-0">
                        <UserLink
                          userId={c.actorId}
                          name={c.actorName ?? "?"}
                          avatarUrl={c.actorAvatarUrl}
                          avatarOnly
                          avatarSize="sm"
                          testIdSuffix={`comment-avatar-${c.id}`}
                        />
                      </div>
                      <div className="flex-1 min-w-0">
                        <div className="flex items-baseline gap-2 mb-1 flex-wrap">
                          <UserLink userId={c.actorId} name={c.actorName ?? "Unknown"}>
                            <span className="text-sm font-medium truncate">{c.actorName}</span>
                          </UserLink>
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className="text-xs text-gray-400 cursor-default">
                                  {formatDistanceToNow(new Date(c.createdAt), { addSuffix: true })}
                                </span>
                              </TooltipTrigger>
                              <TooltipContent side="top">{fmtDateTime(c.createdAt)}</TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        </div>
                        <div className="bg-gray-50 dark:bg-gray-900 rounded-lg p-3 text-sm text-gray-700 dark:text-gray-300 break-words">
                          <MentionText body={c.summary} />
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
                <form onSubmit={handleComment} className="flex gap-2 items-start">
                  <div className="flex-1 min-w-0">
                    <MentionInput
                      placeholder="Add a comment… type @ to mention"
                      value={comment}
                      onChange={setComment}
                      rows={2}
                      data-testid="ticket-comment-input"
                      onSubmit={() => { void submitComment(); }}
                    />
                  </div>
                  <Button type="submit" size="sm" disabled={submittingComment || !comment.trim()}>
                    {submittingComment ? "..." : "Post"}
                  </Button>
                </form>
              </TabsContent>

              <TabsContent value="worklog" className="p-5">
                {sessions.length === 0 ? (
                  <div className="text-center py-8 text-gray-500">
                    <Timer className="h-8 w-8 mx-auto mb-2 opacity-40" />
                    <p className="text-sm">No work sessions logged yet.</p>
                    <p className="text-xs mt-1">Use the Start Timer button to begin tracking time.</p>
                  </div>
                ) : (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between mb-4 pb-3 border-b border-gray-100 dark:border-gray-800">
                      <span className="text-sm font-medium text-gray-700 dark:text-gray-300">
                        Total logged time: <span className="text-indigo-600 dark:text-indigo-400">{formatMinutes(totalMinutes)}</span>
                      </span>
                      <span className="text-xs text-gray-500">{sessions.length} session{sessions.length !== 1 ? "s" : ""}</span>
                    </div>
                    {sessions.map(s => (
                      <div key={s.id} className={`rounded-lg border p-3 ${!s.stoppedAt ? "border-emerald-200 bg-emerald-50 dark:border-emerald-800 dark:bg-emerald-900/20" : "border-gray-100 dark:border-gray-800"}`}>
                        <div className="flex items-center justify-between mb-1">
                          <div className="flex items-center gap-2">
                            <UserLink
                              userId={s.userId}
                              name={s.userName ?? "?"}
                              avatarUrl={s.avatarUrl}
                              showAvatar
                              avatarSize="xs"
                              className="text-sm font-medium"
                            />
                            {!s.stoppedAt && (
                              <span className="flex items-center gap-1 text-[10px] font-medium text-emerald-600 dark:text-emerald-400 bg-emerald-100 dark:bg-emerald-900/30 px-1.5 py-0.5 rounded-full">
                                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500 animate-pulse" /> Active
                              </span>
                            )}
                          </div>
                          <span className="text-sm font-semibold text-indigo-700 dark:text-indigo-400">
                            {s.stoppedAt ? formatMinutes(s.durationMinutes ?? 0) : <ElapsedTimer startedAt={s.startedAt} />}
                          </span>
                        </div>
                        <div className="text-xs text-gray-500 ml-8">
                          {fmtDateTime(s.startedAt)}
                          {s.stoppedAt && ` – ${fmtTime(s.stoppedAt)}`}
                        </div>
                        {s.notes && <p className="text-xs text-gray-600 dark:text-gray-400 ml-8 mt-1 italic">"{s.notes}"</p>}
                      </div>
                    ))}
                  </div>
                )}
              </TabsContent>

              <TabsContent value="history" className="p-5">
                {ticket.history.length === 0 ? (
                  <p className="text-sm text-gray-500 text-center py-4">No history yet.</p>
                ) : (
                  <div className="space-y-2">
                    {ticket.history.map(h => (
                      <div key={h.id} className="flex items-start gap-3 text-sm">
                        <div className="h-1.5 w-1.5 rounded-full bg-gray-300 dark:bg-gray-600 mt-2 shrink-0" />
                        <div>
                          <UserLink userId={h.actorId} name={h.actorName} className="font-medium" />
                          <span className="text-gray-500"> — {h.summary}</span>
                          <TooltipProvider>
                            <Tooltip>
                              <TooltipTrigger asChild>
                                <span className="text-xs text-gray-400 block cursor-default">
                                  {formatDistanceToNow(new Date(h.createdAt), { addSuffix: true })}
                                </span>
                              </TooltipTrigger>
                              <TooltipContent side="top">{fmtDateTime(h.createdAt)}</TooltipContent>
                            </Tooltip>
                          </TooltipProvider>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </TabsContent>
            </Tabs>
          </div>
        </div>

        <div className="space-y-4">
          <div className={`bg-white dark:bg-gray-950 rounded-xl border transition-colors ${isDirty ? "border-amber-400 dark:border-amber-500" : "border-gray-200 dark:border-gray-800"} p-5`}>
            <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-4">Details</h3>
            <div className="space-y-4 text-sm">
              {canManage && (
                <div className="space-y-1">
                  <Label className="text-xs text-gray-500">Status</Label>
                  <Select value={draftStatus || ticket.status} onValueChange={setDraftStatus}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {["New", "In Progress", "Waiting", "Resolved", "Closed"].map(s => (
                        <SelectItem key={s} value={s} className="text-xs">{s}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {canManage && (
                <div className="space-y-1">
                  <Label className="text-xs text-gray-500">Priority</Label>
                  <Select value={draftPriority || ticket.priority} onValueChange={setDraftPriority}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {["Low", "Medium", "High", "Critical"].map(p => (
                        <SelectItem key={p} value={p} className="text-xs">{p}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {canManage && (
                <div className="space-y-1">
                  <Label className="text-xs text-gray-500">Assigned To</Label>
                  <Select
                    value={draftAssignedToId ?? "unassigned"}
                    onValueChange={v => setDraftAssignedToId(v === "unassigned" ? null : v)}
                  >
                    <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="Unassigned" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="unassigned" className="text-xs">Unassigned</SelectItem>
                      {employees?.map(e => (
                        <SelectItem key={e.id} value={e.id} className="text-xs">{e.name}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              {!canManage && (
                <div className="flex justify-between">
                  <span className="text-gray-500 flex items-center gap-1.5"><User className="h-3.5 w-3.5" /> Assigned To</span>
                  {ticket.assignedToId && ticket.assignedToName ? (
                    <UserLink
                      userId={ticket.assignedToId}
                      name={ticket.assignedToName}
                      showAvatar
                      avatarSize="xs"
                      className="font-medium"
                    />
                  ) : (
                    <span className="font-medium">Unassigned</span>
                  )}
                </div>
              )}

              {canManage && slaLevels && (
                <div className="space-y-1">
                  <Label className="text-xs text-gray-500">SLA Level</Label>
                  <Select
                    value={draftSlaLevelId ?? "none"}
                    onValueChange={v => setDraftSlaLevelId(v === "none" ? null : v)}
                  >
                    <SelectTrigger className="h-8 text-xs"><SelectValue placeholder="No SLA" /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none" className="text-xs">No SLA</SelectItem>
                      {slaLevels.map(s => (
                        <SelectItem key={s.id} value={s.id} className="text-xs">
                          {s.name} ({fmtHourRange(s.responseHours, s.responseHoursMax)} / {fmtHourRange(s.resolutionHours, s.resolutionHoursMax)})
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              )}

              <div className="flex justify-between border-t border-gray-100 dark:border-gray-800 pt-3">
                <span className="text-gray-500 flex items-center gap-1.5"><Tag className="h-3.5 w-3.5" /> Source</span>
                <span className="font-medium">{ticket.source}</span>
              </div>

              <div className="flex justify-between">
                <span className="text-gray-500 flex items-center gap-1.5"><Activity className="h-3.5 w-3.5" /> Category</span>
                <span className="font-medium">{ticket.category}</span>
              </div>

              <div className="flex justify-between">
                <span className="text-gray-500 flex items-center gap-1.5"><CalendarDays className="h-3.5 w-3.5" /> Due</span>
                <span className="font-medium">{fmtDate(ticket.dueDate)}</span>
              </div>

              <div className="flex justify-between">
                <span className="text-gray-500">Created By</span>
                <UserLink userId={ticket.createdById} name={ticket.createdByName} className="font-medium" />
              </div>

              <div className="border-t border-gray-100 dark:border-gray-800 pt-3">
                <div className="flex items-center gap-1.5 mb-2">
                  <ShieldCheck className="h-3.5 w-3.5 text-gray-400" />
                  <span className="text-xs font-medium text-gray-500">Role Visibility</span>
                </div>
                {canManage ? (
                  <div className="space-y-1.5">
                    <p className="text-[11px] text-gray-400 mb-2">
                      {draftAllowedRoles.length === 0 ? "Visible to all permitted users (default)." : "Only selected roles can view this ticket."}
                    </p>
                    {[
                      { value: "technician", label: "Technician" },
                      { value: "dispatcher", label: "Dispatcher" },
                      { value: "manager", label: "Manager" },
                      { value: "sales", label: "Sales" },
                      { value: "billing", label: "Billing" },
                      { value: "admin", label: "Admin" },
                    ].map(r => (
                      <label key={r.value} className="flex items-center gap-2 cursor-pointer text-xs text-gray-700 dark:text-gray-300 hover:text-gray-900 dark:hover:text-gray-100">
                        <input
                          type="checkbox"
                          className="rounded"
                          checked={draftAllowedRoles.includes(r.value)}
                          onChange={e => {
                            if (e.target.checked) {
                              setDraftAllowedRoles(prev => [...prev, r.value]);
                            } else {
                              setDraftAllowedRoles(prev => prev.filter(x => x !== r.value));
                            }
                          }}
                        />
                        {r.label}
                      </label>
                    ))}
                    {draftAllowedRoles.length > 0 && (
                      <button
                        type="button"
                        className="text-[11px] text-gray-400 hover:text-gray-600 underline mt-1"
                        onClick={() => setDraftAllowedRoles([])}
                      >
                        Clear (visible to all)
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1 mt-1">
                    {(ticket.allowedRoles ?? []).length === 0 ? (
                      <span className="text-xs text-gray-400">All roles</span>
                    ) : (
                      (ticket.allowedRoles ?? []).map(r => (
                        <span key={r} className="text-[11px] bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 px-1.5 py-0.5 rounded capitalize">{r}</span>
                      ))
                    )}
                  </div>
                )}
              </div>
            </div>

            {isDirty && canManage && (
              <div className="mt-4 pt-4 border-t border-amber-200 dark:border-amber-700 flex items-center justify-between gap-2">
                <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">Unsaved changes</span>
                <div className="flex gap-2">
                  <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={handleDiscard}>
                    <RotateCcw className="h-3 w-3 mr-1" /> Discard
                  </Button>
                  <Button size="sm" className="h-7 text-xs" onClick={() => setShowSaveConfirm(true)}>
                    <Save className="h-3 w-3 mr-1" /> Save
                  </Button>
                </div>
              </div>
            )}
          </div>

          {canSeeBilling && (
            <div className={`bg-white dark:bg-gray-950 rounded-xl border transition-colors ${isDirty && draftBillingStatus !== ticket.billingStatus ? "border-amber-400 dark:border-amber-500" : "border-gray-200 dark:border-gray-800"} p-5`}>
              <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500 mb-4 flex items-center gap-1.5">
                <DollarSign className="h-3.5 w-3.5" /> Billing
              </h3>
              <div className="space-y-3">
                <div>
                  <Label className="text-xs text-gray-500 block mb-1">Billing Status</Label>
                  <Select value={draftBillingStatus || ticket.billingStatus} onValueChange={setDraftBillingStatus}>
                    <SelectTrigger className="h-8 text-xs"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      {["Non-billable", "Billable", "Contract-covered", "Invoiced"].map(b => (
                        <SelectItem key={b} value={b} className="text-xs">{b}</SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                {totalMinutes > 0 && (
                  <div className="bg-gray-50 dark:bg-gray-900 rounded-lg p-3">
                    <p className="text-xs text-gray-500 mb-1">Total Time Logged</p>
                    <p className="text-xl font-bold text-indigo-600 dark:text-indigo-400">{formatMinutes(totalMinutes)}</p>
                    <p className="text-xs text-gray-500 mt-0.5">{sessions.length} session{sessions.length !== 1 ? "s" : ""}</p>
                  </div>
                )}
                <div className={`inline-flex items-center px-2 py-1 rounded text-xs font-medium ${BILLING_COLORS[draftBillingStatus] ?? ""}`}>
                  {draftBillingStatus}
                </div>
                {isDirty && draftBillingStatus !== ticket.billingStatus && (
                  <div className="pt-2 border-t border-amber-200 dark:border-amber-700 flex items-center justify-between gap-2">
                    <span className="text-xs text-amber-600 dark:text-amber-400 font-medium">Unsaved</span>
                    <div className="flex gap-2">
                      <Button variant="ghost" size="sm" className="h-7 text-xs" onClick={handleDiscard}>
                        <RotateCcw className="h-3 w-3 mr-1" /> Discard
                      </Button>
                      <Button size="sm" className="h-7 text-xs" onClick={() => setShowSaveConfirm(true)}>
                        <Save className="h-3 w-3 mr-1" /> Save
                      </Button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {ticket.internalNotes && (
            <div className="bg-amber-50 dark:bg-amber-900/10 rounded-xl border border-amber-200 dark:border-amber-800 p-4">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-400 mb-2">Internal Notes</h3>
              <p className="text-sm text-amber-800 dark:text-amber-300"><MentionText body={ticket.internalNotes} /></p>
            </div>
          )}
        </div>
      </div>

      <AlertDialog open={showSaveConfirm} onOpenChange={setShowSaveConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Save ticket changes?</AlertDialogTitle>
            <AlertDialogDescription>
              This will update the ticket immediately and add an entry to the ticket history. Are you sure you want to save?
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={saving}>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleSaveConfirmed} disabled={saving}>
              {saving ? "Saving…" : "Save Changes"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={showDeleteConfirm} onOpenChange={setShowDeleteConfirm}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-red-600 dark:text-red-400 flex items-center gap-2">
              <Trash2 className="h-4 w-4" /> Permanently delete this ticket?
            </AlertDialogTitle>
            <AlertDialogDescription>
              This will permanently delete <strong>"{ticket?.title}"</strong> along with all comments, work sessions, and history. This action cannot be undone.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={handleDeleteConfirmed}
              disabled={deleting}
              className="bg-red-600 hover:bg-red-700 focus:ring-red-600 text-white"
            >
              {deleting ? "Deleting…" : "Yes, Delete Ticket"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {showStopModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
          <div className="bg-white dark:bg-gray-900 rounded-xl border border-gray-200 dark:border-gray-800 p-6 w-full max-w-sm mx-4 shadow-xl">
            <h3 className="font-semibold mb-1">Stop Timer</h3>
            {myActiveSession && (
              <p className="text-sm text-gray-500 mb-4">
                Session started{" "}
                <TooltipProvider>
                  <Tooltip>
                    <TooltipTrigger asChild>
                      <span className="cursor-default">
                        {formatDistanceToNow(new Date(myActiveSession.startedAt), { addSuffix: true })}
                      </span>
                    </TooltipTrigger>
                    <TooltipContent side="top">{fmtDateTime(myActiveSession.startedAt)}</TooltipContent>
                  </Tooltip>
                </TooltipProvider>
              </p>
            )}
            <div className="space-y-2 mb-4">
              <Label className="text-sm">Work notes (optional)</Label>
              <Textarea
                placeholder="What did you work on?"
                value={stopNotes}
                onChange={e => setStopNotes(e.target.value)}
                rows={3}
                className="resize-none text-sm"
              />
            </div>
            <div className="flex gap-2 justify-end">
              <Button variant="outline" size="sm" onClick={() => setShowStopModal(false)}>Cancel</Button>
              <Button size="sm" onClick={handleStopWork} disabled={workingTimer}>
                {workingTimer ? "Stopping..." : "Stop Timer"}
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
