import { readBody, BodyTooLarge } from "@/lib/bounded-body";
import { validWebhookSignature } from "@/lib/webhook-signature";
import { inspectPayment, stripeReconciliationConfigured } from "@/lib/commercial-payments";
import { recordIntegrationState } from "@/lib/integration-store";
import { parseStripeEvent, paymentTransition } from "@/lib/stripe-event";
import { receiveLiveStripeWebhook } from "../../../../lib/live-checkout-core.mjs";
import { checkoutStore } from "../../checkout/db.mjs";

export const runtime = "nodejs";
export async function POST(request: Request) {
  if (process.env.VERCEL_ENV === "production") return receiveLiveStripeWebhook(request, process.env, checkoutStore());
  if (!stripeReconciliationConfigured()) return new Response(null, { status: 503 });
  let raw: Buffer;
  try { raw = await readBody(request, 262144); }
  catch (error) { return new Response(null, { status: error instanceof BodyTooLarge ? 413 : 400 }); }
  if (!validWebhookSignature(raw, request.headers.get("stripe-signature"), process.env.STRIPE_TEST_WEBHOOK_SECRET ?? "")) return new Response(null, { status: 400 });
  let parsed: unknown;
  try { parsed = JSON.parse(raw.toString("utf8")); } catch { return new Response(null, { status: 400 }); }
  const event = parseStripeEvent(parsed);
  if (!event) return new Response(null, { status: 204 });
  try {
    const current = await inspectPayment(event.sessionId);
    if (current.kind === "unavailable") return new Response(null, { status: 503 });
    if (current.kind === "unrelated") return new Response(null, { status: 204 });
    const transition = paymentTransition(event, current);
    if (!transition) return new Response(null, { status: 503 });
    await recordIntegrationState("stripe", event.id, event.sessionId, transition.rank, transition.state);
    return new Response(null, { status: 204 });
  } catch { return new Response(null, { status: 503 }); }
}
