import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { base32, hashPassword, open, seal, token, tokenHash, totpAt, verifyPassword, verifyTotp } from '../lib/platform/auth.mjs';
import { campaignLink, createEngine, rulesApproved, tier } from '../lib/platform/engine.mjs';
import { evaluateRule, validateRulesRelease } from '../lib/platform/rule-validation.mjs';
import { handlePlatform } from '../lib/platform/http.mjs';
import { draftRules } from '../lib/platform/rules.mjs';
import { texasLookup } from '../lib/platform/texas.mjs';

const engine = createEngine();
function approvedRuleFixture() {
  const rules = structuredClone(draftRules);
  rules.version = '1.0.0'; rules.status = 'approved'; rules.approved_by = 'Fixture CPA (test only)'; rules.effective_from = '2026-01-01';
  rules.classification.catalog_status = 'validated';
  rules.classification.exact_mappings = { '541330': { route: 'A2' }, '119999': { route: 'A2' } };
  rules.classification.official_catalog = { vintage: 2022, source_url: 'https://www.census.gov/naics/', record_count: 2, sha256: 'a'.repeat(64),
    validated_at: '2026-01-01T00:00:00.000Z', validated_by: 'Fixture reviewer', sector_groups: ['11', '21', '22', '23', '31-33', '42', '44-45', '48-49', '51', '52', '53', '54', '55', '56', '61', '62', '71', '72', '81', '92'] };
  const checkKeys = new Set([...rules.diagnostics.base_check_keys, ...rules.classification.archetypes.flatMap((x) => x.stress_check_keys),
    ...rules.goal_tracks.flatMap((x) => x.priority_check_keys), ...rules.flags.flatMap((x) => x.candidate_controls)]);
  rules.approved_rules = [...checkKeys].map((check_id, index) => ({ id: `fixture_rule_${index}`, check_id, version: 1,
    authority: { type: 'fixture', reference: `Synthetic acceptance test authority for ${check_id}` }, effective_from: '2026-01-01',
    applicability: { eq: ['scope.applicable', true] }, predicate: { eq: ['evidence.fixture_value', 0] }, evidence_requirements: ['synthetic_fixture'],
    result_map: { true: 'green', false: 'yellow', missing: 'unknown' }, base_weight: 1, blocking_policy: 'professional_review', task_templates: [`review_${check_id}`],
    tests: [
      { facts: { scope: { applicable: true }, evidence: { fixture_value: 0 } }, expected: 'green' },
      { facts: { scope: { applicable: true }, evidence: { fixture_value: 1 } }, expected: 'yellow' },
      { facts: { scope: { applicable: true } }, expected: 'unknown' },
    ], approval: { approved_by: 'Fixture CPA (test only)', approved_at: '2026-01-01T00:00:00.000Z' } }));
  return rules;
}
const approvedEngine = createEngine(approvedRuleFixture());
const ORIGIN = 'https://www.ledgerdistrict.com';
const env = { LD_PLATFORM_ENABLED: 'true', LD_PLATFORM_DATA_KEY: 'ab'.repeat(32), LD_PROD_DB_HOST: 'fixture.neon.tech', LD_PLATFORM_DB_PASSWORD: 'fixture-platform-password-24' };
const profileInput = (over = {}) => ({ naics: '541330', model: 'A2', micro: 'architecture_engineering', revenue: 5000000, yearEnd: '06-30', entityType: 'LLC',
  basis: 'US_GAAP', goal: 'ma_exit', flags: Object.fromEntries(engine.flags.map((f) => [f.id, 'no'])), services: ['Monthly Accounting'], sources: ['Oracle NetSuite'], ...over });

// ---------- package engine and Texas tests (ported) ----------
test('rule releases fail closed on draft metadata, incomplete catalogs and untested logic', () => {
  assert.equal(rulesApproved(draftRules), false);
  const metadataOnly = { ...draftRules, status: 'approved', approved_by: 'Fixture approver', effective_from: '2026-01-01' };
  assert.equal(rulesApproved(metadataOnly), false, 'approval metadata alone cannot enable draft rules');
  const valid = approvedRuleFixture();
  assert.equal(validateRulesRelease(valid).valid, true, JSON.stringify(validateRulesRelease(valid).problems));
  assert.equal(evaluateRule(valid.approved_rules[0], { scope: { applicable: true }, evidence: { fixture_value: 1 } }).result, 'yellow');
  assert.equal(evaluateRule(valid.approved_rules[0], { scope: { applicable: true } }).result, 'unknown');
  valid.approved_rules[0].predicate = { eval: 'true' };
  assert.equal(validateRulesRelease(valid).valid, false, 'arbitrary operators cannot execute');
  assert.equal(createEngine(metadataOnly).approved, false);
});

