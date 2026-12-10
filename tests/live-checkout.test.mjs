import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { checkoutStore } from '../app/api/checkout/db.mjs';
import { checkoutOrigin, liveOffers } from '../lib/live-checkout-config.mjs';
import { readLiveReceipt, receiveLiveStripeWebhook, startLiveCheckout } from '../lib/live-checkout-core.mjs';

const env = {
  VERCEL: '1', VERCEL_ENV: 'production', LD_LIVE_PAYMENTS_ENABLED: 'true', LD_TEST_CHECKOUTS_ENABLED: 'false',
  STRIPE_LIVE_SECRET_KEY: 'rk_' + 'live_checkoutfixture',
  STRIPE_LIVE_WEBHOOK_SECRET: 'whsec_checkoutfixture\r\n',
  LD_PROD_DB_HOST: 'fixture.neon.tech', LD_PROD_WEB_PASSWORD: 'checkout-fixture-password',
  LD_INQUIRY_RATE_SECRET: 'a'.repeat(64), RESEND_API_KEY: 'fixture',
  LD_READINESS_FROM_EMAIL: 'billing@example.invalid',
};

const fixtureEmail = 'customer@example.invalid';
const payerEmail = 'checkout-customer@example.invalid';

function request(data, origin = checkoutOrigin) {
  return new Request(checkoutOrigin + '/api/checkout/start', {
    method: 'POST',
    headers: {
      host: 'www.ledgerdistrict.com', origin, 'content-type': 'application/json',
      'x-vercel-forwarded-for': '192.0.2.1',
    },
    body: JSON.stringify(data),
  });
}

function item(service, slot = null) {
  return { service, slot, attempt: randomUUID(), name: 'Checkout Fixture', email: fixtureEmail, privacy: true };
}

function webhook(session, type = 'checkout.session.completed', id = 'evt_' + randomUUID().replaceAll('-', ''), key = env.STRIPE_LIVE_WEBHOOK_SECRET.trim()) {
  const raw = JSON.stringify({ id, type, livemode: true, data: { object: session } });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', key).update(timestamp + '.' + raw).digest('hex');
  return new Request(checkoutOrigin + '/api/stripe/webhook', {
    method: 'POST',
    headers: { 'stripe-signature': 't=' + timestamp + ',v1=' + signature },
    body: raw,
  });
}

