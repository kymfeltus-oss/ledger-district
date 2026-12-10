export const checkoutOrigin = 'https://www.ledgerdistrict.com';
export const stripeAccount = 'acct_1UQALNCT0AS7bDGj';

export const liveOffers = Object.freeze({
  diagnostic: Object.freeze({
    title: 'Ledger District Financial Diagnostic',
    price: 'price_1UkwuqCT0AS7bDGj3okg0g8P',
    product: 'prod_VmVwIOIURS3PW9',
    amount: 9900,
  }),
  consultation: Object.freeze({
    title: 'Ledger District Executive Consultation',
    price: 'price_1UkwuqCT0AS7bDGjQmjrmONv',
    product: 'prod_VmVwNeLzaTVcy9',
    amount: 15000,
  }),
});

export const orderPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export const sessionPattern = /^cs_live_[A-Za-z0-9]{8,180}$/;
export const emailPattern = /^[A-Z0-9.!#$%&'*+/=?^_\x60{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,63}$/i;

export function liveCheckoutConfig(env = process.env) {
  const webhookSecret = env.STRIPE_LIVE_WEBHOOK_SECRET?.trim() ?? '';
  if (env.VERCEL !== '1' || env.VERCEL_ENV !== 'production' ||
      !/^(?:rk|sk)_live_[A-Za-z0-9]+$/.test(env.STRIPE_LIVE_SECRET_KEY ?? '') ||
      !/^whsec_[A-Za-z0-9]+$/.test(webhookSecret) ||
      !/^[a-f0-9]{64}$/i.test(env.LD_INQUIRY_RATE_SECRET ?? '') ||
      !/^[a-z0-9.-]+\.neon\.tech$/i.test(env.LD_PROD_DB_HOST ?? '') ||
      env.LD_PROD_DB_HOST.includes('-pooler.') || (env.LD_PROD_WEB_PASSWORD?.length ?? 0) < 24 ||
      !env.RESEND_API_KEY || !emailPattern.test(env.LD_READINESS_FROM_EMAIL ?? '')) return null;
  return {
    canStart: env.LD_LIVE_PAYMENTS_ENABLED === 'true' && env.LD_TEST_CHECKOUTS_ENABLED === 'false',
    key: env.STRIPE_LIVE_SECRET_KEY,
    webhookSecret,
    receiptSecret: env.LD_INQUIRY_RATE_SECRET,
    resendKey: env.RESEND_API_KEY,
    from: env.LD_READINESS_FROM_EMAIL,
  };
}

export function slotLabel(iso) {
  return new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago',
    dateStyle: 'full',
    timeStyle: 'short',
  }).format(new Date(iso)) + ' Central Time';
}