test('commercial tiers and boundaries', () => {
  assert.equal(tier(4999999.99), 'T1'); assert.equal(tier(5e6), 'T2'); assert.equal(tier(32e6), 'T2'); assert.equal(tier(32000000.01), 'T3');
  assert.throws(() => tier(-1));
});
test('routing candidates including specialist and split professional services', () => {
  assert.equal(engine.classify('541330', 'A2'), 'A2'); assert.equal(engine.classify('541611', 'A4'), 'A4'); assert.equal(engine.classify('522110', 'A1'), 'SPECIALIST');
  assert.equal(engine.classify('511210', 'A3'), 'A3'); assert.equal(engine.classify('236220', 'A2'), 'A2'); assert.equal(engine.classify('236220', 'A3'), 'SPECIALIST');
});
test('unknown evidence never passes, weighted coverage and critical gates', () => {
  const x = engine.profile(profileInput());
  const d = engine.diagnostic(x);
  assert.equal(d.score, null); assert.equal(d.coverage, 0); assert.equal(d.releaseEligible, false);
  const all = Object.fromEntries(engine.checks(x).map((k) => [k, { result: 'green', evidence: 'fixture' }]));
  assert.equal(engine.diagnostic(x, all).score, 100); assert.equal(engine.diagnostic(x, all).releaseEligible, true);
  all.entity_separation = { result: 'red', evidence: 'fixture' };
  assert.equal(engine.diagnostic(x, all).releaseEligible, false); assert.ok(engine.diagnostic(x, all).score < 100); assert.equal(engine.diagnostic(x, all).coverage, 100);
});
test('handoff routes missing evidence and discrepancies', () => {
  const x = engine.profile(profileInput());
  const h = engine.handoff(x, engine.diagnostic(x), { multi_state_fx: 'yes' });
  assert.equal(h.A.discrepancies.length, 1); assert.ok(h.B.length > 0); assert.equal(h.C.length, 4);
});
test('campaign URL escaping', () => {
  const u = new URL(campaignLink('linkedin', 'M&A 2027'));
  assert.equal(u.hostname, 'www.ledgerdistrict.com'); assert.equal(u.searchParams.get('utm_campaign'), 'M&A 2027');
});
test('Texas fixed endpoints, credential, minimization, missing records', async () => {
  const urls = [];
  const out = await texasLookup('12345678901', { key: 'fixture-only', fetcher: async (url, o) => {
    urls.push(url); assert.equal(o.headers['x-api-key'], 'fixture-only'); assert.equal(o.redirect, 'error');
    if (url.includes('locations')) return new Response(JSON.stringify({ success: true, data: [{ LOCATION_NAME: 'Fixture', STATUS: 'Active', STREET: 'excluded' }] }));
    if (url.includes('franchise')) return new Response('', { status: 404 });
    return new Response(JSON.stringify({ success: true, data: { STATUS: 'Active', FEI_NUMBER: 'excluded' } }));
  } });
  assert.equal(urls.length, 3); assert.ok(urls.every((u) => u.startsWith('https://api.comptroller.texas.gov/')));
  assert.equal(out.franchise.state, 'not_found'); assert.equal(out.sales.fields.STATUS, 'Active'); assert.equal(out.sales.fields.FEI_NUMBER, undefined);
  assert.equal(out.locations.rows[0].STREET, undefined);
  await assert.rejects(texasLookup('not-an-id', { key: 'fixture' }));
});

