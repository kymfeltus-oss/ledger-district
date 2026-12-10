import { consultationAvailability } from "@/lib/consultation-scheduling";
import { liveCheckoutConfig } from "../../../lib/live-checkout-config.mjs";

export const dynamic = "force-dynamic";

function testUrl(value: string | undefined) {
  return /^https:\/\/buy\.stripe\.com\/test_[A-Za-z0-9]+$/.test(value ?? "") ? value : null;
}

export async function GET() {
  const env = process.env;
  const production = env.VERCEL_ENV === "production";
  const testEnabled = !production && env.LD_TEST_CHECKOUTS_ENABLED === "true";
  const sandboxKey = !production && /^sk_test_[A-Za-z0-9]+$/.test(env.STRIPE_TEST_SECRET_KEY ?? "");
  const live = liveCheckoutConfig(env)?.canStart === true;
  return Response.json({
    express: [],
    slots: production ? [] : (await consultationAvailability()) ?? [],
    diagnosticUrl: testEnabled || sandboxKey ? testUrl(env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_URL) : null,
    consultationUrl: testEnabled ? testUrl(env.LD_CONSULTATION_TEST_PAYMENT_LINK_URL) : null,
    diagnosticCheckout: live,
    consultationCheckout: live,
  }, { headers: { "Cache-Control": "no-store" } });
}
