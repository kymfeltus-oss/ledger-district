import { readBody, BodyTooLarge } from "@/lib/bounded-body";
import { validWebhookSignature } from "@/lib/webhook-signature";
import { parseCalendlyEvent } from "@/lib/calendly-event";
import { calendlyReconciliationConfigured, inspectConsultation } from "@/lib/consultation-scheduling";
import { recordIntegrationState } from "@/lib/integration-store";

export const runtime = "nodejs";
export async function POST(request: Request) {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL === "1") return Response.json({ error: "Online processing is not enabled. Contact Ledger District directly." }, { status: 503 });
  if (!calendlyReconciliationConfigured()) return new Response(null, { status: 503 });
  let raw: Buffer;
  try { raw = await readBody(request, 262144); }
  catch (error) { return new Response(null, { status: error instanceof BodyTooLarge ? 413 : 400 }); }
  if (!validWebhookSignature(raw, request.headers.get("calendly-webhook-signature"), process.env.CALENDLY_WEBHOOK_SIGNING_KEY ?? "")) return new Response(null, { status: 401 });
  let parsed: unknown;
  try { parsed = JSON.parse(raw.toString("utf8")); } catch { return new Response(null, { status: 400 }); }
  const event = parseCalendlyEvent(parsed);
  if (!event) return new Response(null, { status: 204 });
  try {
    const state = await inspectConsultation(event);
    if (state.kind === "unavailable") return new Response(null, { status: 503 });
    if (state.kind === "unrelated") return new Response(null, { status: 204 });
    // An unverified payment is NOT a confirmation. Ask the provider to retry;
    // the same delivery may be reconciled later once provider data is consistent.
    if (state.state === "payment_unverified") return new Response(null, { status: 503 });
    await recordIntegrationState("calendly", event.id, event.inviteePath, state.rank, state.state);
    return new Response(null, { status: 204 });
  } catch { return new Response(null, { status: 503 }); }
}
