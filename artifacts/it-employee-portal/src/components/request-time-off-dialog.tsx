import { useEffect, useState } from "react";
import {
  useCreatePtoRequest,
  useGetPtoPolicy,
  getListPtoRequestsQueryKey,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { CalendarOff, AlertTriangle } from "lucide-react";

const PTO_TYPES = ["PTO", "Sick", "Unpaid", "Other"] as const;
type PtoType = (typeof PTO_TYPES)[number];

type PolicyError = { message: string; field?: string; code?: string };

function todayIso(): string {
  // Use the viewer's local calendar day so the dialog default and notice math
  // line up with the day they see in the Schedule grid (which renders cells
  // from the browser's local date). Using `toISOString()` here would shift to
  // UTC and pre-fill yesterday for users on negative-UTC offsets near midnight.
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function addDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function RequestTimeOffDialog({
  open,
  onOpenChange,
  trigger,
}: {
  open: boolean;
  onOpenChange: (v: boolean) => void;
  trigger?: React.ReactNode;
}) {
  const create = useCreatePtoRequest();
  const { data: policy } = useGetPtoPolicy();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [type, setType] = useState<PtoType>("PTO");
  const [startDate, setStartDate] = useState<string>(todayIso());
  const [endDate, setEndDate] = useState<string>(todayIso());
  const [notes, setNotes] = useState<string>("");
  const [serverError, setServerError] = useState<PolicyError | null>(null);

  useEffect(() => {
    if (open) {
      // Default start to first valid notice day, end to same day.
      const minStart = policy ? addDays(todayIso(), policy.minNoticeDays) : todayIso();
      setType("PTO");
      setStartDate(minStart);
      setEndDate(minStart);
      setNotes("");
      setServerError(null);
    }
  }, [open, policy?.minNoticeDays]);

  const submit = async () => {
    setServerError(null);
    try {
      await create.mutateAsync({
        data: { type, startDate, endDate, notes, clientToday: todayIso() },
      });
      qc.invalidateQueries({ queryKey: getListPtoRequestsQueryKey() });
      toast({ title: "Time off requested", description: "Your request is pending approval." });
      onOpenChange(false);
    } catch (err: unknown) {
      // ApiError from customFetch puts the parsed JSON body in `.data`.
      const anyErr = err as { data?: PolicyError | null; message?: string };
      const parsed = anyErr?.data && typeof anyErr.data === "object" && "message" in anyErr.data ? anyErr.data : null;
      setServerError(parsed ?? { message: anyErr?.message ?? "Could not submit time off request" });
    }
  };

  const fieldErr = (name: string) => (serverError?.field === name ? serverError : null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {trigger}
      <DialogContent data-testid="dialog-request-time-off">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <CalendarOff className="h-4 w-4" /> Request Time Off
          </DialogTitle>
          <DialogDescription>
            {policy
              ? `Notice ${policy.minNoticeDays}d · max ${policy.maxConsecutiveDays}d per request · max ${policy.maxOverlapPerDay} teammate(s) off per day.`
              : "Pick a date range and submit for approval."}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-3">
          <div>
            <Label htmlFor="pto-type">Type</Label>
            <Select value={type} onValueChange={(v) => setType(v as PtoType)}>
              <SelectTrigger id="pto-type" data-testid="select-pto-type">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PTO_TYPES.map((t) => (
                  <SelectItem key={t} value={t}>{t}</SelectItem>
                ))}
              </SelectContent>
            </Select>
            {fieldErr("type") && (
              <p className="text-xs text-red-600 mt-1" data-testid="error-pto-type">{fieldErr("type")!.message}</p>
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <Label htmlFor="pto-start">Start date</Label>
              <Input
                id="pto-start"
                type="date"
                value={startDate}
                onChange={(e) => {
                  setStartDate(e.target.value);
                  if (e.target.value > endDate) setEndDate(e.target.value);
                }}
                data-testid="input-pto-start"
              />
              {fieldErr("startDate") && (
                <p className="text-xs text-red-600 mt-1" data-testid="error-pto-start">{fieldErr("startDate")!.message}</p>
              )}
            </div>
            <div>
              <Label htmlFor="pto-end">End date</Label>
              <Input
                id="pto-end"
                type="date"
                value={endDate}
                min={startDate}
                onChange={(e) => setEndDate(e.target.value)}
                data-testid="input-pto-end"
              />
              {fieldErr("endDate") && (
                <p className="text-xs text-red-600 mt-1" data-testid="error-pto-end">{fieldErr("endDate")!.message}</p>
              )}
            </div>
          </div>

          <div>
            <Label htmlFor="pto-notes">Notes (optional)</Label>
            <Textarea
              id="pto-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Anything your manager should know"
              data-testid="input-pto-notes"
            />
          </div>

          {serverError && !serverError.field && (
            <div className="flex items-start gap-2 rounded-md border border-red-200 bg-red-50 dark:bg-red-950 dark:border-red-900 p-2 text-sm text-red-800 dark:text-red-100" data-testid="error-pto-general">
              <AlertTriangle className="h-4 w-4 mt-0.5 flex-shrink-0" />
              <span>{serverError.message}</span>
            </div>
          )}

          {policy && policy.blackoutRanges.length > 0 && (
            <div className="text-xs text-muted-foreground border rounded-md p-2">
              <div className="font-medium mb-1">Blackout periods:</div>
              <ul className="list-disc pl-4 space-y-0.5">
                {policy.blackoutRanges.map((r, i) => (
                  <li key={i}>
                    {r.start} – {r.end}: {r.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)} data-testid="button-cancel-pto">
            Cancel
          </Button>
          <Button onClick={submit} disabled={create.isPending} data-testid="button-submit-pto">
            {create.isPending ? "Submitting..." : "Submit request"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
