-- Executive Consultation availability policy executive-consultation-v1.
-- Apply after db/live-checkout.sql, as the database owner. Mirrors lib/consultation-policy.mjs.
--
-- America/Chicago: Mon–Thu 09:00–12:00 and 13:00–16:00; Fri 09:00–12:00 and 13:00–15:00;
-- Sat 10:00–12:00; Sun closed. 60-minute appointments, 15-minute buffers, 2-hour minimum
-- notice, rolling 30-day window. Openings are published automatically into
-- consultation_slots; set a slot's status to 'cancelled' to block it for an owner
-- calendar conflict (it is never re-published).
--
-- A checkout hold lasts 35 minutes (Stripe Checkout expires at the same instant). The
-- signed checkout.session.expired event normally releases it. If that event never
-- arrives, the hold stops blocking 5 minutes after expiry; a late payment for a released
-- hold is recorded as 'review' by live_checkout_reconcile, never double-booked.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE ledger_district.consultation_weekly_windows (
  policy text NOT NULL,
  weekday smallint NOT NULL CHECK (weekday BETWEEN 0 AND 6),
  opens smallint NOT NULL,
  closes smallint NOT NULL,
  CHECK (opens >= 0 AND closes <= 1440 AND closes - opens >= 60),
  PRIMARY KEY (policy, weekday, opens)
);
REVOKE ALL ON ledger_district.consultation_weekly_windows FROM PUBLIC, ld_prod_web;
INSERT INTO ledger_district.consultation_weekly_windows (policy, weekday, opens, closes) VALUES
  ('executive-consultation-v1', 1, 540, 720), ('executive-consultation-v1', 1, 780, 960),
  ('executive-consultation-v1', 2, 540, 720), ('executive-consultation-v1', 2, 780, 960),
  ('executive-consultation-v1', 3, 540, 720), ('executive-consultation-v1', 3, 780, 960),
  ('executive-consultation-v1', 4, 540, 720), ('executive-consultation-v1', 4, 780, 960),
  ('executive-consultation-v1', 5, 540, 720), ('executive-consultation-v1', 5, 780, 900),
  ('executive-consultation-v1', 6, 600, 720);

-- Inside policy hours, notice and window (DST-safe: the hour must not straddle a change).
CREATE FUNCTION ledger_district.consultation_slot_offerable(p_starts timestamptz, p_ends timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
  SELECT p_ends = p_starts + interval '1 hour'
    AND p_starts >= now() + interval '2 hours' AND p_starts <= now() + interval '30 days'
    AND (p_ends AT TIME ZONE 'America/Chicago') = (p_starts AT TIME ZONE 'America/Chicago') + interval '1 hour'
    AND EXISTS (
      SELECT 1 FROM ledger_district.consultation_weekly_windows w
      CROSS JOIN LATERAL (SELECT p_starts AT TIME ZONE 'America/Chicago' AS local) l
      WHERE w.policy = 'executive-consultation-v1' AND w.weekday = extract(dow FROM l.local)
        AND extract(hour FROM l.local) * 60 + extract(minute FROM l.local) >= w.opens
        AND extract(hour FROM l.local) * 60 + extract(minute FROM l.local) + 60 <= w.closes
        AND extract(second FROM l.local) = 0)
$$;

-- A held slot whose checkout lapsed more than 5 minutes ago without payment.
CREATE FUNCTION ledger_district.consultation_hold_stale(p_slot uuid)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
  SELECT EXISTS (SELECT 1 FROM ledger_district.live_checkout_orders o WHERE o.slot_id = p_slot)
    AND NOT EXISTS (
      SELECT 1 FROM ledger_district.live_checkout_orders o
      WHERE o.slot_id = p_slot AND (o.state IN ('paid', 'review') OR
        (o.state = 'started' AND o.expires_epoch > floor(extract(epoch FROM now()))::bigint - 300)))
$$;

-- Another booked or live-held appointment within the 15-minute buffer.
CREATE FUNCTION ledger_district.consultation_slot_blocked(p_slot uuid, p_starts timestamptz, p_ends timestamptz)
RETURNS boolean LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1 FROM ledger_district.consultation_slots r
    WHERE r.id <> p_slot
      AND r.starts_at < p_ends + interval '15 minutes' AND r.ends_at + interval '15 minutes' > p_starts
      AND (r.status = 'booked' OR (r.status = 'held' AND NOT ledger_district.consultation_hold_stale(r.id))))
$$;

-- Publish policy openings for the rolling window. Idempotent; never overlaps or
-- re-creates an existing slot of any status.
CREATE FUNCTION ledger_district.consultation_publish_slots()
RETURNS integer LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
DECLARE
  added integer;
  today date := (now() AT TIME ZONE 'America/Chicago')::date;
