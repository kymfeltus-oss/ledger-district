import assert from "node:assert/strict";
import test from "node:test";
import { createHmac } from "node:crypto";
import { readBody, BodyTooLarge } from "../lib/bounded-body.ts";
import { normalizeInquiry } from "../lib/inquiry-fields.ts";
import { validWebhookSignature } from "../lib/webhook-signature.ts";
import { parseStripeEvent, paymentTransition } from "../lib/stripe-event.ts";

const inquiry = { kind: "commercial", name: "Test Person", email: "test@example.com", service: "Professional Consultation", timeline: "Within 30 days", privacyAccepted: true, website: "" };
test("commercial inquiry accepts approved choices", () => assert.equal(normalizeInquiry(inquiry)?.source, "ledger-district-commercial"));
test("rejects invalid service, privacy, timing and extra fields", () => {
  for (const values of [{ service: "unknown" }, { privacyAccepted: false }, { timeline: "unknown" }, { message: "arbitrary text" }, { website: "bot" }, { email: "a\nb@example.com" }, { name: "Test 123-45-6789" }]) assert.equal(normalizeInquiry({ ...inquiry, ...values }), null);
});
test("legacy product inquiry is not accepted by Ledger District", () => {
  assert.equal(normalizeInquiry({ ...inquiry, kind: "datamerge" }), null);
});
test("bounded body accepts at limit and rejects declared or streamed overflow", async () => {
  assert.equal((await readBody(new Request("http://localhost", { method: "POST", body: "1234" }), 4)).toString(), "1234");
  await assert.rejects(readBody(new Request("http://localhost", { method: "POST", headers: { "content-length": "100" }, body: "1" }), 4), BodyTooLarge);
  await assert.rejects(readBody(new Request("http://localhost", { method: "POST", body: "12345" }), 4), BodyTooLarge);
});
const now = 1760000000000, secret = "fixture-only-signing-secret", raw = Buffer.from('{"test":true}');
function signature(stamp: number, body = raw) { return `t=${stamp},v1=${createHmac("sha256", secret).update(stamp + ".").update(body).digest("hex")}`; }
test("signature verifies raw bytes and rejects modified body, wrong secret and stale timestamp", () => {
  const header = signature(now / 1000);
  assert.equal(validWebhookSignature(raw, header, secret, now), true);
  assert.equal(validWebhookSignature(Buffer.from("changed"), header, secret, now), false);
  assert.equal(validWebhookSignature(raw, header, "wrong", now), false);
  assert.equal(validWebhookSignature(raw, signature(now / 1000 - 301), secret, now), false);
  assert.equal(validWebhookSignature(raw, header + `,t=${now / 1000}`, secret, now), false);
  assert.equal(validWebhookSignature(raw, null, secret, now), false);
});
const event = { id: "evt_12345678", type: "checkout.session.completed", livemode: false, data: { object: { id: "cs_test_12345678", object: "checkout.session", livemode: false } } };
test("event parsing rejects live, unrelated and malformed sessions", () => {
  assert.equal(parseStripeEvent(event)?.sessionId, "cs_test_12345678");
  assert.equal(parseStripeEvent({ ...event, livemode: true }), null);
  assert.equal(parseStripeEvent({ ...event, type: "charge.succeeded" }), null);
  assert.equal(parseStripeEvent({ ...event, data: { object: { ...event.data.object, id: "cs_live_12345678" } } }), null);
});
test("verified payment takes precedence; pending, failure and expiry never claim paid", () => {
  const parsed = parseStripeEvent(event)!;
  const current = { paid: false, status: "complete", paymentStatus: "unpaid" };
  assert.deepEqual(paymentTransition(parsed, current), { rank: 1, state: "pending" });
  assert.deepEqual(paymentTransition({ ...parsed, type: "checkout.session.async_payment_failed" }, current), { rank: 2, state: "failed" });
  assert.deepEqual(paymentTransition({ ...parsed, type: "checkout.session.expired" }, { ...current, status: "expired" }), { rank: 2, state: "expired" });
  assert.equal(paymentTransition({ ...parsed, type: "checkout.session.async_payment_succeeded" }, current), null);
  assert.deepEqual(paymentTransition(parsed, { ...current, paid: true, paymentStatus: "paid" }), { rank: 3, state: "paid" });
});

import { parseCalendlyEvent } from "../lib/calendly-event.ts";
test("Calendly invitee lifecycle parses only matching provider resource URLs", () => {
  const event = "https://api.calendly.com/scheduled_events/ABCDEFGHIJKL";
  const uri = event + "/invitees/MNOPQRSTUVWX";
  const value = { event: "invitee.created", payload: { uri, event } };
  assert.equal(parseCalendlyEvent(value)?.inviteePath, "/scheduled_events/ABCDEFGHIJKL/invitees/MNOPQRSTUVWX");
  assert.notEqual(parseCalendlyEvent(value)?.id, parseCalendlyEvent({ ...value, event: "invitee.canceled" })?.id);
  assert.equal(parseCalendlyEvent({ ...value, payload: { uri: uri.replace("api.calendly.com", "example.com"), event } }), null);
  assert.equal(parseCalendlyEvent({ ...value, payload: { uri, event: event + "extra" } }), null);
});

test("preferred date and objective remain structured and validated",()=>{
  const valid={...inquiry,preferredDate:"2027-01-02",objective:"Evaluate a project"};
  assert.equal(normalizeInquiry(valid)?.preferredDate,"2027-01-02");
  assert.equal(normalizeInquiry(valid)?.objective,"Evaluate a project");
  assert.equal(normalizeInquiry({...valid,preferredDate:"2027-02-30"}),null);
  assert.equal(normalizeInquiry({...valid,objective:"private account number"}),null);
});
