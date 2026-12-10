import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { POST as inquiry } from "../app/api/consultation/route.ts";
import { POST as stripeHook } from "../app/api/stripe/webhook/route.ts";
import { POST as calendlyHook } from "../app/api/calendly/webhook/route.ts";
import { expressCheckouts } from "../lib/commercial-payments.ts";
import { consultationAvailability } from "../lib/consultation-scheduling.ts";

// No real provider, credential or network is used. Every HTTP request is intercepted.
const names = ["LD_PUBLIC_INDEXING", "LD_TEST_CHECKOUTS_ENABLED", "VERCEL", "VERCEL_ENV", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "LD_INTEGRATION_NAMESPACE", "CONSULTATION_WEBHOOK_URL", "CONSULTATION_WEBHOOK_TOKEN", "STRIPE_TEST_SECRET_KEY", "STRIPE_TEST_WEBHOOK_SECRET", "LD_APPROVED_EXPRESS_CHECKOUTS", "CALENDLY_API_TOKEN", "LD_CALENDLY_EVENT_TYPE_ID", "LD_CALENDLY_PAID_TEST_VERIFIED", "CALENDLY_WEBHOOK_SIGNING_KEY"];
const saved = Object.fromEntries(names.map(name => [name, process.env[name]]));
const originalFetch = globalThis.fetch;
const calls = [];
const seen = new Set(), states = new Map();
const eventPath = "/scheduled_events/ABCDEFGHIJKL", inviteePath = eventPath + "/invitees/MNOPQRSTUVWX";
const calendlyBase = "https://api.calendly.com", stripeBase = "https://api.stripe.com/v1";
const eventType = "EVENTTYPE1234", sessionId = "cs_test_12345678", chargeId = "ch_1234567890";
const lines = { data: [{ quantity: 1, price: { id: "price_fixture", currency: "usd", unit_amount: 9900, type: "one_time" } }], has_more: false };
let budget = 0, inboxStatus = 200, stripeDown = false;
let session = { id: sessionId, livemode: false, status: "complete", payment_status: "paid", mode: "payment", currency: "usd", amount_total: 9900, payment_link: "plink_fixture", line_items: lines };
let link = { active: true, livemode: false, url: "https://buy.stripe.com/test_fixture", allow_promotion_codes: false };
const meeting = { uri: calendlyBase + eventPath, event_type: calendlyBase + "/event_types/" + eventType, status: "active", start_time: "2026-12-12T15:00:00Z", end_time: "2026-12-12T16:00:00Z" };
let invitee = { uri: calendlyBase + inviteePath, event: meeting.uri, status: "active", payment: { provider: "stripe", successful: true, amount: 150, currency: "USD", external_id: chargeId } };
let charge = { id: chargeId, livemode: false, status: "succeeded", paid: true, captured: true, currency: "usd", amount: 15000, amount_captured: 15000, amount_refunded: 0, disputed: false };
function config() {
  for (const name of names) delete process.env[name];
  Object.assign(process.env, { UPSTASH_REDIS_REST_URL: "https://redis.example.test", UPSTASH_REDIS_REST_TOKEN: "fixture-token", LD_INTEGRATION_NAMESPACE: "fixture", CONSULTATION_WEBHOOK_URL: "https://mail.example.test/intake", CONSULTATION_WEBHOOK_TOKEN: "fixture-mail", STRIPE_TEST_SECRET_KEY: "sk_test_fixture", STRIPE_TEST_WEBHOOK_SECRET: "whsec_fixture", LD_APPROVED_EXPRESS_CHECKOUTS: JSON.stringify([{ service: "quickbooks-health", priceId: "price_fixture", paymentLinkId: "plink_fixture", amountCents: 9900 }]), CALENDLY_API_TOKEN: "fixture-calendly", LD_CALENDLY_EVENT_TYPE_ID: eventType, LD_CALENDLY_PAID_TEST_VERIFIED: "true", CALENDLY_WEBHOOK_SIGNING_KEY: "fixture-calendly-signing" });
}
function signed(payload, provider, bad = false) {
  const raw = JSON.stringify(payload), t = Math.floor(Date.now()/1000), secret = provider === "stripe" ? "whsec_fixture" : "fixture-calendly-signing";
  const signature = createHmac("sha256", bad ? "wrong" : secret).update(t + "." + raw).digest("hex");
  return new Request("http://localhost/api/" + provider + "/webhook", { method: "POST", headers: { [provider === "stripe" ? "stripe-signature" : "calendly-webhook-signature"]: `t=${t},v1=${signature}` }, body: raw });
}
const data = { kind: "commercial", name: "Test Person", email: "test@example.com", service: "Professional Consultation", timeline: "Within 30 days", privacyAccepted: true, website: "" };
function inquiryRequest(body = data, origin = "http://localhost") { return new Request("http://localhost/api/consultation", { method: "POST", headers: { "content-type": "application/json", origin }, body: JSON.stringify(body) }); }
function stripeEvent(type = "checkout.session.completed", id = "evt_12345678") { return { type, id, livemode: false, data: { object: { object: "checkout.session", livemode: false, id: sessionId } } }; }
function calendlyEvent(event = "invitee.created") { return { event, payload: { event: meeting.uri, uri: invitee.uri } }; }
function response(value) { return Response.json(value); }

