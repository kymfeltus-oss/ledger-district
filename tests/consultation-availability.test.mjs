import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { CONSULTATION_POLICY, localToUtc, policySlots } from '../lib/consultation-policy.mjs';

const at = Date.parse;
const fmt = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'long', hour: 'numeric', minute: '2-digit' });
const labels = (slots) => slots.map((s) => fmt.format(new Date(s.start)));

test('weekly hours, 60-minute appointments and 15-minute buffers', () => {
  // Sunday 3 Jan 2027, noon Central -> the following Monday to Sunday.
  const week = policySlots({ now: at('2027-01-03T18:00:00Z') }).filter((s) => s.start < '2027-01-10T06:00:00Z');
  const weekday = (d) => [`${d} 9:00 AM`, `${d} 10:15 AM`, `${d} 1:00 PM`, `${d} 2:15 PM`];
  assert.deepEqual(labels(week), [
    ...weekday('Monday'), ...weekday('Tuesday'), ...weekday('Wednesday'), ...weekday('Thursday'),
    'Friday 9:00 AM', 'Friday 10:15 AM', 'Friday 1:00 PM', 'Saturday 10:00 AM',
  ]);
  for (const s of week) assert.equal(at(s.end) - at(s.start), 3_600_000);
});

test('two-hour notice and rolling 30-day window', () => {
  // Monday 4 Jan 2027 8:30 AM CST: 9:00 and 10:15 are inside the notice period.
  assert.deepEqual(labels(policySlots({ now: at('2027-01-04T14:30:00Z') }).slice(0, 2)), ['Monday 1:00 PM', 'Monday 2:15 PM']);
  const now = at('2027-01-04T15:00:00Z');
  const slots = policySlots({ now });
  assert.ok(slots.every((s) => at(s.start) >= now + 7_200_000 && at(s.start) <= now + 30 * 86_400_000));
  assert.ok(at(slots.at(-1).start) > now + 29 * 86_400_000);
  assert.equal(CONSULTATION_POLICY.windowDays, 30);
});

test('daylight saving time keeps Central wall-clock hours', () => {
  const slots = policySlots({ now: at('2027-03-06T18:00:00Z') }).map((s) => s.start);
  assert.ok(slots.includes('2027-03-08T15:00:00.000Z'), 'Mon 8 Mar 9:00 CST');
  assert.ok(slots.includes('2027-03-15T14:00:00.000Z'), 'Mon 15 Mar 9:00 CDT');
  assert.equal(localToUtc(2027, 3, 14, 150), null, 'skipped 2:30 AM');
  assert.equal(localToUtc(2027, 11, 7, 90), null, 'repeated 1:30 AM');
});

test('busy time within the buffer blocks an opening', () => {
  const now = at('2027-01-03T18:00:00Z');
  const monday = (busy) => labels(policySlots({ now, busy }).filter((s) => s.start.startsWith('2027-01-04')));
  assert.deepEqual(monday([{ start: '2027-01-04T17:20:00Z', end: '2027-01-04T17:25:00Z' }]), ['Monday 9:00 AM', 'Monday 1:00 PM', 'Monday 2:15 PM']);
  assert.deepEqual(monday([{ start: '2027-01-04T15:59:00Z', end: '2027-01-04T16:00:00Z' }]), ['Monday 10:15 AM', 'Monday 1:00 PM', 'Monday 2:15 PM']);
});

async function database(t) {
  const db = new PGlite();
  t.after(() => db.close());
  const sql = (file) => readFile(new URL(file, import.meta.url), 'utf8');
  await db.exec(await sql('./fixtures/checkout-base.sql'));
  await db.exec(await sql('../db/live-checkout.sql'));
  await db.exec(await sql('../db/consultation-availability.sql'));
  const one = async (query, args = []) => (await db.query(query, args)).rows[0];
  return {
    db, one,
    offered: async () => (await one('SELECT ledger_district.live_checkout_slots() AS r')).r,
    start: (id, slot, ip = randomUUID().replaceAll('-', '').padEnd(64, '0')) => one(
      "SELECT ledger_district.live_checkout_start($1, 'consultation', 'Fixture Client', 'client@example.invalid', $2, $3) AS r", [id, slot, ip]),
  };
}

test('Postgres publishes exactly the policy openings', async (t) => {
  const { one, offered } = await database(t);
  const { now } = await one("SELECT (extract(epoch FROM now()) * 1000)::bigint::text AS now");
  const slots = await offered();
  const expected = policySlots({ now: Number(now) }).map((s) => s.start);
  assert.ok(expected.length >= 70, 'about four weeks of openings');
  assert.deepEqual(slots.map((s) => new Date(s.starts_at).toISOString()), expected);
  assert.equal((await one('SELECT ledger_district.consultation_publish_slots() AS n')).n, 0, 'publishing is idempotent');
});

