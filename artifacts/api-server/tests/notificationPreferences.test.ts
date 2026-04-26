import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  CATEGORY_META,
  CATEGORY_META_BY_KEY,
  DEFAULT_QUIET_HOURS,
  decideDelivery,
  defaultPreferences,
  isInQuietHours,
  mergePreferences,
  parseHHMM,
  type ChannelPrefs,
  type QuietHours,
} from "../src/lib/notificationPreferences";
import { NOTIFICATION_CATEGORIES } from "../src/lib/notificationsBus";

const ALL_ON: ChannelPrefs = { in_app: true, email: true, push: true };
const ALL_OFF: ChannelPrefs = { in_app: false, email: false, push: false };

describe("notification preferences metadata", () => {
  it("has a meta entry for every category in the closed taxonomy", () => {
    for (const cat of NOTIFICATION_CATEGORIES) {
      assert.ok(CATEGORY_META_BY_KEY[cat], `missing meta for category ${cat}`);
    }
    assert.equal(CATEGORY_META.length, NOTIFICATION_CATEGORIES.length);
  });

  it("declares system as critical and the rest as muteable", () => {
    const critical = CATEGORY_META.filter((m) => m.critical).map((m) => m.key);
    assert.deepEqual(critical, ["system"]);
  });
});

describe("defaultPreferences / mergePreferences", () => {
  it("returns a full matrix matching declared defaults", () => {
    const matrix = defaultPreferences();
    for (const m of CATEGORY_META) {
      assert.deepEqual(matrix[m.key], m.defaults, `defaults differ for ${m.key}`);
    }
  });

  it("overlays stored rows onto defaults", () => {
    const merged = mergePreferences([
      { category: "ticket.assigned", channel: "email", enabled: false },
      { category: "task.assigned", channel: "push", enabled: false },
    ]);
    assert.equal(merged["ticket.assigned"].email, false);
    assert.equal(merged["ticket.assigned"].in_app, true);
    assert.equal(merged["task.assigned"].push, false);
    assert.equal(merged["task.assigned"].email, true);
  });

  it("ignores unknown categories and channels", () => {
    const merged = mergePreferences([
      { category: "bogus.category", channel: "email", enabled: false },
      { category: "ticket.assigned", channel: "carrier_pigeon", enabled: false },
    ]);
    // Defaults preserved.
    assert.deepEqual(merged["ticket.assigned"], CATEGORY_META_BY_KEY["ticket.assigned"].defaults);
  });

  it("forces critical categories on even if a stored row says off", () => {
    const merged = mergePreferences([
      { category: "system", channel: "email", enabled: false },
      { category: "system", channel: "push", enabled: false },
      { category: "system", channel: "in_app", enabled: false },
    ]);
    assert.deepEqual(merged.system, ALL_ON);
  });
});

describe("parseHHMM", () => {
  it("parses valid times", () => {
    assert.equal(parseHHMM("00:00"), 0);
    assert.equal(parseHHMM("08:00"), 480);
    assert.equal(parseHHMM("20:30"), 20 * 60 + 30);
    assert.equal(parseHHMM("23:59"), 23 * 60 + 59);
  });
  it("rejects invalid times", () => {
    assert.equal(parseHHMM("24:00"), null);
    assert.equal(parseHHMM("8:00"), null);
    assert.equal(parseHHMM("garbage"), null);
    assert.equal(parseHHMM(""), null);
  });
});

