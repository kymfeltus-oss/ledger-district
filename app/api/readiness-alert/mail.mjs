import { isIP } from 'node:net';
import { BodyTooLarge, readBody } from '../../../lib/bounded-body.ts';
import { ownerEmailAlertsEnabled } from '../../../lib/owner-email-alerts.mjs';

const host = 'www.ledgerdistrict.com';
const recipient = 'info@ledgerdistrict.com';
const email = /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,63}$/i;
const reference = /^(?:[a-f0-9]{32}|[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12})$/;
const profileFields = {
  code: 'Industry code', industry: 'Industry', model: 'Business model', revenue: 'Revenue range',
  year: 'Reporting year', entity: 'Entity type', basis: 'Bookkeeping basis', goal: 'Primary goal',
};

const windowMs = 15 * 60 * 1000;
const perClientLimit = 5;
const instanceLimit = 30;
let windowStart = 0;
let attempts = 0;
const clientAttempts = new Map();

function withinBudget(client) {
  const now = Date.now();
  if (now - windowStart >= windowMs) {
    windowStart = now;
    attempts = 0;
    clientAttempts.clear();
  }
  const used = clientAttempts.get(client) ?? 0;
  if (attempts >= instanceLimit || used >= perClientLimit) return false;
  attempts++;
  clientAttempts.set(client, used + 1);
  return true;
}

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function line(value, maximum) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maximum && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(trimmed) ? trimmed : null;
}

function configuration(env) {
  const from = line(env.LD_READINESS_FROM_EMAIL, 254);
  return env.VERCEL === '1' && env.VERCEL_ENV === 'production' && env.RESEND_API_KEY && from && email.test(from)
    ? { from, apiKey: env.RESEND_API_KEY }
    : null;
}

function crmConfiguration(env) {
  return env.VERCEL === '1' && env.VERCEL_ENV === 'production' &&
    env.LD_PUBLIC_INQUIRIES_ENABLED === 'true' &&
    /^[a-z0-9.-]+\.neon\.tech$/i.test(env.LD_PROD_DB_HOST || '') &&
    !(env.LD_PROD_DB_HOST || '').includes('-pooler.') &&
    typeof env.LD_PROD_WEB_PASSWORD === 'string' && env.LD_PROD_WEB_PASSWORD.length >= 24 &&
    /^[0-9a-f]{64}$/i.test(env.LD_INQUIRY_RATE_SECRET || '');
}

export function readinessStatus(env) {
  const alertsEnabled = ownerEmailAlertsEnabled(env);
  return reply({ enabled: Boolean(crmConfiguration(env) && (!alertsEnabled || configuration(env))) });
}

function formatAssessment(input) {
  if (input?.schema_version !== 1 || input.consent?.inquiry !== true || typeof input.lead_id !== 'string' ||
      !reference.test(input.lead_id) || !Array.isArray(input.findings) || input.findings.length !== 8) return null;
  const name = line(input.contact?.name, 100);
  const company = line(input.contact?.company, 150);
  const address = line(input.contact?.email, 254);
  if (!name || !company || !address || !email.test(address)) return null;

  const profile = Object.entries(profileFields).map(([key, label]) => {
    const value = line(input.profile?.[key], 250);
    return value && `${label}: ${value}`;
  });
  if (profile.some(value => !value)) return null;

  let score = 0;
  const answers = [];
  for (const [index, finding] of input.findings.entries()) {
    const prompt = line(finding?.prompt, 350);
    const answer = line(finding?.answer, 550);
    if (!prompt || !answer || ![0, 5, 10].includes(finding.points)) return null;
    score += finding.points;
    answers.push(`${index + 1}. ${prompt}\n${answer} (${finding.points}/10)`);
  }

  return {
    id: input.lead_id,
    name,
    company,
    address,
    text: ['Ledger District Financial Readiness Check', `Reference: ${input.lead_id}`, '',
      `Name: ${name}`, `Email: ${address}`, `Company: ${company}`, ...profile,
      '', `Self-reported readiness score: ${score}/80`, '', ...answers].join('\n'),
  };
}

export async function submitReadiness(request, env, send = fetch, writeCrm = null) {
  if (request.headers.get('host') !== host || request.headers.get('origin') !== `https://${host}`) {
    return reply({ error: 'Submit from the Ledger District readiness page.' }, 403);
  }
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return reply({ error: 'Use the readiness assessment form.' }, 415);
  }

  let assessment;
  try {
    const body = await readBody(request, 16384);
    assessment = formatAssessment(JSON.parse(body.toString('utf8')));
  } catch (error) {
    if (error instanceof BodyTooLarge) return reply({ error: 'Assessment is too large.' }, 413);
  }
  if (!assessment) return reply({ error: 'Complete the assessment and confirm consent.' }, 400);

  const alertsEnabled = ownerEmailAlertsEnabled(env);
  const config = alertsEnabled ? configuration(env) : null;
  if ((alertsEnabled && !config) || !crmConfiguration(env) || typeof writeCrm !== 'function') {
    return reply({ error: 'Online assessment delivery is unavailable.' }, 503);
  }
  const client = request.headers.get('x-vercel-forwarded-for')?.split(',')[0].trim() ?? '';
  if (!withinBudget(isIP(client) ? client : 'unknown')) {
    return reply({ error: 'Too many attempts. Try again later.' }, 429);
  }

  try {
    await writeCrm(assessment);
    if (!alertsEnabled) return reply({ accepted: true, lead_id: assessment.id }, 202);

    const providerMessage = assessment.text;
    const result = await send('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `ledger-district-readiness/${assessment.id}`,
      },
      body: JSON.stringify({ from: `Ledger District <${config.from}>`, to: [recipient],
        subject: 'Ledger District Financial Readiness Check', text: providerMessage }),
      redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(10000),
    });
    if (result.ok && typeof (await result.json()).id === 'string') {
      return reply({ accepted: true, lead_id: assessment.id }, 202);
    }
  } catch {
    // Return a generic error. Provider errors can contain private request information.
  }
  return reply({ error: 'Email acceptance could not be confirmed.' }, 502);
}