// ---------- authentication primitives ----------
test('TOTP matches the RFC 6238 vector and rejects stale codes', () => {
  const secret = base32(Buffer.from('12345678901234567890'));
  assert.equal(totpAt(secret, 1), '287082');
  assert.equal(verifyTotp(secret, '287082', 59_000), 1);
  assert.equal(verifyTotp(secret, '287082', 59_000 + 120_000), null);
  assert.equal(verifyTotp(secret, 'abc123', 59_000), null);
});
test('passwords are scrypt-hashed and MFA seeds are sealed to their member', async () => {
  const h = await hashPassword('correct horse battery staple');
  assert.ok(h.startsWith('scrypt$') && !h.includes('correct'));
  assert.equal(await verifyPassword('correct horse battery staple', h), true);
  assert.equal(await verifyPassword('wrong password value', h), false);
  assert.equal(await verifyPassword('anything at all', undefined), false);
  const key = Buffer.alloc(32, 7);
  const sealed = seal(key, 'JBSWY3DPEHPK3PXP', 'mfa:a');
  assert.equal(open(key, sealed, 'mfa:a'), 'JBSWY3DPEHPK3PXP');
  assert.throws(() => open(key, sealed, 'mfa:b'));
});

// ---------- end-to-end against Postgres as the restricted website role ----------
async function platform(t) {
  const db = new PGlite();
  t.after(() => db.close());
  const sql = (f) => readFile(new URL(f, import.meta.url), 'utf8');
  for (const f of ['./fixtures/checkout-base.sql', '../db/live-checkout.sql', '../db/consultation-availability.sql', '../db/platform.sql']) await db.exec(await sql(f));
  const connect = async () => { await db.query('SET ROLE ld_platform_web'); return { query: (q, a) => db.query(q, a), release: () => db.query('RESET ROLE') }; };
  const owner = (q, a) => db.query(q, a); // database owner context
  let clock = 0;
  const call = async (action, { body, jar, method = 'POST', engineOverride, texas } = {}) => {
    const headers = { origin: ORIGIN, 'content-type': 'application/json' };
    if (jar?.cookie) headers.cookie = jar.cookie;
    const req = new Request(ORIGIN + '/api/platform/' + action, { method, headers, body: method === 'GET' ? undefined : JSON.stringify(body ?? {}) });
    const res = await handlePlatform(req, action, env, { connect, engine: engineOverride ?? engine, texasLookup: texas });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';'); const [name, value] = pair.split('=');
      const map = Object.fromEntries((jar?.cookie ?? '').split('; ').filter(Boolean).map((x) => x.split('=')));
      if (value) map[name] = value; else delete map[name];
      if (jar) jar.cookie = Object.entries(map).map(([k, v]) => `${k}=${v}`).join('; ');
    }
    return { status: res.status, body: await res.json() };
  };
  const code = (secret) => totpAt(secret, Math.floor(Date.now() / 30_000) + (clock = (clock + 1) % 2)); // alternate steps inside the ±1 window
  async function activate(inviteUrl, password = 'fixture-password-123') {
    const invite = inviteUrl.split('#invite=')[1];
    const jar = { cookie: '' };
    const accepted = await call('invite', { body: { invite, step: 'accept', password } });
    assert.equal(accepted.status, 200);
    jar.secret = accepted.body.secret;
    const done = await call('invite', { jar, body: { invite, step: 'complete', code: totpAt(jar.secret, Math.floor(Date.now() / 30_000)) } });
    assert.equal(done.status, 200, JSON.stringify(done.body));
    return jar;
  }
  const bootstrapInvite = token();
  await owner('SELECT ledger_district.platform_bootstrap_owner($1, $2, $3)', ['owner@example.test', 'Fixture Owner', tokenHash(bootstrapInvite)]);
  const ownerJar = await activate(ORIGIN + '/platform#invite=' + bootstrapInvite);
  const act = (jar, body, opts = {}) => call('action', { jar, body, ...opts });
  return { db, owner, call, act, activate, ownerJar, code };
}

