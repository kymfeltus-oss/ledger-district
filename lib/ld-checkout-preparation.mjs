import { createHash } from 'node:crypto';
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SESSION=/^cs_live_[A-Za-z0-9_]{8,200}$/;
const ORIGIN='https://www.ledgerdistrict.com';
const fail=()=>{throw new Error('Checkout validation failed; manual reconciliation may be required.');};
export function buildCheckout(record,now=Math.floor(Date.now()/1000)) {
 if(!record||typeof record.hold_id!=='string'||!UUID.test(record.hold_id)||record.amount_minor!==15000||record.currency!=='USD'||!Number.isSafeInteger(record.checkout_expires)||!Number.isSafeInteger(record.hold_expires)||!Number.isSafeInteger(now)||record.checkout_expires-now<1860||record.hold_expires-record.checkout_expires<120||record.hold_expires-now>2100||record.state!=='prepared')fail();
 const id=record.hold_id.toLowerCase();
 const params=new URLSearchParams({mode:'payment','payment_method_types[0]':'card','line_items[0][price_data][currency]':'usd','line_items[0][price_data][unit_amount]':'15000','line_items[0][price_data][product_data][name]':'Ledger District Professional Consultation (60 minutes)','line_items[0][quantity]':'1','adaptive_pricing[enabled]':'false',expires_at:String(record.checkout_expires),client_reference_id:id,'metadata[ledger_district_hold_id]':id,'payment_intent_data[metadata][ledger_district_hold_id]':id,success_url:ORIGIN+'/checkout/success?session_id={CHECKOUT_SESSION_ID}',cancel_url:ORIGIN+'/appointment-calendar'});
 const body=params.toString();return Object.freeze({body,idempotencyKey:'ld-consult-v1-'+id,bodyHash:createHash('sha256').update(body).digest('hex')});
}
export function validateSession(s,r){
 if(!s||typeof s.id!=='string'||!SESSION.test(s.id)||s.livemode!==true||s.mode!=='payment'||s.status!=='open'||s.payment_status!=='unpaid'||s.amount_total!==15000||s.currency!=='usd'||s.client_reference_id!==r.hold_id.toLowerCase()||s.metadata?.ledger_district_hold_id!==r.hold_id.toLowerCase()||s.expires_at!==r.checkout_expires||typeof s.url!=='string')fail();
 let u;try{u=new URL(s.url)}catch{fail()};if(u.origin!=='https://checkout.stripe.com'||u.username||u.password||!u.pathname.startsWith('/c/pay/'))fail();return {session_id:s.id,expires_at:s.expires_at,url:s.url};
}
// Deliberately disconnected: caller must persist the intent and verify lifecycle before any live request.
// This module contains no network transport. A later verified server-only adapter owns Stripe credentials.
