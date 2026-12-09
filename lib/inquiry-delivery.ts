import "server-only";
import type { Inquiry } from "./inquiry-fields.ts";
import { integrationStoreConfigured } from "./integration-store.ts";

function endpoint() {
  try {
    const url = new URL(process.env.CONSULTATION_WEBHOOK_URL ?? "");
    const local = !process.env.VERCEL && url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
    if ((!local && url.protocol !== "https:") || url.username || url.password || url.hash) return null;
    return url;
  } catch { return null; }
}
export function inquiryDeliveryConfigured() {
  return Boolean(endpoint()) && integrationStoreConfigured();
}
export async function deliverInquiry(inquiry: Inquiry) {
  const url = endpoint();
  if (!url) throw new Error("Delivery unavailable");
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (process.env.CONSULTATION_WEBHOOK_TOKEN) headers.Authorization = "Bearer " + process.env.CONSULTATION_WEBHOOK_TOKEN;
  const response = await fetch(url, {
    method: "POST", headers, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(10_000),
    body: JSON.stringify({ ...inquiry, submittedAt: new Date().toISOString() }),
  });
  if (!response.ok) throw new Error("Provider rejected submission");
}
