import assert from 'node:assert/strict';

const key = process.env.STRIPE_TEST_SECRET_KEY;
assert.match(key || '', /^sk_test_[A-Za-z0-9]+$/, 'STRIPE_TEST_SECRET_KEY must be a test secret key');
const headers = { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' };

async function stripe(path, params) {
  const init = { method: params ? 'POST' : 'GET', headers, redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000) };
  let url = `https://api.stripe.com/v1/${path}`;
  if (params) init.body = new URLSearchParams(params).toString();
  else if (path.includes('?')) url = `https://api.stripe.com/v1/${path}`;
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`Stripe test API rejected ${path}: ${response.status}`);
  return response.json();
}

async function listAll(path) {
  const items = [];
  let startingAfter;
  for (;;) {
    const query = new URLSearchParams({ limit: '100' });
    if (startingAfter) query.set('starting_after', startingAfter);
    const page = await stripe(`${path}?${query}`);
    items.push(...(page.data || []));
    if (!page.has_more || !page.data?.length) return items;
    startingAfter = page.data.at(-1).id;
  }
}

async function reusableProduct(name) {
  const products = await listAll('products');
  return products.find(product => product.active && product.name === name) || null;
}

async function reusablePrice(productId, amount, currency = 'usd') {
  const prices = await listAll('prices');
  return prices.find(price => price.active && price.product === productId &&
    price.type === 'one_time' && price.unit_amount === amount && price.currency === currency &&
    price.recurring == null) || null;
}

async function prepare(name, amount) {
  let product = await reusableProduct(name);
  if (!product) {
    product = await stripe('products', { name, active: 'true' });
  }
  let price = await reusablePrice(product.id, amount);
  if (!price) {
    price = await stripe('prices', { product: product.id, currency: 'usd', unit_amount: String(amount) });
  }
  const links = await listAll('payment_links');
  let link = null;
  for (const candidate of links) {
    if (!candidate.active || candidate.livemode) continue;
    const metadataMatch = candidate.metadata?.ledger_district_service === name.toLowerCase().replaceAll(' ', '_');
    const lineItems = await stripe(`payment_links/${candidate.id}/line_items?limit=100`);
    const exactLine = lineItems.has_more === false && lineItems.data?.length === 1 &&
      lineItems.data[0].quantity === 1 && lineItems.data[0].price?.id === price.id &&
      lineItems.data[0].price?.currency === 'usd' && lineItems.data[0].price?.unit_amount === amount &&
      lineItems.data[0].price?.type === 'one_time';
    if (metadataMatch || exactLine) { link = candidate; break; }
  }
  if (!link) {
    link = await stripe('payment_links', {
      'line_items[0][price]': price.id,
      'line_items[0][quantity]': '1',
      'metadata[ledger_district_service]': name.toLowerCase().replaceAll(' ', '_'),
      'metadata[ledger_district_amount]': String(amount),
      allow_promotion_codes: 'false',
      'after_completion[type]': 'redirect',
      'after_completion[redirect][url]': 'https://www.ledgerdistrict.com/checkout/status?session_id={CHECKOUT_SESSION_ID}',
    });
  }
  link = await stripe(`payment_links/${link.id}`, {
    'after_completion[type]': 'redirect',
    'after_completion[redirect][url]': 'https://www.ledgerdistrict.com/checkout/status?session_id={CHECKOUT_SESSION_ID}',
  });
  return { productId: product.id, priceId: price.id, paymentLinkId: link.id, paymentLinkUrl: link.url };
}

const diagnostic = await prepare('Ledger District Financial Diagnostic', 9900);
const consultation = await prepare('Ledger District Executive Consultation', 15000);
console.log(JSON.stringify({
  mode: 'test',
  diagnostic,
  consultation,
  env: {
    LD_DIAGNOSTIC_TEST_PAYMENT_LINK_URL: diagnostic.paymentLinkUrl,
    LD_DIAGNOSTIC_TEST_PAYMENT_LINK_ID: diagnostic.paymentLinkId,
    LD_CONSULTATION_TEST_PAYMENT_LINK_URL: consultation.paymentLinkUrl,
    LD_CONSULTATION_TEST_PAYMENT_LINK_ID: consultation.paymentLinkId,
  },
}, null, 2));
