-- Read-only payment readiness check. Run in the Neon SQL editor on ledgerdistrict_production.
-- Changes nothing: every statement runs inside a READ ONLY transaction that is rolled back.
BEGIN READ ONLY;

-- 1. Which checkout migrations are applied?
SELECT
  to_regclass('ledger_district.live_checkout_orders') IS NOT NULL         AS live_checkout_sql_applied,
  to_regclass('ledger_district.consultation_weekly_windows') IS NOT NULL  AS consultation_availability_sql_applied,
  to_regclass('ledger_district.consultation_slots') IS NOT NULL           AS consultation_slots_table_exists,
  to_regclass('ledger_district.appointments') IS NOT NULL                 AS appointments_table_exists,
  current_setting('server_version')                                       AS server_version;

-- 2. Columns the migrations depend on (must match before applying).
SELECT table_name, column_name, data_type
FROM information_schema.columns
WHERE table_schema = 'ledger_district'
  AND table_name IN ('consultation_slots', 'appointments', 'invoices', 'payment_events', 'verified_payments', 'inquiry_receipts', 'history', 'leads')
ORDER BY table_name, ordinal_position;

-- 3. Constraints relied on (status values, unique start time).
SELECT conrelid::regclass AS table_name, conname, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE connamespace = 'ledger_district'::regnamespace
  AND conrelid::regclass::text IN ('ledger_district.consultation_slots', 'ledger_district.appointments')
ORDER BY 1, 2;

-- 4. Web role can execute the checkout functions.
SELECT p.proname, has_function_privilege('ld_prod_web', p.oid, 'EXECUTE') AS web_can_execute
FROM pg_proc p
WHERE p.pronamespace = 'ledger_district'::regnamespace
  AND (p.proname LIKE 'live_checkout%' OR p.proname LIKE 'consultation%')
ORDER BY 1;

-- 5. Existing slots that would be affected (no client data).
SELECT status, count(*) AS slots, min(starts_at) AS first_start, max(starts_at) AS last_start
FROM ledger_district.consultation_slots GROUP BY status ORDER BY status;

-- 6. Platform (Command Center) migration and its dedicated role.
SELECT
  to_regclass('ledger_district.platform_members') IS NOT NULL AS platform_sql_applied,
  EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ld_platform_web') AS platform_role_exists,
  EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'ld_platform_web' AND rolcanlogin) AS platform_role_can_login;

ROLLBACK;
