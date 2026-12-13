import { createHmac, timingSafeEqual } from 'node:crypto';
import { BodyTooLarge, readBody } from './bounded-body.ts';
import { acceptsBrowserOrigin } from './request-origin.ts';
import { validWebhookSignature } from './webhook-signature.ts';
import { checkoutOrigin, emailPattern, liveCheckoutConfig, liveOffers, orderPattern, sessionPattern, slotLabel, stripeAccount } from './live-checkout-config.mjs';
import { ownerEmailAlertsEnabled } from './owner-email-alerts.mjs';
import { checkLivePrice, createLiveSession, liveSessionMatches, retrieveLiveSession, stripeCheckoutUrl } from './live-checkout-stripe.mjs';

const uuidV4 = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;
const fulfilledStates = ['paid', 'review'];

const reply = (data, status = 200, headers = {}) => Response.json(data, {
  status,
  headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', ...headers },
});

const digest = (key, value) => createHmac('sha256', key).update(value).digest('hex');

function orderId(key, attempt) {
  const hash = digest(key, 'checkout-order/' + attempt);
  return [hash.slice(0, 8), hash.slice(8, 12), hash.slice(12, 16), hash.slice(16, 20), hash.slice(20, 32)].join('-');
}

function receiptProof(key, id) {
  return digest(key, 'checkout-access/' + id);
}

export function receiptCookieName(id) {
  return '__Host-ld-receipt-' + id;
}

export function validReceiptProof(key, id, token) {
  return orderPattern.test(id ?? '') && /^[a-f0-9]{64}$/.test(token ?? '') &&
    timingSafeEqual(Buffer.from(receiptProof(key, id), 'hex'), Buffer.from(token, 'hex'));
}

function readOrderInput(data) {
  const fields = ['service', 'attempt', 'name', 'email', 'slot', 'privacy'];
  if (!data || typeof data !== 'object' || Object.keys(data).length !== fields.length ||
      !fields.every(field => Object.hasOwn(data, field)) || typeof data.service !== 'string' ||
      !Object.hasOwn(liveOffers, data.service) || typeof data.attempt !== 'string' ||
      !uuidV4.test(data.attempt) || data.privacy !== true ||
      typeof data.name !== 'string' || typeof data.email !== 'string' || data.name.length > 100 ||
      data.email.length > 254) return null;

  const name = data.name.normalize('NFKC').trim();
  const email = data.email.trim().toLowerCase();
  if (name.length > 100 || !/\p{L}/u.test(name) || !/^[-\p{L}\p{M}\p{N} .,'’&()]+$/u.test(name) ||
      /\d(?:[ .-]?\d){5}/.test(name) || email.includes('..') || !emailPattern.test(email) ||
      (data.service === 'consultation'
        ? typeof data.slot !== 'string' || !orderPattern.test(data.slot)
        : data.slot !== null)) return null;
  return { ...data, name, email };
}

export async function startLiveCheckout(request, env, store) {
  const config = liveCheckoutConfig(env);
  if (!config?.canStart) return reply({ error: 'Online checkout is closed.' }, 503);
  if (request.headers.get('origin') !== checkoutOrigin || !acceptsBrowserOrigin(request)) {
    return reply({ error: 'Start checkout from the Ledger District website.' }, 403);
  }
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    return reply({ error: 'JSON required.' }, 415);
  }
  let input;
  try {
    input = readOrderInput(JSON.parse((await readBody(request, 4096)).toString('utf8')));
  } catch (error) {
    return reply({ error: 'Invalid checkout request.' }, error instanceof BodyTooLarge ? 413 : 400);
  }
  if (!input) return reply({ error: 'Check the required checkout fields.' }, 400);
  const id = orderId(config.receiptSecret, input.attempt);
  const offer = liveOffers[input.service];
  const ip = (request.headers.get('x-vercel-forwarded-for') ?? 'unknown').split(',')[0].trim().slice(0, 128);
  const cookie = receiptCookieName(id) + '=' + receiptProof(config.receiptSecret, id) +
    '; Max-Age=604800; Path=/; Secure; HttpOnly; SameSite=Lax';

  try {
    const existing = await store.order(id);
    if (!existing) await checkLivePrice(config.key, offer);
    const order = await store.start(id, input.service, input.name, input.email, input.slot,
      digest(config.receiptSecret, 'checkout-rate/' + ip));
    if (order.state !== 'started') {
      return reply({ url: '/checkout/status?order=' + id, order: id }, 200, { 'Set-Cookie': cookie });
    }
    const session = order.stripe_session
      ? await retrieveLiveSession(config.key, order.stripe_session)
      : await createLiveSession(config.key, order, offer);
    if (!liveSessionMatches(session, order, offer)) throw new Error('Checkout Session mismatch');
    const url = session.status === 'open' ? stripeCheckoutUrl(session.url) : '/checkout/status?order=' + id;
    if (!url || !(await store.bind(id, session.id))) throw new Error('Could not bind Checkout Session');
    return reply({ url, order: id }, 200, { 'Set-Cookie': cookie });
  } catch (error) {
    if (error?.code === '23505') return reply({ error: 'This checkout attempt or appointment is unavailable.' }, 409);
    if (error?.code === '54000') return reply({ error: 'Please wait before trying another checkout.' }, 429);
    return reply({ error: 'Checkout could not start. Retry to continue the same attempt.' }, 503);
  }
}

