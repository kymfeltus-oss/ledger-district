import { consultationAvailability } from "@/lib/consultation-scheduling";
export const dynamic="force-dynamic";
function diagnosticUrl(env: NodeJS.ProcessEnv) {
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
  return Response.json({express:[],slots:slots ?? [],diagnosticUrl:url},{headers:{"Cache-Control":"no-store"}});
}
