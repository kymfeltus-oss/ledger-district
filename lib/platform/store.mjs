// Postgres persistence for the platform. Every call runs in one transaction bound to the
// caller's session hash (ld.session); row-level security in db/platform.sql decides what the
// caller can read or change. The connection role is ld_platform_web, never the owner.
import { randomUUID } from 'node:crypto';
import { campaignLink, campaignTemplates, fail, one, text, services, sources, sectors, grantCategories, softwareModules } from './engine.mjs';
import { applyEngagementAction, ENGAGEMENT_OPS, handoffTasks, newEngagementDoc, only, ROLES, SENSITIVE_OPS, viewEngagement } from './workflow.mjs';
import { token, tokenHash } from './auth.mjs';

export const PLATFORM_ORIGIN = 'https://www.ledgerdistrict.com';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const STAGES = ['new', 'contacted', 'qualified', 'proposal', 'won', 'lost'];

export async function transaction(connect, sessionHash, fn) {
  const client = await connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('ld.session', $1, true)", [sessionHash ?? '']);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

const rows = async (c, sql, args = []) => (await c.query(sql, args)).rows;
const first = async (c, sql, args = []) => (await c.query(sql, args)).rows[0] ?? null;

async function currentActor(c) {
  const m = await first(c, 'SELECT id, email, name, role, tenant_id FROM ledger_district.platform_members_visible() WHERE id = ledger_district.platform_actor()');
  if (!m) fail('Sign in to continue.', 401);
  return { memberId: m.id, email: m.email, name: m.name, role: m.role, tenantId: m.tenant_id };
}

function email(v) {
  v = text(v, 254).toLowerCase();
  if (!emailPattern.test(v)) fail('Enter a valid email address.');
  return v;
}
const id = (v, label = 'record') => { if (typeof v !== 'string' || !uuid.test(v)) fail(`Invalid ${label}.`); return v; };

export async function loadState(connect, sessionHash, engine, env = {}) {
  return transaction(connect, sessionHash, async (c) => {
    const actor = await currentActor(c);
    const owner = actor.role === 'owner';
    const engagementRows = await rows(c, 'SELECT id, tenant_id, name, doc, revision FROM ledger_district.platform_engagements ORDER BY created_at');
    const assignments = owner ? await rows(c, 'SELECT engagement_id, member_id FROM ledger_district.platform_assignments') : [];
    const engagements = engagementRows.map((r) => viewEngagement(engine, {
      ...r, assigned: assignments.filter((a) => a.engagement_id === r.id).map((a) => a.member_id) }, actor));
    const state = {
      actor: { id: actor.memberId, name: actor.name, email: actor.email, role: actor.role },
      role: actor.role, engagements,
      tenants: await rows(c, 'SELECT id, name FROM ledger_district.platform_tenants ORDER BY name'),
      tasks: actor.role === 'client' ? [] : await rows(c, "SELECT id, engagement_id, key, title, role, due::text AS due, state FROM ledger_district.platform_tasks WHERE state = 'open' AND ($1 = 'owner' OR role = $1) ORDER BY due, title", [actor.role]),
      catalog: { services, sources, sectors, archetypes: engine.archetypes, flags: engine.flags, goals: engine.goals, templates: campaignTemplates, grantCategories, softwareModules, roles: ROLES },
      rules: { version: engine.rules.version, status: engine.rules.status, approved: engine.approved, release: engine.release },
      texasConfigured: Boolean(env.TEXAS_COMPTROLLER_API_KEY),
    };
    if (owner) {
      state.members = await rows(c, 'SELECT id, email, name, role, tenant_id, status FROM ledger_district.platform_members_visible()');
      state.campaigns = await rows(c, 'SELECT id, name, kind, source, link, copy, created_at::date::text AS created FROM ledger_district.platform_campaigns ORDER BY created_at DESC');
      state.leads = await rows(c, 'SELECT id, company, email, source, stage, permission, campaign_id, created_at::date::text AS created FROM ledger_district.platform_prospects ORDER BY created_at DESC');
      state.events = await rows(c, 'SELECT at::text AS at, actor, op AS type, target, hash FROM ledger_district.platform_audit ORDER BY seq DESC LIMIT 100');
      state.outbox = await rows(c, "SELECT id, kind, subject, body, created_at::text AS created FROM ledger_district.platform_outbox WHERE state = 'queued' ORDER BY created_at DESC LIMIT 50");
    }
    return state;
  });
}

async function audit(c, op, target) { await c.query('SELECT ledger_district.platform_audit_append($1, $2)', [op, target]); }

async function engagementAction(c, engine, actor, p) {
  const row = await first(c, 'SELECT id, tenant_id, name, doc, revision FROM ledger_district.platform_engagements WHERE id = $1 FOR UPDATE', [id(p.id, 'engagement')]);
  if (!row) fail('Engagement not available.', 404);
  const doc = applyEngagementAction(engine, row.doc, actor, p);
  const updated = await first(c, `UPDATE ledger_district.platform_engagements SET doc = $2, status = $3, revision = revision + 1, updated_at = now()
    WHERE id = $1 AND revision = $4 RETURNING revision`, [row.id, doc, doc.status, row.revision]);
  if (!updated) fail('This engagement changed; reload and try again.', 409);
  await c.query(`INSERT INTO ledger_district.platform_engagement_revisions (engagement_id, tenant_id, revision, op, actor, doc)
    VALUES ($1, $2, $3, $4, $5, $6)`, [row.id, row.tenant_id, updated.revision, p.op, actor.memberId, doc]);
  await audit(c, p.op, row.id);
  await c.query('SELECT ledger_district.platform_sync_tasks($1, $2)', [row.id, JSON.stringify(handoffTasks(doc))]);
  if (p.op === 'profile.save') {
    await c.query('SELECT ledger_district.platform_notify_owner($1, $2, $3, $4)', ['registration', `registration:${row.id}:${updated.revision}`,
      `Registration saved: ${row.name}`, `Profile saved by ${actor.name} (${actor.role}). Candidate route ${doc.profile.route}, tier ${doc.profile.tier}. Review classification, legal gates and scope before activation.`]);
  }
  if (p.op === 'request.add' || p.op === 'marketplace.request' || p.op === 'change.decide') {
    await c.query('SELECT ledger_district.platform_notify_owner($1, $2, $3, $4)', [p.op, `${p.op}:${row.id}:${updated.revision}`,
      `${p.op === 'request.add' ? 'Service requested' : p.op === 'marketplace.request' ? 'Software availability requested' : 'Change order decided'}: ${row.name}`, `Recorded by ${actor.name}. Review in the Owner Command Center.`]);
  }
  return viewEngagement(engine, { ...row, doc }, actor);
}

export async function runAction(connect, sessionHash, engine, p) {
  if (!p || typeof p.op !== 'string') fail('Unsupported action.', 404);
  return transaction(connect, sessionHash, async (c) => {
    const actor = await currentActor(c);
    if (SENSITIVE_OPS.has(p.op) && !(await first(c, 'SELECT ledger_district.platform_recent_mfa() AS ok')).ok) {
      fail('Verify your authenticator code again to continue.', 428);
    }
    if (ENGAGEMENT_OPS.has(p.op)) return engagementAction(c, engine, actor, p);
    switch (p.op) {
      case 'tenant.create': {
        only(actor, ['owner']);
        const t = { id: randomUUID(), name: text(p.name, 160) };
        await c.query('INSERT INTO ledger_district.platform_tenants (id, name) VALUES ($1, $2)', [t.id, t.name]);
        await audit(c, p.op, t.id);
        return t;
      }
      case 'engagement.create': {
        only(actor, ['owner']);
        const e = { id: randomUUID(), name: text(p.name, 160), tenantId: id(p.tenantId, 'organization') };
        await c.query(`INSERT INTO ledger_district.platform_engagements (id, tenant_id, name, status, doc) VALUES ($1, $2, $3, 'draft', $4)`,
          [e.id, e.tenantId, e.name, newEngagementDoc()]);
        await audit(c, p.op, e.id);
        return e;
      }
      case 'member.invite': {
        only(actor, ['owner']);
        const role = one(p.role, ROLES.filter((r) => r !== 'owner'));
        const invite = token();
        const memberId = (await first(c, 'SELECT ledger_district.platform_member_invite($1, $2, $3, $4, $5) AS id',
          [email(p.email), text(p.name, 120), role, role === 'client' ? id(p.tenantId, 'organization') : null, tokenHash(invite)])).id;
        // Shown once to the owner, who shares it directly with the person. Nothing is emailed.
        return { id: memberId, inviteUrl: `${PLATFORM_ORIGIN}/platform#invite=${invite}`, expiresHours: 72 };
      }
      case 'member.disable':
        only(actor, ['owner']);
        await c.query('SELECT ledger_district.platform_member_disable($1)', [id(p.memberId, 'member')]);
        return { ok: true };
      case 'assignment.set':
        only(actor, ['owner']);
        await c.query('SELECT ledger_district.platform_assign($1, $2, $3)', [id(p.id, 'engagement'), id(p.memberId, 'member'), p.assign !== false]);
        return { ok: true };
      case 'task.complete': {
        only(actor, ['owner', 'preparer', 'reviewer', 'approver']);
        const t = await first(c, "UPDATE ledger_district.platform_tasks SET state = 'done', updated_at = now() WHERE id = $1 AND state = 'open' AND ($2 = 'owner' OR role = $2) RETURNING engagement_id", [id(p.taskId, 'task'), actor.role]);
        if (!t) fail('Task not available.', 404);
        await audit(c, p.op, p.taskId);
        return { ok: true };
      }
      case 'outbox.review': {
        only(actor, ['owner']);
        const o = await first(c, "UPDATE ledger_district.platform_outbox SET state = 'reviewed', decided_by = $2, decided_at = now() WHERE id = $1 AND state = 'queued' RETURNING id", [id(p.outboxId, 'notification'), actor.memberId]);
        if (!o) fail('Notification not available.', 404);
        await audit(c, p.op, o.id);
        return { ok: true };
      }
      case 'campaign.create': {
        only(actor, ['owner']);
        const kind = one(p.kind, Object.keys(campaignTemplates)), name = text(p.name, 80), source = text(p.source, 60);
        const campaign = { id: randomUUID(), name, kind, source, link: campaignLink(source, name), copy: campaignTemplates[kind] };
        await c.query('INSERT INTO ledger_district.platform_campaigns (id, name, kind, source, link, copy, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7)',
          [campaign.id, name, kind, source, campaign.link, campaign.copy, actor.memberId]);
        await audit(c, p.op, campaign.id);
        return campaign;
      }
      case 'lead.add': {
        only(actor, ['owner']);
        const mail = email(p.email);
        const suppressed = Boolean(await first(c, 'SELECT 1 FROM ledger_district.platform_suppression WHERE email = $1', [mail]));
        if (await first(c, 'SELECT 1 FROM ledger_district.platform_prospects WHERE email = $1', [mail])) fail('Lead already exists.', 409);
        const lead = { id: randomUUID(), company: text(p.company), email: mail, source: text(p.source),
          stage: suppressed ? 'suppressed' : 'new', permission: one(p.permission, ['not_reviewed', 'consent_recorded', 'business_outreach_reviewed']),
          campaignId: p.campaignId ? id(p.campaignId, 'campaign') : null };
        await c.query(`INSERT INTO ledger_district.platform_prospects (id, company, email, source, campaign_id, stage, permission, created_by)
          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`, [lead.id, lead.company, lead.email, lead.source, lead.campaignId, lead.stage, lead.permission, actor.memberId]);
        await audit(c, p.op, lead.id);
        return lead;
      }
      case 'lead.stage':
      case 'lead.suppress': {
        only(actor, ['owner']);
        const lead = await first(c, 'SELECT id, email, stage, permission FROM ledger_district.platform_prospects WHERE id = $1 FOR UPDATE', [id(p.id, 'lead')]);
        if (!lead) fail('Lead not found.', 404);
        let stage;
        if (p.op === 'lead.suppress') {
          await c.query('INSERT INTO ledger_district.platform_suppression (email, by_member) VALUES ($1, $2) ON CONFLICT DO NOTHING', [lead.email, actor.memberId]);
          stage = 'suppressed';
        } else {
          if (lead.stage === 'suppressed' || await first(c, 'SELECT 1 FROM ledger_district.platform_suppression WHERE email = $1', [lead.email])) fail('Contact is suppressed.', 409);
          stage = one(p.stage, STAGES);
          if (stage === 'contacted' && lead.permission === 'not_reviewed') fail('Review outreach permission first.', 409);
        }
        await c.query('UPDATE ledger_district.platform_prospects SET stage = $2, updated_at = now() WHERE id = $1', [lead.id, stage]);
        await audit(c, p.op, lead.id);
        return { id: lead.id, stage };
      }
      default: fail('Unsupported action.', 404);
    }
  });
}

// Texas public-record refresh: the network call runs outside any transaction, then the result is
// stored only if the owner-confirmed taxpayer mapping did not change meanwhile.
export async function refreshTexas(connect, sessionHash, engine, p, lookup) {
  const target = await transaction(connect, sessionHash, async (c) => {
    const actor = await currentActor(c);
    only(actor, ['owner', 'reviewer']);
    const row = await first(c, 'SELECT id, doc FROM ledger_district.platform_engagements WHERE id = $1', [id(p.id, 'engagement')]);
    if (!row) fail('Engagement not available.', 404);
    if (row.doc.status !== 'active') fail('Activate an approved engagement first.', 409);
    if (!row.doc.texasId) fail('Owner-confirmed Texas taxpayer ID required.', 409);
    if (row.doc.texas && Date.now() - Date.parse(row.doc.texas.retrievedAt) < 60_000) fail('Please allow one minute between lookups.', 429);
    return row.doc.texasId;
  });
  const result = await lookup(target);
  return transaction(connect, sessionHash, async (c) => {
    const actor = await currentActor(c);
    const row = await first(c, 'SELECT id, tenant_id, name, doc, revision FROM ledger_district.platform_engagements WHERE id = $1 FOR UPDATE', [p.id]);
    if (!row || row.doc.texasId !== target) fail('Taxpayer mapping changed during retrieval.', 409);
    const doc = { ...row.doc, texas: result };
    const updated = await first(c, 'UPDATE ledger_district.platform_engagements SET doc = $2, revision = revision + 1, updated_at = now() WHERE id = $1 RETURNING revision', [row.id, doc]);
    await c.query(`INSERT INTO ledger_district.platform_engagement_revisions (engagement_id, tenant_id, revision, op, actor, doc)
      VALUES ($1, $2, $3, 'texas.refresh', $4, $5)`, [row.id, row.tenant_id, updated.revision, actor.memberId, doc]);
    await audit(c, 'texas.refresh', row.id);
    return viewEngagement(engine, { ...row, doc }, actor);
  });
}
