import { useEffect, useState } from "react";
import {
  useGetPtoPolicy,
  useUpdatePtoPolicy,
  getGetPtoPolicyQueryKey,
  type PtoPolicy,
  type PtoBlackoutRange,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useToast } from "@/hooks/use-toast";
import { Plus, Trash2 } from "lucide-react";
import { useDateFormat } from "@/hooks/use-date-format";

export function PtoPolicyCard() {
  const { fmtDateTime } = useDateFormat();
  const { data: policy, isLoading } = useGetPtoPolicy();
  const update = useUpdatePtoPolicy();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [draft, setDraft] = useState<PtoPolicy | null>(null);

  useEffect(() => {
    if (policy && !draft) setDraft(policy);
  }, [policy, draft]);

  const save = async () => {
    if (!draft) return;
    try {
      await update.mutateAsync({
        data: {
          minNoticeDays: Number(draft.minNoticeDays),
          maxConsecutiveDays: Number(draft.maxConsecutiveDays),
          maxBalanceHours: Number(draft.maxBalanceHours),
          maxOverlapPerDay: Number(draft.maxOverlapPerDay),
          blackoutRanges: draft.blackoutRanges,
        },
      });
      qc.invalidateQueries({ queryKey: getGetPtoPolicyQueryKey() });
      toast({ title: "Policy saved" });
    } catch (err: unknown) {
      const msg = (err as { data?: { message?: string }; body?: { message?: string }; message?: string })?.data?.message
        ?? (err as { body?: { message?: string } })?.body?.message
        ?? (err as { message?: string })?.message
        ?? "Could not save policy";
      toast({ title: "Save failed", description: msg, variant: "destructive" });
    }
  };

  const addBlackout = () => {
    if (!draft) return;
    const today = new Date().toISOString().slice(0, 10);
    setDraft({
      ...draft,
      blackoutRanges: [...draft.blackoutRanges, { start: today, end: today, reason: "" }],
    });
  };

  const updateBlackout = (i: number, patch: Partial<PtoBlackoutRange>) => {
    if (!draft) return;
    const next = draft.blackoutRanges.map((r, idx) => (idx === i ? { ...r, ...patch } : r));
    setDraft({ ...draft, blackoutRanges: next });
  };

  const removeBlackout = (i: number) => {
    if (!draft) return;
    setDraft({ ...draft, blackoutRanges: draft.blackoutRanges.filter((_, idx) => idx !== i) });
  };

  if (isLoading || !draft) return <Card><CardContent className="p-6 text-sm text-muted-foreground">Loading…</CardContent></Card>;

  return (
    <Card data-testid="card-pto-policy">
      <CardHeader>
        <CardTitle>Time Off Policy</CardTitle>
        <CardDescription>
          Rules applied when employees request time off. Saved values take effect immediately.
          {policy?.updatedAt && (
            <span className="block mt-1 text-xs">Last updated {fmtDateTime(policy.updatedAt)}{policy.updatedByName ? ` by ${policy.updatedByName}` : ""}.</span>
          )}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <div>
            <Label htmlFor="min-notice">Minimum notice (days)</Label>
            <Input
              id="min-notice"
              type="number"
              min={0}
              value={draft.minNoticeDays}
              onChange={(e) => setDraft({ ...draft, minNoticeDays: Number(e.target.value) })}
              data-testid="input-min-notice-days"
            />
          </div>
          <div>
            <Label htmlFor="max-consecutive">Max consecutive days per request</Label>
            <Input
              id="max-consecutive"
              type="number"
              min={1}
              value={draft.maxConsecutiveDays}
              onChange={(e) => setDraft({ ...draft, maxConsecutiveDays: Number(e.target.value) })}
              data-testid="input-max-consecutive-days"
            />
          </div>
          <div>
            <Label htmlFor="max-balance">Max PTO balance (hours)</Label>
            <Input
              id="max-balance"
              type="number"
              min={0}
              step={1}
              value={draft.maxBalanceHours}
              onChange={(e) => setDraft({ ...draft, maxBalanceHours: Number(e.target.value) })}
              data-testid="input-max-balance-hours"
            />
          </div>
          <div>
            <Label htmlFor="max-overlap">Max teammates off same day</Label>
            <Input
              id="max-overlap"
              type="number"
              min={1}
              value={draft.maxOverlapPerDay}
              onChange={(e) => setDraft({ ...draft, maxOverlapPerDay: Number(e.target.value) })}
              data-testid="input-max-overlap-per-day"
            />
          </div>
        </div>

        <div>
          <div className="flex items-center justify-between mb-2">
            <Label>Blackout date ranges</Label>
            <Button size="sm" variant="outline" onClick={addBlackout} data-testid="button-add-blackout">
              <Plus className="h-3.5 w-3.5 mr-1" /> Add range
            </Button>
          </div>
          {draft.blackoutRanges.length === 0 ? (
            <p className="text-xs text-muted-foreground">No blackouts configured.</p>
          ) : (
            <div className="space-y-2">
              {draft.blackoutRanges.map((b, i) => (
                <div key={i} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_2fr_auto] gap-2 items-end" data-testid={`row-blackout-${i}`}>
                  <div>
                    <Label className="text-xs">Start</Label>
                    <Input
                      type="date"
                      value={b.start}
                      onChange={(e) => updateBlackout(i, { start: e.target.value })}
                      data-testid={`input-blackout-start-${i}`}
                    />
                  </div>
                  <div>
                    <Label className="text-xs">End</Label>
                    <Input
                      type="date"
                      value={b.end}
                      min={b.start}
                      onChange={(e) => updateBlackout(i, { end: e.target.value })}
                      data-testid={`input-blackout-end-${i}`}
                    />
                  </div>
                  <div>
                    <Label className="text-xs">Reason</Label>
                    <Input
                      value={b.reason}
                      placeholder="e.g. Q4 release freeze"
                      onChange={(e) => updateBlackout(i, { reason: e.target.value })}
                      data-testid={`input-blackout-reason-${i}`}
                    />
                  </div>
                  <Button size="sm" variant="ghost" onClick={() => removeBlackout(i)} data-testid={`button-remove-blackout-${i}`}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="flex justify-end">
          <Button onClick={save} disabled={update.isPending} data-testid="button-save-pto-policy">
            {update.isPending ? "Saving…" : "Save policy"}
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}
