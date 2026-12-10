import Link from 'next/link';
import { cookies } from 'next/headers';
import { checkoutStore } from '../../api/checkout/db.mjs';
import { readLiveReceipt, receiptCookieName } from '../../../lib/live-checkout-core.mjs';
import { orderPattern, slotLabel } from '../../../lib/live-checkout-config.mjs';

export default async function LiveReceipt({ id }) {
  let receipt = null;
  if (typeof id === 'string' && orderPattern.test(id)) {
    const proof = (await cookies()).get(receiptCookieName(id))?.value;
    try { receipt = await readLiveReceipt(id, proof, process.env, checkoutStore(), true); } catch {}
  }
  return <main className="wrap detail-page">
    {!receipt ? <><h1>Payment status unavailable</h1><p>Open this page from the browser used for checkout.</p></>
      : receipt.state === 'started' ? <><h1>Waiting for payment confirmation</h1>
        <p>Refresh this page after Stripe confirms the payment.</p>
        {receipt.resume && <p><a href={receipt.resume}>Resume secure checkout</a></p>}
        <Link href={'/checkout/status?order=' + id}>Check status</Link></>
      : receipt.state === 'expired' ? <><h1>Checkout expired</h1><p>Start a new checkout to complete your purchase.</p></>
      : <><h1>Payment confirmed</h1><p>Reference {receipt.id}</p>
        {receipt.service === 'diagnostic'
          ? <Link href={'/readiness-check.html?order=' + id}>Open the zero-upload diagnostic</Link>
          : receipt.starts_at
            ? <p>Your 60-minute virtual consultation is confirmed for {slotLabel(receipt.starts_at)}. Ledger District will send joining details.</p>
            : <p>Ledger District will contact you to arrange your one-hour consultation.</p>}
      </>}
  </main>;
}
