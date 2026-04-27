import { Link } from "wouter";
import { AlertTriangle } from "lucide-react";
import {
  useGetMySchedule,
  useGetTimeClockStatus,
  useGetTimeClockSettings,
  getGetTimeClockStatusQueryKey,
} from "@workspace/api-client-react";
const TIME_CLOCK_STATUS_KEY = getGetTimeClockStatusQueryKey();

// Show a warning banner when the user is scheduled to be working right now
// but is not clocked in.
export function ScheduleBanner() {
  const { data: schedule } = useGetMySchedule();
  const { data: status } = useGetTimeClockStatus({ query: { queryKey: TIME_CLOCK_STATUS_KEY, refetchInterval: 60000 } });
  const { data: settings } = useGetTimeClockSettings();

  if (!schedule || !status || !settings?.bannerEnabled) return null;
  if (status.isClockedIn || !schedule.active) return null;

  const now = new Date();
  const dow = now.getDay(); // 0=Sun
  if (!schedule.daysOfWeek.includes(dow)) return null;

  const [sh, sm] = schedule.startTime.split(":").map(Number);
  const [eh, em] = schedule.endTime.split(":").map(Number);
  const start = new Date(now);
  start.setHours(sh, sm, 0, 0);
  const end = new Date(now);
  end.setHours(eh, em, 0, 0);
  if (now < start || now > end) return null;

  return (
    <div
      className="flex items-center gap-3 px-4 py-2 bg-amber-50 dark:bg-amber-950 border-b border-amber-200 dark:border-amber-900 text-amber-900 dark:text-amber-100"
      data-testid="banner-schedule-reminder"
    >
      <AlertTriangle className="h-4 w-4 flex-shrink-0" />
      <p className="text-sm flex-1">{settings.bannerText}</p>
      <Link href="/schedule" className="text-sm font-medium underline hover:no-underline" data-testid="link-banner-view-schedule">
        View schedule
      </Link>
    </div>
  );
}
