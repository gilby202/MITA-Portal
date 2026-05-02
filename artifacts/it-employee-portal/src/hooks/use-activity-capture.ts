import { useEffect, useRef } from "react";
import { toPng } from "html-to-image";
import {
  useGetSession,
  useGetTimeClockStatus,
  useGetMyActivityMonitoringSettings,
  getGetMyActivityMonitoringSettingsQueryKey,
  getGetTimeClockStatusQueryKey,
  customFetch,
} from "@workspace/api-client-react";

const DATA_URL_PREFIX = "data:image/png;base64,";
const THUMB_WIDTH = 240;
const THUMB_QUALITY = 0.7;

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
 * Generate a 240px-wide JPEG preview from the full-resolution PNG so the
 * admin Screenshots tab can render thumbnails without paying the bandwidth
 * cost of the full image. The full PNG remains the source of truth and the
 * lightbox view drops the `?thumb=1` query param to fetch it.
 */
async function generateThumbBlob(fullDataUrl: string): Promise<Blob | null> {
  try {
    const probe = new Image();
    probe.src = fullDataUrl;
    await probe.decode();
    const ratio = probe.naturalHeight / Math.max(probe.naturalWidth, 1);
    const w = Math.min(THUMB_WIDTH, probe.naturalWidth);
    const h = Math.max(1, Math.round(w * ratio));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(probe, 0, 0, w, h);
    return await new Promise<Blob | null>((resolve) =>
      canvas.toBlob((b) => resolve(b), "image/jpeg", THUMB_QUALITY),
    );
  } catch {
    return null;
  }
}

async function uploadBlob(
  blob: Blob,
  filename: string,
  contentType: string,
): Promise<string> {
  const upload = await customFetch<{ uploadURL: string; objectPath: string }>(
    "/api/storage/uploads/request-url",
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: filename, size: blob.size, contentType }),
    },
  );
  const putRes = await fetch(upload.uploadURL, {
    method: "PUT",
    body: blob,
    headers: { "Content-Type": contentType },
  });
  if (!putRes.ok) throw new Error(`Failed to upload ${filename}`);
  return upload.objectPath;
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

/**
 * Sentinel thrown when the capture pipeline detects that the user has clocked
 * out mid-flight. Caught silently by the caller — this is an expected stop,
 * not an error.
 */
class CaptureAbortedError extends Error {
  constructor() {
    super("capture aborted: user is no longer clocked in");
    this.name = "CaptureAbortedError";
  }
}

/**
 * `shouldAbort` is re-checked at every expensive boundary (post-rasterize,
 * post-upload, pre-POST) so that a clock-out racing with this capture never
 * results in: (a) an unwanted POST that the server has to 400 anyway, or
 * (b) wasted bandwidth uploading the thumb after we already know we can't
 * record. The local clock-state ref refreshes on every render, so any
 * react-query cache invalidation triggered by the time-clock widget's
 * clock-out mutation is observed within a single React tick.
 */
async function captureAndUpload(
  routePath: string,
  shouldAbort: () => boolean,
): Promise<void> {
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
  if (shouldAbort()) throw new CaptureAbortedError();
  const blob = dataUrlToBlob(dataUrl);
  const ts = Date.now();
  // customFetch attaches the Clerk bearer + tenant headers automatically;
  // the underlying PUT to GCS uses raw fetch (presigned signature is the
  // auth — bearer header would break it).
  const objectPath = await uploadBlob(blob, `activity-${ts}.png`, "image/png");
  if (shouldAbort()) throw new CaptureAbortedError();
  // Generate + upload a low-bandwidth 240px JPEG so the admin grid can render
  // dozens of previews without each one downloading a multi-MB PNG. Best
  // effort: if it fails, the full image still works (server falls back to
  // serving the full PNG when thumb_object_path is empty).
  let thumbObjectPath: string | undefined;
  const thumbBlob = await generateThumbBlob(dataUrl);
  if (thumbBlob && !shouldAbort()) {
    try {
      thumbObjectPath = await uploadBlob(
        thumbBlob,
        `activity-${ts}-thumb.jpg`,
        "image/jpeg",
      );
    } catch {
      thumbObjectPath = undefined;
    }
  }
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
  // Final pre-POST check: don't attempt to record a screenshot we already
  // know the server will reject (clocked out during upload). Avoids logging
  // a spurious 400 on the server side every time clock-out wins this race.
  if (shouldAbort()) throw new CaptureAbortedError();
  await customFetch("/api/activity-screenshots", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      objectPath,
      thumbObjectPath,
      routePath,
      width,
      height,
      bytes: blob.size,
    }),
  });
}

