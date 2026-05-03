import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  defaultLinkFor,
  filterAnnouncementPushRecipients,
  notificationFromRow,
  resolveAnnouncementPushRoles,
  resolveRecipientIds,
  type Role,
} from "../src/lib/notificationHelpers";
import type { QuietHours } from "../src/lib/notificationPreferences";

describe("defaultLinkFor", () => {
  it("returns null when entity type or id is missing", () => {
    assert.equal(defaultLinkFor(null, "abc"), null);
    assert.equal(defaultLinkFor("ticket", null), null);
    assert.equal(defaultLinkFor(undefined, undefined), null);
    assert.equal(defaultLinkFor("ticket", ""), null);
    assert.equal(defaultLinkFor("", "abc"), null);
  });

  it("links tickets to their detail page", () => {
    assert.equal(defaultLinkFor("ticket", "tk_123"), "/tickets/tk_123");
  });

  it("links clients to their detail page", () => {
    assert.equal(defaultLinkFor("client", "cl_42"), "/clients/cl_42");
  });

  it("links tasks to the tasks list (no per-task page yet)", () => {
    assert.equal(defaultLinkFor("task", "task_1"), "/tasks");
  });

  it("links announcements to the announcements page", () => {
    assert.equal(defaultLinkFor("announcement", "ann_1"), "/announcements");
  });

  it("links assets to the recipient's own filtered list", () => {
    assert.equal(defaultLinkFor("asset", "asset_99"), "/assets?mine=1");
  });

  it("links pto to the pto page", () => {
    assert.equal(defaultLinkFor("pto", "pto_1"), "/pto");
  });

  it("links sops to the sops page", () => {
    assert.equal(defaultLinkFor("sop", "sop_1"), "/sops");
  });

  it("returns null for unknown entity types", () => {
    assert.equal(defaultLinkFor("widget", "w_1"), null);
    assert.equal(defaultLinkFor("invoice", "inv_1"), null);
  });
});

describe("resolveRecipientIds", () => {
  const failingResolver = async (_role: Role): Promise<string[]> => {
    throw new Error("role resolver should not be called");
  };

  it("returns an empty set when no recipients are provided", async () => {
    const ids = await resolveRecipientIds({}, failingResolver);
    assert.deepEqual([...ids], []);
  });

  it("resolves a single userId", async () => {
    const ids = await resolveRecipientIds({ userId: "u_1" }, failingResolver);
    assert.deepEqual([...ids], ["u_1"]);
  });

  it("resolves a list of userIds", async () => {
    const ids = await resolveRecipientIds(
      { userIds: ["u_1", "u_2", "u_3"] },
      failingResolver,
    );
    assert.deepEqual([...ids].sort(), ["u_1", "u_2", "u_3"]);
  });

  it("dedupes duplicates within the userIds list", async () => {
    const ids = await resolveRecipientIds(
      { userIds: ["u_1", "u_1", "u_2"] },
      failingResolver,
    );
    assert.deepEqual([...ids].sort(), ["u_1", "u_2"]);
  });

  it("dedupes between userId and userIds", async () => {
    const ids = await resolveRecipientIds(
      { userId: "u_1", userIds: ["u_1", "u_2"] },
      failingResolver,
    );
    assert.deepEqual([...ids].sort(), ["u_1", "u_2"]);
  });

  it("ignores empty/null entries in userIds", async () => {
    const ids = await resolveRecipientIds(
      { userIds: ["u_1", "", null as unknown as string, "u_2"] },
      failingResolver,
    );
    assert.deepEqual([...ids].sort(), ["u_1", "u_2"]);
  });

  it("resolves recipients by role through the supplied resolver", async () => {
    let receivedRole: Role | null = null;
    const ids = await resolveRecipientIds({ role: "manager" }, async (role) => {
      receivedRole = role;
      return ["mgr_1", "mgr_2"];
    });
    assert.equal(receivedRole, "manager");
    assert.deepEqual([...ids].sort(), ["mgr_1", "mgr_2"]);
  });

  it("does not invoke the role resolver when no role is requested", async () => {
    let called = false;
    const ids = await resolveRecipientIds(
      { userId: "u_1" },
      async (_role) => {
        called = true;
        return [];
      },
    );
    assert.equal(called, false);
    assert.deepEqual([...ids], ["u_1"]);
  });

  it("dedupes a user that matches both userIds and the role lookup", async () => {
    const ids = await resolveRecipientIds(
      { userIds: ["u_1", "u_2"], role: "admin" },
      async (_role) => ["u_2", "u_3"],
    );
    // u_2 appears via both sources but shows up only once.
    assert.deepEqual([...ids].sort(), ["u_1", "u_2", "u_3"]);
  });

  it("dedupes when userId, userIds, and role all overlap", async () => {
    const ids = await resolveRecipientIds(
      { userId: "u_1", userIds: ["u_1", "u_2"], role: "manager" },
      async (_role) => ["u_2", "u_4"],
    );
    assert.deepEqual([...ids].sort(), ["u_1", "u_2", "u_4"]);
  });

  it("filters out empty entries returned by the role resolver", async () => {
    const ids = await resolveRecipientIds(
      { role: "technician" },
      async (_role) => ["u_1", "", "u_2"],
    );
    assert.deepEqual([...ids].sort(), ["u_1", "u_2"]);
  });
});