test('MFA sign-in, lockout, TOTP replay, reverification and session revocation', async (t) => {
  const { owner, call, act, ownerJar } = await platform(t);
  assert.equal((await call('state', { jar: ownerJar, method: 'GET' })).body.role, 'owner');
  const anon = { cookie: '' };
  assert.equal((await call('state', { jar: anon, method: 'GET' })).status, 401);

  // Password alone never yields a session.
  const jar = { cookie: '' };
  assert.equal((await call('login', { jar, body: { email: 'owner@example.test', password: 'fixture-password-123' } })).status, 200);
  assert.equal((await call('state', { jar, method: 'GET' })).status, 401, 'pending MFA cookie is not a session');
  const step = Math.floor(Date.now() / 30_000) + 1;
  assert.equal((await call('mfa', { jar, body: { code: totpAt(ownerJar.secret, step) } })).status, 200);
  assert.equal((await call('state', { jar, method: 'GET' })).status, 200);
  // Same code again (replay) is refused.
  const replay = { cookie: '' };
  await call('login', { jar: replay, body: { email: 'owner@example.test', password: 'fixture-password-123' } });
  assert.equal((await call('mfa', { jar: replay, body: { code: totpAt(ownerJar.secret, step) } })).status, 401);

  // Sensitive operations need a recent MFA verification.
  await owner("UPDATE ledger_district.platform_sessions SET mfa_at = now() - interval '20 minutes'");
  const stale = await act(jar, { op: 'tenant.create', name: 'Ok without reverify' });
  assert.equal(stale.status, 200, 'non-sensitive op still allowed');
  const needs = await act(jar, { op: 'member.invite', email: 'p@example.test', name: 'P', role: 'preparer' });
  assert.equal(needs.status, 428); assert.equal(needs.body.reverify, true);
  // A later authenticator step (simulated: the last accepted step is moved back).
  await owner("UPDATE ledger_district.platform_members SET mfa_last_step = 0 WHERE email = 'owner@example.test'");
  assert.equal((await call('reverify', { jar, body: { code: totpAt(ownerJar.secret, Math.floor(Date.now() / 30_000)) } })).status, 200);
  assert.equal((await act(jar, { op: 'member.invite', email: 'p@example.test', name: 'P', role: 'preparer' })).status, 200);

  // Five wrong passwords lock the account, even for the correct password afterwards.
  for (let i = 0; i < 5; i++) assert.equal((await call('login', { jar: { cookie: '' }, body: { email: 'owner@example.test', password: 'wrong-password-' + i } })).status, 401);
  assert.equal((await call('login', { jar: { cookie: '' }, body: { email: 'owner@example.test', password: 'fixture-password-123' } })).status, 401);

  assert.equal((await call('logout', { jar })).status, 200);
  assert.equal((await call('state', { jar, method: 'GET' })).status, 401, 'logged-out session is revoked');
});

