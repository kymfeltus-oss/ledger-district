-- Ledger District platform: command centers, onboarding, Compliance360, marketing pipeline.
-- Apply as the database owner after db/live-checkout.sql. Rollback: db/rollback/platform.down.sql.
--
-- Reconciliation with the package's reference/ledger_district_onboarding_schema.sql:
--   organization -> platform_tenants; member -> platform_members (named people, one role each);
--   engagement + profile_revision + legal_gate + access_grant + finding + change_order + close_period
--   + close_approval -> platform_engagements.doc (current) and platform_engagement_revisions (every
--   prior version, append-only); assignment -> platform_assignments; work_task -> platform_tasks;
--   audit_event -> platform_audit (hash chained, append-only); outbox -> platform_outbox.
--   Prospects are outreach targets only; inbound leads stay in the existing CRM (ledger_district.leads).
--
-- Access model. The website connects as ld_platform_web (NOLOGIN here; the database owner gives it
-- a password in Neon). It never reads members or sessions directly. Each request runs in one
-- transaction that sets ld.session to the SHA-256 of the session cookie; every policy derives the
-- actor from that hash, so a request cannot claim another identity or tenant. Sessions exist only
-- after password and TOTP verification. Tenant tables use FORCE ROW LEVEL SECURITY.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ld_platform_web') THEN CREATE ROLE ld_platform_web NOLOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA ledger_district TO ld_platform_web;

