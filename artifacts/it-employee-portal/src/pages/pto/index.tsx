import { useState } from "react";
import {
  useListPtoRequests,
  useUpdatePtoRequest,
  getListPtoRequestsQueryKey,
  type PtoRequest,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { useUser } from "@clerk/react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Plus, Check, X } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { useCanPermission } from "@/hooks/use-can-permission";
import { RequestTimeOffDialog } from "@/components/request-time-off-dialog";

function dateOnly(value: string): string {
  return value.length >= 10 ? value.slice(0, 10) : value;
}

function statusColor(status: string): string {
  if (status === "Approved") return "bg-emerald-500/80 dark:bg-emerald-600/80";
  if (status === "Pending") return "bg-amber-400/80 dark:bg-amber-500/80";
  if (status === "Denied") return "bg-rose-400/80 dark:bg-rose-500/80";
  return "bg-slate-400";
}

export default function PTO() {
  const { data: ptoRequests, isLoading } = useListPtoRequests();
  const update = useUpdatePtoRequest();
  const qc = useQueryClient();
  const { toast } = useToast();
  const canApprove = useCanPermission("pto", "approve");
  const { user } = useUser();
  const currentUserId = user?.id ?? null;
  const [requestOpen, setRequestOpen] = useState(false);

  const decide = async (r: PtoRequest, status: "Approved" | "Denied") => {
    try {
      await update.mutateAsync({ id: r.id, data: { status } });
      qc.invalidateQueries({ queryKey: getListPtoRequestsQueryKey() });
      toast({ title: `Request ${status.toLowerCase()}` });
    } catch (err: unknown) {
      const msg =
        err instanceof Error
          ? (err as { response?: { data?: { message?: string } } }).response?.data?.message ?? err.message
          : "Something went wrong";
      toast({ title: "Could not update request", description: msg, variant: "destructive" });
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <h1 className="text-2xl font-bold tracking-tight">PTO &amp; Leave</h1>
        <Button onClick={() => setRequestOpen(true)} data-testid="button-open-request-time-off">
          <Plus className="mr-2 h-4 w-4" /> Request Time Off
        </Button>
      </div>

      <Card>
        <CardHeader>
          <CardTitle>{canApprove ? "All requests" : "My requests"}</CardTitle>
          <CardDescription>
            {canApprove
              ? "Approve or deny pending requests from your team."
              : "Track the status of your time off."}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
          {ptoRequests && ptoRequests.length === 0 && (
            <p className="text-sm text-muted-foreground" data-testid="empty-pto-list">No requests yet.</p>
          )}
          <div className="border rounded-md divide-y">
            {ptoRequests?.map((r) => (
              <div
                key={r.id}
                className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 p-3"
                data-testid={`row-pto-${r.id}`}
              >
                <div className="min-w-0 flex-1">
                  <div className="font-medium truncate">
                    {canApprove && <span className="text-foreground">{r.userName} · </span>}
                    {r.type}
                  </div>
                  <div className="text-xs text-muted-foreground break-words">
                    {dateOnly(r.startDate)} → {dateOnly(r.endDate)}
                    {r.notes && ` · ${r.notes}`}
                    {r.approverName && ` · by ${r.approverName}`}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <Badge variant="outline" className={`text-white ${statusColor(r.status)}`}>{r.status}</Badge>
                  {canApprove && r.status === "Pending" && r.userId !== currentUserId && (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => decide(r, "Approved")}
                        disabled={update.isPending}
                        data-testid={`button-approve-pto-${r.id}`}
                      >
                        <Check className="h-3.5 w-3.5 mr-1" /> Approve
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => decide(r, "Denied")}
                        disabled={update.isPending}
                        data-testid={`button-deny-pto-${r.id}`}
                      >
                        <X className="h-3.5 w-3.5 mr-1" /> Deny
                      </Button>
                    </>
                  )}
                </div>
              </div>
            ))}
          </div>
        </CardContent>
      </Card>

      <RequestTimeOffDialog open={requestOpen} onOpenChange={setRequestOpen} />
    </div>
  );
}