test('tenant isolation, role enforcement and the complete client-to-close workflow', async (t) => {
  const { db, owner, call, act, activate, ownerJar } = await platform(t);
  const acme = (await act(ownerJar, { op: 'tenant.create', name: 'Acme Fixture LLC' })).body;
  const beta = (await act(ownerJar, { op: 'tenant.create', name: 'Beta Fixture Inc' })).body;
  const invite = async (email, name, role, tenantId) => {
    const r = await act(ownerJar, { op: 'member.invite', email, name, role, tenantId });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return { id: r.body.id, jar: await activate(r.body.inviteUrl) };
  };
  const clientA = await invite('client.a@example.test', 'Client A', 'client', acme.id);
  const clientB = await invite('client.b@example.test', 'Client B', 'client', beta.id);
  const preparer = await invite('preparer@example.test', 'Pat Preparer', 'preparer');
  const reviewer = await invite('reviewer@example.test', 'Rae Reviewer', 'reviewer');
  const approver = await invite('approver@example.test', 'Avery Approver', 'approver');
  const engA = (await act(ownerJar, { op: 'engagement.create', name: 'Acme close readiness', tenantId: acme.id })).body;
  const engB = (await act(ownerJar, { op: 'engagement.create', name: 'Beta diligence', tenantId: beta.id })).body;
  for (const m of [clientA, preparer, reviewer, approver]) assert.equal((await act(ownerJar, { op: 'assignment.set', id: engA.id, memberId: m.id })).status, 200);
  assert.equal((await act(ownerJar, { op: 'assignment.set', id: engB.id, memberId: clientB.id })).status, 200);
  assert.equal((await act(ownerJar, { op: 'assignment.set', id: engB.id, memberId: clientA.id })).status, 403, 'client cannot join another organization');

  // Isolation through the API and directly in SQL as the website role.
  const stateA = (await call('state', { jar: clientA.jar, method: 'GET' })).body;
  assert.deepEqual(stateA.engagements.map((e) => e.id), [engA.id]);
  assert.equal(stateA.engagements[0].tenantId, acme.id); assert.deepEqual(stateA.tenants.map((x) => x.name), ['Acme Fixture LLC']);
  assert.equal(stateA.members, undefined); assert.equal(stateA.leads, undefined); assert.equal(stateA.events, undefined);
  assert.equal((await act(clientA.jar, { op: 'profile.save', id: engB.id, profile: profileInput() })).status, 404);
  const sessionA = tokenHash(clientA.jar.cookie.match(/__Host-ld-platform=([^;]+)/)[1]);
  await db.query('SET ROLE ld_platform_web');
  await db.query('BEGIN'); await db.query("SELECT set_config('ld.session', $1, true)", [sessionA]);
  assert.deepEqual((await db.query('SELECT id FROM ledger_district.platform_engagements')).rows.map((r) => r.id), [engA.id]);
  assert.equal((await db.query("UPDATE ledger_district.platform_engagements SET name = 'x' WHERE id = $1", [engB.id])).affectedRows ?? 0, 0);
  assert.equal((await db.query('SELECT count(*)::int AS n FROM ledger_district.platform_tasks')).rows[0].n, 0, 'clients never see staff tasks');
  for (const table of ['platform_members', 'platform_sessions']) {
    await db.query('SAVEPOINT probe');
    await assert.rejects(db.query('SELECT * FROM ledger_district.' + table), /permission denied/);
    await db.query('ROLLBACK TO SAVEPOINT probe');
  }
  await db.query('ROLLBACK'); await db.query('RESET ROLE');
  assert.deepEqual((await call('state', { jar: preparer.jar, method: 'GET' })).body.engagements.map((e) => e.id), [engA.id], 'staff see assigned work only');

  // Cascading registration by the client, then automated handoff to the owner.
  assert.equal((await act(clientA.jar, { op: 'engagement.activate', id: engA.id })).status, 403, 'client cannot activate');
  const saved = await act(clientA.jar, { op: 'profile.save', id: engA.id, profile: profileInput() });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.equal(saved.body.diagnostic.preliminary, true); assert.equal(saved.body.diagnostic.score, null, 'draft rules: no client score');
  assert.ok(stateA.catalog.softwareModules.some((m) => m.id === 'compliance360'));
  assert.ok(stateA.catalog.softwareModules.every((m) => !Object.hasOwn(m, 'price') && !Object.hasOwn(m, 'priceCents')), 'unapproved software has no checkout price');
  let ownerState = (await call('state', { jar: ownerJar, method: 'GET' })).body;
  assert.ok(ownerState.tasks.some((x) => x.key === 'intake:review' && x.role === 'owner'));
  const ownerEngagement = ownerState.engagements.find((e) => e.id === engA.id);
  assert.equal(ownerEngagement.diagnostic.preliminary, true); assert.equal(ownerEngagement.diagnostic.score, null, 'staff also sees draft scoring as provisional');
  assert.equal(ownerEngagement.handoff.header.score, null, 'draft handoff does not expose a readiness score');
  assert.ok(ownerState.outbox.some((x) => x.kind === 'registration'));

  // Owner records signed scope and legal gates, then activates.
  const checks = engine.checks(engine.profile(profileInput()));
  for (const body of [{ op: 'scope.approve', keys: checks, evidence: 'Signed SOW fixture #1' },
    { op: 'legal.record', gate: 'engagement', value: 'signed_verified', evidence: 'EL fixture' },
    { op: 'legal.record', gate: 'taxUse', value: 'not_applicable_reviewed', evidence: 'No tax return info' },
    { op: 'legal.record', gate: 'taxDisclosure', value: 'not_applicable_reviewed', evidence: 'No disclosure' },
    { op: 'engagement.activate' }]) {
    const r = await act(ownerJar, { id: engA.id, ...body });
    assert.equal(r.status, 200, body.op + ' ' + JSON.stringify(r.body));
  }
  ownerState = (await call('state', { jar: ownerJar, method: 'GET' })).body;
  assert.ok(!ownerState.tasks.some((x) => x.key === 'intake:review'), 'intake task closes on activation');
  assert.ok(ownerState.tasks.some((x) => x.key === 'finding:entity_separation' && x.role === 'reviewer'), 'unknown critical checks routed to reviewer');
  const moduleInquiry = await act(clientA.jar, { op: 'marketplace.request', id: engA.id, productId: 'financial_intelligence' });
  assert.equal(moduleInquiry.status, 200); assert.equal(moduleInquiry.body.requests.at(-1).type, 'software_inquiry');
  assert.equal(moduleInquiry.body.requests.at(-1).state, 'requested', 'request is not a purchase');
  assert.equal((await act(clientA.jar, { op: 'marketplace.request', id: engA.id, productId: 'financial_intelligence' })).status, 409, 'duplicate request is idempotently refused');

  // Role enforcement for professionals.
  assert.equal((await act(preparer.jar, { op: 'finding.record', id: engA.id, key: checks[0], result: 'green', evidence: 'x' })).status, 403);
  for (const key of checks) {
    const r = await act(reviewer.jar, { op: 'finding.record', id: engA.id, key, result: 'green', evidence: 'Workpaper ' + key });
    assert.equal(r.status, 200);
  }
  const reviewerTasks = (await call('state', { jar: reviewer.jar, method: 'GET' })).body.tasks;
  assert.ok(!reviewerTasks.some((x) => x.key.startsWith('finding:')), 'resolved findings withdraw their tasks');

  // Change order: reviewer proposes, client decides.
  await owner("UPDATE ledger_district.platform_engagements SET doc = jsonb_set(doc, '{scope}', (doc->'scope') - 'sod') WHERE id = $1", [engA.id]);
  const proposed = await act(reviewer.jar, { op: 'change.propose', id: engA.id, key: 'sod', scope: 'Segregation of duties remediation' });
  assert.equal(proposed.status, 200, JSON.stringify(proposed.body));
  const change = proposed.body.changeOrders.find((c) => c.key === 'sod');
  assert.equal((await act(reviewer.jar, { op: 'change.decide', id: engA.id, changeId: change.id, decision: 'accepted' })).status, 403);
  assert.equal((await act(clientA.jar, { op: 'change.decide', id: engA.id, changeId: change.id, decision: 'accepted' })).status, 200);

  // Compliance360 obligations.
  const ob = await act(reviewer.jar, { op: 'obligation.add', id: engA.id, title: 'Texas franchise tax report', authority: 'Texas Tax Code ch. 171 (reviewed)', due: '2027-05-15' });
  assert.equal(ob.status, 200);
  assert.equal((await act(reviewer.jar, { op: 'obligation.resolve', id: engA.id, obligationId: ob.body.obligations[0].id, evidence: 'Filed confirmation fixture' })).status, 200);

  // Close control: blocked under draft rules; with approved rules needs three different people in order.
  assert.equal((await act(ownerJar, { op: 'close.create', id: engA.id, period: '2026-11' })).status, 409);
  const opened = await act(ownerJar, { op: 'close.create', id: engA.id, period: '2026-11' }, { engineOverride: approvedEngine });
  assert.equal(opened.status, 200, JSON.stringify(opened.body));
  const closeId = opened.body.close[0].id;
  const sign = (who) => act(who.jar, { op: 'close.sign', id: engA.id, closeId, evidence: 'WP-1' }, { engineOverride: approvedEngine });
  assert.equal((await sign(reviewer)).status, 403, 'reviewer cannot sign before preparer');
  assert.equal((await sign(preparer)).status, 200);
  assert.equal((await sign(preparer)).status, 403);
  assert.equal((await sign(reviewer)).status, 200);
  const locked = await sign(approver);
  assert.equal(locked.body.close[0].state, 'locked');
  assert.deepEqual(locked.body.close[0].approvals.map((a) => a.name), ['Pat Preparer', 'Rae Reviewer', 'Avery Approver']);
  const clientView = (await call('state', { jar: clientA.jar, method: 'GET' })).body.engagements[0];
  assert.equal(clientView.close[0].approvals, undefined, 'client sees stage only');
  assert.ok(clientView.diagnostic.rows.every((r) => r.evidence === undefined), 'client never sees reviewer evidence');

  // Texas public records: owner maps, reviewer refreshes through the server adapter.
  assert.equal((await act(ownerJar, { op: 'texas.map', id: engA.id, taxpayerId: '12345678901', evidence: 'Comptroller search match fixture' })).status, 200);
  const fixtureLookup = async (taxpayer) => ({ retrievedAt: new Date().toISOString(), source: 'Texas Comptroller Public API', taxpayer,
    sales: { state: 'retrieved', fields: { STATUS: 'Active' } }, franchise: { state: 'not_found', fields: {} }, locations: { state: 'retrieved', firstPageOnly: true, rows: [] },
    interpretation: 'Public record evidence only; not confirmation of tax liability, filing status, or compliance.' });
  assert.equal((await act(clientA.jar, { op: 'texas.refresh', id: engA.id }, { texas: fixtureLookup })).status, 403);
  const tx = await act(reviewer.jar, { op: 'texas.refresh', id: engA.id }, { texas: fixtureLookup });
  assert.equal(tx.status, 200); assert.equal(tx.body.texas.sales.fields.STATUS, 'Active');
  assert.equal((await act(reviewer.jar, { op: 'texas.refresh', id: engA.id }, { texas: fixtureLookup })).status, 429);

  // Revision history and the hash-chained, append-only audit log.
  const revisions = (await owner('SELECT count(*)::int AS n FROM ledger_district.platform_engagement_revisions WHERE engagement_id = $1', [engA.id])).rows[0].n;
  assert.ok(revisions > 20);
  const events = (await owner('SELECT at::text AS at, actor, op, target, prev_hash, hash FROM ledger_district.platform_audit ORDER BY seq')).rows;
  let prev = 'GENESIS';
  const { createHash } = await import('node:crypto');
  for (const e of events) {
    assert.equal(e.prev_hash, prev);
    prev = e.hash;
  }
  assert.ok(events.length > 30);
  await assert.rejects(owner("UPDATE ledger_district.platform_audit SET op = 'x'"), /append-only/);
  await assert.rejects(owner('DELETE FROM ledger_district.platform_audit'), /append-only/);
  await assert.rejects(owner('UPDATE ledger_district.platform_engagement_revisions SET op = $1', ['x']), /append-only/);
  assert.ok(createHash);

  // Disabling a member ends their session immediately.
  await owner("UPDATE ledger_district.platform_members SET mfa_last_step = 0 WHERE email = 'owner@example.test'");
  assert.equal((await call('reverify', { jar: ownerJar, body: { code: totpAt(ownerJar.secret, Math.floor(Date.now() / 30_000)) } })).status, 200);
  assert.equal((await act(ownerJar, { op: 'member.disable', memberId: preparer.id })).status, 200);
  assert.equal((await call('state', { jar: preparer.jar, method: 'GET' })).status, 401);
  assert.equal((await call('state', { jar: clientB.jar, method: 'GET' })).body.engagements.length, 1);
});

