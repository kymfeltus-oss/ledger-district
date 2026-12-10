import { createHash } from 'node:crypto';
import { productionPool, writeInquiry } from '../../website-inquiry/db.mjs';
import { readBody, BodyTooLarge } from '../../../../lib/bounded-body.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const host = 'www.ledgerdistrict.com';
const email = /^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,63}$/i;

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}
function line(value, maximum) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed && trimmed.length <= maximum && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(trimmed) ? trimmed : null;
}
function deterministicUuid(value) {
  const bytes = createHash('sha256').update(value).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
function configuration(env) {
  if (env.VERCEL_ENV === 'production' && env.LD_TEST_CHECKOUTS_ENABLED === 'true') {
    if (!/^sk_test_[A-Za-z0-9]+$/.test(env.STRIPE_TEST_SECRET_KEY || '') ||
        !/^plink_[A-Za-z0-9]+$/.test(env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_ID || '') ||
        !/^https:\/\/buy\.stripe\.com\/test_[A-Za-z0-9]+$/.test(env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_URL || '')) return null;
    return { key: env.STRIPE_TEST_SECRET_KEY, live: false, link: env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_URL,
      paymentLinkId: env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_ID };
  }
  if (env.VERCEL === '1' && env.VERCEL_ENV === 'production') {
    if (env.LD_DIAGNOSTIC_LIVE_ENABLED !== 'true') return null;
    if (!/^sk_live_[A-Za-z0-9]+$/.test(env.STRIPE_LIVE_SECRET_KEY || '') ||
        !/^whsec_[A-Za-z0-9]+$/.test(env.STRIPE_LIVE_WEBHOOK_SECRET || '')) return null;
    return { key: env.STRIPE_LIVE_SECRET_KEY, live: true, link: env.LD_DIAGNOSTIC_LIVE_PAYMENT_LINK_URL || '',
      paymentLinkId: env.LD_DIAGNOSTIC_LIVE_PAYMENT_LINK_ID || '' };
  }
  if (!/^sk_test_[A-Za-z0-9]+$/.test(env.STRIPE_TEST_SECRET_KEY || '') ||
      !/^https:\/\/buy\.stripe\.com\/test_[A-Za-z0-9]+$/.test(env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_URL || '')) return null;
  return { key: env.STRIPE_TEST_SECRET_KEY, live: false, link: env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_URL || '',
    paymentLinkId: env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_ID || '' };
}

export async function POST(request) {
  if (request.headers.get('host') !== host || request.headers.get('origin') !== `https://${host}`) {
    return reply({ error: 'Submit from the Ledger District website.' }, 403);
  }
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return reply({ error: 'JSON required.' }, 415);
  }
  const config = configuration(process.env);
  if (!config) return reply({ error: 'Verified diagnostic checkout unavailable.' }, 503);
  let input;
  try { input = JSON.parse((await readBody(request, 8192)).toString('utf8')); }
  catch (error) { return reply({ error: error instanceof BodyTooLarge ? 'Diagnostic request is too large.' : 'Invalid diagnostic request.' }, error instanceof BodyTooLarge ? 413 : 400); }
  if (!input || typeof input.session_id !== 'string') return reply({ error: 'Invalid payment session.' }, 400);
  const sessionPattern = config.live ? /^cs_live_[A-Za-z0-9]{8,180}$/ : /^cs_test_[A-Za-z0-9]{8,180}$/;
  if (!sessionPattern.test(input.session_id)) return reply({ error: 'Invalid payment session.' }, 400);

  const name = line(input.name, 100);
  const company = line(input.company, 150);
  const address = line(input.email, 254);
  const assessmentId = line(input.assessment_id, 64);
  if (!name || !company || !address || !email.test(address) || !/^[0-9a-f-]{36}$/i.test(assessmentId || '')) {
    return reply({ error: 'Complete the assessment before diagnostic verification.' }, 400);
  }
  let session;
  try {
    const result = await fetch(`https://api.stripe.com/v1/checkout/sessions/${input.session_id}?expand[]=payment_intent&expand[]=line_items`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${config.key}`, 'Stripe-Version': '2026-09-30.endive' },
      redirect: 'error',
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    });
    if (!result.ok) return reply({ error: 'Payment verification unavailable.' }, 502);
    session = await result.json();
  } catch {
    return reply({ error: 'Payment verification unavailable.' }, 502);
  }
  if (session.id !== input.session_id || session.object !== 'checkout.session' ||
      session.livemode !== config.live || session.mode !== 'payment' ||
      session.status !== 'complete' || session.payment_status !== 'paid' ||
      session.amount_total !== 9900 || session.currency !== 'usd' ||
      session.line_items?.has_more !== false ||
      session.line_items?.data?.length !== 1 ||
      session.line_items?.data?.[0]?.quantity !== 1 ||
      session.line_items?.data?.[0]?.price?.type !== 'one_time' ||
      session.line_items?.data?.[0]?.price?.currency !== 'usd' ||
      session.line_items?.data?.[0]?.price?.unit_amount !== 9900 ||
      (config.paymentLinkId && session.payment_link !== config.paymentLinkId)) {
    return reply({ accepted: false, error: 'Payment is not verified.' }, 402);
  }

  const receiptId = deterministicUuid(`ledger-district-diagnostic/${input.session_id}`);
  const allowedFinding = /^(Statement format:|Periods:|Evidence coverage:|Reconciliation exceptions:|Fiscal year:|Accounting basis:)/;
  const findings = Array.isArray(input.findings)
    ? input.findings.slice(0, 12).filter(v => typeof v === 'string' && allowedFinding.test(v)).map(v => v.slice(0, 250))
    : [];
  const ip = (request.headers.get('x-vercel-forwarded-for') || 'unknown').split(',')[0].trim();
  const ipToken = createHash('sha256').update(ip).digest('hex');
  try {
    const crmReceipt = await writeInquiry(productionPool(), {
      id: receiptId,
      name,
      email: address,
      service: 'other',
      title: 'Other',
      path: '/',
      objective: 'Other service inquiry',
      preferred: null,
      privacy: true,
    }, ipToken);
    if (crmReceipt !== receiptId) throw new Error('CRM mismatch');

    if (process.env.RESEND_API_KEY && process.env.LD_READINESS_FROM_EMAIL) {
      const text = [
        'Ledger District $99 Zero-Upload P&L Diagnostic',
        `CRM receipt: ${crmReceipt}`,
        `Stripe session: ${input.session_id}`,
        `Assessment reference: ${assessmentId}`,
        `Name: ${name}`,
        `Email: ${address}`,
        `Company: ${company}`,
        '',
        'Redacted findings:',
        ...(findings.length ? findings.map(v => `- ${v}`) : ['- No statement findings were supplied']),
        '',
        'No source statement, uploaded file or confidential financial document was received.',
      ].join('\n');
      const sent = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
          'Content-Type': 'application/json',
          'Idempotency-Key': `ledger-district-diagnostic/${receiptId}`,
        },
        body: JSON.stringify({
          from: `Ledger District <${process.env.LD_READINESS_FROM_EMAIL}>`,
          to: ['info@ledgerdistrict.com'],
          subject: 'Ledger District $99 P&L Diagnostic payment verified',
          text,
        }),
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(10000),
      });
      if (!sent.ok) throw new Error('Email not accepted');
    }
    return reply({ accepted: true, session_id: input.session_id, receipt_id: crmReceipt }, 202);
  } catch {
    return reply({ error: 'Verified payment receipt could not be confirmed.' }, 502);
  }
}