describe("isInQuietHours", () => {
  const utcAt = (h: number, m = 0) =>
    new Date(Date.UTC(2026, 3, 25, h, m, 0));

  it("is false when disabled", () => {
    assert.equal(isInQuietHours({ ...DEFAULT_QUIET_HOURS, enabled: false }, utcAt(2)), false);
  });

  it("handles a same-day window (09:00–17:00)", () => {
    const q: QuietHours = { enabled: true, start: "09:00", end: "17:00", timezone: "UTC" };
    assert.equal(isInQuietHours(q, utcAt(8, 59)), false);
    assert.equal(isInQuietHours(q, utcAt(9)), true);
    assert.equal(isInQuietHours(q, utcAt(12)), true);
    assert.equal(isInQuietHours(q, utcAt(16, 59)), true);
    assert.equal(isInQuietHours(q, utcAt(17)), false, "end is exclusive");
  });

  it("handles a window that wraps midnight (20:00–08:00)", () => {
    const q: QuietHours = { enabled: true, start: "20:00", end: "08:00", timezone: "UTC" };
    assert.equal(isInQuietHours(q, utcAt(7, 59)), true);
    assert.equal(isInQuietHours(q, utcAt(8)), false);
    assert.equal(isInQuietHours(q, utcAt(12)), false);
    assert.equal(isInQuietHours(q, utcAt(19, 59)), false);
    assert.equal(isInQuietHours(q, utcAt(20)), true);
    assert.equal(isInQuietHours(q, utcAt(23, 30)), true);
  });

  it("respects user's timezone", () => {
    // 04:00 UTC === 21:00 in America/Los_Angeles (PDT). Quiet window
    // 20:00–08:00 local should match.
    const q: QuietHours = { enabled: true, start: "20:00", end: "08:00", timezone: "America/Los_Angeles" };
    assert.equal(isInQuietHours(q, utcAt(4)), true);
    // 18:00 UTC === 11:00 PDT: outside.
    assert.equal(isInQuietHours(q, utcAt(18)), false);
  });
});

describe("decideDelivery gating matrix", () => {
  const noon = new Date(Date.UTC(2026, 3, 25, 12, 0, 0));
  const midnight = new Date(Date.UTC(2026, 3, 25, 23, 0, 0));
  const quietOff: QuietHours = { ...DEFAULT_QUIET_HOURS, enabled: false };
  const quietWrap: QuietHours = { enabled: true, start: "20:00", end: "08:00", timezone: "UTC" };

  it("delivers an in_app channel when category is enabled and not in quiet hours", () => {
    const d = decideDelivery({
      category: "ticket.assigned",
      channel: "in_app",
      prefs: ALL_ON,
      quiet: quietOff,
      now: noon,
    });
    assert.equal(d.action, "deliver");
  });

  it("skips a channel when the user has muted it", () => {
    const d = decideDelivery({
      category: "ticket.commented",
      channel: "email",
      prefs: { in_app: true, email: false, push: true },
      quiet: quietOff,
      now: noon,
    });
    assert.equal(d.action, "skip");
    assert.equal(d.reason, "channel_muted");
  });

  it("skips in_app when user mutes the category entirely", () => {
    const d = decideDelivery({
      category: "ticket.updated",
      channel: "in_app",
      prefs: ALL_OFF,
      quiet: quietOff,
      now: noon,
    });
    assert.equal(d.action, "skip");
  });

  it("forces every channel for critical categories even when muted", () => {
    for (const ch of ["in_app", "email", "push"] as const) {
      const d = decideDelivery({
        category: "system",
        channel: ch,
        prefs: ALL_OFF,
        quiet: quietWrap,
        now: midnight,
      });
      assert.equal(d.action, "deliver", `critical should deliver on ${ch}`);
      assert.equal(d.reason, "critical");
    }
  });

  it("suppresses email and push during quiet hours but lets in_app through", () => {
    const inApp = decideDelivery({
      category: "ticket.assigned",
      channel: "in_app",
      prefs: ALL_ON,
      quiet: quietWrap,
      now: midnight,
    });
    assert.equal(inApp.action, "deliver");

    const email = decideDelivery({
      category: "ticket.assigned",
      channel: "email",
      prefs: ALL_ON,
      quiet: quietWrap,
      now: midnight,
    });
    assert.equal(email.action, "skip");
    assert.equal(email.reason, "quiet_hours");

    const push = decideDelivery({
      category: "ticket.assigned",
      channel: "push",
      prefs: ALL_ON,
      quiet: quietWrap,
      now: midnight,
    });
    assert.equal(push.action, "skip");
    assert.equal(push.reason, "quiet_hours");
  });

  it("delivers email outside quiet hours", () => {
    const d = decideDelivery({
      category: "task.due_soon",
      channel: "email",
      prefs: ALL_ON,
      quiet: quietWrap,
      now: noon,
    });
    assert.equal(d.action, "deliver");
  });

  it("treats unknown category as a skip", () => {
    const d = decideDelivery({
      // @ts-expect-error testing runtime safety
      category: "nope.unknown",
      channel: "email",
      prefs: ALL_ON,
      quiet: quietOff,
      now: noon,
    });
    assert.equal(d.action, "skip");
  });
});