BEGIN
  PERFORM pg_advisory_xact_lock(69371004);
  INSERT INTO ledger_district.consultation_slots (id, starts_at, ends_at, status)
  SELECT gen_random_uuid(), c.starts, c.starts + interval '1 hour', 'available'
  FROM (
    SELECT (d.day + make_interval(mins => w.opens + k * 75)) AT TIME ZONE 'America/Chicago' AS starts
    FROM generate_series(today::timestamp, (today + 31)::timestamp, interval '1 day') AS d(day)
    JOIN ledger_district.consultation_weekly_windows w
      ON w.policy = 'executive-consultation-v1' AND w.weekday = extract(dow FROM d.day)
    CROSS JOIN generate_series(0, 18) AS k
    WHERE w.opens + k * 75 + 60 <= w.closes
  ) c
  WHERE ledger_district.consultation_slot_offerable(c.starts, c.starts + interval '1 hour')
    AND NOT EXISTS (
      SELECT 1 FROM ledger_district.consultation_slots e
      WHERE e.starts_at < c.starts + interval '75 minutes' AND e.ends_at + interval '15 minutes' > c.starts);
  GET DIAGNOSTICS added = ROW_COUNT;
  RETURN added;
END
$$;

CREATE OR REPLACE FUNCTION ledger_district.live_checkout_slots()
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
BEGIN
  PERFORM ledger_district.consultation_publish_slots();
  RETURN (
    SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.starts_at), '[]'::jsonb)
    FROM (
      SELECT a.id, a.starts_at, a.ends_at
      FROM ledger_district.consultation_slots a
      WHERE (a.status = 'available' OR (a.status = 'held' AND ledger_district.consultation_hold_stale(a.id)))
        AND ledger_district.consultation_slot_offerable(a.starts_at, a.ends_at)
        AND NOT ledger_district.consultation_slot_blocked(a.id, a.starts_at, a.ends_at)
      ORDER BY a.starts_at LIMIT 100
    ) s);
END
$$;

CREATE OR REPLACE FUNCTION ledger_district.live_checkout_start(
  p_id uuid, p_service text, p_name text, p_email text, p_slot uuid, p_ip text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
DECLARE
  prior ledger_district.live_checkout_orders%ROWTYPE;
BEGIN
  IF p_id IS NULL OR p_service IS NULL OR p_service NOT IN ('diagnostic', 'consultation') OR
     (p_service = 'consultation') <> (p_slot IS NOT NULL) OR p_name IS NULL OR
     length(p_name) NOT BETWEEN 1 AND 100 OR p_name ~ '[[:cntrl:]]' OR
     p_email IS NULL OR length(p_email) > 254 OR lower(p_email) <> p_email OR
     p_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' OR
     p_ip IS NULL OR p_ip !~ '^[0-9a-f]{64}$' THEN
    RAISE EXCEPTION 'Invalid checkout input' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_advisory_xact_lock(69371003);
  SELECT * INTO prior FROM ledger_district.live_checkout_orders WHERE id = p_id;
  IF FOUND THEN
    IF (prior.service, prior.name, prior.email, prior.slot_id)
       IS DISTINCT FROM (p_service, p_name, p_email, p_slot) THEN
      RAISE EXCEPTION 'Conflicting checkout retry' USING ERRCODE = '23505';
    END IF;
    RETURN ledger_district.live_checkout_order(p_id);
  END IF;

  IF (SELECT count(*) FROM ledger_district.live_checkout_orders WHERE created_at > now() - interval '1 minute') >= 30 OR
     (SELECT count(*) FROM ledger_district.live_checkout_orders
      WHERE ip_token = p_ip AND created_at > now() - interval '1 hour') >= 6 THEN
    RAISE EXCEPTION 'Checkout rate limit' USING ERRCODE = '54000';
  END IF;

  IF p_slot IS NOT NULL THEN
    -- Retire a lapsed checkout on this slot so the slot can be held again.
    IF ledger_district.consultation_hold_stale(p_slot) THEN
      UPDATE ledger_district.live_checkout_orders SET state = 'expired'
      WHERE slot_id = p_slot AND state = 'started';
      UPDATE ledger_district.consultation_slots SET status = 'available' WHERE id = p_slot AND status = 'held';
    END IF;
    UPDATE ledger_district.consultation_slots available SET status = 'held'
    WHERE available.id = p_slot AND available.status = 'available'
      AND ledger_district.consultation_slot_offerable(available.starts_at, available.ends_at)
      AND NOT ledger_district.consultation_slot_blocked(available.id, available.starts_at, available.ends_at);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Consultation slot unavailable' USING ERRCODE = '23505';
    END IF;
  END IF;

  INSERT INTO ledger_district.live_checkout_orders (id, service, name, email, slot_id, ip_token, expires_epoch)
  VALUES (p_id, p_service, p_name, p_email, p_slot, p_ip, floor(extract(epoch FROM now()))::bigint + 2100);
  RETURN ledger_district.live_checkout_order(p_id);
END
$$;

REVOKE ALL ON FUNCTION
  ledger_district.consultation_slot_offerable(timestamptz, timestamptz),
  ledger_district.consultation_hold_stale(uuid),
  ledger_district.consultation_slot_blocked(uuid, timestamptz, timestamptz),
  ledger_district.consultation_publish_slots()
FROM PUBLIC;
COMMIT;
