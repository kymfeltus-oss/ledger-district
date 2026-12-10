import { cookies } from 'next/headers';
import { readLiveReceipt, receiptCookieName } from '../../../../lib/live-checkout-core.mjs';
import { orderPattern } from '../../../../lib/live-checkout-config.mjs';
import { checkoutStore } from '../db.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(request) {
  const id = new URL(request.url).searchParams.get('order');
  const headers = { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' };
  if (!orderPattern.test(id ?? '')) return Response.json({ error: 'Receipt unavailable.' }, { status: 404, headers });
  const proof = (await cookies()).get(receiptCookieName(id))?.value;
  try {
    const receipt = await readLiveReceipt(id, proof, process.env, checkoutStore());
    if (receipt) return Response.json(receipt, { headers });
    return Response.json({ error: 'Receipt unavailable.' }, { status: 404, headers });
  } catch {
    return Response.json({ error: 'Receipt temporarily unavailable.' }, { status: 503, headers });
  }
}
