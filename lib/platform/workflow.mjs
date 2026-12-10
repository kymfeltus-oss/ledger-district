// Engagement workflow (ported from the implementation package server.mjs action handler).
// Pure: takes an engagement document and an authenticated actor, returns the next document.
// Persistence, sessions and row-level security live in store.mjs and db/platform.sql.
import { randomUUID } from 'node:crypto';
import { fail, text, one, services, grantCategories, softwareModules } from './engine.mjs';

export const STAFF_ROLES = ['owner', 'preparer', 'reviewer', 'approver'];
export const ROLES = [...STAFF_ROLES, 'client'];
const today = () => new Date().toISOString().slice(0, 10);

export function only(actor, roles) { if (!roles.includes(actor.role)) fail('Not authorized for this operation.', 403); }

export function newEngagementDoc() {
  return { status: 'draft', profile: null, scope: [], scopeEvidence: null, legal: { engagement: 'pending', taxUse: 'pending', taxDisclosure: 'pending' },
    legalEvidence: {}, grants: [], findings: {}, flagsObserved: {}, flagEvidence: {}, diagnostic: null, handoff: null, obligations: [],
    requests: [], changeOrders: [], close: [], texas: null, texasId: null, texasMappingEvidence: null, rev: 0 };
}

function date(v) {
  v = text(v, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || !Number.isFinite(Date.parse(v)) || new Date(v).toISOString().slice(0, 10) !== v) fail('Enter a valid date.');
  return v;
}
function active(e) { if (e.status !== 'active') fail('Activate an approved engagement first.', 409); }
function refresh(engine, e) {
  e.diagnostic = engine.diagnostic(e.profile, e.findings);
  e.handoff = engine.handoff(e.profile, e.diagnostic, e.flagsObserved);
  e.handoff.header.legal = e.legal;
  e.handoff.B = e.handoff.B.map((t) => ({ ...t, scope: e.scope.includes(t.key) ? 'included' : 'change_order_review' }));
  e.rev++;
}

export const ENGAGEMENT_OPS = new Set(['profile.save', 'scope.approve', 'legal.record', 'grant.add', 'grant.revoke', 'engagement.activate',
  'engagement.suspend', 'flag.observe', 'finding.record', 'obligation.add', 'obligation.resolve', 'request.add', 'change.propose',
  'change.decide', 'marketplace.request', 'close.create', 'close.sign', 'texas.map']);
// Operations that require a fresh MFA verification (within 15 minutes).
export const SENSITIVE_OPS = new Set(['legal.record', 'engagement.activate', 'scope.approve', 'close.create', 'close.sign', 'texas.map',
  'member.invite', 'member.disable', 'assignment.set', 'outbox.review']);

