import { consultationAvailability } from "@/lib/consultation-scheduling";
export const dynamic="force-dynamic";
function diagnosticUrl(env: NodeJS.ProcessEnv) {
  const testEnabled = env.LD_TEST_CHECKOUTS_ENABLED === "true";
  if (testEnabled) {
    const testLink = env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_URL ?? "";
    try {
      const url = new URL(testLink);
      if (url.protocol === "https:" && url.origin === "https://buy.stripe.com" &&
          /^\/test_[A-Za-z0-9]+$/.test(url.pathname) && !url.username && !url.password && !url.search && !url.hash) return url.href;
    } catch {}
  }
  const liveEnabled = env.VERCEL === "1" && env.VERCEL_ENV === "production" &&
    env.LD_DIAGNOSTIC_LIVE_ENABLED === "true" &&
    /^sk_live_[A-Za-z0-9]+$/.test(env.STRIPE_LIVE_SECRET_KEY ?? "") &&
    /^whsec_[A-Za-z0-9]+$/.test(env.STRIPE_LIVE_WEBHOOK_SECRET ?? "");
  if (liveEnabled) {
    const value = env.LD_DIAGNOSTIC_LIVE_PAYMENT_LINK_URL ?? "";
    try {
      const url = new URL(value);
      if (url.protocol === "https:" && url.origin === "https://buy.stripe.com" &&
          /^\/[A-Za-z0-9]+$/.test(url.pathname) && !url.username && !url.password && !url.search && !url.hash) return url.href;
    } catch {}
  }
  if (env.VERCEL_ENV === "production") return null;
  const testKey = /^sk_test_[A-Za-z0-9]+$/.test(env.STRIPE_TEST_SECRET_KEY ?? "");
  if (!testKey) return null;
  const value = env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_URL ?? "";
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && url.origin === "https://buy.stripe.com" &&
        /^\/test_[A-Za-z0-9]+$/.test(url.pathname) && !url.username && !url.password && !url.search && !url.hash) return url.href;
  } catch {}
  return null;
}
export async function GET(){
  const url = diagnosticUrl(process.env);
  const slots = process.env.VERCEL_ENV !== "production" ? await consultationAvailability() : null;
  let consultationUrl = null;
  if (process.env.LD_TEST_CHECKOUTS_ENABLED === "true") {
    try {
      const value = process.env.LD_CONSULTATION_TEST_PAYMENT_LINK_URL ?? "";
      const candidate = new URL(value);
      if (candidate.protocol === "https:" && candidate.origin === "https://buy.stripe.com" &&
          /^\/test_[A-Za-z0-9]+$/.test(candidate.pathname) && !candidate.username && !candidate.password &&
          !candidate.search && !candidate.hash) consultationUrl = candidate.href;
    } catch {}
  }
  return Response.json({express:[],slots:slots ?? [],diagnosticUrl:url,consultationUrl},{headers:{"Cache-Control":"no-store"}});
}
