import { useEffect, useRef, useCallback } from "react";
import { customFetch } from "@workspace/api-client-react";

const PING_THROTTLE_MS = 60_000;
const EVENTS = ["mousedown", "mousemove", "keydown", "scroll", "touchstart", "click"] as const;

export function useActivityTracker() {
  const lastPingRef = useRef<number>(0);

  const sendPing = useCallback(async () => {
    const now = Date.now();
    if (now - lastPingRef.current < PING_THROTTLE_MS) return;
    lastPingRef.current = now;
    try {
      await customFetch("/api/presence/ping", { method: "POST" });
    } catch {
    }
  }, []);

  useEffect(() => {
    sendPing();

    const handler = () => { sendPing(); };
    EVENTS.forEach(e => window.addEventListener(e, handler, { passive: true }));

    return () => {
      EVENTS.forEach(e => window.removeEventListener(e, handler));
    };
  }, [sendPing]);
}
