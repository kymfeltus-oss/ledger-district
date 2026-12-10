import { startLiveCheckout } from '../../../../lib/live-checkout-core.mjs';
import { checkoutStore } from '../db.mjs';

export const runtime = 'nodejs';

export function POST(request) {
  return startLiveCheckout(request, process.env, checkoutStore());
}
