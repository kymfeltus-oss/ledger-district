-- Removes the platform schema objects created by db/platform.sql. Destroys platform data
-- (members, engagements, audit history): export first. Does not touch the CRM or checkout.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP TABLE IF EXISTS ledger_district.platform_tasks, ledger_district.platform_assignments, ledger_district.platform_engagement_revisions,
  ledger_district.platform_engagements, ledger_district.platform_prospects, ledger_district.platform_campaigns,
  ledger_district.platform_suppression, ledger_district.platform_outbox, ledger_district.platform_audit,
  ledger_district.platform_sessions, ledger_district.platform_members, ledger_district.platform_tenants CASCADE;
DO $$ DECLARE f record; BEGIN
  FOR f IN SELECT p.oid::regprocedure AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'ledger_district' AND p.proname LIKE 'platform\_%' LOOP
    EXECUTE 'DROP FUNCTION ' || f.sig;
  END LOOP;
END $$;
REVOKE ALL ON SCHEMA ledger_district FROM ld_platform_web;
DROP ROLE IF EXISTS ld_platform_web;
COMMIT;