config();
globalThis.fetch = async (target, init = {}) => {
  const url = String(target); calls.push(url);
  if (url === "https://redis.example.test") {
    const args = JSON.parse(init.body);
    assert.equal(init.headers.Authorization, "Bearer fixture-token");
    if (args[0] === "EVAL" && args[2] === 3) return response({ result: budget });
    if (args[0] === "EVAL" && args[2] === 2) {
      // A fixture emulating the Redis command contract, not an execution of the Lua program.
      const [event, subject, rank, state] = args.slice(3);
      if (seen.has(event)) return response({ result: 0 });
      seen.add(event);
      if ((states.get(subject)?.rank ?? 0) >= rank) return response({ result: 0 });
      states.set(subject, { rank, state }); return response({ result: 1 });
    }
    throw new Error("unexpected Redis fixture command");
  }
  if (url === "https://mail.example.test/intake") {
    const body = JSON.parse(init.body); assert.equal(body.service, "Professional Consultation"); assert.equal(body.message, undefined); assert.equal(body.website, undefined);
    assert.equal(init.headers.Authorization, "Bearer fixture-mail"); return new Response(null, { status: inboxStatus });
  }
  if (url.startsWith(stripeBase)) {
    assert.equal(init.headers.Authorization, "Bearer sk_test_fixture");
    if (stripeDown) return new Response(null, { status: 503 });
    if (url.includes("/checkout/sessions/" + sessionId)) return response(session);
    if (url.endsWith("/payment_links/plink_fixture")) return response(link);
    if (url.includes("/payment_links/plink_fixture/line_items")) return response(lines);
    if (url.endsWith("/charges/" + chargeId)) return response(charge);
  }
  if (url.startsWith(calendlyBase)) {
    assert.equal(init.headers.Authorization, "Bearer fixture-calendly");
    if (url.endsWith(inviteePath)) return response({ resource: invitee });
    if (url.endsWith(eventPath)) return response({ resource: meeting });
    if (url.endsWith("/event_types/" + eventType)) return response({ resource: { active: true, duration: 60, is_paid: true, scheduling_url: "https://calendly.com/ledger-district/consultation" } });
    if (url.includes("/event_type_available_times?")) return response({ collection: [{ start_time: new Date(Date.now() + 86400000).toISOString(), status: "available", invitees_remaining: 1, scheduling_url: "https://calendly.com/ledger-district/consultation/slot" }] });
  }
  throw new Error("Unexpected external request blocked: " + url);
};

test("inquiry delivery validates, rate-limits and fails closed", async () => {
  assert.equal((await inquiry(inquiryRequest())).status, 200);
  assert.equal((await inquiry(inquiryRequest({ ...data, message: "unexpected" }))).status, 400);
  assert.equal((await inquiry(inquiryRequest(data, "https://other.example"))).status, 403);
  budget = 30; assert.equal((await inquiry(inquiryRequest())).status, 429); budget = 0;
  inboxStatus = 502; assert.equal((await inquiry(inquiryRequest())).status, 502); inboxStatus = 200;
  delete process.env.UPSTASH_REDIS_REST_TOKEN; assert.equal((await inquiry(inquiryRequest())).status, 503); config();
});
test("Stripe hosted link checks exact approved configuration and stays off in production", async () => {
  assert.equal((await expressCheckouts()).length, 1);
  link = { ...link, livemode: true }; assert.equal((await expressCheckouts()).length, 0); link = { ...link, livemode: false };
  process.env.VERCEL_ENV = "production"; assert.equal((await expressCheckouts()).length, 0); config();
  process.env.VERCEL_ENV = "production";
  process.env.LD_PUBLIC_INDEXING = "true"; assert.equal((await expressCheckouts()).length, 0); config();
});
test("signed Stripe delivery reconciles only verified payment; replay stays idempotent in fixture", async () => {
  assert.equal((await stripeHook(signed(stripeEvent(), "stripe", true))).status, 400);
  assert.equal((await stripeHook(signed(stripeEvent(), "stripe"))).status, 204);
  assert.equal([...states.values()].filter(s => s.state === "paid").length, 1);
  assert.equal((await stripeHook(signed(stripeEvent(), "stripe"))).status, 204);
  assert.equal([...states.values()].filter(s => s.state === "paid").length, 1);
  session = { ...session, amount_total: 10000 }; const n = seen.size;
  assert.equal((await stripeHook(signed(stripeEvent("checkout.session.completed", "evt_23456789"), "stripe"))).status, 204); assert.equal(seen.size, n);
  session = { ...session, amount_total: 9900 }; stripeDown = true;
  assert.equal((await stripeHook(signed(stripeEvent(), "stripe"))).status, 503); stripeDown = false;
});
test("booking availability is provider-hosted and remains disabled without verified test setup", async () => {
  assert.equal((await consultationAvailability()).length, 1);
  delete process.env.LD_CALENDLY_PAID_TEST_VERIFIED; assert.equal(await consultationAvailability(), null); config();
});
test("signed Calendly booking checks event type, duration and exact sandbox charge, then handles cancellation", async () => {
  assert.equal((await calendlyHook(signed(calendlyEvent(), "calendly", true))).status, 401);
  charge = { ...charge, amount: 10000 };
  assert.equal((await calendlyHook(signed(calendlyEvent(), "calendly"))).status, 503);
  assert.equal([...states.values()].filter(s => s.state === "paid_booking").length, 0);
  charge = { ...charge, amount: 15000 };
  assert.equal((await calendlyHook(signed(calendlyEvent(), "calendly"))).status, 204);
  assert.equal([...states.values()].filter(s => s.state === "paid_booking").length, 1);
  invitee = { ...invitee, status: "canceled" };
  assert.equal((await calendlyHook(signed(calendlyEvent("invitee.canceled"), "calendly"))).status, 204);
  assert.equal([...states.values()].filter(s => s.state === "canceled").length, 1);
  assert.equal((await calendlyHook(signed(calendlyEvent(), "calendly"))).status, 204);
  assert.equal([...states.values()].filter(s => s.state === "canceled").length, 1);
});

test.after(() => { globalThis.fetch = originalFetch; for (const name of names) { if (saved[name] === undefined) delete process.env[name]; else process.env[name] = saved[name]; } });