test('staff task completion follows assigned task role and owner outbox review requires fresh MFA', async (t) => {
  const { owner, call, act, activate, ownerJar } = await platform(t);
  const tenant = (await act(ownerJar, { op: 'tenant.create', name: 'Task Role Fixture' })).body;
  const engagement = (await act(ownerJar, { op: 'engagement.create', name: 'Task Role Control', tenantId: tenant.id })).body;
  async function staff(email, name, role) {
    const invited = await act(ownerJar, { op: 'member.invite', email, name, role });
    assert.equal(invited.status, 200);
    await act(ownerJar, { op: 'assignment.set', id: engagement.id, memberId: invited.body.id });
    return { id: invited.body.id, jar: await activate(invited.body.inviteUrl) };
  }
  const preparer = await staff('task.preparer@example.test', 'Pat Preparer', 'preparer');
  const reviewer = await staff('task.reviewer@example.test', 'Rae Reviewer', 'reviewer');
  const taskId = (await owner(`INSERT INTO ledger_district.platform_tasks (engagement_id, tenant_id, key, title, role, due, state)
    VALUES ($1, $2, 'review-only', 'Reviewer task', 'reviewer', current_date, 'open') RETURNING id`, [engagement.id, tenant.id])).rows[0].id;
  assert.equal((await act(preparer.jar, { op: 'task.complete', taskId })).status, 404, 'an assigned preparer cannot complete a reviewer task');
  const preparerState = await call('state', { jar: preparer.jar, method: 'GET' });
  const reviewerState = await call('state', { jar: reviewer.jar, method: 'GET' });
  assert.ok(!preparerState.body.tasks.some((task) => task.id === taskId), 'preparers cannot read reviewer-only tasks');
  assert.ok(reviewerState.body.tasks.some((task) => task.id === taskId), 'assigned reviewers can read reviewer tasks');
  assert.equal((await act(reviewer.jar, { op: 'task.complete', taskId })).status, 200, 'the assigned reviewer can complete the reviewer task');

  const outboxId = (await owner(`INSERT INTO ledger_district.platform_outbox (kind, subject, body, dedupe_key)
    VALUES ('registration', 'Fixture', 'Internal review', 'outbox-mfa-fixture') RETURNING id`)).rows[0].id;
  await owner(`UPDATE ledger_district.platform_sessions SET mfa_at = now() - interval '20 minutes'
    WHERE member_id = (SELECT id FROM ledger_district.platform_members WHERE email = 'owner@example.test')`);
  assert.equal((await act(ownerJar, { op: 'outbox.review', outboxId })).status, 428, 'outbox review requires a recent MFA check');
  await owner("UPDATE ledger_district.platform_members SET mfa_last_step = 0 WHERE email = 'owner@example.test'");
  const code = totpAt(ownerJar.secret, Math.floor(Date.now() / 30_000) + 1);
  assert.equal((await call('reverify', { jar: ownerJar, body: { code } })).status, 200);
  assert.equal((await act(ownerJar, { op: 'outbox.review', outboxId })).status, 200);
  const reviewed = await call('state', { jar: ownerJar, method: 'GET' });
  assert.ok(reviewed.body.events.some((event) => event.type === 'outbox.review' && event.target === outboxId), 'outbox review is audit logged');
});

