import Link from 'next/link';
import { productionPool } from '../api/website-inquiry/db.mjs';
import { readCalendar } from './calendar.mjs';
import { checkoutStore } from '../api/checkout/db.mjs';
import { liveCheckoutConfig, slotLabel } from '../../lib/live-checkout-config.mjs';
import CheckoutForm from './checkout-form';
import { CONSULTATION_POLICY } from '../../lib/consultation-policy.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export const metadata={title:'Consultation availability | Ledger District',robots:{index:false,follow:false}};
export default async function AppointmentCalendar(){
 if (liveCheckoutConfig()?.canStart) {
  let slots = null;
  try {
   slots = (await checkoutStore().slots()).map(slot => ({ id: slot.id, label: slotLabel(slot.starts_at) }));
  } catch {}
  return <main className="detail-page"><section className="wrap">
    <h1>Executive consultation</h1>
    <p><strong>$150 · 60 minutes · Virtual</strong></p>
    <p>We confirm your appointment after Stripe verifies payment.</p>
    {slots === null ? <p>Availability is temporarily unavailable.</p>
      : slots.length ? <CheckoutForm slots={slots} />
      : <p>No open appointments are listed in the next {CONSULTATION_POLICY.windowDays} days.</p>}
    <Link href="/consultation">Request a consultation</Link>
  </section></main>;
 }
 const result=await readCalendar(process.env,async()=>{
  const q=await productionPool().query('SELECT * FROM ledger_district.website_consultation_availability()');return q.rows;
 });
 return <main><header><div className="wrap nav"><Link className="brand" href="/"><span className="mark">LD</span><small>LEDGER DISTRICT<br/>BEYOND THE NUMBERS</small></Link><Link className="button light" href="/consultation">Consultation</Link></div></header><section className="wrap" style={{paddingTop:48,paddingBottom:48,maxWidth:900}}><p className="eyebrow">Professional consultation</p><h1 style={{fontSize:'clamp(36px,6vw,64px)'}}>Consultation availability</h1><p><strong>$150 · 60 minutes · Virtual</strong></p><p>All times are shown in Central Time. This calendar is informational only. Viewing a time does not reserve an appointment or authorize a payment.</p>{result.state==='closed'?<p>Online calendar is not open yet.</p>:result.state==='unavailable'?<p>Availability is temporarily unavailable. Please try again later.</p>:result.slots.length===0?<p>No open times in the next 14 days.</p>:<><h2 style={{fontSize:26}}>Next 14 days</h2><ul style={{listStyle:'none',padding:0,display:'grid',gap:12}}>{result.slots.map(s=><li key={s.start} style={{border:'1px solid var(--line)',background:'#fff',padding:16}}><strong>{s.day}</strong><br/>{s.label}</li>)}</ul></>}<p><Link className="button" href="/consultation">Request a consultation</Link></p></section></main>;
}
