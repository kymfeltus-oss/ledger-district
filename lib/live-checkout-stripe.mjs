import { checkoutOrigin, sessionPattern } from './live-checkout-config.mjs';

async function stripe(key, path, request = {}) {
  const response = await fetch('https://api.stripe.com/v1/' + path, {
    ...request,
    headers: { Authorization: 'Bearer ' + key, 'Stripe-Version': '2026-09-30.endive', ...request.headers },
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error('Stripe checkout request failed');
  return response.json();
}

function exactPrice(price, offer) {
  return price?.id === offer.price && price.livemode === true && price.active === true &&
    price.product === offer.product && price.currency === 'usd' && price.unit_amount === offer.amount &&
    price.type === 'one_time' && price.recurring == null && price.billing_scheme === 'per_unit';
}

export async function checkLivePrice(key, offer) {
  if (!exactPrice(await stripe(key, 'prices/' + offer.price), offer)) throw new Error('Stripe price mismatch');
}

export function liveSessionMatches(session, order, offer) {
  const items = session?.line_items;
  const line = items?.data?.[0];
  return session?.object === 'checkout.session' && sessionPattern.test(session.id ?? '') &&
    session.livemode === true && session.mode === 'payment' && session.payment_link == null &&
    session.client_reference_id === order.id && session.metadata?.ledger_district_order === order.id &&
    session.metadata?.ledger_district_service === order.service &&
    session.expires_at === Number(order.expires_epoch) && session.currency === 'usd' &&
    session.amount_total === offer.amount && session.amount_subtotal === offer.amount &&
    items?.has_more === false && items.data?.length === 1 && line.quantity === 1 &&
    line.amount_total === offer.amount && line.price?.id === offer.price &&
    line.price.product === offer.product && line.price.currency === 'usd' &&
    line.price.unit_amount === offer.amount && line.price.type === 'one_time';
}

export function stripeCheckoutUrl(value) {
  try {
    const url = new URL(value);
    return url.origin === 'https://checkout.stripe.com' && !url.username && !url.password &&
      url.pathname.startsWith('/c/pay/cs_live_') ? url.href : null;
  } catch {
    return null;
  }
}

export function retrieveLiveSession(key, id) {
  return stripe(key, 'checkout/sessions/' + id + '?expand%5B%5D=line_items');
}

export function createLiveSession(key, order, offer) {
  const returnUrl = checkoutOrigin + '/checkout/status?order=' + order.id;
  return stripe(key, 'checkout/sessions', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Idempotency-Key': 'ledger-district-live-order/' + order.id,
    },
    body: new URLSearchParams({
      mode: 'payment',
      'payment_method_types[0]': 'card',
      'line_items[0][price]': offer.price,
      'line_items[0][quantity]': '1',
      'automatic_tax[enabled]': 'false',
      'allow_promotion_codes': 'false',
      'expand[]': 'line_items',
      client_reference_id: order.id,
      'metadata[ledger_district_order]': order.id,
      'metadata[ledger_district_service]': order.service,
      customer_email: order.email,
      expires_at: String(order.expires_epoch),
      success_url: returnUrl,
      cancel_url: returnUrl + '&cancelled=1',
    }),
  });
}