test('marketing pipeline: campaigns, permission gate, suppression and owner-only access', async (t) => {
  const { act, call, activate, ownerJar } = await platform(t);
  const c = await act(ownerJar, { op: 'campaign.create', name: 'ERP Q1', kind: 'integration', source: 'linkedin' });
  assert.equal(c.status, 200); assert.match(c.body.link, /utm_campaign=ERP\+Q1/);
  const lead = await act(ownerJar, { op: 'lead.add', company: 'Prospect Co', email: 'Buyer@Example.test', source: 'referral', permission: 'not_reviewed', campaignId: c.body.id });
  assert.equal(lead.body.email, 'buyer@example.test');
  assert.equal((await act(ownerJar, { op: 'lead.add', company: 'Dup', email: 'buyer@example.test', source: 'x', permission: 'not_reviewed' })).status, 409);
  assert.equal((await act(ownerJar, { op: 'lead.stage', id: lead.body.id, stage: 'contacted' })).status, 409, 'permission review first');
  assert.equal((await act(ownerJar, { op: 'lead.suppress', id: lead.body.id })).status, 200);
  assert.equal((await act(ownerJar, { op: 'lead.stage', id: lead.body.id, stage: 'qualified' })).status, 409, 'suppressed stays suppressed');
  const state = (await call('state', { jar: ownerJar, method: 'GET' })).body;
  assert.equal(state.leads[0].stage, 'suppressed'); assert.equal(state.campaigns.length, 1);
  const t1 = (await act(ownerJar, { op: 'tenant.create', name: 'Client Org' })).body;
  const inv = await act(ownerJar, { op: 'member.invite', email: 'c@example.test', name: 'C', role: 'client', tenantId: t1.id });
  const client = await activate(inv.body.inviteUrl);
  assert.equal((await act(client, { op: 'campaign.create', name: 'x', kind: 'ma', source: 'y' })).status, 403);
});

