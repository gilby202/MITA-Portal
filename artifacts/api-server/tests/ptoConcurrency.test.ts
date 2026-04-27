// Integration test for the per-department advisory lock that protects the
// "max teammates off per day" rule from racing inserts.
//
// We don't try to reach into portal.ts internals — we replay the exact
// pattern the route handlers use:
//
//   BEGIN;
//   SELECT pg_advisory_xact_lock(8421, hashtext($department));
//   <count overlapping pending+approved requests in dept>
//   if (under limit) INSERT
//   COMMIT;
//
// Two concurrent transactions racing on the same department must serialize:
// the second one's count includes the first's freshly-inserted row, so it
// fails the limit check and rolls back. Without the lock, both reads happen
// before either insert and both can pass the check.

import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import { pool } from "@workspace/db";

// Same constant as portal.ts — keep these in sync.
const PTO_DEPT_LOCK_NAMESPACE = 8421;

function uniq(prefix: string): string {
  return `${prefix}_${Date.now()}_${Math.floor(Math.random() * 1e9)}`;
}

const department = uniq("dept");
const userIds: string[] = [];
const insertedPtoIds: string[] = [];
const today = new Date().toISOString().slice(0, 10);
const start = today;
const end = today;

type QueryResult<R> = { rows: R[]; rowCount?: number | null };
type TestTxClient = {
  query<R = unknown>(text: string, values?: ReadonlyArray<unknown>): Promise<QueryResult<R>>;
};

async function withDeptLock<T>(fn: (client: TestTxClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("begin");
    await client.query(
      "select pg_advisory_xact_lock($1::int, hashtext($2)::int)",
      [PTO_DEPT_LOCK_NAMESPACE, department],
    );
    const result = await fn(client);
    await client.query("commit");
    return result;
  } catch (err) {
    await client.query("rollback");
    throw err;
  } finally {
    client.release();
  }
}

async function tryInsertPto(userId: string, maxOverlap: number): Promise<{ inserted: boolean; observedConcurrent: number }> {
  return withDeptLock(async (client) => {
    // Mirror portal.ts findPtoOverlapViolation: count distinct pending+approved
    // teammates other than this user, then add 1 for the new request.
    const overlap = await client.query<{ user_id: string }>(
      `select p.user_id from pto_requests p
         join portal_users u on u.id = p.user_id
        where u.department = $1
          and p.user_id <> $2
          and p.status in ('Pending', 'Approved')
          and p.start_date <= $4::date
          and p.end_date >= $3::date`,
      [department, userId, start, end],
    );
    const distinct = new Set<string>(overlap.rows.map((r) => r.user_id));
    const wouldBe = distinct.size + 1;
    if (wouldBe > maxOverlap) {
      return { inserted: false, observedConcurrent: distinct.size };
    }
    const ptoId = uniq("pto");
    await client.query(
      "insert into pto_requests (id, user_id, type, start_date, end_date, status, notes) values ($1,$2,'PTO',$3,$4,'Pending','')",
      [ptoId, userId, start, end],
    );
    insertedPtoIds.push(ptoId);
    return { inserted: true, observedConcurrent: distinct.size };
  });
}

before(async () => {
  // Ensure DATABASE_URL pointed at a writable DB.
  await pool.query("select 1");
  // Create three users in our isolated department.
  for (let i = 0; i < 3; i++) {
    const id = uniq("u");
    userIds.push(id);
    await pool.query(
      `insert into portal_users (id, name, email, role, department)
       values ($1, $2, $3, 'technician', $4)`,
      [id, `Tester ${i}`, `${id}@example.test`, department],
    );
  }
});

after(async () => {
  if (insertedPtoIds.length > 0) {
    await pool.query("delete from pto_requests where id = any($1::text[])", [insertedPtoIds]);
  }
  if (userIds.length > 0) {
    await pool.query("delete from portal_users where id = any($1::text[])", [userIds]);
  }
});

