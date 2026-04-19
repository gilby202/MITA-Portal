import { useEffect, useRef, useState } from "react";
import {
  useGetTimeClockStatus,
  useGetTimeClockSettings,
  useAutoClockOut,
  getGetTimeClockStatusQueryKey,
} from "@workspace/api-client-react";
const TIME_CLOCK_STATUS_KEY = getGetTimeClockStatusQueryKey();
import { useQueryClient } from "@tanstack/react-query";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { ShieldAlert } from "lucide-react";

// Activity check while clocked in. Triggers every `intervalMinutes` minutes;
// user has `responseSeconds` to confirm; if not and `autoClockOutOnFail` is on,
// we call /time-clock/auto-clock-out and surface a toast.
export function ActivityCheckModal() {
  const { data: status } = useGetTimeClockStatus({ query: { queryKey: TIME_CLOCK_STATUS_KEY, refetchInterval: 30000 } });
  const { data: settings } = useGetTimeClockSettings();
  const autoOut = useAutoClockOut();
  const qc = useQueryClient();
  const { toast } = useToast();

  const [open, setOpen] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(0);
  const promptedAtRef = useRef<number | null>(null);
  const intervalIdRef = useRef<number | null>(null);
  const countdownIdRef = useRef<number | null>(null);

  // Schedule the next prompt while clocked in.
  useEffect(() => {
    const enabled = settings?.activityChecksEnabled;
    if (!status?.isClockedIn || !enabled) {
      if (intervalIdRef.current) window.clearInterval(intervalIdRef.current);
      intervalIdRef.current = null;
      setOpen(false);
      return;
    }
    const ms = Math.max(1, settings.intervalMinutes) * 60 * 1000;
    intervalIdRef.current = window.setInterval(() => {
      promptedAtRef.current = Date.now();
      setSecondsLeft(Math.max(5, settings.responseSeconds));
      setOpen(true);
    }, ms);
    return () => {
      if (intervalIdRef.current) window.clearInterval(intervalIdRef.current);
    };
  }, [status?.isClockedIn, settings?.activityChecksEnabled, settings?.intervalMinutes, settings?.responseSeconds]);

  // Countdown when prompt is open.
  useEffect(() => {
    if (!open) {
      if (countdownIdRef.current) window.clearInterval(countdownIdRef.current);
      countdownIdRef.current = null;
      return;
    }
    countdownIdRef.current = window.setInterval(() => {
      setSecondsLeft((s) => {
        if (s <= 1) {
          window.clearInterval(countdownIdRef.current!);
          handleMissed();
          return 0;
        }
        return s - 1;
      });
    }, 1000);
    return () => {
      if (countdownIdRef.current) window.clearInterval(countdownIdRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const handleConfirm = () => {
    setOpen(false);
    toast({ title: "Activity confirmed", description: "Shift continues." });
  };

  const handleMissed = async () => {
    setOpen(false);
    if (settings?.autoClockOutOnFail) {
      try {
        await autoOut.mutateAsync({ data: { reason: "Activity check failed" } });
        qc.invalidateQueries({ queryKey: getGetTimeClockStatusQueryKey() });
        toast({
          title: "Auto clocked out",
          description: "We didn't get a response to the activity check, so your shift was ended.",
          variant: "destructive",
        });
      } catch {
        toast({ title: "Auto clock-out failed", variant: "destructive" });
      }
    } else {
      toast({ title: "Activity check missed", description: "Please confirm next time.", variant: "destructive" });
    }
  };

  return (
    <Dialog open={open} onOpenChange={(v) => !v && handleConfirm()}>
      <DialogContent data-testid="dialog-activity-check">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <ShieldAlert className="h-5 w-5 text-amber-500" /> Activity check
          </DialogTitle>
          <DialogDescription>
            {settings?.promptText ?? "Are you still working? Please confirm you're active."}
          </DialogDescription>
        </DialogHeader>
        <div className="text-center py-4">
          <div className="text-4xl font-mono tabular-nums" data-testid="text-countdown">
            {secondsLeft}s
          </div>
          <div className="text-sm text-muted-foreground mt-1">
            {settings?.autoClockOutOnFail
              ? "If you don't respond, you'll be automatically clocked out."
              : "If you don't respond, this check will be marked missed."}
          </div>
        </div>
        <DialogFooter>
          <Button onClick={handleConfirm} className="w-full" data-testid="button-confirm-active">
            I'm still working
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
