import { useEffect, useRef } from "react";
import { useGetTimeClockSettings } from "@workspace/api-client-react";
import { useLogout } from "./use-logout";

const ACTIVITY_EVENTS = ["mousemove", "mousedown", "keydown", "touchstart", "scroll", "click"] as const;

export function useInactivityLogout() {
  const logout = useLogout();
  const { data: settings } = useGetTimeClockSettings();
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const timeoutMs = (settings?.sessionTimeoutMinutes ?? 30) * 60 * 1000;

  useEffect(() => {
    const reset = () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        logout();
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
