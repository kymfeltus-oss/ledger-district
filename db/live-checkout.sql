-- Add live checkout records to the existing Ledger District production schema.
-- Run as the database owner. The website role receives function execution only.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '30s';

CREATE TABLE ledger_district.live_checkout_orders (
  id uuid PRIMARY KEY,
  service text NOT NULL CHECK (service IN ('diagnostic', 'consultation')),
  name text NOT NULL,
  email text NOT NULL,
  slot_id uuid REFERENCES ledger_district.consultation_slots (id),
  ip_token text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_epoch bigint NOT NULL,
  stripe_session text UNIQUE CHECK (stripe_session ~ '^cs_live_[A-Za-z0-9]{8,180}$'),
  payment_id text UNIQUE CHECK (payment_id ~ '^pi_[A-Za-z0-9]{6,150}$'),
  payer_email text,
  state text NOT NULL DEFAULT 'started' CHECK (state IN ('started', 'paid', 'expired', 'review')),
  owner_sent boolean NOT NULL DEFAULT false,
  customer_sent boolean NOT NULL DEFAULT false,
  mail_started_at timestamptz,
  CHECK ((service = 'consultation') = (slot_id IS NOT NULL)),
  CHECK ((state IN ('paid', 'review')) = (payment_id IS NOT NULL))
);
CREATE UNIQUE INDEX live_checkout_one_slot ON ledger_district.live_checkout_orders (slot_id)
  WHERE state IN ('started', 'paid') AND slot_id IS NOT NULL;
CREATE INDEX live_checkout_ip_time ON ledger_district.live_checkout_orders (ip_token, created_at);
CREATE INDEX live_checkout_created_time ON ledger_district.live_checkout_orders (created_at);
REVOKE ALL ON ledger_district.live_checkout_orders FROM PUBLIC, ld_prod_web;

CREATE FUNCTION ledger_district.live_checkout_order(p_id uuid)
RETURNS jsonb LANGUAGE sql STABLE SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
  SELECT jsonb_build_object(
    'id', o.id, 'service', o.service, 'state', o.state, 'name', o.name, 'email', COALESCE(o.payer_email, o.email),
    'expires_epoch', o.expires_epoch, 'stripe_session', o.stripe_session, 'starts_at', s.starts_at,
    'owner_sent', o.owner_sent, 'customer_sent', o.customer_sent
  )
  FROM ledger_district.live_checkout_orders o
  LEFT JOIN ledger_district.consultation_slots s ON s.id = o.slot_id
  WHERE o.id = p_id
$$;

CREATE FUNCTION ledger_district.live_checkout_slots()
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

