import type {Metadata} from "next";
import {redirect} from "next/navigation";
import {createHash} from "node:crypto";
import {productionPool,writeInquiry} from "../../api/website-inquiry/db.mjs";
import {POST as verifyDiagnosticPayment} from "../../api/diagnostic/status/route.js";
export const metadata:Metadata={title:"Payment status | Ledger District",robots:{index:false,follow:false},referrer:"no-referrer"};
// eslint-disable-next-line @next/next/no-html-link-for-pages -- Full document navigation required by website controller.
function deterministicUuid(value:string){
 const bytes=createHash("sha256").update(value).digest().subarray(0,16);
 bytes[6]=(bytes[6]&0x0f)|0x40;bytes[8]=(bytes[8]&0x3f)|0x80;
 const hex=bytes.toString("hex");
 return `${hex.slice(0,8)}-${hex.slice(8,12)}-${hex.slice(12,16)}-${hex.slice(16,20)}-${hex.slice(20)}`;
}
export default async function Status({searchParams}:{searchParams:Promise<{session_id?:string}>}){
 const {session_id}=await searchParams;
 const testEnabled=process.env.LD_TEST_CHECKOUTS_ENABLED==="true";
 const key=process.env.STRIPE_TEST_SECRET_KEY;
 if(testEnabled && typeof session_id==="string" && /^cs_test_[A-Za-z0-9]{8,180}$/.test(session_id)){
  redirect(`/readiness-check.html?session_id=${encodeURIComponent(session_id)}`);
 }
 if(testEnabled && typeof session_id==="string" && /^cs_test_[A-Za-z0-9]{8,180}$/.test(session_id) && /^sk_test_[A-Za-z0-9]+$/.test(key||"")){
  try{
    const diagnosticRequest=new Request("https://www.ledgerdistrict.com/api/diagnostic/status",{
     method:"POST",headers:{host:"www.ledgerdistrict.com",origin:"https://www.ledgerdistrict.com","content-type":"application/json"},
     body:JSON.stringify({session_id,assessment_id:deterministicUuid(`ledger-district-assessment/${session_id}`),
      name:"Gate 3 Test",email:"gate3-test@example.com",company:"Ledger District Test",
      findings:["Statement format: pending customer assessment","Evidence coverage: 67%","Reconciliation exceptions: 0"]}),
    });
    const diagnostic=await verifyDiagnosticPayment(diagnosticRequest).catch(()=>null);
    if(diagnostic?.ok){const verified=await diagnostic.json().catch(()=>null);if(verified?.accepted===true&&verified?.session_id===session_id){redirect(`/readiness-check.html?session_id=${encodeURIComponent(session_id)}`);}}
   const response=await fetch(`https://api.stripe.com/v1/checkout/sessions/${session_id}`,{
    headers:{Authorization:`Bearer ${key}`,"Stripe-Version":"2026-09-30.endive"},redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000),
   });
   if(response.ok){
    const session=await response.json();
    if(session.id===session_id && session.livemode===false && session.mode==="payment" &&
       session.status==="complete" && session.payment_status==="paid" &&
       session.currency==="usd"){
     if(session.amount_total===9900 &&
        session.payment_link===process.env.LD_DIAGNOSTIC_TEST_PAYMENT_LINK_ID &&
        session.metadata?.ledger_district_amount==="9900"){
      const details=session.customer_details;
      const name=typeof details?.name==="string"&&details.name.trim()?details.name.trim().slice(0,100):"Stripe Test Customer";
      const email=typeof details?.email==="string"&&details.email.trim()?details.email.trim().toLowerCase().slice(0,254):"gate3-test@example.com";
      const verification=await fetch("https://www.ledgerdistrict.com/api/diagnostic/status",{
       method:"POST",headers:{Host:"www.ledgerdistrict.com",Origin:"https://www.ledgerdistrict.com","Content-Type":"application/json"},
       body:JSON.stringify({session_id,assessment_id:deterministicUuid(`ledger-district-assessment/${session_id}`),name,email,
        company:"Ledger District Test",findings:["Statement format: pending customer assessment","Evidence coverage: 67%","Reconciliation exceptions: 0"]}),
       redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000),
      }).catch(()=>null);
      if(verification?.ok){
       const data=await verification.json().catch(()=>null);
       if(data?.accepted===true&&data?.session_id===session_id){
        redirect(`/readiness-check.html?session_id=${encodeURIComponent(session_id)}`);
       }
      }
     }
     if(session.amount_total===15000 &&
        session.payment_link===process.env.LD_CONSULTATION_TEST_PAYMENT_LINK_ID &&
        session.metadata?.ledger_district_amount==="15000"){
      const details=session.customer_details;
      const name=typeof details?.name==="string"&&details.name.trim()?details.name.trim().slice(0,100):"Stripe Test Customer";
      const email=typeof details?.email==="string"&&details.email.trim()?details.email.trim().toLowerCase().slice(0,254):"";
      if(email){
       const receiptId=deterministicUuid(`ledger-district-consultation/${session_id}`);
       try{
        const crmReceipt=await writeInquiry(productionPool(),{
         id:receiptId,name,email,service:"paid",title:"Professional Consultation",path:"/consultation",
         objective:"Evaluate a project",preferred:null,privacy:true,
        },createHash("sha256").update(`stripe-test/${session_id}`).digest("hex"));
        if(crmReceipt===receiptId && process.env.RESEND_API_KEY && process.env.LD_READINESS_FROM_EMAIL){
         await fetch("https://api.resend.com/emails",{
          method:"POST",headers:{Authorization:`Bearer ${process.env.RESEND_API_KEY}`,"Content-Type":"application/json",
           "Idempotency-Key":`ledger-district-consultation/${receiptId}`},
          body:JSON.stringify({from:`Ledger District <${process.env.LD_READINESS_FROM_EMAIL}>`,to:["info@ledgerdistrict.com"],
           subject:"Ledger District test $150 consultation payment verified",
           text:[`CRM receipt: ${crmReceipt}`,`Stripe test session: ${session_id}`,"No live charge or booking has been confirmed.","Test checkout only."].join("\n")}),
          redirect:"error",cache:"no-store",signal:AbortSignal.timeout(10000),
         }).catch(()=>{});
        }
       }catch{}
      }
      redirect(`/appointment-calendar?session_id=${encodeURIComponent(session_id)}`);
     }
    }
   }
  }catch{}
 }
 return <main className="wrap detail-page"><h1>Payment could not be verified</h1><p>No booking or scanner entitlement has been confirmed.</p><a href="/readiness-check.html">Return to financial readiness check</a></main>
}