describe("notificationFromRow", () => {
  it("uses an explicit link when present", () => {
    const out = notificationFromRow({
      id: "n_1",
      title: "T",
      body: "B",
      type: "system",
      category: "system",
      link: "/somewhere",
      entity_type: "ticket",
      entity_id: "tk_1",
      read: false,
      created_at: "2026-04-26T10:00:00.000Z",
    });
    assert.equal(out.link, "/somewhere");
    assert.equal(out.entityType, "ticket");
    assert.equal(out.entityId, "tk_1");
    assert.equal(out.read, false);
    assert.equal(out.createdAt, "2026-04-26T10:00:00.000Z");
  });

  it("falls back to defaultLinkFor when link is missing", () => {
    const out = notificationFromRow({
      id: "n_2",
      title: "T",
      body: "B",
      type: "ticket.assigned",
      category: "ticket.assigned",
      entity_type: "ticket",
      entity_id: "tk_42",
    });
    assert.equal(out.link, "/tickets/tk_42");
  });

  it("defaults missing category to 'system'", () => {
    const out = notificationFromRow({
      id: "n_3",
      title: "T",
      body: "B",
      type: "system",
    });
    assert.equal(out.category, "system");
    assert.equal(out.entityType, null);
    assert.equal(out.entityId, null);
    assert.equal(out.link, null);
    assert.equal(out.read, false);
    // createdAt should be a valid ISO string when no created_at supplied.
    assert.ok(!Number.isNaN(Date.parse(out.createdAt)));
  });
});

describe("resolveAnnouncementPushRoles", () => {
  it("falls back to the audience when push roles are omitted", () => {
    const r = resolveAnnouncementPushRoles(["admin", "manager"], undefined);
    assert.deepEqual(r, { ok: true, roles: ["admin", "manager"] });
  });

  it("falls back to the audience when push roles are an empty array", () => {
    const r = resolveAnnouncementPushRoles(["admin", "manager"], []);
    assert.deepEqual(r, { ok: true, roles: ["admin", "manager"] });
  });

  it("returns an empty list when audience is everyone and no push roles given", () => {
    // Caller treats this as 'all roles'.
    const r = resolveAnnouncementPushRoles([], []);
    assert.deepEqual(r, { ok: true, roles: [] });
  });

  it("accepts push roles that are a strict subset of the audience", () => {
    const r = resolveAnnouncementPushRoles(["admin", "manager", "technician"], ["manager"]);
    assert.deepEqual(r, { ok: true, roles: ["manager"] });
  });

  it("allows any roles when audience is everyone", () => {
    const r = resolveAnnouncementPushRoles([], ["technician", "billing"]);
    assert.deepEqual(r, { ok: true, roles: ["technician", "billing"] });
  });

  it("rejects push roles outside the audience", () => {
    const r = resolveAnnouncementPushRoles(["admin", "manager"], ["technician"]);
    assert.equal(r.ok, false);
    if (!r.ok) {
      assert.match(r.error, /technician/);
    }
  });

  it("dedupes both inputs", () => {
    const r = resolveAnnouncementPushRoles(["admin", "admin", "manager"], ["manager", "manager"]);
    assert.deepEqual(r, { ok: true, roles: ["manager"] });
  });
});

