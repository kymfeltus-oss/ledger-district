import {createHash,createHmac,randomBytes} from 'node:crypto';
import {isIP} from 'node:net';
export const COOKIE='__Host-ld_portal';
export const ORIGIN='https://www.ledgerdistrict.com';
export const headers={'Cache-Control':'private, no-store, max-age=0','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow','X-Content-Type-Options':'nosniff'};
export function enabled(e){return e.VERCEL==='1'&&e.VERCEL_ENV==='production'&&e.LD_PUBLIC_PORTAL_ENABLED==='true'&&e.LD_INQUIRY_PROBE_ENABLED==='false'&&/^[a-z0-9.-]+\.neon\.tech$/i.test(e.LD_PROD_DB_HOST||'')&&!e.LD_PROD_DB_HOST.includes('-pooler.')&&typeof e.LD_PROD_WEB_PASSWORD==='string'&&e.LD_PROD_WEB_PASSWORD.length>=24&&/^[0-9a-f]{64}$/i.test(e.LD_INQUIRY_RATE_SECRET||'');}
export function digest(t){if(typeof t!=='string'||!/^[0-9a-f]{64}$/.test(t))throw new Error('invalid token');return createHash('sha256').update(Buffer.from(t,'hex')).digest();}
export function sessionCookie(t,age=1800){if(age!==0)digest(t);return `${COOKIE}=${age===0?'':t}; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=${age}`;}
export function readCookie(req){const matches=(req.headers.get('cookie')||'').split(';').map(s=>s.trim()).filter(s=>s.startsWith(COOKIE+'='));if(matches.length!==1)return null;try{return digest(matches[0].slice(COOKIE.length+1));}catch{return null;}}
export function response(data,status=200,cookie){return Response.json(data,{status,headers:{...headers,...(cookie?{'Set-Cookie':cookie}:{})}});}
async function smallJson(req){if(!req.headers.get('content-type')?.toLowerCase().startsWith('application/json'))throw new Error('type');const reader=req.body?.getReader();if(!reader)throw new Error('body');let length=0;const parts=[];try{for(;;){const {done,value}=await reader.read();if(done)break;length+=value.byteLength;if(length>1024){await reader.cancel();throw new Error('size');}parts.push(Buffer.from(value));}}finally{reader.releaseLock();}return JSON.parse(Buffer.concat(parts).toString('utf8'));}
export function networkKey(req,e){
 const ip=(req.headers.get('x-vercel-forwarded-for')||'').trim();
 if(!isIP(ip))return null;
 return createHmac('sha256',Buffer.from(e.LD_INQUIRY_RATE_SECRET,'hex')).update('ledger-district:portal:v1:'+ip.toLowerCase()).digest();
}
async function throttle(req,e,query,action){
 const key=networkKey(req,e);if(!key)return response({state:'unavailable'},503);
 try{const rows=await query('limit',[action,key]);if(rows?.[0]?.allowed===true)return null;if(rows?.[0]?.allowed===false)return Response.json({state:'rate_limited'},{status:429,headers:{...headers,'Retry-After':'60'}});return response({state:'unavailable'},503);}catch{return response({state:'unavailable'},503);}
}
export async function handle(req,e,query){
 if(!enabled(e))return response({state:'closed'},503);
 if(req.headers.get('host')!=='www.ledgerdistrict.com')return response({state:'invalid'},403);
 if(req.method==='GET'){
  const d=readCookie(req);if(!d)return response({state:'signed_out'},401);
  const limited=await throttle(req,e,query,'read');if(limited)return limited;
  try{const rows=await query('read',[d]);return response({state:'signed_in',updates:rows.map(r=>({id:r.id,kind:r.kind,body:r.body,created_at:r.created_at}))});}catch(err){return err?.code==='28000'?response({state:'signed_out'},401,sessionCookie('',0)):response({state:'unavailable'},503);}
 }
 if(req.method!=='POST')return response({state:'invalid'},405);
 if(req.headers.get('origin')!==ORIGIN)return response({state:'invalid'},403);
 let body;try{body=await smallJson(req);}catch{return response({state:'invalid'},400);}
 if(body?.action==='logout'){
  const d=readCookie(req);try{if(d)await query('logout',[d]);}catch{return response({state:'unavailable'},503,sessionCookie('',0));}return response({state:'signed_out'},200,sessionCookie('',0));
 }
 if(body?.action!=='redeem'||Object.keys(body).sort().join(',')!=='action,token')return response({state:'invalid'},400);
 const limited=await throttle(req,e,query,'redeem');if(limited)return limited;
 let invite;try{invite=digest(body.token);}catch{return response({state:'invalid'},400);}
 const session=randomBytes(32).toString('hex');
 try{await query('redeem',[invite,digest(session)]);return response({state:'signed_in'},200,sessionCookie(session));}catch(err){return err?.code==='28000'?response({state:'invalid'},401):response({state:'unavailable'},503);}
}
