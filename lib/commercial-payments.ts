import "server-only";

import { expressIds, consultationRate, type ExpressId } from "./commercial.ts";

import { integrationStoreConfigured } from "./integration-store.ts";

type Offer = { service: ExpressId; priceId: string; paymentLinkId: string; amountCents: number };
type Line = {
  quantity: number;
  adjustable_quantity?: { enabled?: boolean };
  price?: { id: string; currency: string; unit_amount: number; type: string };
};
type Lines = { data: Line[]; has_more: boolean };

export function stripeTestKey() {
  const value = process.env.STRIPE_TEST_SECRET_KEY;
  const testEnabled = process.env.LD_TEST_CHECKOUTS_ENABLED === "true";
  return ((process.env.VERCEL_ENV !== "production" || testEnabled) &&
    /^(sk|rk)_test_[A-Za-z0-9]+$/.test(value ?? "")) ? value : undefined;
}

function approvedOffers(): Offer[] {
  const raw = process.env.LD_APPROVED_EXPRESS_CHECKOUTS;
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value) || value.length > expressIds.length) return [];
    const result: Offer[] = [];
    for (const entry of value) {
      if (!entry || !expressIds.includes(entry.service) ||
          !/^price_[A-Za-z0-9]+$/.test(entry.priceId) ||
          !/^plink_[A-Za-z0-9]+$/.test(entry.paymentLinkId) ||
          !Number.isSafeInteger(entry.amountCents) || entry.amountCents <= 0 ||
          result.some((offer) => offer.service === entry.service || offer.paymentLinkId === entry.paymentLinkId)) return [];
      result.push({ service: entry.service, priceId: entry.priceId, paymentLinkId: entry.paymentLinkId, amountCents: entry.amountCents });
    }
    return result;
  } catch {
    return [];
  }
}

async function stripe<T>(path: string): Promise<T | null> {
  const secret = stripeTestKey();
  if (!secret) return null;
  try {
    const response = await fetch("https://api.stripe.com/v1" + path, {
      headers: { Authorization: "Bearer " + secret },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(5000),
    });
    return response.ok ? await response.json() as T : null;
  } catch {
    return null;
  }
}

function matches(lines: Lines | undefined, offer: Offer) {
  const line = lines?.data?.[0];
  return lines?.has_more === false && lines.data?.length === 1 && line?.quantity === 1 &&
    line.adjustable_quantity?.enabled !== true && line.price?.id === offer.priceId &&
    line.price.type === "one_time" && line.price.currency === "usd" && line.price.unit_amount === offer.amountCents;
}

function testPaymentUrl(value: string | undefined) {
  try {
    const url = new URL(value ?? "");
    return url.origin === "https://buy.stripe.com" && url.pathname.startsWith("/test_") &&
      !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

export async function expressCheckouts() {
  if (!stripeReconciliationConfigured()) return [];
  const checked = await Promise.all(approvedOffers().map(async (offer) => {
    const endpoint = "/payment_links/" + offer.paymentLinkId;
    const [link, lines] = await Promise.all([
      stripe<{ active: boolean; livemode: boolean; url: string; allow_promotion_codes: boolean;
        automatic_tax?: { enabled: boolean }; shipping_options?: unknown[]; optional_items?: unknown[] }>(endpoint),
      stripe<Lines>(endpoint + "/line_items?limit=2"),
    ]);
    const url = testPaymentUrl(link?.url);
    if (link?.active !== true || link.livemode !== false || link.allow_promotion_codes === true ||
        link.automatic_tax?.enabled === true || (link.shipping_options?.length ?? 0) > 0 || (link.optional_items?.length ?? 0) > 0 ||
        !matches(lines ?? undefined, offer) || !url) return null;
    return { service: offer.service, amountCents: offer.amountCents, url };
  }));
  return checked.flatMap((item) => item ? [item] : []);
}

export function stripeReconciliationConfigured() {
  return Boolean(stripeTestKey()) && /^whsec_[A-Za-z0-9]+$/.test(process.env.STRIPE_TEST_WEBHOOK_SECRET ?? "") && integrationStoreConfigured();
}

type Session = {
  id: string; livemode: boolean; status: string; payment_status: string; mode: string;
  amount_total: number; currency: string; payment_link: string; line_items?: Lines;
};
export async function inspectPayment(sessionId: string) {
  if (!/^cs_test_[A-Za-z0-9]{8,180}$/.test(sessionId)) return { kind: "unrelated" } as const;
  const session = await stripe<Session>("/checkout/sessions/" + sessionId + "?expand[]=line_items");
  if (!session) return { kind: "unavailable" } as const;
  const offer = approvedOffers().find((entry) => entry.paymentLinkId === session.payment_link);
  if (!offer || session.id !== sessionId || session.livemode !== false || session.mode !== "payment" || session.currency !== "usd" ||
      session.amount_total !== offer.amountCents || !matches(session.line_items, offer)) return { kind: "unrelated" } as const;
  return { kind: "approved", service: offer.service, amountCents: offer.amountCents,
    paid: session.status === "complete" && session.payment_status === "paid", status: session.status, paymentStatus: session.payment_status } as const;
}
export async function verifiedPayment(sessionId: string) {
  const result = await inspectPayment(sessionId);
  return result.kind === "approved" && result.paid ? { service: result.service, amountCents: result.amountCents } : null;
}

// Only verify a charge already created by the hosted paid consultation flow.
// This code never creates a charge, refund or payout.
export async function inspectConsultationCharge(id: string) {
  if (!/^ch_[A-Za-z0-9]{8,180}$/.test(id)) return "mismatch" as const;
  const charge = await stripe<{ id: string; livemode: boolean; paid: boolean; captured: boolean;
    status: string; currency: string; amount: number; amount_captured: number; amount_refunded: number; disputed: boolean }>("/charges/" + id);
  if (!charge) return "unavailable" as const;
  return charge.id === id && charge.livemode === false && charge.status === "succeeded" && charge.paid === true && charge.captured === true &&
    charge.currency === "usd" && charge.amount === consultationRate * 100 && charge.amount_captured === consultationRate * 100 &&
    charge.amount_refunded === 0 && charge.disputed === false ? "paid" as const : "mismatch" as const;
}
