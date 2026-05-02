import { useListGlobalAudit, useRetryClerkCleanup, useGetClerkOrphans, getGetClerkOrphansQueryKey, useRetryAllClerkCleanups } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ClipboardList, RefreshCw, AlertTriangle, UserMinus, RotateCcw } from "lucide-react";
import { useDateFormat } from "@/hooks/use-date-format";
import { useToast } from "@/hooks/use-toast";
import { useQueryClient } from "@tanstack/react-query";

const ACTION_COLORS: Record<string, string> = {
  regenerate_code: "bg-amber-100 text-amber-800 border-amber-200",
  deactivate: "bg-red-100 text-red-800 border-red-200",
  activate: "bg-green-100 text-green-800 border-green-200",
  wipe_company: "bg-orange-100 text-orange-800 border-orange-200",
  delete_company: "bg-red-100 text-red-800 border-red-200",
  retry_clerk_cleanup: "bg-blue-100 text-blue-800 border-blue-200",
};

const CLERK_CLEANUP_ACTIONS = new Set(["wipe_company", "delete_company", "retry_clerk_cleanup"]);

interface ClerkCleanupDetailsProps {
  metadata: Record<string, unknown> | undefined;
  entryId: string;
}

function ClerkCleanupDetails({ metadata, entryId }: ClerkCleanupDetailsProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const hasFailedIdsEarly = Array.isArray(metadata?.failedClerkIds) && (metadata!.failedClerkIds as unknown[]).length > 0;
  const orphanEntryId = hasFailedIdsEarly ? entryId : "";
  const { data: orphanData, isLoading: orphanLoading } = useGetClerkOrphans(orphanEntryId);

  const retryMutation = useRetryClerkCleanup({
    mutation: {
      onSuccess: (result) => {
        queryClient.invalidateQueries({ queryKey: ["/api/global/audit"] });
        queryClient.invalidateQueries({ queryKey: getGetClerkOrphansQueryKey(entryId) });
        const removed = result.removed;
        const failed = result.failed;
        const clerkSummary = removed === 1 ? "1 Clerk account removed." : `${removed} Clerk accounts removed.`;
        if (failed > 0) {
          toast({
            title: "Clerk cleanup partially succeeded",
            description: `${clerkSummary} ${failed} account${failed === 1 ? "" : "s"} still failed — manual cleanup may be needed.`,
            variant: "destructive",
          });
        } else {
          toast({ title: "Clerk cleanup succeeded", description: clerkSummary });
        }
      },
      onError: () => {
        toast({ title: "Clerk cleanup retry failed", variant: "destructive" });
      },
    },
  });

  if (!metadata) return null;

  const removed = typeof metadata.clerkAccountsRemoved === "number" ? metadata.clerkAccountsRemoved : null;
  const failed = typeof metadata.clerkAccountsFailed === "number" ? metadata.clerkAccountsFailed : null;
  const hasFailedIds = hasFailedIdsEarly;

  if (removed === null && failed === null) return null;

  const canRetry = failed !== null && failed > 0 && hasFailedIds;
  const orphanCount = orphanData?.orphanCount ?? null;

  return (
    <div className="flex items-center gap-2 mt-1 flex-wrap">
      {removed !== null && (
        <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
          <UserMinus className="h-3 w-3" />
          {removed} Clerk account{removed !== 1 ? "s" : ""} removed
        </span>
      )}
      {failed !== null && failed > 0 && (
        <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded px-1.5 py-0.5">
          <AlertTriangle className="h-3 w-3" />
          {failed} account{failed !== 1 ? "s" : ""} failed to remove
        </span>
      )}
      {failed !== null && failed > 0 && !hasFailedIds && (
        <span className="text-xs text-muted-foreground italic">
          Manual cleanup required — retry unavailable for older entries
        </span>
      )}
      {canRetry && (
        <Button
          variant="outline"
          size="sm"
          className="h-6 px-2 text-xs gap-1"
          disabled={retryMutation.isPending}
          onClick={() => retryMutation.mutate({ entryId })}
        >
          <RotateCcw className={`h-3 w-3 ${retryMutation.isPending ? "animate-spin" : ""}`} />
          {retryMutation.isPending
            ? "Retrying…"
            : orphanLoading
              ? "Retry Clerk cleanup"
              : orphanCount !== null
                ? `${orphanCount} orphaned account${orphanCount !== 1 ? "s" : ""} remaining · Retry Clerk cleanup`
                : "Retry Clerk cleanup"}
        </Button>
      )}
    </div>
  );
}