describe("PTO per-department advisory lock", () => {
  it("serializes concurrent submissions so only the limit number can succeed", async () => {
    const maxOverlap = 2;
    // Three users all submit at the exact same instant.
    const results = await Promise.all([
      tryInsertPto(userIds[0], maxOverlap),
      tryInsertPto(userIds[1], maxOverlap),
      tryInsertPto(userIds[2], maxOverlap),
    ]);
    const accepted = results.filter((r) => r.inserted).length;
    const rejected = results.filter((r) => !r.inserted).length;
    assert.equal(accepted, maxOverlap, `expected exactly ${maxOverlap} accepted, got ${accepted}`);
    assert.equal(rejected, 1, `expected 1 rejected, got ${rejected}`);

    // And the DB reflects exactly that many rows.
    const stored = await pool.query(
      `select count(*)::int as n from pto_requests p
         join portal_users u on u.id = p.user_id
        where u.department = $1
          and p.start_date <= $3::date
          and p.end_date >= $2::date`,
      [department, start, end],
    );
    assert.equal(stored.rows[0].n, maxOverlap);
  });

  it("rejects an additional submission once the day is already full", async () => {
    // One more user attempts to submit; should be rejected because the day is
    // already at the limit from the previous test.
    const extraId = uniq("u_extra");
    userIds.push(extraId);
    await pool.query(
      `insert into portal_users (id, name, email, role, department)
       values ($1, $2, $3, 'technician', $4)`,
      [extraId, `Tester extra`, `${extraId}@example.test`, department],
    );
    const result = await tryInsertPto(extraId, 2);
    assert.equal(result.inserted, false);
  });

  it("blocks an approval that would push the day over the limit", async () => {
    // Set up a fresh isolated department for this scenario so it doesn't
    // interact with the rows the earlier tests inserted.
    const approvalDept = uniq("dept_approve");
    const approvalUserIds: string[] = [];
    const approvalPtoIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = uniq("u_approve");
      approvalUserIds.push(id);
      await pool.query(
        `insert into portal_users (id, name, email, role, department)
         values ($1, $2, $3, 'technician', $4)`,
        [id, `Approver Tester ${i}`, `${id}@example.test`, approvalDept],
      );
    }

    // Pre-seed: two Approved requests already fill the day to maxOverlap=2.
    for (let i = 0; i < 2; i++) {
      const ptoId = uniq("pto_approve_seed");
      approvalPtoIds.push(ptoId);
      await pool.query(
        "insert into pto_requests (id, user_id, type, start_date, end_date, status, notes) values ($1,$2,'PTO',$3,$4,'Approved','')",
        [ptoId, approvalUserIds[i], start, end],
      );
    }
    // A third user has a Pending request for the same day. Approving it
    // would push the day to 3 distinct teammates off — over the limit.
    const pendingId = uniq("pto_approve_pending");
    approvalPtoIds.push(pendingId);
    await pool.query(
      "insert into pto_requests (id, user_id, type, start_date, end_date, status, notes) values ($1,$2,'PTO',$3,$4,'Pending','')",
      [pendingId, approvalUserIds[2], start, end],
    );

    // Mirror the PATCH approve handler: lock by department, re-run the
    // overlap check excluding this request, treat it as "+1 self".
    const maxOverlap = 2;
    const approveResult = await (async () => {
      const client = await pool.connect();
      try {
        await client.query("begin");
        await client.query(
          "select pg_advisory_xact_lock($1::int, hashtext($2)::int)",
          [PTO_DEPT_LOCK_NAMESPACE, approvalDept],
        );
        const overlap = await client.query<{ user_id: string }>(
          `select p.user_id from pto_requests p
             join portal_users u on u.id = p.user_id
            where u.department = $1
              and p.id <> $2
              and p.status in ('Pending', 'Approved')
              and p.start_date <= $4::date
              and p.end_date >= $3::date`,
          [approvalDept, pendingId, start, end],
        );
        const distinct = new Set<string>(overlap.rows.map((r) => r.user_id));
        const wouldBe = distinct.size + 1;
        if (wouldBe > maxOverlap) {
          await client.query("commit");
          return { approved: false, wouldBe };
        }
        await client.query(
          "update pto_requests set status = 'Approved' where id = $1",
          [pendingId],
        );
        await client.query("commit");
        return { approved: true, wouldBe };
      } catch (err) {
        await client.query("rollback");
        throw err;
      } finally {
        client.release();
      }
    })();

    try {
      assert.equal(approveResult.approved, false, "approval should be blocked");
      assert.equal(approveResult.wouldBe, 3);
      // The Pending row must remain Pending — the transaction rolled the
      // approval back rather than partially applying it.
      const after = await pool.query<{ status: string }>(
        "select status from pto_requests where id = $1",
        [pendingId],
      );
      assert.equal(after.rows[0].status, "Pending");
    } finally {
      await pool.query("delete from pto_requests where id = any($1::text[])", [approvalPtoIds]);
      await pool.query("delete from portal_users where id = any($1::text[])", [approvalUserIds]);
    }
  });
});
