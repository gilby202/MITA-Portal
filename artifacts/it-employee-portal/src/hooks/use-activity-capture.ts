import { useEffect, useRef } from "react";
import { toPng } from "html-to-image";
import {
  useGetSession,
  useGetTimeClockStatus,
  useGetActivityMonitoringSettings,
  getGetActivityMonitoringSettingsQueryKey,
  getGetTimeClockStatusQueryKey,
  customFetch,
} from "@workspace/api-client-react";

const DATA_URL_PREFIX = "data:image/png;base64,";

function dataUrlToBlob(dataUrl: string): Blob {
  if (!dataUrl.startsWith(DATA_URL_PREFIX)) {
    throw new Error("Unexpected dataURL prefix from html-to-image");
  }
  const base64 = dataUrl.slice(DATA_URL_PREFIX.length);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type: "image/png" });
}

/**
 * Inter-tab dedup: if the user has the portal open in multiple tabs, we don't
 * want each one capturing on its own schedule. Tabs race-to-write a timestamp
 * to localStorage; whichever tab observes a stale timestamp claims the slot.
 */
function tryClaimCaptureSlot(userId: string, intervalMs: number): boolean {
  const key = `lastActivityCapture_${userId}`;
  let last = 0;
  try {
    const raw = window.localStorage.getItem(key);
    if (raw) last = Number(raw) || 0;
  } catch {
    return false;
  }
  const now = Date.now();
  if (now - last < intervalMs) return false;
  try {
    window.localStorage.setItem(key, String(now));
  } catch {
    return false;
  }
  return true;
}

async function captureAndUpload(routePath: string): Promise<void> {
  const root = document.getElementById("root") ?? document.body;
  const dataUrl = await toPng(root, {
    cacheBust: true,
    pixelRatio: 1,
    skipFonts: true,
    filter: (node) => {
      // Skip the indicator badge so it doesn't appear in the captured image
      // (it's useful UI but ugly and tautological in stored screenshots).
      if (!(node instanceof HTMLElement)) return true;
      return node.getAttribute("data-activity-monitor-ui") !== "true";
    },
  });
  const blob = dataUrlToBlob(dataUrl);
  const filename = `activity-${Date.now()}.png`;
  // customFetch attaches the Clerk bearer + tenant headers automatically;
  // raw fetch would 401 (Clerk is bearer-only in this app — no auth cookie).
  const upload = await customFetch<{ uploadURL: string; objectPath: string }>(
    "/api/storage/uploads/request-url",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: filename, size: blob.size, contentType: "image/png" }),
    },
  );
  const { uploadURL, objectPath } = upload;
  // The PUT goes directly to a presigned GCS URL — DO NOT route this through
  // customFetch, since GCS rejects requests carrying our app's Authorization
  // header (the presigned signature is the auth).
  const putRes = await fetch(uploadURL, {
    method: "PUT",
    body: blob,
    headers: { "Content-Type": "image/png" },
  });
  if (!putRes.ok) throw new Error("Failed to upload screenshot");
  // Best-effort image dimensions — fall back to 0 if decoding fails so the row
  // still gets recorded (the actual bytes are what matter for review).
  let width = 0;
  let height = 0;
  try {
    const probe = new Image();
    probe.src = dataUrl;
    await probe.decode();
    width = probe.naturalWidth;
    height = probe.naturalHeight;
  } catch {
    /* leave at 0 */
  }
  await customFetch("/api/activity-screenshots", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      objectPath,
      routePath,
      width,
      height,
      bytes: blob.size,
    }),
  });
}

/**
 * Mounted once at the app root. Polls the relevant queries (settings, clock
 * status, session) at their natural cadence and on each interval tick decides
 * whether to capture. Returns nothing — this is purely a side-effect hook.
 */
export function useActivityCapture(): void {
  const session = useGetSession();
  const settings = useGetActivityMonitoringSettings({
    query: {
      queryKey: getGetActivityMonitoringSettingsQueryKey(),
      refetchInterval: 60_000,
      refetchOnWindowFocus: true,
    },
  });
  const clock = useGetTimeClockStatus({
    query: {
      queryKey: getGetTimeClockStatusQueryKey(),
      refetchInterval: 30_000,
    },
  });

  // Keep the latest values on a ref so the timer doesn't have to be torn down
  // and recreated every time a query refetches.
  const latest = useRef({ session, settings, clock });
  latest.current = { session, settings, clock };

  const inFlight = useRef(false);

  useEffect(() => {
    const tick = async () => {
      if (inFlight.current) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      const s = latest.current.settings.data;
      const u = latest.current.session.data?.user;
      const c = latest.current.clock.data;
      if (!s || !u || !c) return;
      if (!s.enabled) return;
      if (!u.monitoringAcknowledgedAt) return;
      if (!c.isClockedIn) return;
      const intervalMs = s.intervalMinutes * 60 * 1000;
      if (!tryClaimCaptureSlot(u.id, intervalMs)) return;
      inFlight.current = true;
      try {
        await captureAndUpload(window.location.pathname);
      } catch (err) {
        // Silent failure: the user's primary task is what matters. The next
        // interval will try again, and admins still see whatever did land.
        // eslint-disable-next-line no-console
        console.warn("[activity-capture] failed", err);
      } finally {
        inFlight.current = false;
      }
    };
    // Light cadence — the interval gate inside `tick` handles the real timing
    // and lets us react quickly to settings flips without waiting a full
    // intervalMinutes window.
    const handle = window.setInterval(tick, 30_000);
    return () => window.clearInterval(handle);
  }, []);
}