// BulkRetryBanner uses the server-provided unresolvedClerkFailureCount for banner visibility so
// the count is always accurate regardless of the paginated entries list. The count reflects
// wipe/delete entries whose most recent Clerk cleanup attempt (whether original or a prior retry)
// still has failing IDs — i.e. entries where an action would actually be taken. This is a
// subset of "any entry with clerkAccountsFailed > 0" intentionally: entries already resolved
// by a successful retry are excluded so the banner only appears when there is work to do.
function BulkRetryBanner({ unresolvedCount }: { unresolvedCount: number }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const bulkMutation = useRetryAllClerkCleanups({
    mutation: {
      onSuccess: (result) => {
        queryClient.invalidateQueries({ queryKey: ["/api/global/audit"] });
        const { entriesRetried, totalRemoved, totalFailed } = result;
        const removedText = totalRemoved === 1 ? "1 Clerk account removed" : `${totalRemoved} Clerk accounts removed`;
        if (totalFailed > 0) {
          toast({
            title: `Bulk retry: ${entriesRetried} entr${entriesRetried === 1 ? "y" : "ies"} processed`,
            description: `${removedText}. ${totalFailed} account${totalFailed === 1 ? "" : "s"} still failing — manual cleanup may be needed.`,
            variant: "destructive",
          });
        } else {
          toast({
            title: `Bulk retry complete`,
            description: `${removedText} across ${entriesRetried} entr${entriesRetried === 1 ? "y" : "ies"}.`,
          });
        }
      },
      onError: () => {
        toast({ title: "Bulk Clerk cleanup retry failed", variant: "destructive" });
      },
    },
  });

  if (unresolvedCount === 0) return null;

  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3">
      <div className="flex items-center gap-2">
        <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600" />
        <p className="text-sm text-amber-800">
          <span className="font-medium">{unresolvedCount} entr{unresolvedCount === 1 ? "y has" : "ies have"} unresolved Clerk cleanup failures.</span>{" "}
          Retry all of them at once to recover those accounts.
        </p>
      </div>
      <Button
        variant="outline"
        size="sm"
        className="shrink-0 gap-1.5 border-amber-300 bg-white text-amber-800 hover:bg-amber-100"
        disabled={bulkMutation.isPending}
        onClick={() => bulkMutation.mutate()}
      >
        <RotateCcw className={`h-3.5 w-3.5 ${bulkMutation.isPending ? "animate-spin" : ""}`} />
        {bulkMutation.isPending ? "Retrying all…" : "Retry all failed cleanups"}
      </Button>
    </div>
  );
}

export default function GlobalAuditPage() {
  const { fmtDateTime } = useDateFormat();
  const { data, isLoading, error } = useListGlobalAudit();
  const entries = data?.entries ?? [];

  if (isLoading) {
    return (
      <div className="p-6 flex items-center gap-2 text-muted-foreground">
        <RefreshCw className="h-4 w-4 animate-spin" />
        Loading audit log…
      </div>
    );
  }

  if (error) {
    return (
      <div className="p-6 text-destructive">
        Failed to load audit log. You must be a Global Super Admin.
      </div>
    );
  }

  return (
    <div className="p-6 max-w-4xl mx-auto space-y-6">
      <div className="flex items-center gap-3">
        <ClipboardList className="h-6 w-6 text-violet-600" />
        <div>
          <h1 className="text-2xl font-semibold">Global Audit Log</h1>
          <p className="text-sm text-muted-foreground">
            All Global Admin actions across tenants
          </p>
        </div>
      </div>

      <BulkRetryBanner unresolvedCount={data?.unresolvedClerkFailureCount ?? 0} />

      <Card>
        <CardHeader>
          <CardTitle>Action History</CardTitle>
          <CardDescription>
            {entries.length === 0 ? "No actions recorded yet." : `${entries.length} action${entries.length !== 1 ? "s" : ""} recorded.`}
          </CardDescription>
        </CardHeader>
        <CardContent className="divide-y divide-border">
          {entries.length === 0 && (
            <p className="py-6 text-center text-muted-foreground text-sm">
              Actions performed by Global Admins will appear here.
            </p>
          )}
          {entries.map((entry) => (
            <div key={entry.id} className="py-3 flex items-start gap-4">
              <div className="shrink-0 pt-0.5">
                <Badge
                  variant="outline"
                  className={`text-xs font-mono ${ACTION_COLORS[entry.action] ?? "bg-muted text-muted-foreground"}`}
                >
                  {entry.action.replace(/_/g, " ")}
                </Badge>
              </div>
              <div className="flex-1 min-w-0">
                <p className="text-sm">{entry.summary}</p>
                <p className="text-xs text-muted-foreground mt-0.5">
                  By <span className="font-medium">{entry.actorName}</span>
                  {entry.targetId && (
                    <> · target <code className="font-mono text-[11px]">{entry.targetId}</code></>
                  )}
                </p>
                {CLERK_CLEANUP_ACTIONS.has(entry.action) && (
                  <ClerkCleanupDetails
                    metadata={entry.metadata}
                    entryId={entry.id}
                  />
                )}
              </div>
              <div className="shrink-0 text-xs text-muted-foreground tabular-nums">
                {fmtDateTime(entry.createdAt)}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}
