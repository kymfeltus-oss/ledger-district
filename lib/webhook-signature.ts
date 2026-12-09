import { createHmac, timingSafeEqual } from "node:crypto";

export function validWebhookSignature(raw: Buffer, header: string | null, secret: string, now = Date.now()) {
  if (!header || header.length > 2048 || !secret) return false;
  const parts = header.split(",").map((part) => part.trim());
  const timestamps = parts.filter((part) => part.startsWith("t="));
  if (timestamps.length !== 1 || !/^t=\d{10}$/.test(timestamps[0])) return false;
  const stamp = timestamps[0].slice(2);
  if (Math.abs(now / 1000 - Number(stamp)) > 300) return false;
  const expected = createHmac("sha256", secret).update(stamp + ".").update(raw).digest();
  return parts.some((part) => /^v1=[0-9a-f]{64}$/i.test(part) &&
    timingSafeEqual(expected, Buffer.from(part.slice(3), "hex")));
}