export function applyEngagementAction(engine, doc, actor, p) {
  const e = structuredClone(doc);
  const op = p.op;
  switch (op) {
    case 'profile.save':
      only(actor, ['owner', 'client']);
      if (e.status === 'active') fail('Active profile revision requires owner-controlled change review.', 409);
      e.profile = engine.profile(p.profile); e.findings = {}; e.flagsObserved = {}; e.grants = []; e.scope = []; e.scopeEvidence = null;
      e.legalEvidence = {}; e.legal = { engagement: 'pending', taxUse: 'pending', taxDisclosure: 'pending' };
      refresh(engine, e); break;
    case 'scope.approve':
      only(actor, ['owner']); if (!e.profile) fail('Profile required.'); if (e.status === 'active') fail('Use change order for active scope.', 409);
      e.scope = [...new Set((Array.isArray(p.keys) ? p.keys : []).map((k) => one(k, engine.checks(e.profile))))];
      e.scopeEvidence = text(p.evidence, 200); break;
    case 'legal.record': {
      only(actor, ['owner']); if (e.status === 'active') fail('Active legal gate changes require suspension and review.', 409);
      const gate = one(p.gate, ['engagement', 'taxUse', 'taxDisclosure']);
      e.legal[gate] = one(p.value, gate === 'engagement' ? ['signed_verified', 'pending'] : ['not_applicable_reviewed', 'consent_verified', 'pending']);
      e.legalEvidence = { ...e.legalEvidence, [gate]: text(p.evidence, 200) }; break;
    }
    case 'grant.add': {
      only(actor, ['client', 'owner']); if (!e.profile) fail('Profile required.');
      const source = one(p.source, e.profile.sourceChoices), category = one(p.category, grantCategories);
      if (e.grants.some((g) => g.source === source && g.category === category && !g.revokedAt)) fail('Active grant already exists.', 409);
      e.grants.push({ id: randomUUID(), source, category, operation: 'read', purpose: text(p.purpose), createdAt: new Date().toISOString(),
        grantedBy: actor.memberId, connectionState: 'not_connected' });
      break;
    }
    case 'grant.revoke': {
      only(actor, ['client', 'owner']);
      const g = e.grants.find((x) => x.id === p.grantId); if (!g) fail('Grant not found.', 404);
      if (!g.revokedAt) { g.revokedAt = new Date().toISOString(); g.revokedBy = actor.memberId; }
      break;
    }
    case 'engagement.activate':
      only(actor, ['owner']);
      if (!e.profile || e.legal.engagement !== 'signed_verified' || [e.legal.taxUse, e.legal.taxDisclosure].includes('pending') || !e.scopeEvidence) {
        fail('Signed scope and applicable legal gates must be reviewed.', 409);
      }
      e.status = 'active'; break;
    case 'engagement.suspend': only(actor, ['owner']); e.status = 'blocked'; break;
    case 'flag.observe': {
      only(actor, ['owner', 'reviewer']); active(e); if (!e.profile) fail('Profile required.');
      const fk = one(p.key, engine.flags.map((f) => f.id));
      e.flagsObserved[fk] = one(p.value, ['yes', 'no', 'unsure']); e.flagEvidence = { ...e.flagEvidence, [fk]: text(p.evidence, 200) };
      refresh(engine, e); break;
    }
    case 'finding.record': {
      only(actor, ['owner', 'reviewer']); active(e);
      const k = one(p.key, engine.checks(e.profile)), r = one(p.result, ['green', 'yellow', 'red', 'unknown', 'not_applicable']);
      e.findings[k] = { result: r, evidence: r === 'unknown' ? null : text(p.evidence, 200), applicability: r === 'not_applicable' ? text(p.reason, 200) : null,
        reviewer: actor.memberId, at: new Date().toISOString() };
      refresh(engine, e); break;
    }
    case 'obligation.add':
      only(actor, ['owner', 'reviewer']); active(e);
      e.obligations.push({ id: randomUUID(), title: text(p.title), authority: text(p.authority), due: date(p.due), state: 'open', evidence: null }); break;
    case 'obligation.resolve': {
      only(actor, ['owner', 'reviewer']); active(e);
      const o = e.obligations.find((x) => x.id === p.obligationId); if (!o) fail('Obligation not found.', 404);
      o.state = 'reviewed_complete'; o.evidence = text(p.evidence, 200); o.reviewedAt = today(); o.reviewedBy = actor.memberId; break;
    }
    case 'request.add':
      only(actor, ['client']); active(e);
      e.requests.push({ id: randomUUID(), service: one(p.service, services), state: 'requested', created: today() }); break;
    case 'marketplace.request': {
      only(actor, ['client']); active(e);
      const product = softwareModules.find((x) => x.id === one(p.productId, softwareModules.map((m) => m.id)));
      if (e.requests.some((x) => x.type === 'software_inquiry' && x.productId === product.id && x.state === 'requested')) fail('A request for this module is already pending.', 409);
      e.requests.push({ id: randomUUID(), type: 'software_inquiry', productId: product.id, name: product.name, state: 'requested', created: today() });
      break;
    }
    case 'change.propose': {
      only(actor, ['owner', 'reviewer']); active(e);
      const key = one(p.key, engine.checks(e.profile));
      if (e.scope.includes(key) || e.changeOrders.some((c) => c.key === key && c.state !== 'declined')) fail('Scope already exists or pending.', 409);
      e.changeOrders.push({ id: randomUUID(), key, scope: text(p.scope, 400), state: 'proposed', created: today() }); break;
    }
    case 'change.decide': {
      only(actor, ['client']); active(e);
      const c = e.changeOrders.find((x) => x.id === p.changeId && x.state === 'proposed'); if (!c) fail('Change order unavailable.', 409);
      c.state = one(p.decision, ['accepted', 'declined']); c.decidedBy = actor.memberId;
      if (c.state === 'accepted') e.scope.push(c.key);
      refresh(engine, e); break;
    }
    case 'close.create': {
      only(actor, ['owner']); active(e);
      if (!engine.approved) fail('Close periods require a professionally approved rules release.', 409);
      if (!e.diagnostic?.releaseEligible) fail('Resolve critical diagnostic blockers and coverage first.', 409);
      if (e.changeOrders.some((c) => c.state === 'proposed')) fail('Resolve outstanding change orders.', 409);
      const period = text(p.period, 7); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) fail('Period must be YYYY-MM.');
      if (e.close.some((c) => c.period === period)) fail('Period already exists.', 409);
      e.close.push({ id: randomUUID(), period, state: 'open', approvals: [], revision: e.rev }); break;
    }
    case 'close.sign': {
      active(e);
      const cp = e.close.find((c) => c.id === p.closeId); if (!cp || cp.state === 'locked') fail('Period unavailable or locked.', 409);
      if (e.rev !== cp.revision || !e.diagnostic?.releaseEligible || e.changeOrders.some((c) => c.state === 'proposed')) fail('Evidence revision changed; close needs independent re-review.', 409);
      only(actor, [['preparer', 'reviewer', 'approver'][cp.approvals.length]]);
      if (cp.approvals.some((x) => x.memberId === actor.memberId)) fail('Each close stage needs a different person.', 409);
      cp.approvals.push({ role: actor.role, memberId: actor.memberId, name: actor.name, evidence: text(p.evidence, 200), at: new Date().toISOString() });
      if (cp.approvals.length === 3) { cp.state = 'locked'; cp.lockedAt = new Date().toISOString(); }
      break;
    }
    case 'texas.map': {
      only(actor, ['owner']); active(e);
      const id = text(p.taxpayerId, 11); if (!/^\d{11}$/.test(id)) fail('Texas ID must be 11 digits.');
      e.texasId = id; e.texas = null; e.texasMappingEvidence = text(p.evidence, 200); break;
    }
    default: fail('Unsupported action.', 404);
  }
  if (['scope.approve', 'legal.record', 'grant.add', 'grant.revoke', 'engagement.suspend', 'change.propose', 'obligation.add', 'obligation.resolve', 'marketplace.request'].includes(op)) e.rev++;
  return e;
}

