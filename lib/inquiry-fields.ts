import { inquiryServices } from "./commercial.ts";

export const inquiryTimelines = ["As soon as possible", "Within 30 days", "Within 90 days", "Exploring options"] as const;
export const projectTypes = ["Acquisition Integration", "ERP / System Conversion", "Financial Data Transformation",
  "Legacy Data Migration", "Accounting Rules Automation", "Data Mapping / Crosswalk", "Other"] as const;
export const projectVolumes = ["Under 100K records", "100K–1M", "1M–10M", "10M+", "Unsure"] as const;

const commercialFields = ["kind", "name", "email", "service", "timeline", "preferredDate", "objective", "privacyAccepted", "website"];
const emailPattern = /^[A-Z0-9.!#$%&'*+/=?^_{}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,63}$/i;
const namedField = /^[\p{L}\p{M}\p{N} .,'’&()\-]+$/u;
const sensitiveFormat = /(?:\d{3}[- ]\d{2}[- ]\d{4}|\d(?:[ .-]?\d){5}|[$€£¥])/u;

type Common = { email: string; timeline: typeof inquiryTimelines[number]; privacyAccepted: true };
export const inquiryObjectives = ["Resolve a financial issue", "Set up ongoing support", "Evaluate a project", "Discuss a partnership", "Other service inquiry"] as const;
export type Inquiry = Common & { preferredDate?: string; objective?: typeof inquiryObjectives[number]; kind: "commercial"; name: string; service: string; source: "ledger-district-commercial" };

function label(value: unknown, limit = 100) {
  if (typeof value !== "string" || value.length > limit || [...value].some((char) => char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127)) return "";
  const result = value.normalize("NFKC").trim();
  if (result.length > limit || !namedField.test(result) || !/\p{L}/u.test(result) || sensitiveFormat.test(result)) return "";
  return result;
}

function selected<T extends string>(values: readonly T[], value: unknown): value is T {
  return typeof value === "string" && values.some((option) => option === value);
}

export function normalizeInquiry(input: unknown): Inquiry | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const raw = input as Record<string, unknown>;
  const kind = raw.kind;
  if (kind !== "commercial") return null;
  const allowed = commercialFields;
  if (Object.keys(raw).some((field) => !allowed.includes(field)) ||
      raw.privacyAccepted !== true || (raw.website !== "" && raw.website !== undefined)) return null;
  const email = typeof raw.email === "string" && raw.email.length <= 254 ? raw.email.trim() : "";
  if (!emailPattern.test(email) || email.includes("..") || !selected(inquiryTimelines, raw.timeline)) return null;
  const common = { email, timeline: raw.timeline, privacyAccepted: true as const };
  {
    const name = label(raw.name);
    if (!name || !selected(inquiryServices, raw.service)) return null;
    let preferredDate: string | undefined;
    if (raw.preferredDate !== undefined && raw.preferredDate !== "") {
      if (typeof raw.preferredDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(raw.preferredDate)) return null;
      const parsed = new Date(raw.preferredDate + "T00:00:00Z");
      if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== raw.preferredDate) return null;
      preferredDate = raw.preferredDate;
    }
    if (raw.objective !== undefined && !selected(inquiryObjectives, raw.objective)) return null;
    return { ...common, kind, name, service: raw.service, ...(preferredDate ? { preferredDate } : {}), ...(raw.objective ? { objective: raw.objective as typeof inquiryObjectives[number] } : {}), source: "ledger-district-commercial" };
  }
}