describe("filterAnnouncementPushRecipients", () => {
  // 10:00 UTC, well outside the 20:00–08:00 quiet window used in fixtures.
  const NOON = new Date("2025-01-15T10:00:00Z");
  // 23:00 UTC, inside a 20:00–08:00 quiet window.
  const NIGHT = new Date("2025-01-15T23:00:00Z");
  const QUIET_NIGHT: QuietHours = {
    enabled: true,
    start: "20:00",
    end: "08:00",
    timezone: "UTC",
  };
  const QUIET_OFF: QuietHours = {
    enabled: false,
    start: "20:00",
    end: "08:00",
    timezone: "UTC",
  };

  it("excludes the author from the push fan-out", () => {
    const r = filterAnnouncementPushRecipients({
      candidateIds: ["u-author", "u-tech-1", "u-tech-2"],
      authorId: "u-author",
      mentionedIds: new Set(),
      quietByUser: new Map(),
      now: NOON,
    });
    assert.deepEqual(r.sendIds, ["u-tech-1", "u-tech-2"]);
    assert.deepEqual(r.suppressedIds, []);
  });

  it("excludes any @mentioned users (they get a direct mention push instead)", () => {
    const r = filterAnnouncementPushRecipients({
      candidateIds: ["u-tech-1", "u-tech-2", "u-tech-3"],
      authorId: "u-author",
      mentionedIds: new Set(["u-tech-2"]),
      quietByUser: new Map(),
      now: NOON,
    });
    assert.deepEqual(r.sendIds, ["u-tech-1", "u-tech-3"]);
    assert.deepEqual(r.suppressedIds, []);
  });

  it("suppresses users currently inside their quiet hours window", () => {
    const r = filterAnnouncementPushRecipients({
      candidateIds: ["u-day", "u-night"],
      authorId: "u-author",
      mentionedIds: new Set(),
      quietByUser: new Map<string, QuietHours>([
        ["u-day", QUIET_OFF],
        ["u-night", QUIET_NIGHT],
      ]),
      now: NIGHT,
    });
    assert.deepEqual(r.sendIds, ["u-day"]);
    assert.deepEqual(r.suppressedIds, ["u-night"]);
  });

  it("does not double-count a duplicate candidate id", () => {
    const r = filterAnnouncementPushRecipients({
      candidateIds: ["u-tech-1", "u-tech-1", "u-tech-2"],
      authorId: "u-author",
      mentionedIds: new Set(),
      quietByUser: new Map(),
      now: NOON,
    });
    assert.deepEqual(r.sendIds, ["u-tech-1", "u-tech-2"]);
  });

  it("applies all four filters together (author + mention + quiet + dedup)", () => {
    const r = filterAnnouncementPushRecipients({
      candidateIds: ["u-author", "u-mentioned", "u-quiet", "u-quiet", "u-active"],
      authorId: "u-author",
      mentionedIds: new Set(["u-mentioned"]),
      quietByUser: new Map<string, QuietHours>([["u-quiet", QUIET_NIGHT]]),
      now: NIGHT,
    });
    assert.deepEqual(r.sendIds, ["u-active"]);
    assert.deepEqual(r.suppressedIds, ["u-quiet"]);
  });
});
