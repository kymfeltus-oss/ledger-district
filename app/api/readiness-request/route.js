import { createHash } from 'node:crypto';
import { productionPool, writeInquiry } from '../website-inquiry/db.mjs';
import { ownerEmailAlertsEnabled } from '../../../lib/owner-email-alerts.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const host = 'www.ledgerdistrict.com';
const recipient = 'info@ledgerdistrict.com';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const email = /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,63}$/i;
const windowMs = 15 * 60 * 1000;
const attempts = new Map();

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function line(value, maximum) {
  if (typeof value !== 'string') return null;
  const valueTrimmed = value.trim();
  return valueTrimmed && valueTrimmed.length <= maximum && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(valueTrimmed) ? valueTrimmed : null;
}

function enabled(env) {
  const alertsConfigured = !ownerEmailAlertsEnabled(env) ||
    (env.RESEND_API_KEY && line(env.LD_READINESS_FROM_EMAIL, 254) && email.test(env.LD_READINESS_FROM_EMAIL));
  return env.VERCEL === '1' && env.VERCEL_ENV === 'production' &&
    env.LD_PUBLIC_INQUIRIES_ENABLED === 'true' &&
    /^[a-z0-9.-]+\.neon\.tech$/i.test(env.LD_PROD_DB_HOST || '') &&
    !(env.LD_PROD_DB_HOST || '').includes('-pooler.') &&
    typeof env.LD_PROD_WEB_PASSWORD === 'string' && env.LD_PROD_WEB_PASSWORD.length >= 24 &&
    /^[0-9a-f]{64}$/i.test(env.LD_INQUIRY_RATE_SECRET || '') && alertsConfigured;
}

function withinBudget(ip) {
  const now = Date.now();
  for (const [key, entry] of attempts) if (now - entry.start >= windowMs) attempts.delete(key);
  const entry = attempts.get(ip) || { start: now, count: 0 };
  if (entry.count >= 5) return false;
  entry.count++;
  attempts.set(ip, entry);
  return true;
}

async function readJson(request, maximum) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') return null;
  const body = await request.arrayBuffer();
  if (body.byteLength > maximum) return { tooLarge: true };
  return JSON.parse(Buffer.from(body).toString('utf8'));
}

export async function GET() {
  return reply({ enabled: enabled(process.env) });
}

export async function POST(request) {
  if (request.headers.get('host') !== host || request.headers.get('origin') !== `https://${host}`) {
    return reply({ error: 'Submit from the Ledger District website.' }, 403);
  }
  if (!enabled(process.env)) return reply({ error: 'Online service-request delivery is unavailable.' }, 503);

  let input;
  try { input = await readJson(request, 20000); }
  catch { return reply({ error: 'Invalid service request.' }, 400); }
  if (input?.tooLarge) return reply({ error: 'Service request is too large.' }, 413);
  if (!input || input.schema_version !== 1 || input.event_type !== 'service_request' ||
      !uuid.test(input.request_id || '') || !['consultation', 'executive', 'express'].includes(input.request_type) ||
      input.consent?.service_request !== true) return reply({ error: 'Complete the request and confirm consent.' }, 400);

  const assessment = input.assessment;
  const name = line(assessment?.contact?.name, 100);
  const company = line(assessment?.contact?.company, 150);
  const address = line(assessment?.contact?.email, 254);
  if (!name || !company || !address || !email.test(address) || assessment?.schema_version !== 1 || !uuid.test(assessment?.lead_id || '') ||
      assessment?.consent?.inquiry !== true) return reply({ error: 'Complete the assessment and confirm consent.' }, 400);
  const note = line(input.note || '', 1000) || '';

  const ip = (request.headers.get('x-vercel-forwarded-for') || 'unknown').split(',')[0].trim();
  if (!withinBudget(ip)) return reply({ error: 'Too many requests. Try again later.' }, 429);
  const ipToken = createHash('sha256').update(ip).digest('hex');
  const mapping = input.request_type === 'consultation'
    ? { service: 'paid', title: 'Professional Consultation', path: '/consultation', objective: 'Evaluate a project' }
    : input.request_type === 'executive'
      ? { service: 'paid', title: 'Professional Consultation', path: '/consultation', objective: 'Evaluate a project' }
      : { service: 'other', title: 'Other', path: '/', objective: 'Other service inquiry' };

  try {
    const receipt = await writeInquiry(productionPool(), {
      id: input.request_id,
      name,
      email: address,
      ...mapping,
      preferred: null,
      privacy: true,
    }, ipToken);
    if (receipt !== input.request_id) throw new Error('CRM receipt mismatch');
    if (!ownerEmailAlertsEnabled(process.env)) {
      return reply({ accepted: true, request_id: input.request_id, receipt_id: receipt }, 202);
    }

    const requestLabel = input.request_type === 'executive'
      ? 'Executive consultation — $150/hr'
      : input.request_type === 'express'
        ? 'Ledger District EXPRESS Review'
        : 'Consultation';
    const text = [
      'Ledger District service request',
      `Request reference: ${input.request_id}`,
      `Assessment reference: ${assessment.lead_id}`,
      `Service: ${requestLabel}`,
      `Name: ${name}`,
      `Email: ${address}`,
      `Company: ${company}`,
      `Additional context: ${note || 'None'}`,
      '',
      'This request does not confirm a booking or payment.',
    ].join('\n');
    const result = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'Idempotency-Key': `ledger-district-request/${input.request_id}`,
      },
      body: JSON.stringify({
        from: `Ledger District <${process.env.LD_READINESS_FROM_EMAIL}>`,
        to: [recipient],
        subject: `Ledger District ${requestLabel} request`,
        text,
      }),
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    if (result.ok && typeof (await result.json()).id === 'string') {
      return reply({ accepted: true, request_id: input.request_id, receipt_id: receipt }, 202);
    }
  } catch {
    // Provider failures do not return success-shaped receipts.
  }
  return reply({ error: 'Request acceptance could not be confirmed.' }, 502);
}
