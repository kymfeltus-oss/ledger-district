// Executive Consultation availability policy. db/consultation-availability.sql enforces
// the same rules in Postgres; tests check that both produce identical openings.

export const CONSULTATION_POLICY = Object.freeze({
  id: 'executive-consultation-v1',
  timeZone: 'America/Chicago',
  durationMinutes: 60,
  bufferMinutes: 15,
  minNoticeMinutes: 120,
  windowDays: 30,
  // Weekday (0 = Sunday) -> local [open, close) windows, minutes after midnight.
  weekly: Object.freeze({
    0: [],
    1: [[540, 720], [780, 960]],
    2: [[540, 720], [780, 960]],
    3: [[540, 720], [780, 960]],
    4: [[540, 720], [780, 960]],
    5: [[540, 720], [780, 900]],
    6: [[600, 720]],
  }),
});

const MINUTE = 60_000;
const DAY = 86_400_000;

function parts(ms, timeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  return { y: p.year, m: p.month, d: p.day, minute: p.hour * 60 + p.minute, second: p.second };
}

// Local wall time -> UTC ms; null when the wall time is skipped or repeated by DST.
export function localToUtc(y, m, d, minute, timeZone = CONSULTATION_POLICY.timeZone) {
  const wall = Date.UTC(y, m - 1, d, 0, minute);
  const found = new Set();
  for (const probe of [wall - DAY, wall, wall + DAY]) {
    const p = parts(probe, timeZone);
    const t = wall - (Date.UTC(p.y, p.m - 1, p.d, 0, p.minute, p.second) - Math.floor(probe / 1000) * 1000);
    const q = parts(t, timeZone);
    if (q.y === y && q.m === m && q.d === d && q.minute === minute && q.second === 0) found.add(t);
  }
  return found.size === 1 ? [...found][0] : null;
}

// Fixed openings from each window's start, one appointment plus buffer apart, filtered
// by notice, the rolling window and any busy interval within the buffer.
export function policySlots({ now, busy = [], policy = CONSULTATION_POLICY }) {
  const length = policy.durationMinutes * MINUTE, buffer = policy.bufferMinutes * MINUTE;
  const earliest = now + policy.minNoticeMinutes * MINUTE, latest = now + policy.windowDays * DAY;
  const blocked = busy.map((b) => ({ start: Date.parse(b.start), end: Date.parse(b.end) }));
  const today = parts(now, policy.timeZone);
  const slots = [];
  for (let i = 0; i <= policy.windowDays + 1; i++) {
    const date = new Date(Date.UTC(today.y, today.m - 1, today.d + i));
    for (const [open, close] of policy.weekly[date.getUTCDay()]) {
      for (let at = open; at + policy.durationMinutes <= close; at += policy.durationMinutes + policy.bufferMinutes) {
        const start = localToUtc(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate(), at, policy.timeZone);
        if (start === null || parts(start + length, policy.timeZone).minute !== at + policy.durationMinutes) continue;
        if (start < earliest || start > latest || blocked.some((b) => start < b.end + buffer && b.start < start + length + buffer)) continue;
        slots.push({ start: new Date(start).toISOString(), end: new Date(start + length).toISOString() });
      }
    }
  }
  return slots;
}