export async function readLiveReceipt(id, proof, env, store, withResume = false) {
  const config = liveCheckoutConfig(env);
  if (!config || !validReceiptProof(config.receiptSecret, id, proof)) return null;
  const order = await store.order(id);
  if (!order) return null;
  const { service, state } = order;
  const receipt = { id, service, state, starts_at: state === 'paid' ? order.starts_at : null };
  if (withResume && config.canStart && state === 'started' && sessionPattern.test(order.stripe_session ?? '')) {
    try {
      const session = await retrieveLiveSession(config.key, order.stripe_session);
      if (session.id === order.stripe_session && session.status === 'open' && liveSessionMatches(session, order, liveOffers[service])) {
        receipt.resume = stripeCheckoutUrl(session.url);
      }
    } catch {}
  }
  return receipt;
}

async function sendReceipt(config, order, audience) {
  const offer = liveOffers[order.service];
  const appointment = order.starts_at && order.state === 'paid' ? slotLabel(order.starts_at) : null;
  const next = order.service === 'diagnostic'
    ? 'Return to your checkout browser to open the zero-upload diagnostic.'
    : appointment
      ? 'Your one-hour virtual consultation is confirmed for ' + appointment + '. Ledger District will send joining details separately.'
      : 'Ledger District will contact you to arrange your one-hour consultation.';
  const owner = audience === 'owner';
  const lines = [
    offer.title,
    'Payment received: $' + (offer.amount / 100).toFixed(2) + ' USD',
    'Reference: ' + order.id,
    ...(owner ? ['Customer: ' + order.name, 'Email: ' + order.email] : []),
    next,
  ];
  const response = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + config.resendKey,
      'Content-Type': 'application/json',
      'Idempotency-Key': 'ledger-district-paid/' + order.id + '/' + audience,
    },
    body: JSON.stringify({
      from: 'Ledger District <' + config.from + '>',
      to: [owner ? 'info@ledgerdistrict.com' : order.email],
      subject: (owner ? 'Ledger District payment received' : 'Your Ledger District payment confirmation') +
        (order.state === 'review' ? ' · scheduling follow-up' : ''),
      text: lines.join('\n'),
    }),
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok || typeof (await response.json()).id !== 'string') throw new Error('Payment email not accepted');
}