CREATE TABLE ledger_district.platform_tenants (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ledger_district.platform_members (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (email = lower(email) AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$' AND length(email) <= 254),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  role text NOT NULL CHECK (role IN ('owner', 'preparer', 'reviewer', 'approver', 'client')),
  tenant_id uuid REFERENCES ledger_district.platform_tenants (id),
  status text NOT NULL DEFAULT 'invited' CHECK (status IN ('invited', 'active', 'disabled')),
  password_hash text CHECK (password_hash IS NULL OR password_hash LIKE 'scrypt$%'),
  mfa_secret text,
  mfa_last_step bigint NOT NULL DEFAULT 0,
  invite_hash text UNIQUE CHECK (invite_hash IS NULL OR invite_hash ~ '^[0-9a-f]{64}$'),
  invite_expires timestamptz,
  failed_logins integer NOT NULL DEFAULT 0,
  locked_until timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((role = 'client') = (tenant_id IS NOT NULL)),
  CHECK (status <> 'active' OR (password_hash IS NOT NULL AND mfa_secret IS NOT NULL))
);

CREATE TABLE ledger_district.platform_sessions (
  id_hash text PRIMARY KEY CHECK (id_hash ~ '^[0-9a-f]{64}$'),
  member_id uuid NOT NULL REFERENCES ledger_district.platform_members (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL,
  mfa_at timestamptz,
  revoked_at timestamptz
);
CREATE INDEX platform_sessions_member ON ledger_district.platform_sessions (member_id) WHERE revoked_at IS NULL;

CREATE TABLE ledger_district.platform_engagements (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES ledger_district.platform_tenants (id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 160),
  status text NOT NULL CHECK (status IN ('draft', 'active', 'blocked')),
  doc jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (id, tenant_id)
);

CREATE TABLE ledger_district.platform_engagement_revisions (
  engagement_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  revision integer NOT NULL,
  op text NOT NULL,
  actor uuid NOT NULL,
  doc jsonb NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (engagement_id, revision),
  FOREIGN KEY (engagement_id, tenant_id) REFERENCES ledger_district.platform_engagements (id, tenant_id)
);

CREATE TABLE ledger_district.platform_assignments (
  engagement_id uuid NOT NULL REFERENCES ledger_district.platform_engagements (id),
  member_id uuid NOT NULL REFERENCES ledger_district.platform_members (id),
  assigned_by uuid NOT NULL,
  at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (engagement_id, member_id)
);

CREATE TABLE ledger_district.platform_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  engagement_id uuid NOT NULL,
  tenant_id uuid NOT NULL,
  key text NOT NULL CHECK (length(key) <= 200),
  title text NOT NULL CHECK (length(title) <= 300),
  role text NOT NULL CHECK (role IN ('owner', 'preparer', 'reviewer', 'approver')),
  due date NOT NULL,
  state text NOT NULL CHECK (state IN ('open', 'done', 'withdrawn')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (engagement_id, key),
  FOREIGN KEY (engagement_id, tenant_id) REFERENCES ledger_district.platform_engagements (id, tenant_id)
);

CREATE TABLE ledger_district.platform_campaigns (
  id uuid PRIMARY KEY,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  kind text NOT NULL CHECK (kind IN ('ma', 'integration', 'revenue', 'close')),
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 60),
  link text NOT NULL CHECK (link LIKE 'https://www.ledgerdistrict.com/readiness-check?%'),
  copy text NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ledger_district.platform_prospects (
  id uuid PRIMARY KEY,
  company text NOT NULL CHECK (length(company) BETWEEN 1 AND 160),
  email text NOT NULL UNIQUE CHECK (email = lower(email) AND length(email) <= 254),
  source text NOT NULL CHECK (length(source) BETWEEN 1 AND 160),
  campaign_id uuid REFERENCES ledger_district.platform_campaigns (id),
  stage text NOT NULL CHECK (stage IN ('new', 'contacted', 'qualified', 'proposal', 'won', 'lost', 'suppressed')),
  permission text NOT NULL CHECK (permission IN ('not_reviewed', 'consent_recorded', 'business_outreach_reviewed')),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE ledger_district.platform_suppression (
  email text PRIMARY KEY CHECK (email = lower(email)),
  by_member uuid NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);

-- Internal notifications to the owner. Nothing here is delivered automatically.
CREATE TABLE ledger_district.platform_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (length(kind) <= 60),
  subject text NOT NULL CHECK (length(subject) <= 200),
  body text NOT NULL CHECK (length(body) <= 4000),
  dedupe_key text NOT NULL UNIQUE CHECK (length(dedupe_key) <= 200),
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'reviewed', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_by uuid,
  decided_at timestamptz
);

CREATE TABLE ledger_district.platform_audit (
  seq bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor uuid,
  op text NOT NULL CHECK (length(op) <= 60),
  target text CHECK (length(target) <= 200),
  prev_hash text NOT NULL,
  hash text NOT NULL UNIQUE
);
CREATE FUNCTION ledger_district.platform_audit_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'platform_audit is append-only' USING ERRCODE = '42501'; END $$;
CREATE TRIGGER platform_audit_no_update BEFORE UPDATE OR DELETE ON ledger_district.platform_audit
  FOR EACH ROW EXECUTE FUNCTION ledger_district.platform_audit_immutable();
CREATE TRIGGER platform_audit_no_truncate BEFORE TRUNCATE ON ledger_district.platform_audit
  FOR EACH STATEMENT EXECUTE FUNCTION ledger_district.platform_audit_immutable();
CREATE TRIGGER platform_revisions_no_update BEFORE UPDATE OR DELETE ON ledger_district.platform_engagement_revisions
  FOR EACH ROW EXECUTE FUNCTION ledger_district.platform_audit_immutable();

-- ---------- actor helpers ----------
CREATE FUNCTION ledger_district.platform_actor() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT m.id FROM ledger_district.platform_sessions s JOIN ledger_district.platform_members m ON m.id = s.member_id
  WHERE s.id_hash = nullif(current_setting('ld.session', true), '') AND s.revoked_at IS NULL AND s.expires_at > now()
    AND s.mfa_at IS NOT NULL AND m.status = 'active'
$$;
CREATE FUNCTION ledger_district.platform_actor_role() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT role FROM ledger_district.platform_members WHERE id = ledger_district.platform_actor()
$$;
CREATE FUNCTION ledger_district.platform_actor_tenant() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT tenant_id FROM ledger_district.platform_members WHERE id = ledger_district.platform_actor()
$$;
CREATE FUNCTION ledger_district.platform_is_owner() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT coalesce(ledger_district.platform_actor_role() = 'owner', false)
$$;
CREATE FUNCTION ledger_district.platform_is_staff() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT coalesce(ledger_district.platform_actor_role() IN ('owner', 'preparer', 'reviewer', 'approver'), false)
$$;
CREATE FUNCTION ledger_district.platform_recent_mfa() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM ledger_district.platform_sessions s
    WHERE s.id_hash = nullif(current_setting('ld.session', true), '') AND s.revoked_at IS NULL
      AND s.mfa_at > now() - interval '15 minutes' AND ledger_district.platform_actor() IS NOT NULL)
$$;
CREATE FUNCTION ledger_district.platform_assigned(p_engagement uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT EXISTS (SELECT 1 FROM ledger_district.platform_assignments a
    WHERE a.engagement_id = p_engagement AND a.member_id = ledger_district.platform_actor())
$$;
-- Owner: whole portfolio. Staff: assigned engagements. Client: assigned engagements of own tenant.
CREATE FUNCTION ledger_district.platform_can_see(p_engagement uuid, p_tenant uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT ledger_district.platform_is_owner() OR (ledger_district.platform_assigned(p_engagement) AND
    (ledger_district.platform_is_staff() OR p_tenant = ledger_district.platform_actor_tenant()))
$$;

CREATE FUNCTION ledger_district.platform_audit_write(p_actor uuid, p_op text, p_target text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE prev text; at_ts timestamptz := clock_timestamp();
BEGIN
  PERFORM pg_advisory_xact_lock(69371101);
  SELECT hash INTO prev FROM ledger_district.platform_audit ORDER BY seq DESC LIMIT 1;
  prev := coalesce(prev, 'GENESIS');
  INSERT INTO ledger_district.platform_audit (at, actor, op, target, prev_hash, hash)
  VALUES (at_ts, p_actor, p_op, p_target, prev,
          encode(sha256(convert_to(concat_ws('|', prev, at_ts::text, coalesce(p_actor::text, '-'), p_op, coalesce(p_target, '-')), 'UTF8')), 'hex'));
END $$;
CREATE FUNCTION ledger_district.platform_audit_append(p_op text, p_target text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
BEGIN
  IF ledger_district.platform_actor() IS NULL THEN RAISE EXCEPTION 'Sign in to continue' USING ERRCODE = '42501'; END IF;
  IF p_op !~ '^[a-z]+(\.[a-z]+)?$' THEN RAISE EXCEPTION 'Invalid audit operation' USING ERRCODE = '22023'; END IF;
  PERFORM ledger_district.platform_audit_write(ledger_district.platform_actor(), p_op, p_target);
END $$;

-- ---------- authentication (callable before a session exists) ----------
CREATE FUNCTION ledger_district.platform_login_lookup(p_email text)
RETURNS TABLE (member_id uuid, password_hash text, locked boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT id, password_hash, coalesce(locked_until > now(), false) FROM ledger_district.platform_members
  WHERE email = lower(p_email) AND status = 'active'
$$;

-- Records the password result. On success opens a 5-minute session that is not yet usable:
-- platform_actor() ignores it until TOTP verification completes.
CREATE FUNCTION ledger_district.platform_login_result(p_member uuid, p_ok boolean, p_pending text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE m ledger_district.platform_members%ROWTYPE;
BEGIN
  SELECT * INTO m FROM ledger_district.platform_members WHERE id = p_member AND status = 'active' FOR UPDATE;
  IF NOT FOUND OR m.locked_until > now() THEN RETURN false; END IF;
  IF NOT p_ok THEN
    UPDATE ledger_district.platform_members SET failed_logins = failed_logins + 1,
      locked_until = CASE WHEN failed_logins + 1 >= 5 THEN now() + interval '15 minutes' ELSE locked_until END
    WHERE id = p_member;
    PERFORM ledger_district.platform_audit_write(p_member, 'auth.failure', NULL);
    RETURN false;
  END IF;
  UPDATE ledger_district.platform_members SET failed_logins = 0, locked_until = NULL WHERE id = p_member;
  INSERT INTO ledger_district.platform_sessions (id_hash, member_id, expires_at) VALUES (p_pending, p_member, now() + interval '5 minutes');
  RETURN true;
END $$;

CREATE FUNCTION ledger_district.platform_mfa_material(p_pending text)
RETURNS TABLE (member_id uuid, email text, mfa_secret text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT m.id, m.email, m.mfa_secret FROM ledger_district.platform_sessions s JOIN ledger_district.platform_members m ON m.id = s.member_id
  WHERE s.id_hash = p_pending AND s.mfa_at IS NULL AND s.revoked_at IS NULL AND s.expires_at > now() AND m.status = 'active'
$$;

-- Accepts a verified TOTP step once (replay-protected) and replaces the pending session with a new one.
CREATE FUNCTION ledger_district.platform_mfa_complete(p_pending text, p_session text, p_step bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE s ledger_district.platform_sessions%ROWTYPE;
BEGIN
  SELECT * INTO s FROM ledger_district.platform_sessions WHERE id_hash = p_pending AND mfa_at IS NULL AND revoked_at IS NULL AND expires_at > now() FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE ledger_district.platform_members SET mfa_last_step = p_step WHERE id = s.member_id AND status = 'active' AND mfa_last_step < p_step;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE ledger_district.platform_sessions SET revoked_at = now() WHERE id_hash = p_pending;
  INSERT INTO ledger_district.platform_sessions (id_hash, member_id, expires_at, mfa_at) VALUES (p_session, s.member_id, now() + interval '8 hours', now());
  PERFORM ledger_district.platform_audit_write(s.member_id, 'auth.login', NULL);
  RETURN true;
END $$;

CREATE FUNCTION ledger_district.platform_reverify_material() RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT mfa_secret FROM ledger_district.platform_members WHERE id = ledger_district.platform_actor()
$$;
CREATE FUNCTION ledger_district.platform_reverify(p_step bigint) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE me uuid := ledger_district.platform_actor();
BEGIN
  IF me IS NULL THEN RETURN false; END IF;
  UPDATE ledger_district.platform_members SET mfa_last_step = p_step WHERE id = me AND mfa_last_step < p_step;
  IF NOT FOUND THEN RETURN false; END IF;
  UPDATE ledger_district.platform_sessions SET mfa_at = now() WHERE id_hash = current_setting('ld.session', true);
  PERFORM ledger_district.platform_audit_write(me, 'auth.reverify', NULL);
  RETURN true;
END $$;

CREATE FUNCTION ledger_district.platform_logout() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE me uuid := ledger_district.platform_actor();
BEGIN
  UPDATE ledger_district.platform_sessions SET revoked_at = now() WHERE id_hash = current_setting('ld.session', true) AND revoked_at IS NULL;
  IF me IS NOT NULL THEN PERFORM ledger_district.platform_audit_write(me, 'auth.logout', NULL); END IF;
END $$;

CREATE FUNCTION ledger_district.platform_invite_material(p_invite text)
RETURNS TABLE (member_id uuid, email text, name text, mfa_secret text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT id, email, name, mfa_secret FROM ledger_district.platform_members
  WHERE invite_hash = p_invite AND status = 'invited' AND invite_expires > now()
$$;
-- Step 1 of activation: set password and a not-yet-confirmed TOTP seed.
CREATE FUNCTION ledger_district.platform_invite_accept(p_invite text, p_password_hash text, p_secret text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
BEGIN
  UPDATE ledger_district.platform_members SET password_hash = p_password_hash, mfa_secret = p_secret
  WHERE invite_hash = p_invite AND status = 'invited' AND invite_expires > now();
  RETURN FOUND;
END $$;
-- Step 2: first valid TOTP code activates the account and opens a full session.
CREATE FUNCTION ledger_district.platform_invite_complete(p_invite text, p_step bigint, p_session text) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE me uuid;
BEGIN
  UPDATE ledger_district.platform_members SET status = 'active', invite_hash = NULL, invite_expires = NULL, mfa_last_step = p_step
  WHERE invite_hash = p_invite AND status = 'invited' AND invite_expires > now() AND password_hash IS NOT NULL AND mfa_secret IS NOT NULL
  RETURNING id INTO me;
  IF me IS NULL THEN RETURN false; END IF;
  INSERT INTO ledger_district.platform_sessions (id_hash, member_id, expires_at, mfa_at) VALUES (p_session, me, now() + interval '8 hours', now());
  PERFORM ledger_district.platform_audit_write(me, 'auth.activated', NULL);
  RETURN true;
END $$;

-- ---------- owner administration (recent MFA required) ----------
CREATE FUNCTION ledger_district.platform_require_owner() RETURNS uuid
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
BEGIN
  IF NOT ledger_district.platform_is_owner() THEN RAISE EXCEPTION 'Not authorized for this operation' USING ERRCODE = '42501'; END IF;
  IF NOT ledger_district.platform_recent_mfa() THEN RAISE EXCEPTION 'Verify your authenticator code again' USING ERRCODE = '28000'; END IF;
  RETURN ledger_district.platform_actor();
END $$;

CREATE FUNCTION ledger_district.platform_member_invite(p_email text, p_name text, p_role text, p_tenant uuid, p_invite text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE me uuid := ledger_district.platform_require_owner(); v_id uuid := gen_random_uuid();
BEGIN
  INSERT INTO ledger_district.platform_members (id, email, name, role, tenant_id, invite_hash, invite_expires, created_by)
  VALUES (v_id, lower(p_email), p_name, p_role, p_tenant, p_invite, now() + interval '72 hours', me);
  PERFORM ledger_district.platform_audit_write(me, 'member.invite', v_id::text);
  RETURN v_id;
END $$;

CREATE FUNCTION ledger_district.platform_member_disable(p_member uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE me uuid := ledger_district.platform_require_owner();
BEGIN
  IF p_member = me THEN RAISE EXCEPTION 'You cannot disable your own access' USING ERRCODE = '22023'; END IF;
  UPDATE ledger_district.platform_members SET status = 'disabled', invite_hash = NULL WHERE id = p_member;
  IF NOT FOUND THEN RAISE EXCEPTION 'Member not found' USING ERRCODE = 'P0002'; END IF;
  PERFORM ledger_district.platform_audit_write(me, 'member.disable', p_member::text);
END $$;

-- Disabling a member revokes every session immediately.
CREATE FUNCTION ledger_district.platform_member_revoke() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
BEGIN
  IF NEW.status <> 'active' OR NEW.role <> OLD.role OR NEW.tenant_id IS DISTINCT FROM OLD.tenant_id THEN
    UPDATE ledger_district.platform_sessions SET revoked_at = now() WHERE member_id = NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER platform_member_revoke AFTER UPDATE ON ledger_district.platform_members
  FOR EACH ROW EXECUTE FUNCTION ledger_district.platform_member_revoke();

CREATE FUNCTION ledger_district.platform_members_visible()
RETURNS TABLE (id uuid, email text, name text, role text, tenant_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
  SELECT id, email, name, role, tenant_id, status FROM ledger_district.platform_members
  WHERE ledger_district.platform_is_owner() OR id = ledger_district.platform_actor() ORDER BY role, name
$$;

CREATE FUNCTION ledger_district.platform_assign(p_engagement uuid, p_member uuid, p_assign boolean) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE me uuid := ledger_district.platform_require_owner(); m ledger_district.platform_members%ROWTYPE; t uuid;
BEGIN
  SELECT tenant_id INTO t FROM ledger_district.platform_engagements WHERE id = p_engagement;
  SELECT * INTO m FROM ledger_district.platform_members WHERE id = p_member;
  IF t IS NULL OR m.id IS NULL OR m.status = 'disabled' OR m.role = 'owner' THEN RAISE EXCEPTION 'Assignment unavailable' USING ERRCODE = '22023'; END IF;
  IF m.role = 'client' AND m.tenant_id <> t THEN RAISE EXCEPTION 'A client can only be assigned to their own organization' USING ERRCODE = '42501'; END IF;
  IF p_assign THEN
    INSERT INTO ledger_district.platform_assignments (engagement_id, member_id, assigned_by) VALUES (p_engagement, p_member, me) ON CONFLICT DO NOTHING;
  ELSE
    DELETE FROM ledger_district.platform_assignments WHERE engagement_id = p_engagement AND member_id = p_member;
  END IF;
  PERFORM ledger_district.platform_audit_write(me, CASE WHEN p_assign THEN 'assignment.add' ELSE 'assignment.remove' END, p_engagement::text || '/' || p_member::text);
END $$;

-- Automated staff handoff: upsert tasks by stable key; tasks no longer produced are withdrawn.
CREATE FUNCTION ledger_district.platform_sync_tasks(p_engagement uuid, p_tasks jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE t uuid; n integer;
BEGIN
  SELECT tenant_id INTO t FROM ledger_district.platform_engagements WHERE id = p_engagement;
  IF t IS NULL OR NOT ledger_district.platform_can_see(p_engagement, t) THEN RAISE EXCEPTION 'Engagement not available' USING ERRCODE = '42501'; END IF;
  INSERT INTO ledger_district.platform_tasks (engagement_id, tenant_id, key, title, role, due, state)
  SELECT p_engagement, t, x.key, x.title, x.role, x.due, CASE WHEN x.open THEN 'open' ELSE 'done' END
  FROM jsonb_to_recordset(p_tasks) AS x(key text, title text, role text, due date, open boolean)
  ON CONFLICT (engagement_id, key) DO UPDATE SET title = excluded.title, role = excluded.role,
    state = CASE WHEN platform_tasks.state = 'done' AND excluded.state = 'open' THEN 'done' ELSE excluded.state END,
    due = CASE WHEN platform_tasks.state = 'withdrawn' THEN excluded.due ELSE platform_tasks.due END, updated_at = now();
  UPDATE ledger_district.platform_tasks SET state = 'withdrawn', updated_at = now()
  WHERE engagement_id = p_engagement AND state = 'open' AND key NOT IN (SELECT x.key FROM jsonb_to_recordset(p_tasks) AS x(key text));
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN n;
END $$;

-- Owner notification queue; fixed internal recipient, never sent from here.
CREATE FUNCTION ledger_district.platform_notify_owner(p_kind text, p_dedupe text, p_subject text, p_body text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
BEGIN
  IF ledger_district.platform_actor() IS NULL THEN RAISE EXCEPTION 'Sign in to continue' USING ERRCODE = '42501'; END IF;
  INSERT INTO ledger_district.platform_outbox (kind, subject, body, dedupe_key) VALUES (p_kind, p_subject, p_body, p_dedupe)
  ON CONFLICT (dedupe_key) DO NOTHING;
END $$;

-- Bootstrap: run once by the database owner (not granted to the website role).
CREATE FUNCTION ledger_district.platform_bootstrap_owner(p_email text, p_name text, p_invite text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, ledger_district, pg_temp AS $$
DECLARE v_id uuid := gen_random_uuid();
BEGIN
  IF EXISTS (SELECT 1 FROM ledger_district.platform_members WHERE role = 'owner' AND status <> 'disabled') THEN
    RAISE EXCEPTION 'An owner already exists; invite further members from the Owner Command Center' USING ERRCODE = '23505';
  END IF;
  INSERT INTO ledger_district.platform_members (id, email, name, role, invite_hash, invite_expires)
  VALUES (v_id, lower(p_email), p_name, 'owner', p_invite, now() + interval '24 hours');
  PERFORM ledger_district.platform_audit_write(NULL, 'member.bootstrap', v_id::text);
  RETURN v_id;
END $$;

-- ---------- row-level security ----------
ALTER TABLE ledger_district.platform_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_district.platform_sessions ENABLE ROW LEVEL SECURITY;
DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['platform_tenants', 'platform_engagements', 'platform_engagement_revisions', 'platform_assignments',
    'platform_campaigns', 'platform_prospects', 'platform_suppression'] LOOP
    EXECUTE format('ALTER TABLE ledger_district.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE ledger_district.%I FORCE ROW LEVEL SECURITY', t);
  END LOOP;
END $$;
-- Written only by checked SECURITY DEFINER functions (hash chain, handoff sync, owner queue);
-- the website role reads them through the policies below.
ALTER TABLE ledger_district.platform_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_district.platform_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_district.platform_audit ENABLE ROW LEVEL SECURITY;

CREATE POLICY tenant_read ON ledger_district.platform_tenants FOR SELECT USING (
  ledger_district.platform_is_owner() OR id = ledger_district.platform_actor_tenant() OR EXISTS (
    SELECT 1 FROM ledger_district.platform_engagements e WHERE e.tenant_id = platform_tenants.id));
CREATE POLICY tenant_create ON ledger_district.platform_tenants FOR INSERT WITH CHECK (ledger_district.platform_is_owner());

CREATE POLICY engagement_read ON ledger_district.platform_engagements FOR SELECT USING (ledger_district.platform_can_see(id, tenant_id));
CREATE POLICY engagement_write ON ledger_district.platform_engagements FOR UPDATE
  USING (ledger_district.platform_can_see(id, tenant_id)) WITH CHECK (ledger_district.platform_can_see(id, tenant_id));
CREATE POLICY engagement_create ON ledger_district.platform_engagements FOR INSERT WITH CHECK (ledger_district.platform_is_owner());

CREATE POLICY revision_read ON ledger_district.platform_engagement_revisions FOR SELECT
  USING (ledger_district.platform_can_see(engagement_id, tenant_id));
CREATE POLICY revision_append ON ledger_district.platform_engagement_revisions FOR INSERT
  WITH CHECK (ledger_district.platform_can_see(engagement_id, tenant_id) AND actor = ledger_district.platform_actor());

CREATE POLICY assignment_read ON ledger_district.platform_assignments FOR SELECT
  USING (ledger_district.platform_is_owner() OR member_id = ledger_district.platform_actor());
-- Writes go through platform_assign(); the owner-context policy below lets that function run.
CREATE POLICY assignment_owner_write ON ledger_district.platform_assignments FOR ALL
  USING (ledger_district.platform_is_owner()) WITH CHECK (ledger_district.platform_is_owner());

CREATE POLICY task_read ON ledger_district.platform_tasks FOR SELECT
  USING (ledger_district.platform_is_owner() OR (ledger_district.platform_is_staff() AND ledger_district.platform_assigned(engagement_id) AND role = ledger_district.platform_actor_role()));
CREATE POLICY task_update ON ledger_district.platform_tasks FOR UPDATE
  USING (ledger_district.platform_is_owner() OR (ledger_district.platform_is_staff() AND ledger_district.platform_assigned(engagement_id) AND role = ledger_district.platform_actor_role()))
  WITH CHECK (ledger_district.platform_is_owner() OR (ledger_district.platform_is_staff() AND ledger_district.platform_assigned(engagement_id) AND role = ledger_district.platform_actor_role()));

CREATE POLICY campaign_owner ON ledger_district.platform_campaigns FOR ALL USING (ledger_district.platform_is_owner()) WITH CHECK (ledger_district.platform_is_owner());
CREATE POLICY prospect_owner ON ledger_district.platform_prospects FOR ALL USING (ledger_district.platform_is_owner()) WITH CHECK (ledger_district.platform_is_owner());
CREATE POLICY suppression_owner ON ledger_district.platform_suppression FOR ALL USING (ledger_district.platform_is_owner()) WITH CHECK (ledger_district.platform_is_owner());
CREATE POLICY outbox_owner ON ledger_district.platform_outbox FOR SELECT USING (ledger_district.platform_is_owner());
CREATE POLICY outbox_owner_update ON ledger_district.platform_outbox FOR UPDATE USING (ledger_district.platform_is_owner()) WITH CHECK (ledger_district.platform_is_owner());
CREATE POLICY audit_owner_read ON ledger_district.platform_audit FOR SELECT USING (ledger_district.platform_is_owner());

-- ---------- grants: website role ----------
REVOKE ALL ON ledger_district.platform_members, ledger_district.platform_sessions FROM PUBLIC, ld_platform_web;
REVOKE ALL ON ledger_district.platform_audit, ledger_district.platform_outbox FROM PUBLIC, ld_platform_web;
GRANT SELECT, INSERT ON ledger_district.platform_tenants TO ld_platform_web;
GRANT SELECT, INSERT, UPDATE ON ledger_district.platform_engagements TO ld_platform_web;
GRANT SELECT, INSERT ON ledger_district.platform_engagement_revisions TO ld_platform_web;
GRANT SELECT ON ledger_district.platform_assignments TO ld_platform_web;
GRANT SELECT, UPDATE (state, updated_at) ON ledger_district.platform_tasks TO ld_platform_web;
GRANT SELECT, INSERT, UPDATE ON ledger_district.platform_campaigns, ledger_district.platform_prospects TO ld_platform_web;
GRANT SELECT, INSERT ON ledger_district.platform_suppression TO ld_platform_web;
GRANT SELECT, UPDATE (state, decided_by, decided_at) ON ledger_district.platform_outbox TO ld_platform_web;
GRANT SELECT ON ledger_district.platform_audit TO ld_platform_web;

REVOKE ALL ON FUNCTION ledger_district.platform_bootstrap_owner(text, text, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION ledger_district.platform_audit_write(uuid, text, text) FROM PUBLIC;
DO $$ DECLARE f text; BEGIN
  FOREACH f IN ARRAY ARRAY[
    'platform_actor()', 'platform_actor_role()', 'platform_actor_tenant()', 'platform_is_owner()', 'platform_is_staff()',
    'platform_recent_mfa()', 'platform_assigned(uuid)', 'platform_can_see(uuid, uuid)', 'platform_audit_append(text, text)',
    'platform_login_lookup(text)', 'platform_login_result(uuid, boolean, text)', 'platform_mfa_material(text)',
    'platform_mfa_complete(text, text, bigint)', 'platform_reverify_material()', 'platform_reverify(bigint)', 'platform_logout()',
    'platform_invite_material(text)', 'platform_invite_accept(text, text, text)', 'platform_invite_complete(text, bigint, text)',
    'platform_require_owner()', 'platform_member_invite(text, text, text, uuid, text)', 'platform_member_disable(uuid)',
    'platform_members_visible()', 'platform_assign(uuid, uuid, boolean)', 'platform_sync_tasks(uuid, jsonb)',
    'platform_notify_owner(text, text, text, text)'] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION ledger_district.%s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION ledger_district.%s TO ld_platform_web', f);
  END LOOP;
END $$;
COMMIT;