test('verified Stripe Checkout and Postgres reconcile both offerings, scheduling and mail end to end', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const sql = file => readFile(new URL(file, import.meta.url), 'utf8');
  await db.exec(await sql('./fixtures/checkout-base.sql'));
  await db.exec(await sql('../db/live-checkout.sql'));

  const slots = [randomUUID(), randomUUID(), randomUUID()];
  for (const [index, slot] of slots.entries()) {
    await db.query("INSERT INTO ledger_district.consultation_slots VALUES ($1, now()+$2::interval, now()+$3::interval, 'available')",
      [slot, (index + 3) + ' hours', (index + 4) + ' hours']);
  }
  const overlapping = randomUUID();
  await db.query("INSERT INTO ledger_district.consultation_slots VALUES ($1, now()+interval '2 hours 30 minutes', now()+interval '3 hours 30 minutes', 'available')",
    [overlapping]);
  await db.exec('SET ROLE ld_prod_web');
  assert.equal((await db.query("SELECT has_table_privilege(current_user,'ledger_district.live_checkout_orders','SELECT') AS allowed")).rows[0].allowed, false);
  const store = checkoutStore(db);
  const sessions = new Map();
  const attempts = new Map();
  const mail = new Map();
  const calls = [];
  let rejectNextCustomerMail = false;
  let invalidPrice = false;
  const actualFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = actualFetch; });
  globalThis.fetch = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push([path, init.method ?? 'GET']);
    if (path.startsWith('/v1/prices/')) {
      assert.equal(init.headers.Authorization, 'Bearer ' + env.STRIPE_LIVE_SECRET_KEY);
      const offer = Object.values(liveOffers).find(entry => path.endsWith(entry.price));
      return Response.json({
        id: offer.price, product: offer.product, active: true, livemode: true, currency: 'usd',
        unit_amount: invalidPrice ? 1 : offer.amount, type: 'one_time', recurring: null, billing_scheme: 'per_unit',
      });
    }
    if (path === '/v1/checkout/sessions' && init.method === 'POST') {
      const body = init.body;
      const service = body.get('metadata[ledger_district_service]');
      const offer = liveOffers[service];
      assert.equal(body.get('line_items[0][price]'), offer.price);
      assert.equal(body.get('line_items[0][quantity]'), '1');
      assert.equal(body.get('mode'), 'payment');
      assert.equal(body.get('payment_method_types[0]'), 'card');
      assert.equal(body.get('allow_promotion_codes'), 'false');
      assert.equal(body.has('line_items[0][price_data][unit_amount]'), false);
      assert.match(body.get('success_url'), /^https:\/\/www\.ledgerdistrict\.com\/checkout\/status\?order=/);
      const key = init.headers['Idempotency-Key'];
      if (attempts.has(key)) return Response.json(sessions.get(attempts.get(key)));
      const id = 'cs_live_fixture' + (sessions.size + 1);
      const session = {
        id, object: 'checkout.session', mode: 'payment', livemode: true, payment_link: null, currency: 'usd',
        status: 'open', payment_status: 'unpaid', expires_at: Number(body.get('expires_at')),
        amount_total: offer.amount, amount_subtotal: offer.amount, client_reference_id: body.get('client_reference_id'),
        metadata: { ledger_district_order: body.get('client_reference_id'), ledger_district_service: service },
        url: 'https://checkout.stripe.com/c/pay/' + id,
        line_items: { has_more: false, data: [{
          quantity: 1, amount_total: offer.amount,
          price: { id: offer.price, product: offer.product, currency: 'usd', unit_amount: offer.amount, type: 'one_time' },
        }] },
      };
      attempts.set(key, id);
      sessions.set(id, session);
      return Response.json(session);
    }
    if (path.startsWith('/v1/checkout/sessions/')) {
      return Response.json(sessions.get(path.split('/').at(-1)));
    }
    if (path === '/emails') {
      const payload = JSON.parse(init.body);
      const key = init.headers['Idempotency-Key'];
      if (rejectNextCustomerMail && key.endsWith('/customer')) {
        rejectNextCustomerMail = false;
        return Response.json({}, { status: 502 });
      }
      if (mail.has(key)) assert.deepEqual(mail.get(key), payload);
      mail.set(key, payload);
      return Response.json({ id: 'provider-' + mail.size });
    }
    assert.fail('Unexpected provider call ' + path);
  };

  const start = (data, localEnv = env, origin) => startLiveCheckout(request(data, origin), localEnv, store);
  const send = (session, type, id, key, localEnv = env) => receiveLiveStripeWebhook(webhook(session, type, id, key), localEnv, store);
  const diagnostic = item('diagnostic');
  const consultation = item('consultation', slots[0]);
  assert.equal((await start(diagnostic, { ...env, LD_LIVE_PAYMENTS_ENABLED: 'false' })).status, 503);
  assert.equal((await start(diagnostic, { ...env, LD_TEST_CHECKOUTS_ENABLED: 'true' })).status, 503);
  assert.equal((await start({ ...diagnostic, amount: 1 })).status, 400);
  assert.equal((await start({ ...diagnostic, price: liveOffers.consultation.price })).status, 400);
  assert.equal((await start(diagnostic, env, 'https://somewhere.example')).status, 403);
  assert.equal(calls.length, 0);

  invalidPrice = true;
  assert.equal((await start(diagnostic)).status, 503);
  assert.equal(sessions.size, 0);
  invalidPrice = false;

  const quote = await start(diagnostic);
  assert.equal(quote.status, 200);
  assert.match(quote.headers.get('set-cookie'), /Secure; HttpOnly; SameSite=Lax/);
  const { url, order } = await quote.json();
  const proof = /=(\w+);/.exec(quote.headers.get('set-cookie'))[1];
  const diagnosticSession = sessions.get(url.split('/').at(-1));
  const duplicateStart = await start(diagnostic);
  assert.deepEqual(await duplicateStart.json(), { url, order });
  assert.equal(sessions.size, 1);
  assert.equal(await readLiveReceipt(order, 'f'.repeat(64), env, store), null);
  assert.equal((await readLiveReceipt(order, proof, env, store, true)).resume, url);

  diagnosticSession.status = 'complete';
  diagnosticSession.payment_status = 'paid';
  diagnosticSession.customer_details = { email: payerEmail };
  diagnosticSession.payment_intent = 'pi_fixture10001';
  const beforeRedirect = calls.length;
  assert.equal((await readLiveReceipt(order, proof, env, store)).state, 'started');
  assert.equal(mail.size, 0);
  assert.equal(calls.length, beforeRedirect);
  assert.equal((await send(diagnosticSession, undefined, undefined, 'different-key')).status, 400);
  assert.equal((await readLiveReceipt(order, proof, env, store)).state, 'started');

  diagnosticSession.line_items.data[0].price.id = liveOffers.consultation.price;
  assert.equal((await send(diagnosticSession)).status, 422);
  assert.equal((await readLiveReceipt(order, proof, env, store)).state, 'started');
  diagnosticSession.line_items.data[0].price.id = liveOffers.diagnostic.price;

  const paidEvent = 'evt_diagnostic000001';
  rejectNextCustomerMail = true;
  assert.equal((await send(diagnosticSession, undefined, paidEvent)).status, 503);
  assert.equal((await readLiveReceipt(order, proof, env, store)).state, 'paid');
  assert.equal(mail.size, 1);
  const retries = await Promise.all([
    send(diagnosticSession, undefined, paidEvent, undefined, { ...env, LD_LIVE_PAYMENTS_ENABLED: 'false' }),
    send(diagnosticSession, 'checkout.session.async_payment_succeeded'),
  ]);
  assert.deepEqual(retries.map(response => response.status), [204, 204]);
  assert.equal(mail.size, 2);
  assert.equal(mail.get('ledger-district-paid/' + order + '/customer').to[0], payerEmail);
  assert.equal(mail.get('ledger-district-paid/' + order + '/owner').to[0], 'info@ledgerdistrict.com');

  const quotes = await Promise.all([start(consultation), start(item('consultation', slots[0])),
    start(item('consultation', overlapping))]);
  assert.deepEqual(quotes.map(response => response.status).sort(), [200, 409, 409]);
  assert.equal((await store.slots()).some(slot => [slots[0], overlapping].includes(slot.id)), false);
  const bookedQuote = quotes.find(response => response.status === 200);
  const booking = await bookedQuote.json();
  const bookedSession = sessions.get(booking.url.split('/').at(-1));
  bookedSession.status = 'complete';
  bookedSession.payment_status = 'paid';
  bookedSession.customer_details = { email: fixtureEmail };
  bookedSession.payment_intent = 'pi_fixture20001';
  assert.equal((await send(bookedSession)).status, 204);
  assert.equal((await store.order(booking.order)).state, 'paid');
  assert.match(mail.get('ledger-district-paid/' + booking.order + '/customer').text, /one-hour virtual consultation is confirmed.*Central Time/);
  assert.equal((await send(bookedSession)).status, 204);

  const abandoned = await (await start(item('consultation', slots[1]))).json();
  const expired = sessions.get(abandoned.url.split('/').at(-1));
  expired.status = 'expired';
  assert.equal((await send(expired, 'checkout.session.expired')).status, 204);
  assert.equal((await store.order(abandoned.order)).state, 'expired');
  assert.equal((await store.slots()).some(slot => slot.id === slots[1]), true);

  const copiedPayment = await (await start(item('consultation', slots[2]))).json();
  const duplicatePayment = sessions.get(copiedPayment.url.split('/').at(-1));
  duplicatePayment.status = 'complete';
  duplicatePayment.payment_status = 'paid';
  duplicatePayment.customer_details = { email: fixtureEmail };
  duplicatePayment.payment_intent = bookedSession.payment_intent;
  assert.equal((await send(duplicatePayment)).status, 503);
  assert.equal((await store.order(copiedPayment.order)).state, 'started');

  await db.exec('RESET ROLE');
  const counts = (await db.query(
    "SELECT (SELECT count(*)::integer FROM ledger_district.verified_payments) AS payments, " +
    "(SELECT count(*)::integer FROM ledger_district.inquiry_receipts) AS crm_receipts, " +
    "(SELECT count(*)::integer FROM ledger_district.appointments WHERE status = 'confirmed') AS appointments"
  )).rows[0];
  assert.deepEqual(counts, { payments: 2, crm_receipts: 2, appointments: 1 });
  assert.equal(mail.size, 4);
});
