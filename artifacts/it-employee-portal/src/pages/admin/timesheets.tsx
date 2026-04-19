import { useState } from "react";
import {
  useListAdminTimesheets,
  useListUsers,
} from "@workspace/api-client-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

function fmt(d: string | Date | null | undefined) {
  if (!d) return "—";
  return new Date(d as string).toLocaleString();
}

export function AdminTimesheetsCard() {
  const { data: users } = useListUsers();
  const [userId, setUserId] = useState<string>("all");
  const [from, setFrom] = useState<string>("");
  const [to, setTo] = useState<string>("");
  const [status, setStatus] = useState<string>("all");

  const { data: rows, isLoading } = useListAdminTimesheets({
    userId: userId === "all" ? undefined : userId,
    from: from || undefined,
    to: to || undefined,
    status: status === "all" ? undefined : (status as "edited" | "auto_clock_out" | "missed"),
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle>All Timesheets</CardTitle>
        <CardDescription>Filter by employee, date range, and status.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 md:grid-cols-4">
          <div>
            <Label>Employee</Label>
            <Select value={userId} onValueChange={setUserId}>
              <SelectTrigger data-testid="select-user"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All employees</SelectItem>
                {users?.map((u) => <SelectItem key={u.id} value={u.id}>{u.name}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
          <div>
            <Label>From</Label>
            <Input type="date" value={from} onChange={(e) => setFrom(e.target.value)} data-testid="input-from" />
          </div>
          <div>
            <Label>To</Label>
            <Input type="date" value={to} onChange={(e) => setTo(e.target.value)} data-testid="input-to" />
          </div>
          <div>
            <Label>Status</Label>
            <Select value={status} onValueChange={setStatus}>
              <SelectTrigger data-testid="select-status"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All</SelectItem>
                <SelectItem value="edited">Edited</SelectItem>
                <SelectItem value="auto_clock_out">Auto clock-out</SelectItem>
                <SelectItem value="missed">Missed clock-out</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        <div className="border rounded-md divide-y">
          {isLoading && <div className="p-3 text-sm text-muted-foreground">Loading...</div>}
          {!isLoading && (!rows || rows.length === 0) && (
            <div className="p-3 text-sm text-muted-foreground">No entries match the filters.</div>
          )}
          {rows?.map((e) => (
            <div key={e.id} className="flex items-center justify-between p-3 text-sm" data-testid={`row-admin-entry-${e.id}`}>
              <div className="flex-1 min-w-0">
                <div className="font-medium">{e.userName}</div>
                <div className="font-mono text-xs">
                  {fmt(e.clockInAt)} → {e.clockOutAt ? fmt(e.clockOutAt) : <span className="text-emerald-600">in progress</span>}
                </div>
                <div className="flex gap-2 mt-1">
                  {e.entryType === "auto_clock_out" && <Badge variant="destructive" className="text-xs">Auto</Badge>}
                  {e.edited && <Badge variant="secondary" className="text-xs">Edited</Badge>}
                  {e.editReason && <span className="text-xs text-muted-foreground italic">"{e.editReason}"</span>}
                </div>
              </div>
              <div className="tabular-nums font-medium">{e.totalHours.toFixed(2)}h</div>
            </div>
          ))}
        </div>
      </CardContent>
    </Card>
  );
}