test('closed when not configured and rejects cross-site requests', async () => {
  const req = new Request(ORIGIN + '/api/platform/login', { method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body: '{}' });
  assert.equal((await handlePlatform(req, 'login', {}, { connect: async () => { throw new Error('no db'); } })).status, 503);
  const cross = new Request(ORIGIN + '/api/platform/login', { method: 'POST', headers: { origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' });
  assert.equal((await handlePlatform(cross, 'login', env, { connect: async () => { throw new Error('no db'); } })).status, 403);
});

test('platform migration rolls back cleanly and re-applies', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  const sql = (f) => readFile(new URL(f, import.meta.url), 'utf8');
  await db.exec('CREATE ROLE ld_platform_web NOLOGIN'); // simulate an operator-managed role that predates this migration
  for (const f of ['./fixtures/checkout-base.sql', '../db/live-checkout.sql', '../db/consultation-availability.sql', '../db/platform.sql', '../db/rollback/platform.down.sql']) await db.exec(await sql(f));
  assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname LIKE 'platform\_%'")).rows[0].n, 0);
  assert.equal((await db.query("SELECT to_regclass('ledger_district.platform_members') AS t")).rows[0].t, null);
  assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_roles WHERE rolname = 'ld_platform_web'")).rows[0].n, 1, 'rollback leaves operator-managed role intact');
  assert.ok((await db.query("SELECT to_regclass('ledger_district.leads') AS t")).rows[0].t, 'CRM untouched');
  await db.exec(await sql('../db/platform.sql'));
  assert.equal((await db.query("SELECT count(*)::int AS n FROM pg_proc WHERE proname LIKE 'platform\_%'")).rows[0].n, 30);
});
