export function enabled(e){
 return e.VERCEL==='1' && e.VERCEL_ENV==='production' && e.LD_PUBLIC_AVAILABILITY_ENABLED==='true' && e.LD_LIVE_PAYMENTS_ENABLED==='false' && e.LD_INQUIRY_PROBE_ENABLED==='false' && /^[a-z0-9.-]+\.neon\.tech$/i.test(e.LD_PROD_DB_HOST||'') && !e.LD_PROD_DB_HOST.includes('-pooler.') && typeof e.LD_PROD_WEB_PASSWORD==='string' && e.LD_PROD_WEB_PASSWORD.length>=24;
}
const day=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',weekday:'long',month:'long',day:'numeric',year:'numeric'});
const time=new Intl.DateTimeFormat('en-US',{timeZone:'America/Chicago',hour:'numeric',minute:'2-digit',timeZoneName:'short'});
export function normalize(rows){
 if(!Array.isArray(rows)||rows.length>336)throw new Error('Invalid availability');
 let prev=-Infinity;
 return rows.map(r=>{
  const a=new Date(r.starts_at),b=new Date(r.ends_at);
  if(!Number.isFinite(+a)||!Number.isFinite(+b)||+b-+a!==3600000||+a<prev)throw new Error('Invalid slot');
  prev=+b;
  return {start:a.toISOString(),day:day.format(a),label:time.format(a)+' – '+time.format(b)};
 });
}
export async function readCalendar(e,query){
 if(!enabled(e))return {state:'closed',slots:[]};
 try{return {state:'available',slots:normalize(await query())};}catch{return {state:'unavailable',slots:[]};}
}
