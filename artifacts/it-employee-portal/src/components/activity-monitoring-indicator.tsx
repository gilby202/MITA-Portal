import { useState } from "react";
import {
  useGetSession,
  useGetMyActivityMonitoringSettings,
  getGetSessionQueryKey,
  getGetMyActivityMonitoringSettingsQueryKey,
  customFetch,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { Camera } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";

/**
 * Renders both the persistent "monitoring active" indicator badge and the
 * one-time acknowledgement modal that's required before any capture can fire.
 * Both pieces look at the same two queries so they stay in sync, but they're
 * intentionally bundled into a single component so the App.tsx mount site
 * stays a single line.
 */
export function ActivityMonitoringIndicator() {
  const session = useGetSession();
  const settings = useGetMyActivityMonitoringSettings({
    query: {
      queryKey: getGetMyActivityMonitoringSettingsQueryKey(),
      refetchInterval: 60_000,
    },
  });
  const qc = useQueryClient();
  const [submitting, setSubmitting] = useState(false);

  const enabled = settings.data?.enabled === true;
  const user = session.data?.user;
  if (!enabled || !user) return null;

  const acknowledged = Boolean(user.monitoringAcknowledgedAt);
  const intervalMin = settings.data?.intervalMinutes ?? 10;
  const retentionDays = settings.data?.retentionDays ?? 30;

  const handleAcknowledge = async () => {
    setSubmitting(true);
    try {
      // customFetch attaches the Clerk bearer token + tenant headers; raw
      // `fetch` would 401 every time because the browser doesn't carry the
      // auth cookie for this app (Clerk is bearer-only here).
      await customFetch("/api/me/acknowledge-monitoring", { method: "POST" });
      // Refetch session so monitoringAcknowledgedAt flips immediately,
      // unmounting the modal and unblocking the capture hook.
      await qc.invalidateQueries({ queryKey: getGetSessionQueryKey() });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <>
      {/* The persistent badge. Renders inline so the parent (layout header,
          right next to TimeClockWidget) controls placement — that's where the
          spec wants it so the user immediately associates the badge with the
          shift they're on. The data-activity-monitor-ui attribute lets the
          capture hook filter the indicator out of the rendered PNG so the
          screenshot doesn't include this UI redundantly. */}
      <TooltipProvider>
        <Tooltip>
          <TooltipTrigger asChild>
            <div
              data-activity-monitor-ui="true"
              data-testid="activity-monitor-indicator"
              className="flex items-center gap-1.5 rounded-full border border-amber-300 bg-amber-50 px-2.5 py-1 text-xs font-medium text-amber-900"
            >
              <Camera className="h-3.5 w-3.5" />
              <span className="hidden md:inline">
                Activity capture on — every {intervalMin}m
              </span>
              <span className="md:hidden">Capture on</span>
            </div>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-xs">
            While you are clocked in, this portal captures an image of this tab
            every {intervalMin} minutes and stores it for {retentionDays} days
            for administrator review. Captures never include your screen, other
            apps, your camera, or your microphone, and they pause automatically
            when this tab is hidden.
          </TooltipContent>
        </Tooltip>
      </TooltipProvider>

      <Dialog open={!acknowledged} onOpenChange={() => { /* blocking */ }}>
        <DialogContent
          data-testid="activity-monitor-ack-modal"
          className="max-w-md"
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>Activity monitoring is on for this workspace</DialogTitle>
            <DialogDescription className="space-y-3 pt-2 text-left">
              <span className="block">
                Your administrator has enabled activity screenshots. While you are
                clocked in, this portal will capture an image of the page you are
                viewing <strong>every {intervalMin} minutes</strong> and store it
                for <strong>{retentionDays} days</strong> for review.
              </span>
              <span className="block">
                Screenshots come <strong>only from this browser tab</strong>. They
                do not capture your screen, other apps, your camera, or your
                microphone. Captures pause when this tab is hidden and stop
                entirely when you clock out.
              </span>
              <span className="block">
                You must acknowledge this notice before continuing.
              </span>
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              onClick={handleAcknowledge}
              disabled={submitting}
              data-testid="button-acknowledge-monitoring"
            >
              {submitting ? "Saving…" : "I understand, continue"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
