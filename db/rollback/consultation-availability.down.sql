-- Roll back db/consultation-availability.sql. Restores the live_checkout_slots and
-- live_checkout_start definitions from db/live-checkout.sql verbatim and drops the policy objects.
-- Published slots stay in consultation_slots (they may be held or booked); review them before reuse.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE OR REPLACE FUNCTION ledger_district.live_checkout_slots()
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
  SELECT COALESCE(jsonb_agg(to_jsonb(s) ORDER BY s.starts_at), '[]'::jsonb)
  FROM (
    SELECT available.id, available.starts_at, available.ends_at
    FROM ledger_district.consultation_slots available
    WHERE available.status = 'available' AND available.ends_at = available.starts_at + interval '1 hour'
      AND available.starts_at >= now() + interval '45 minutes' AND available.starts_at < now() + interval '14 days'
      AND NOT EXISTS (
        SELECT 1 FROM ledger_district.consultation_slots reserved
        WHERE reserved.status IN ('held', 'booked') AND reserved.starts_at < available.ends_at
          AND reserved.ends_at > available.starts_at
      )
    ORDER BY available.starts_at LIMIT 100
  ) s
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
    UPDATE ledger_district.consultation_slots available SET status = 'held'
    WHERE available.id = p_slot AND available.status = 'available'
      AND available.ends_at = available.starts_at + interval '1 hour'
      AND available.starts_at >= now() + interval '45 minutes' AND available.starts_at < now() + interval '14 days'
      AND NOT EXISTS (
        SELECT 1 FROM ledger_district.consultation_slots reserved
        WHERE reserved.status IN ('held', 'booked') AND reserved.starts_at < available.ends_at
          AND reserved.ends_at > available.starts_at
      );
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Consultation slot unavailable' USING ERRCODE = '23505';
    END IF;
  END IF;

  INSERT INTO ledger_district.live_checkout_orders (id, service, name, email, slot_id, ip_token, expires_epoch)
  VALUES (p_id, p_service, p_name, p_email, p_slot, p_ip, floor(extract(epoch FROM now()))::bigint + 2100);
  RETURN ledger_district.live_checkout_order(p_id);
END
$$;

DROP FUNCTION ledger_district.consultation_publish_slots();
DROP FUNCTION ledger_district.consultation_slot_blocked(uuid, timestamptz, timestamptz);
DROP FUNCTION ledger_district.consultation_hold_stale(uuid);
DROP FUNCTION ledger_district.consultation_slot_offerable(timestamptz, timestamptz);
DROP TABLE ledger_district.consultation_weekly_windows;
COMMIT;