CREATE FUNCTION ledger_district.live_checkout_start(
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

CREATE FUNCTION ledger_district.live_checkout_bind(p_id uuid, p_session text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
BEGIN
  IF p_session IS NULL OR p_session !~ '^cs_live_[A-Za-z0-9]{8,180}$' THEN RETURN false; END IF;
  UPDATE ledger_district.live_checkout_orders SET stripe_session = p_session
  WHERE id = p_id AND (stripe_session = p_session OR (state = 'started' AND stripe_session IS NULL));
  RETURN FOUND;
END
$$;

CREATE FUNCTION ledger_district.live_checkout_reconcile(
  p_id uuid, p_session text, p_event text, p_type text, p_payment text, p_amount integer, p_payer_email text
)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
DECLARE
  o ledger_district.live_checkout_orders%ROWTYPE;
  lead_ref text;
  booked boolean := false;
  expires boolean := p_type = 'checkout.session.expired';
BEGIN
  IF p_event IS NULL OR p_event !~ '^evt_[A-Za-z0-9]{6,150}$' OR
     p_session IS NULL OR p_session !~ '^cs_live_[A-Za-z0-9]{8,180}$' OR
     p_type IS NULL OR p_type NOT IN ('checkout.session.completed', 'checkout.session.async_payment_succeeded', 'checkout.session.expired') OR
     (expires AND p_payment IS NOT NULL) OR
     (NOT expires AND (p_payment IS NULL OR p_payment !~ '^pi_[A-Za-z0-9]{6,150}$' OR
       p_payer_email IS NULL OR length(p_payer_email) > 254 OR p_payer_email <> lower(p_payer_email) OR
       p_payer_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$')) THEN
    RAISE EXCEPTION 'Invalid Stripe evidence' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO o FROM ledger_district.live_checkout_orders WHERE id = p_id FOR UPDATE;
  IF NOT FOUND OR (o.stripe_session IS NOT NULL AND o.stripe_session <> p_session) OR
     p_amount IS DISTINCT FROM (CASE o.service WHEN 'diagnostic' THEN 9900 WHEN 'consultation' THEN 15000 END) THEN
    RAISE EXCEPTION 'Stripe order evidence does not match' USING ERRCODE = '22023';
  END IF;

  IF expires THEN
    IF o.state = 'started' THEN
      UPDATE ledger_district.live_checkout_orders SET stripe_session = p_session, state = 'expired' WHERE id = p_id;
      UPDATE ledger_district.consultation_slots SET status = 'available' WHERE id = o.slot_id AND status = 'held';
    END IF;
    RETURN ledger_district.live_checkout_order(p_id);
  END IF;

  IF o.state IN ('paid', 'review') THEN
    IF o.payment_id <> p_payment THEN RAISE EXCEPTION 'Another payment is already recorded' USING ERRCODE = '23505'; END IF;
    RETURN ledger_district.live_checkout_order(p_id);
  END IF;

  -- The same transaction records the CRM lead, Stripe evidence, and any appointment.
  PERFORM ledger_district.accept_website_inquiry(
    p_id, o.name, p_payer_email,
    CASE o.service WHEN 'consultation' THEN 'paid' ELSE 'other' END,
    CASE o.service WHEN 'consultation' THEN 'Professional Consultation' ELSE 'Other' END,
    CASE o.service WHEN 'consultation' THEN '/consultation' ELSE '/' END,
    CASE o.service WHEN 'consultation' THEN 'Evaluate a project' ELSE 'Other service inquiry' END,
    NULL, encode(sha256(convert_to('live-payment/' || p_id::text, 'UTF8')), 'hex'), true
  );
  SELECT lead_id INTO STRICT lead_ref FROM ledger_district.inquiry_receipts WHERE id = p_id AND status = 'accepted';
  INSERT INTO ledger_district.invoices (id, lead_id, amount_minor, currency, status)
  VALUES (p_id, lead_ref, p_amount, 'USD', 'issued');
  INSERT INTO ledger_district.payment_events (provider_event_id, provider, live_mode, event_type, invoice_id)
  VALUES (p_event, 'stripe', true, p_type, p_id);
  INSERT INTO ledger_district.verified_payments (id, invoice_id, provider_payment_id, evidence_event_id, amount_minor, currency, verified_at)
  VALUES (p_id, p_id, p_payment, p_event, p_amount, 'USD', now());

  IF o.slot_id IS NOT NULL AND o.state = 'started' THEN
    UPDATE ledger_district.consultation_slots SET status = 'booked'
    WHERE id = o.slot_id AND status = 'held' AND starts_at > now()
      AND ends_at = starts_at + interval '1 hour';
    booked := FOUND;
    IF booked THEN
      INSERT INTO ledger_district.appointments (id, slot_id, lead_id, status)
      VALUES (p_id, o.slot_id, lead_ref, 'confirmed');
    END IF;
  END IF;
  UPDATE ledger_district.live_checkout_orders
  SET stripe_session = p_session, payment_id = p_payment, payer_email = p_payer_email,
      state = CASE WHEN o.service = 'consultation' AND NOT booked THEN 'review' ELSE 'paid' END
  WHERE id = p_id;
  INSERT INTO ledger_district.history (lead_id, at, kind, detail)
  VALUES (lead_ref, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
          'stripe_payment_verified', o.service || ' paid; checkout reference ' || p_id::text);
  RETURN ledger_district.live_checkout_order(p_id);
END
$$;

CREATE FUNCTION ledger_district.live_checkout_begin_mail(p_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
BEGIN
  UPDATE ledger_district.live_checkout_orders SET mail_started_at = COALESCE(mail_started_at, now())
  WHERE id = p_id AND state IN ('paid', 'review') AND
    (owner_sent AND customer_sent OR mail_started_at IS NULL OR mail_started_at > now() - interval '23 hours');
  IF NOT FOUND THEN RETURN NULL; END IF;
  RETURN ledger_district.live_checkout_order(p_id);
END
$$;

CREATE FUNCTION ledger_district.live_checkout_mail_sent(p_id uuid, p_audience text)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog, ledger_district, pg_temp
AS $$
BEGIN
  IF p_audience IS NULL OR p_audience NOT IN ('owner', 'customer') THEN RETURN false; END IF;
  UPDATE ledger_district.live_checkout_orders
  SET owner_sent = owner_sent OR p_audience = 'owner', customer_sent = customer_sent OR p_audience = 'customer'
  WHERE id = p_id AND state IN ('paid', 'review') AND mail_started_at IS NOT NULL;
  RETURN FOUND;
END
$$;

REVOKE ALL ON FUNCTION
  ledger_district.live_checkout_order(uuid), ledger_district.live_checkout_slots(),
  ledger_district.live_checkout_start(uuid,text,text,text,uuid,text),
  ledger_district.live_checkout_bind(uuid,text),
  ledger_district.live_checkout_reconcile(uuid,text,text,text,text,integer,text),
  ledger_district.live_checkout_begin_mail(uuid), ledger_district.live_checkout_mail_sent(uuid,text)
FROM PUBLIC;
GRANT EXECUTE ON FUNCTION
  ledger_district.live_checkout_order(uuid), ledger_district.live_checkout_slots(),
  ledger_district.live_checkout_start(uuid,text,text,text,uuid,text),
  ledger_district.live_checkout_bind(uuid,text),
  ledger_district.live_checkout_reconcile(uuid,text,text,text,text,integer,text),
  ledger_district.live_checkout_begin_mail(uuid), ledger_district.live_checkout_mail_sent(uuid,text)
TO ld_prod_web;
COMMIT;
