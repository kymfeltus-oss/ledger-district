-- Removes only the platform schema objects created by db/platform.sql.
-- This destroys platform records (including audit history); export and verify a backup first.
-- The dedicated runtime role is intentionally retained. Role ownership and login lifecycle are
-- operator-managed, and this role may predate this migration or have other dependencies.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';

DROP TABLE IF EXISTS ledger_district.platform_tasks, ledger_district.platform_assignments, ledger_district.platform_engagement_revisions,
  ledger_district.platform_engagements, ledger_district.platform_prospects, ledger_district.platform_campaigns,
  ledger_district.platform_suppression, ledger_district.platform_outbox, ledger_district.platform_audit,
  ledger_district.platform_sessions, ledger_district.platform_members, ledger_district.platform_tenants;

DROP FUNCTION IF EXISTS ledger_district.platform_bootstrap_owner(text, text, text);
DROP FUNCTION IF EXISTS ledger_district.platform_notify_owner(text, text, text, text);
DROP FUNCTION IF EXISTS ledger_district.platform_sync_tasks(uuid, jsonb);
DROP FUNCTION IF EXISTS ledger_district.platform_assign(uuid, uuid, boolean);
DROP FUNCTION IF EXISTS ledger_district.platform_members_visible();
DROP FUNCTION IF EXISTS ledger_district.platform_member_revoke();
DROP FUNCTION IF EXISTS ledger_district.platform_member_disable(uuid);
DROP FUNCTION IF EXISTS ledger_district.platform_member_invite(text, text, text, uuid, text);
DROP FUNCTION IF EXISTS ledger_district.platform_require_owner();
DROP FUNCTION IF EXISTS ledger_district.platform_invite_complete(text, bigint, text);
DROP FUNCTION IF EXISTS ledger_district.platform_invite_accept(text, text, text);
DROP FUNCTION IF EXISTS ledger_district.platform_invite_material(text);
DROP FUNCTION IF EXISTS ledger_district.platform_logout();
DROP FUNCTION IF EXISTS ledger_district.platform_reverify(bigint);
DROP FUNCTION IF EXISTS ledger_district.platform_reverify_material();
DROP FUNCTION IF EXISTS ledger_district.platform_mfa_complete(text, text, bigint);
DROP FUNCTION IF EXISTS ledger_district.platform_mfa_material(text);
DROP FUNCTION IF EXISTS ledger_district.platform_login_result(uuid, boolean, text);
DROP FUNCTION IF EXISTS ledger_district.platform_login_lookup(text);
DROP FUNCTION IF EXISTS ledger_district.platform_audit_append(text, text);
DROP FUNCTION IF EXISTS ledger_district.platform_audit_write(uuid, text, text);
DROP FUNCTION IF EXISTS ledger_district.platform_can_see(uuid, uuid);
DROP FUNCTION IF EXISTS ledger_district.platform_assigned(uuid);
DROP FUNCTION IF EXISTS ledger_district.platform_recent_mfa();
DROP FUNCTION IF EXISTS ledger_district.platform_is_staff();
DROP FUNCTION IF EXISTS ledger_district.platform_is_owner();
DROP FUNCTION IF EXISTS ledger_district.platform_actor_tenant();
DROP FUNCTION IF EXISTS ledger_district.platform_actor_role();
DROP FUNCTION IF EXISTS ledger_district.platform_actor();
DROP FUNCTION IF EXISTS ledger_district.platform_audit_immutable();

-- Deliberately retain the role and ledger_district schema USAGE. If this migration created the
-- role, an owner may drop it separately only after confirming it has no login or other dependents.
COMMIT;