async function notify(config, store, order, env) {
  const marked = await store.beginMail(order.id);
  if (!marked) throw new Error('Payment email retry needs owner review');
  const audiences = (ownerEmailAlertsEnabled(env) ? ['owner', 'customer'] : ['customer'])
    .filter(audience => !marked[audience + '_sent']);
  const results = await Promise.allSettled(audiences.map(async audience => {
    await sendReceipt(config, marked, audience);
    if (!(await store.sent(order.id, audience))) throw new Error('Email state not recorded');
  }));
  if (results.some(result => result.status === 'rejected')) throw new Error('Payment email needs retry');
}

const paidEvents = new Set(['checkout.session.completed', 'checkout.session.async_payment_succeeded']);
const expiredEvent = 'checkout.session.expired';

export async function receiveLiveStripeWebhook(request, env, store) {
  const signatureSecret = env.STRIPE_LIVE_WEBHOOK_SECRET?.trim() ?? '';
  let raw;
  try { raw = await readBody(request, 262144); }
  catch (error) { return new Response(null, { status: error instanceof BodyTooLarge ? 413 : 400 }); }
  if (!/^whsec_[A-Za-z0-9]+$/.test(signatureSecret) ||
      !validWebhookSignature(raw, request.headers.get('stripe-signature'), signatureSecret)) {
    return new Response(null, { status: 400 });
  }
  let event;
  try { event = JSON.parse(raw.toString('utf8')); }
  catch { return new Response(null, { status: 400 }); }
  const snapshot = event?.data?.object;
  if (event?.livemode !== true || (event.account && event.account !== stripeAccount) ||
      !/^evt_[A-Za-z0-9]{6,150}$/.test(event.id ?? '') ||
      (!paidEvents.has(event.type) && event.type !== expiredEvent) ||
      snapshot?.object !== 'checkout.session' || snapshot.livemode !== true ||
      !sessionPattern.test(snapshot.id ?? '') ||
      !orderPattern.test(snapshot.client_reference_id ?? '') ||
      snapshot.metadata?.ledger_district_order !== snapshot.client_reference_id ||
      !Object.hasOwn(liveOffers, snapshot.metadata?.ledger_district_service)) return new Response(null, { status: 204 });

  const config = liveCheckoutConfig(env);
  if (!config) return new Response(null, { status: 503 });
  try {
    const order = await store.order(snapshot.client_reference_id);
    if (!order || order.service !== snapshot.metadata.ledger_district_service ||
        (order.stripe_session && order.stripe_session !== snapshot.id)) return new Response(null, { status: 204 });
    const offer = liveOffers[order.service];
    const session = await retrieveLiveSession(config.key, snapshot.id);
    if (session.id !== snapshot.id || !liveSessionMatches(session, order, offer)) return new Response(null, { status: 422 });

    if (event.type === expiredEvent) {
      if (session.status !== 'expired' || session.payment_status !== 'unpaid') return new Response(null, { status: 409 });
      await store.reconcile(order.id, session.id, event.id, event.type, null, offer.amount, null);
    } else {
      if (session.status === 'complete' && session.payment_status === 'unpaid' &&
          event.type === 'checkout.session.completed') return new Response(null, { status: 204 });
      const payerEmail = typeof session.customer_details?.email === 'string'
        ? session.customer_details.email.trim().toLowerCase() : '';
      if (session.status !== 'complete' || session.payment_status !== 'paid' ||
          !/^pi_[A-Za-z0-9]{6,150}$/.test(session.payment_intent ?? '') ||
          payerEmail.length > 254 || payerEmail.includes('..') || !emailPattern.test(payerEmail)) {
        return new Response(null, { status: 409 });
      }
      const settled = await store.reconcile(order.id, session.id, event.id, event.type, session.payment_intent, offer.amount, payerEmail);
      if (!settled || !fulfilledStates.includes(settled.state)) throw new Error('Paid order not recorded');
      if (ownerEmailAlertsEnabled(env) || !settled.customer_sent) await notify(config, store, settled, env);
    }
    return new Response(null, { status: 204 });
  } catch {
    return new Response(null, { status: 503 });
  }
}
