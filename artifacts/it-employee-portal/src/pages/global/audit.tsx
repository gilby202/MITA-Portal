import { useListGlobalAudit } from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ClipboardList, RefreshCw } from "lucide-react";
import { useDateFormat } from "@/hooks/use-date-format";

const ACTION_COLORS: Record<string, string> = {
  regenerate_code: "bg-amber-100 text-amber-800 border-amber-200",
  deactivate: "bg-red-100 text-red-800 border-red-200",
  activate: "bg-green-100 text-green-800 border-green-200",
};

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
