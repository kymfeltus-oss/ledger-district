import "server-only";

import { consultationLength, consultationRate } from "./commercial.ts";
import { integrationStoreConfigured } from "./integration-store.ts";
import { inspectConsultationCharge, stripeTestKey } from "./commercial-payments.ts";
import type { CalendlyEvent } from "./calendly-event.ts";

type EventType = { active: boolean; duration: number; duration_options?: number[]; is_paid: boolean; scheduling_url: string };
type Slot = { start_time: string; status: string; invitees_remaining: number; scheduling_url: string };

function calendlyUrl(value: string) {
  try {
    const url = new URL(value);
    return url.origin === "https://calendly.com" && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

async function calendly<T>(path: string, token: string): Promise<T | null> {
  try {
    const response = await fetch("https://api.calendly.com" + path, {
      headers: { Authorization: "Bearer " + token },
      cache: "no-store", redirect: "error", signal: AbortSignal.timeout(4500),
    });
    return response.ok ? await response.json() as T : null;
  } catch {
    return null;
  }
}

function testConfiguration() {
  const token = process.env.CALENDLY_API_TOKEN;
  const eventId = process.env.LD_CALENDLY_EVENT_TYPE_ID;
  // Calendly exposes whether an event is paid, but not its price or Stripe mode.
  // Enable only after the account owner verifies a $150 USD, 60-minute paid test event.
  if (process.env.VERCEL_ENV === "production" || process.env.LD_CALENDLY_PAID_TEST_VERIFIED !== "true" ||
      !token || !eventId || !/^[a-zA-Z0-9_-]{10,80}$/.test(eventId) || !process.env.CALENDLY_WEBHOOK_SIGNING_KEY ||
      !stripeTestKey() || !integrationStoreConfigured()) return null;
  return { token, eventId };
}
export function calendlyReconciliationConfigured() { return Boolean(testConfiguration()); }

export async function consultationAvailability() {
  const config = testConfiguration();
  if (!config) return null;
  const { token, eventId } = config;
  const eventPath = "/event_types/" + eventId;
  const event = (await calendly<{ resource: EventType }>(eventPath, token))?.resource;
  const eventUrl = event?.scheduling_url ? calendlyUrl(event.scheduling_url) : null;
  if (!event?.active || !event.is_paid || event.duration !== consultationLength ||
      event.duration_options?.some((duration) => duration !== consultationLength) || !eventUrl) return null;

  const start = Date.now() + 60_000;
  const end = start + 7 * 86400_000;
  const search = new URLSearchParams({
    event_type: "https://api.calendly.com" + eventPath,
    start_time: new Date(start).toISOString(),
    end_time: new Date(end).toISOString(),
  });
  const availability = await calendly<{ collection: Slot[] }>("/event_type_available_times?" + search, token);
  if (!Array.isArray(availability?.collection)) return null;
  const prefix = eventUrl.pathname.replace(/\/+$/, "") + "/";
  return availability.collection.flatMap((slot) => {
    if (slot.status !== "available" || slot.invitees_remaining < 1 ||
        !Number.isFinite(Date.parse(slot.start_time)) || Date.parse(slot.start_time) < start || Date.parse(slot.start_time) > end) return [];
    const url = calendlyUrl(slot.scheduling_url);
    if (!url || !url.pathname.startsWith(prefix)) return [];
    return [{ start: slot.start_time, url: url.href }];
  }).sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).filter((slot, i, all) => i === 0 || Date.parse(slot.start) !== Date.parse(all[i - 1].start)).slice(0, 6);
}

// Re-read the provider's invitee and scheduled event. Treat cancellation as terminal
// for that invitee; a rescheduled appointment has its own invitee resource.
export async function inspectConsultation(event: CalendlyEvent) {
  const config = testConfiguration();
  if (!config) return { kind: "unavailable" } as const;
  const [meeting, invitee] = await Promise.all([
    calendly<{ resource: { uri: string; event_type: string; status: string; start_time: string; end_time: string } }>(event.eventPath, config.token),
    calendly<{ resource: { uri: string; event: string; status: string; payment?: { provider: string; successful: boolean; amount: number; currency: string; external_id: string } } }>(event.inviteePath, config.token),
  ]);
  if (!meeting?.resource || !invitee?.resource) return { kind: "unavailable" } as const;
  const m = meeting.resource, i = invitee.resource;
  const expected = "https://api.calendly.com";
  if (m.uri !== expected + event.eventPath || i.uri !== expected + event.inviteePath || i.event !== m.uri ||
      m.event_type !== expected + "/event_types/" + config.eventId) return { kind: "unrelated" } as const;
  if (i.status === "canceled" || m.status === "canceled") return { kind: "state", rank: 3, state: "canceled" } as const;
  if (event.type === "invitee.canceled" || i.status !== "active" || m.status !== "active") return { kind: "unavailable" } as const;
  const p = i.payment;
  if (Date.parse(m.end_time) - Date.parse(m.start_time) !== consultationLength * 60_000 ||
      p?.provider !== "stripe" || p.successful !== true || p.amount !== consultationRate || p.currency !== "USD" || typeof p.external_id !== "string") {
    return { kind: "state", rank: 1, state: "payment_unverified" } as const;
  }
  const charge = await inspectConsultationCharge(p.external_id);
  if (charge === "unavailable") return { kind: "unavailable" } as const;
  return charge === "paid" ? { kind: "state", rank: 2, state: "paid_booking" } as const : { kind: "state", rank: 1, state: "payment_unverified" } as const;
}