/**
 * Best-effort recorder for client-side activity events. Used by the capture
 * loop to log when captures were skipped because the tab was hidden. Errors
 * are swallowed — these events are diagnostic, not load-bearing.
 */
async function postActivityEvent(kind: string, detail?: string): Promise<void> {
  try {
    await customFetch("/api/activity-events", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind, detail: detail ?? "" }),
    });
  } catch {
    /* diagnostic — never block the user */
  }
}

/**
 * Mounted once at the app root. Polls the relevant queries (settings, clock
 * status, session) at their natural cadence and on each interval tick decides
 * whether to capture. Returns nothing — this is purely a side-effect hook.
 */
export function useActivityCapture(): void {
  const session = useGetSession();
  const settings = useGetMyActivityMonitoringSettings({
    query: {
      queryKey: getGetMyActivityMonitoringSettingsQueryKey(),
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
    // Predicate guards reused by both the interval tick and the
    // visibilitychange handler. We can't reliably capture when the tab is
    // hidden (html-to-image deopts), so we record an event for the admin
    // timeline and skip the capture this round.
    const isMonitoringActive = (): boolean => {
      const s = latest.current.settings.data;
      const u = latest.current.session.data?.user;
      const c = latest.current.clock.data;
      return Boolean(
        s?.enabled && u?.monitoringAcknowledgedAt && c?.isClockedIn,
      );
    };

    const tick = async () => {
      if (inFlight.current) return;
      if (
        typeof document !== "undefined" &&
        document.visibilityState === "hidden"
      ) {
        // Persist the skipped capture so admins can correlate gaps in the
        // grid with hidden-tab periods. Throttle to one event per interval
        // window via the same localStorage slot used by capture itself.
        if (isMonitoringActive()) {
          const u = latest.current.session.data?.user;
          const s = latest.current.settings.data;
          if (u && s && tryClaimCaptureSlot(`hidden_${u.id}`, s.intervalMinutes * 60 * 1000)) {
            void postActivityEvent("skipped:hidden", window.location.pathname);
          }
        }
        return;
      }
      const s = latest.current.settings.data;
      const u = latest.current.session.data?.user;
      const c = latest.current.clock.data;
      if (!s || !u || !c) return;
      if (!s.enabled) return;
      if (!c.isClockedIn) return;
      const intervalMs = s.intervalMinutes * 60 * 1000;
      // Required behavior (Task #190 review): when a capture cadence would
      // have fired but the user has not yet acknowledged the monitoring
      // banner, record a `skipped:noack` event so admins can see in the
      // timeline that the cadence ran but was held by missing consent. The
      // event itself is gated by the same per-user interval slot so we
      // don't flood the timeline with one event every 30s.
      if (!u.monitoringAcknowledgedAt) {
        if (tryClaimCaptureSlot(`noack_${u.id}`, intervalMs)) {
          void postActivityEvent("skipped:noack", window.location.pathname);
        }
        return;
      }
      if (!tryClaimCaptureSlot(u.id, intervalMs)) return;
      inFlight.current = true;
      // Closure that re-reads the LATEST clock state on every call so the
      // capture pipeline can short-circuit immediately when the user clocks
      // out mid-flight. The widget's clock-out mutation invalidates the
      // time-clock-status query, which propagates here within one React
      // render — so this predicate flips to true with no extra polling.
      const shouldAbort = () => !latest.current.clock.data?.isClockedIn;
      try {
        await captureAndUpload(window.location.pathname, shouldAbort);
      } catch (err) {
        if (err instanceof CaptureAbortedError) {
          // Expected race: user clocked out mid-capture. Nothing to do.
        } else {
          // Silent failure: the user's primary task is what matters. The next
          // interval will try again, and admins still see whatever did land.
          // eslint-disable-next-line no-console
          console.warn("[activity-capture] failed", err);
        }
      } finally {
        inFlight.current = false;
      }
    };

    // Surface tab visibility transitions on the timeline so admins can see
    // exactly when the user was actively viewing the portal versus another
    // tab/window. Each transition fires once per change (browsers debounce
    // visibilitychange themselves) so we don't need our own throttle here.
    const onVisibility = () => {
      if (!isMonitoringActive()) return;
      const kind =
        document.visibilityState === "hidden" ? "tab_hidden" : "tab_visible";
      void postActivityEvent(kind, window.location.pathname);
    };
    document.addEventListener("visibilitychange", onVisibility);

    // Light cadence — the interval gate inside `tick` handles the real timing
    // and lets us react quickly to settings flips without waiting a full
    // intervalMinutes window.
    const handle = window.setInterval(tick, 30_000);
    return () => {
      window.clearInterval(handle);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);
}
