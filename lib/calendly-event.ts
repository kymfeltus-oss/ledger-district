export type CalendlyEvent = { type: "invitee.created" | "invitee.canceled"; eventPath: string; inviteePath: string; id: string };
export function parseCalendlyEvent(input: unknown): CalendlyEvent | null {
  if (!input || typeof input !== "object") return null;
  const value = input as { event?: unknown; payload?: { uri?: unknown; event?: unknown } };
  if (value.event !== "invitee.created" && value.event !== "invitee.canceled") return null;
  const { uri, event } = value.payload ?? {};
  if (typeof uri !== "string" || typeof event !== "string") return null;
  const match = /^https:\/\/api\.calendly\.com(\/scheduled_events\/[A-Za-z0-9_-]{10,80})(\/invitees\/[A-Za-z0-9_-]{10,80})$/.exec(uri);
  if (!match || event !== "https://api.calendly.com" + match[1]) return null;
  return { type: value.event, eventPath: match[1], inviteePath: match[1] + match[2], id: value.event + ":" + uri };
}