// What a signed-in member may see. Clients never see reviewer evidence, internal notes,
// approval identities, or (until rules are professionally approved) a readiness score.
const omit = (o, ...keys) => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

export function viewEngagement(engine, row, actor) {
  const e = { id: row.id, name: row.name, tenantId: row.tenant_id, assigned: row.assigned ?? [], ...row.doc };
  if (actor.role !== 'client') {
    const diagnostic = e.diagnostic ? { ...e.diagnostic, preliminary: !engine.approved,
      score: engine.approved ? e.diagnostic.score : null, coverage: engine.approved ? e.diagnostic.coverage : null,
      releaseEligible: engine.approved ? e.diagnostic.releaseEligible : false } : null;
    const handoff = e.handoff ? { ...e.handoff, header: { ...e.handoff.header,
      score: engine.approved ? e.handoff.header.score : null, coverage: engine.approved ? e.handoff.header.coverage : null,
      preliminary: !engine.approved }, releaseEligible: engine.approved ? e.handoff.releaseEligible : false } : null;
    return { ...e, diagnostic, handoff, rulesApproved: engine.approved };
  }
  const d = e.diagnostic;
  return {
    id: e.id, name: e.name, tenantId: e.tenantId, status: e.status, profile: e.profile, scope: e.scope, grants: e.grants, legal: e.legal, rulesApproved: engine.approved,
    diagnostic: d ? { preliminary: !engine.approved, score: engine.approved ? d.score : null, coverage: engine.approved ? d.coverage : null,
      releaseEligible: engine.approved ? d.releaseEligible : false, rows: d.rows.map((r) => omit(r, 'evidence')) } : null,
    obligations: e.obligations.map((o) => omit(o, 'evidence', 'reviewedBy')),
    close: e.close.map(({ approvals, ...x }) => ({ ...x, stage: approvals.length })),
    requests: e.requests, changeOrders: e.changeOrders.map((x) => omit(x, 'decidedBy')),
    texas: e.texas ? { retrievedAt: e.texas.retrievedAt, source: e.texas.source, interpretation: e.texas.interpretation, sales: e.texas.sales, franchise: e.texas.franchise, locations: e.texas.locations } : null,
  };
}

// Automated staff handoff: stable task identities derived from the current diagnostic,
// so re-running a diagnostic updates tasks instead of duplicating them.
export function handoffTasks(doc, now = Date.now()) {
  if (!doc.profile || !doc.handoff) return [];
  const day = 86_400_000, due = (days) => new Date(now + days * day).toISOString().slice(0, 10);
  const tasks = [];
  if (doc.status !== 'active') {
    tasks.push({ key: 'intake:review', title: 'Review registration, candidate classification and legal gates', role: 'owner', due: due(1), open: true });
    return tasks;
  }
  for (const b of doc.handoff.B) {
    tasks.push({ key: 'finding:' + b.key, title: `Resolve ${b.priority} finding: ${b.key.replaceAll('_', ' ')}${b.scope === 'included' ? '' : ' (scope review)'}`,
      role: 'reviewer', due: due(b.critical ? 2 : 5), open: true });
  }
  for (const d of doc.handoff.A.discrepancies) {
    tasks.push({ key: 'flag:' + d.flag, title: `Reconcile declared vs observed ${d.flag.replaceAll('_', ' ')}`, role: 'reviewer', due: due(2), open: true });
  }
  for (const o of doc.obligations) {
    tasks.push({ key: 'obligation:' + o.id, title: `Obligation: ${o.title}`, role: 'reviewer', due: o.due, open: o.state === 'open' });
  }
  return tasks;
}