test('Postgres enforces buffers, owner blocks and policy hours', async (t) => {
  const { db, one, offered, start } = await database(t);
  const [a, b] = await offered();
  assert.equal(at(b.starts_at) - at(a.ends_at), 15 * 60_000);

  // Owner calendar conflict: cancel A and record a booked appointment 10 minutes later.
  await db.query("UPDATE ledger_district.consultation_slots SET status = 'cancelled' WHERE id = $1", [a.id]);
  await db.query("INSERT INTO ledger_district.consultation_slots VALUES ($1, $2::timestamptz + interval '10 minutes', $3::timestamptz + interval '10 minutes', 'booked')",
    [randomUUID(), a.starts_at, a.ends_at]);
  const ids = (await offered()).map((s) => s.id);
  assert.ok(!ids.includes(a.id) && !ids.includes(b.id), 'cancelled slot and buffered neighbour withheld');
  await assert.rejects(start(randomUUID(), b.id), /unavailable/);
  assert.equal((await one('SELECT ledger_district.consultation_publish_slots() AS n')).n, 0, 'cancelled time is not re-published');

  // A legacy opening outside policy hours (Sunday 10 AM, 10 days out) is never offered.
  const sunday = randomUUID();
  await db.query(`INSERT INTO ledger_district.consultation_slots
    SELECT $1, s, s + interval '1 hour', 'available' FROM (
      SELECT ((date_trunc('week', now() AT TIME ZONE 'America/Chicago') + interval '13 days 10 hours') AT TIME ZONE 'America/Chicago') AS s) x`, [sunday]);
  assert.ok(!(await offered()).some((s) => s.id === sunday));
  await assert.rejects(start(randomUUID(), sunday), /unavailable/);
});

test('reservation expiry and payment confirmation never double-book', async (t) => {
  const { db, one, offered, start } = await database(t);
  const [slot, next] = await offered();
  const first = randomUUID();
  assert.equal((await start(first, slot.id)).r.state, 'started');
  let ids = (await offered()).map((s) => s.id);
  assert.ok(!ids.includes(slot.id), 'held slot withheld');
  assert.ok(ids.includes(next.id), 'neighbour exactly one buffer away stays open');
  await assert.rejects(start(randomUUID(), slot.id), /unavailable/);

  // Stripe expiry event releases the hold.
  await db.query("SELECT ledger_district.live_checkout_reconcile($1, 'cs_live_expired0001', 'evt_expired0001', 'checkout.session.expired', NULL, 15000, NULL)", [first]);
  assert.ok((await offered()).some((s) => s.id === slot.id), 'released after checkout.session.expired');

  // Hold whose expiry event never arrives: blocks until 5 minutes after expiry.
  const second = randomUUID();
  await start(second, slot.id);
  await db.query("UPDATE ledger_district.live_checkout_orders SET expires_epoch = floor(extract(epoch FROM now()))::bigint - 240 WHERE id = $1", [second]);
  assert.ok(!(await offered()).some((s) => s.id === slot.id), 'still blocked inside grace period');
  await db.query("UPDATE ledger_district.live_checkout_orders SET expires_epoch = floor(extract(epoch FROM now()))::bigint - 301 WHERE id = $1", [second]);
  assert.ok((await offered()).some((s) => s.id === slot.id), 'lapsed hold released');

  const third = randomUUID();
  await start(third, slot.id);
  assert.equal((await one('SELECT state FROM ledger_district.live_checkout_orders WHERE id = $1', [second])).state, 'expired');

  // Late payment for the lapsed checkout goes to review; the new holder is confirmed.
  const late = (await one("SELECT ledger_district.live_checkout_reconcile($1, 'cs_live_late000001', 'evt_late000001', 'checkout.session.completed', 'pi_late000001', 15000, 'late@example.invalid') AS r", [second])).r;
  assert.equal(late.state, 'review');
  const paid = (await one("SELECT ledger_district.live_checkout_reconcile($1, 'cs_live_paid000001', 'evt_paid000001', 'checkout.session.completed', 'pi_paid000001', 15000, 'client@example.invalid') AS r", [third])).r;
  assert.equal(paid.state, 'paid');
  assert.equal((await one('SELECT status FROM ledger_district.consultation_slots WHERE id = $1', [slot.id])).status, 'booked');
  assert.equal((await one("SELECT count(*)::int AS n FROM ledger_district.appointments WHERE slot_id = $1 AND status = 'confirmed'", [slot.id])).n, 1);
  assert.equal((await one("SELECT count(*)::int AS n FROM ledger_district.history WHERE kind = 'stripe_payment_verified'")).n, 2, 'CRM history for both payments');
  assert.ok(!(await offered()).some((s) => s.id === slot.id));
});

test('migration rolls back to the original checkout rules and re-applies cleanly', async (t) => {
  const { db, one, offered } = await database(t);
  const sql = (file) => readFile(new URL(file, import.meta.url), 'utf8');
  const soon = randomUUID();
  await db.query("INSERT INTO ledger_district.consultation_slots VALUES ($1, now() + interval '50 minutes', now() + interval '110 minutes', 'available')", [soon]);
  assert.ok(!(await offered()).some((s) => s.id === soon), 'policy: 50 minutes is inside the 2-hour notice');
  await db.exec(await sql('../db/rollback/consultation-availability.down.sql'));
  assert.equal((await one("SELECT to_regclass('ledger_district.consultation_weekly_windows') AS t")).t, null);
  assert.ok((await offered()).some((s) => s.id === soon), 'original 45-minute notice restored');
  await db.exec(await sql('../db/consultation-availability.sql'));
  assert.ok(!(await offered()).some((s) => s.id === soon), 'policy re-applied');
  await db.exec(await sql('../db/checks/payment-readiness.sql'));
});
