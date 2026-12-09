import {createHmac} from 'node:crypto';
export const titles=Object.freeze({cleanup:'QuickBooks Rescue',catchup:'Catch-Up Bookkeeping',monthly:'Monthly Bookkeeping',yearend:'Year-End Financial Cleanup',setup:'QuickBooks Setup',reporting:'Financial Reporting',controller:'Fractional Controller',cfo:'Fractional CFO',automation:'Financial Automation',integration:'Systems Integration',implementation:'Systems Implementation',paid:'Professional Consultation',general:'Other',health:'QuickBooks Health Check',cash:'Cash Flow Diagnostic',financialhealth:'Business Financial Health Review',assessment:'Financial Systems Assessment',partner:'Professional Partnerships'});
const paths=new Set(['/','/quickbooks-rescue','/catch-up-bookkeeping','/monthly-bookkeeping','/year-end-cleanup','/quickbooks-setup','/financial-reporting','/fractional-controller','/fractional-cfo','/financial-automation','/systems-integration','/systems-implementation','/consultation']);
const objectives=new Set(['Resolve a financial issue','Set up ongoing support','Evaluate a project','Discuss a partnership','Other service inquiry']);
const fields=['id','name','email','service','path','objective','preferred','privacy','website'];
export function enabled(e){return e.VERCEL==='1'&&e.VERCEL_ENV==='production'&&e.LD_PUBLIC_INQUIRIES_ENABLED==='true'&&/^[a-z0-9.-]+\.neon\.tech$/i.test(e.LD_PROD_DB_HOST||'')&&!e.LD_PROD_DB_HOST.includes('-pooler.')&&typeof e.LD_PROD_WEB_PASSWORD==='string'&&e.LD_PROD_WEB_PASSWORD.length>=24&&/^[0-9a-f]{64}$/i.test(e.LD_INQUIRY_RATE_SECRET||'');}
export function validate(d){
 if(!d||typeof d!=='object'||Array.isArray(d)||Object.keys(d).length!==fields.length||!fields.every(k=>Object.hasOwn(d,k)))return null;
 if(d.privacy!==true||d.website!==''||fields.filter(k=>k!=='privacy').some(k=>typeof d[k]!=='string'))return null;
 if(!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(d.id)||!Object.hasOwn(titles,d.service)||!paths.has(d.path)||!objectives.has(d.objective))return null;
 if(d.name.length>100||d.email.length>254)return null;
 const name=d.name.normalize('NFKC').trim(), email=d.email.trim().toLowerCase();
 if(!name||name.length>100||!/[\p{L}]/u.test(name)||!/^[-\p{L}\p{M}\p{N} .,'’&()]+$/u.test(name)||/\d(?:[ .-]?\d){5}/.test(name))return null;
 if(email.includes('..')||!/^[A-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Z0-9](?:[A-Z0-9.-]*[A-Z0-9])?\.[A-Z]{2,63}$/i.test(email))return null;
 if(d.preferred){if(!/^\d{4}-\d{2}-\d{2}$/.test(d.preferred)||d.preferred<'1900-01-01'||d.preferred>'2100-12-31')return null;const date=new Date(d.preferred+'T00:00:00Z');if(!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==d.preferred)return null;}
 return {id:d.id,name,email,service:['general','health','cash','financialhealth','assessment','partner'].includes(d.service)?'other':d.service,title:titles[d.service],path:d.path,objective:d.objective,preferred:d.preferred||null};
}
const reply=(data,status=200)=>Response.json(data,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export function status(env){return reply({enabled:enabled(env)});}
export async function handle(request,env,write){
 if(!enabled(env))return reply({error:'Online inquiry delivery unavailable'},503);
 if(request.headers.get('host')!=='www.ledgerdistrict.com'||request.headers.get('origin')!=='https://www.ledgerdistrict.com')return reply({error:'Origin not accepted'},403);
 if(request.headers.get('content-type')?.split(';')[0].trim().toLowerCase()!=='application/json')return reply({error:'JSON required'},415);
 const reader=request.body?.getReader(); if(!reader)return reply({error:'Invalid inquiry'},400);
 let size=0; const chunks=[];
 try{for(;;){const {done,value}=await reader.read();if(done)break;size+=value.length;if(size>4096){await reader.cancel();return reply({error:'Too large'},413);}chunks.push(value);}}catch{return reply({error:'Invalid inquiry'},400);}finally{reader.releaseLock();}
 let data;try{data=validate(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))));}catch{return reply({error:'Invalid inquiry'},400);}
 if(!data)return reply({error:'Check required fields'},400);
 const ip=(request.headers.get('x-vercel-forwarded-for')||'unknown').split(',')[0].trim().slice(0,128);
 const token=createHmac('sha256',env.LD_INQUIRY_RATE_SECRET).update(ip).digest('hex');
 try{const receipt=await write(data,token);if(receipt!==data.id)throw Error('Receipt mismatch');return reply({ok:true,receipt_id:receipt});}catch(e){return reply({error:'Inquiry not accepted'},e?.code==='23505'?409:e?.code==='54000'?429:e?.code==='22023'?400:503);}
}
