export type StripeEvent = { id: string; type: string; sessionId: string };
const accepted = new Set(["checkout.session.completed", "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed", "checkout.session.expired"]);
export function parseStripeEvent(value: unknown): StripeEvent | null {
  if (!value || typeof value !== "object") return null;
  const event = value as { id?: unknown; type?: unknown; livemode?: unknown; data?: { object?: { id?: unknown; object?: unknown; livemode?: unknown } } };
  const session = event.data?.object;
  if (event.livemode !== false || typeof event.id !== "string" || !/^evt_[A-Za-z0-9]{4,180}$/.test(event.id) ||
      typeof event.type !== "string" || !accepted.has(event.type) || session?.object !== "checkout.session" || session.livemode !== false ||
      typeof session.id !== "string" || !/^cs_test_[A-Za-z0-9]{8,180}$/.test(session.id)) return null;
  return { id: event.id, type: event.type, sessionId: session.id };
}
export function paymentTransition(event: StripeEvent, current: { paid: boolean; status: string; paymentStatus: string }) {
  if (current.paid) return { rank: 3, state: "paid" };
  if (event.type === "checkout.session.async_payment_succeeded") return null; // provider state may lag; retry
  if (current.status === "expired") return { rank: 2, state: "expired" };
  if (event.type === "checkout.session.async_payment_failed" && current.paymentStatus === "unpaid") return { rank: 2, state: "failed" };
  if (event.type === "checkout.session.completed" && current.status === "complete" && current.paymentStatus === "unpaid") return { rank: 1, state: "pending" };
  return null;
}
