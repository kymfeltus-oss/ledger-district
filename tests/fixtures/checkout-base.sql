CREATE ROLE ld_prod_web;
CREATE SCHEMA ledger_district;
GRANT USAGE ON SCHEMA ledger_district TO ld_prod_web;
SET search_path TO ledger_district, public;

CREATE TABLE leads (id text PRIMARY KEY, email text NOT NULL);
CREATE TABLE inquiry_receipts (id uuid PRIMARY KEY, lead_id text NOT NULL REFERENCES leads, status text NOT NULL);
CREATE TABLE history (lead_id text NOT NULL REFERENCES leads, at text NOT NULL, kind text NOT NULL, detail text NOT NULL);
CREATE TABLE consultation_slots (
  id uuid PRIMARY KEY, starts_at timestamptz NOT NULL UNIQUE, ends_at timestamptz NOT NULL,
  status text NOT NULL CHECK (status IN ('available','held','booked','cancelled'))
);
CREATE TABLE appointments (
  id uuid PRIMARY KEY, slot_id uuid NOT NULL REFERENCES consultation_slots, lead_id text NOT NULL REFERENCES leads, status text NOT NULL
);
CREATE UNIQUE INDEX appointments_one_active_slot ON appointments(slot_id) WHERE status IN ('requested','confirmed');
CREATE TABLE invoices (id uuid PRIMARY KEY, lead_id text NOT NULL REFERENCES leads, amount_minor bigint NOT NULL, currency text, status text);
CREATE TABLE payment_events (provider_event_id text PRIMARY KEY, provider text, live_mode boolean, event_type text, invoice_id uuid REFERENCES invoices);
CREATE TABLE verified_payments (
  id uuid PRIMARY KEY, invoice_id uuid NOT NULL REFERENCES invoices, provider_payment_id text NOT NULL UNIQUE,
  evidence_event_id text NOT NULL UNIQUE REFERENCES payment_events, amount_minor bigint NOT NULL, currency text, verified_at timestamptz
);

CREATE FUNCTION accept_website_inquiry(
  p_id uuid, p_name text, p_email text, p_service text, p_title text, p_path text,
  p_objective text, p_preferred date, p_ip text, p_privacy boolean
)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
BEGIN
  IF p_privacy IS DISTINCT FROM true OR p_ip !~ '^[0-9a-f]{64}$' OR
     (p_service, p_title, p_path, p_objective) NOT IN (
       ('paid','Professional Consultation','/consultation','Evaluate a project'),
       ('other','Other','/','Other service inquiry')
     ) THEN RAISE EXCEPTION 'Invalid CRM contract'; END IF;
  INSERT INTO leads VALUES (p_id::text, p_email);
  INSERT INTO inquiry_receipts VALUES (p_id, p_id::text, 'accepted');
  RETURN p_id;
END
$$;
