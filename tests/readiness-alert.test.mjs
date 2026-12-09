import assert from 'node:assert/strict';
import test from 'node:test';
import { readinessStatus, submitReadiness } from '../app/api/readiness-alert/mail.mjs';

const env = {
  VERCEL: '1', VERCEL_ENV: 'production', RESEND_API_KEY: 'fixture-key',
  LD_READINESS_FROM_EMAIL: 'readiness@example.invalid',
  LD_PUBLIC_INQUIRIES_ENABLED: 'true',
  LD_PROD_DB_HOST: 'fixture.neon.tech',
  LD_PROD_WEB_PASSWORD: 'fixture-password-with-24-characters',
  LD_INQUIRY_RATE_SECRET: 'a'.repeat(64),
};
const lead = {
  schema_version: 1, lead_id: 'ab960bf2-5e20-423e-9d38-05de0b09f80d', consent: { inquiry: true },
  contact: { name: 'Fixture Owner', email: 'owner@example.invalid', company: 'Fixture Company' },
  profile: { code: '23', industry: 'Construction', model: 'Project work', revenue: 'Under $5M',
    year: '2026', entity: 'LLC', basis: 'Accrual', goal: 'Clean monthly close' },
  score: 80,
  findings: Array.from({ length: 8 }, (_, index) => ({ prompt: `Fixture question ${index + 1}`, answer: 'Fixture answer', points: 5 })),
  to: 'do-not-send@example.invalid',
};

function request(input = lead, headers = {}) {
  return new Request('https://www.ledgerdistrict.com/api/readiness-alert', {
    method: 'POST',
    headers: { host: 'www.ledgerdistrict.com', origin: 'https://www.ledgerdistrict.com',
      'content-type': 'application/json', 'x-vercel-forwarded-for': '192.0.2.1', ...headers },
    body: JSON.stringify(input),
  });
}

function unexpectedDelivery() {
  assert.fail('The provider must not be called');
}

test('invalid requests and missing sender never reach the mail provider', async () => {
  assert.deepEqual(await readinessStatus(env).json(), { enabled: true });
  const disabled = { ...env, LD_READINESS_FROM_EMAIL: '' };
  assert.deepEqual(await readinessStatus(disabled).json(), { enabled: false });
  assert.equal((await submitReadiness(request(), disabled, unexpectedDelivery)).status, 503);
  assert.equal((await submitReadiness(request(lead, { origin: 'https://example.invalid' }), env, unexpectedDelivery)).status, 403);
  assert.equal((await submitReadiness(request({ ...lead, consent: {} }), env, unexpectedDelivery)).status, 400);
  assert.equal((await submitReadiness(request({ ...lead, extra: 'x'.repeat(17000) }), env, unexpectedDelivery)).status, 413);
});

test('provider receives only the fixed recipient, calculated score and stable retry key', async () => {
  let attempts = 0;
  let crmAttempts = 0;
  const writeCrm = async (assessment) => {
    crmAttempts++;
    assert.equal(assessment.id, lead.lead_id);
  };
  const provider = async (url, options) => {
    attempts++;
    assert.equal(url, 'https://api.resend.com/emails');
    assert.equal(options.headers['Idempotency-Key'], `ledger-district-readiness/${lead.lead_id}`);
    const message = JSON.parse(options.body);
    assert.deepEqual(message.to, ['info@ledgerdistrict.com']);
    assert.equal(message.from, 'Ledger District <readiness@example.invalid>');
    assert.match(message.text, /Self-reported readiness score: 40\/80/);
    return attempts === 1 ? new Response('', { status: 500 }) : Response.json({ id: 'provider-fixture-id' });
  };
  assert.equal((await submitReadiness(request(), env, provider, writeCrm)).status, 502);
  const accepted = await submitReadiness(request(), env, provider, writeCrm);
  assert.equal(accepted.status, 202);
  assert.equal(crmAttempts, 2);
  assert.deepEqual(await accepted.json(), { accepted: true, lead_id: lead.lead_id });
});
