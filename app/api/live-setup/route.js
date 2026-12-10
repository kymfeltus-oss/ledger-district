import { timingSafeEqual, randomBytes } from 'node:crypto';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function reply(body, status = 200) {
  return Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });
}

function authorized(request, env) {
  const supplied = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '') || '';
  const expected = env.LD_LIVE_SETUP_TOKEN || '';
  if (!supplied || !expected) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

async function stripe(path, key, params) {
  const init = {
    method: params ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000),
  };
  let url = `https://api.stripe.com/v1/${path}`;
  if (params) init.body = new URLSearchParams(params).toString();
  const response = await fetch(url, init);
  if (!response.ok) throw new Error(`Stripe live setup rejected ${path}: ${response.status}`);
  return response.json();
}

async function listAll(path, key) {
  const items = [];
  let startingAfter;
  for (;;) {
    const query = new URLSearchParams({ limit: '100' });
    if (startingAfter) query.set('starting_after', startingAfter);
    const page = await stripe(`${path}?${query}`, key);
    items.push(...(page.data || []));
    if (!page.has_more || !page.data?.length) return items;
    startingAfter = page.data.at(-1).id;
  }
}

async function reusableProduct(name, key) {
  const products = await listAll('products', key);
  return products.find(product => product.active && product.livemode === true && product.name === name) || null;
}

async function reusablePrice(productId, amount, key) {
  const prices = await listAll('prices', key);
  return prices.find(price => price.active && price.livemode === true && price.product === productId &&
    price.type === 'one_time' && price.unit_amount === amount && price.currency === 'usd' &&
    price.recurring == null) || null;
}

export async function POST(request) {
  if (!authorized(request, process.env)) return reply({ error: 'Setup authorization required.' }, 401);
  const key = process.env.STRIPE_LIVE_SECRET_KEY || '';
  if (!/^rk_live_[A-Za-z0-9]+$/.test(key) && !/^sk_live_[A-Za-z0-9]+$/.test(key)) {
    return reply({ error: 'Dedicated live server key not configured.' }, 503);
  }
  if (!key.endsWith('ZHk7')) {
    return reply({ error: 'Unexpected live key suffix. Setup stopped.' }, 409);
  }

  try {
    const account = await stripe('account', key);
    if (account.id !== 'acct_1UQALNCT0AS7bDGj' || account.charges_enabled !== true ||
        account.payouts_enabled !== true || account.details_submitted !== true) {
      return reply({ error: 'Live account is not ready for commercial setup.' }, 409);
    }

    const offerings = [
      { name: 'Ledger District Financial Diagnostic', amount: 9900 },
      { name: 'Ledger District Executive Consultation', amount: 15000 },
    ];
    const result = [];
    for (const offering of offerings) {
      let product = await reusableProduct(offering.name, key);
      if (!product) product = await stripe('products', key, { name: offering.name, active: 'true' });
      let price = await reusablePrice(product.id, offering.amount, key);
      if (!price) price = await stripe('prices', key, {
        product: product.id,
        currency: 'usd',
        unit_amount: String(offering.amount),
      });
      result.push({ name: offering.name, amount: offering.amount, productId: product.id, priceId: price.id });
    }
    return reply({
      accepted: true,
      accountId: account.id,
      keySuffixVerified: true,
      chargesEnabled: true,
      payoutsEnabled: true,
      offerings: result,
    });
  } catch {
    return reply({ error: 'Live setup could not be completed.' }, 502);
  }
}
