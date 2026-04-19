import { useEffect, useRef } from "react";
import { useClerk } from "@clerk/react";
import { useGetTimeClockSettings } from "@workspace/api-client-react";

const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "click"] as const;

export function useInactivityLogout() {
  const { signOut } = useClerk();
  const { data: settings } = useGetTimeClockSettings();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timeoutMs = (settings?.sessionTimeoutMinutes ?? 30) * 60 * 1000;

  useEffect(() => {
    const reset = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        signOut();
      }, timeoutMs);
    };

    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, reset, { passive: true }));
    reset();

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, reset));
    };
  }, [timeoutMs, signOut]);
}
