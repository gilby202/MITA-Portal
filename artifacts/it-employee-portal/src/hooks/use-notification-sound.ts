import { useEffect, useRef } from "react";

const STORAGE_KEY = "portalNotificationSoundMuted";

function playChime() {
  try {
    const Ctx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;

    const tones: Array<{ freq: number; start: number; duration: number }> = [
      { freq: 880, start: 0, duration: 0.18 },
      { freq: 1320, start: 0.12, duration: 0.22 },
    ];

    for (const t of tones) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = t.freq;
      gain.gain.setValueAtTime(0, now + t.start);
      gain.gain.linearRampToValueAtTime(0.18, now + t.start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + t.start + t.duration);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + t.start);
      osc.stop(now + t.start + t.duration + 0.05);
    }

    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 700);
  } catch {
    /* ignore — audio is non-critical */
  }
}

export function isNotificationSoundMuted(): boolean {
  try {
    return window.localStorage.getItem(STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function setNotificationSoundMuted(muted: boolean) {
  try {
    if (muted) window.localStorage.setItem(STORAGE_KEY, "1");
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

/**
 * Plays a soft chime whenever the unread notification count goes UP.
 * Skips the very first observation (so we don't chime on initial page load
 * when the count comes back from the server) and respects the user's mute
 * preference stored in localStorage.
 */
export function useNotificationSound(unreadCount: number | undefined) {
  const previous = useRef<number | null>(null);

  useEffect(() => {
    if (typeof unreadCount !== "number") return;
    const prev = previous.current;
    previous.current = unreadCount;
    if (prev === null) return; // first observation — establish baseline only
    if (unreadCount > prev && !isNotificationSoundMuted()) {
      playChime();
    }
  }, [unreadCount]);
}
