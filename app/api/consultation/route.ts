import { createHash } from "node:crypto";
import { acceptsBrowserOrigin } from "@/lib/request-origin";
import { BodyTooLarge, readBody } from "@/lib/bounded-body";
import { normalizeInquiry } from "@/lib/inquiry-fields";
import { checkInquiryBudget } from "@/lib/integration-store";
import { deliverInquiry, inquiryDeliveryConfigured } from "@/lib/inquiry-delivery";

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const unavailable = "Online inquiry delivery is unavailable. Please contact Ledger District by email or phone.";
export const runtime = "nodejs";

export async function POST(request: Request) {
  if (process.env.NODE_ENV === "production" || process.env.VERCEL === "1") return Response.json({ error: "Online processing is not enabled. Contact Ledger District directly." }, { status: 503 });
  if (!acceptsBrowserOrigin(request)) return Response.json({ error: "Submit the inquiry from the Ledger District website." }, { status: 403 });
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
    return Response.json({ error: "Use the Ledger District inquiry form." }, { status: 415 });
  }
  let data: ReturnType<typeof normalizeInquiry>;
  try { data = normalizeInquiry(JSON.parse((await readBody(request, 8192)).toString("utf8"))); }
  catch (error) {
    if (error instanceof BodyTooLarge) return Response.json({ error: "The inquiry is too large." }, { status: 413 });
    data = null;
  }
  if (!data) return Response.json({ error: "Complete all required fields and keep confidential information out of the form." }, { status: 400 });
  if (!inquiryDeliveryConfigured()) return Response.json({ error: unavailable }, { status: 503 });
  // The Vercel-provided header is used only on Vercel. Elsewhere share a conservative budget.
  const ip = process.env.VERCEL ? request.headers.get("x-vercel-forwarded-for")?.split(",")[0].trim() || "unknown" : "local";
  try {
    const retry = await checkInquiryBudget(digest(ip), digest(data.email.toLowerCase()));
    if (retry > 0) return Response.json({ error: "Too many inquiries. Please try again later or contact Ledger District." }, { status: 429, headers: { "Retry-After": String(retry) } });
  } catch { return Response.json({ error: unavailable }, { status: 503 }); }
  try {
    await deliverInquiry(data);
    if (data.source === "ledger-district-commercial") console.info(JSON.stringify({ event: "ledger_district_conversion", action: "inquiry_delivered" }));
    return Response.json({ ok: true });
  } catch { return Response.json({ error: "We could not send your request. Please contact Ledger District by email." }, { status: 502 }); }
}
