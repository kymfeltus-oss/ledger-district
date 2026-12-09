const pairs = Object.freeze({catchup:'/catch-up-bookkeeping',cleanup:'/quickbooks-rescue',paid:'/consultation'});
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
export function enabled(env) {
  return env.NODE_ENV === 'development' && !env.VERCEL && !env.VERCEL_ENV && env.LD_STAGE_WEB_ENABLED === 'true';
}
export function valid(data) {
  return !!data && typeof data === 'object' && !Array.isArray(data) && Object.keys(data).length === 3 &&
    typeof data.id === 'string' && uuid.test(data.id) && typeof data.service === 'string' &&
    Object.hasOwn(pairs,data.service) && data.path === pairs[data.service];
}
const response = (body,status) => Response.json(body,{status,headers:{'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
export async function handle(request,env,write) {
  if (!enabled(env)) return response({error:'Not available'},404);
  const host=request.headers.get('host');
  if (!['127.0.0.1:4316','localhost:4316'].includes(host) || (request.headers.get('origin') && request.headers.get('origin')!==`http://${host}`)) return response({error:'Local staging only'},403);
  if(request.headers.get('content-type')?.split(';')[0].trim()!=='application/json')return response({error:'JSON required'},415);
  const reader=request.body?.getReader(); if(!reader)return response({error:'Invalid fixture'},400);
  let length=0;const chunks=[];
  try {for(;;){const {done,value}=await reader.read();if(done)break;length+=value.length;if(length>2048){await reader.cancel();return response({error:'Too large'},413);}chunks.push(value);}}
  catch{return response({error:'Invalid request'},400);}finally{reader.releaseLock();}
  let data;try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks)));}catch{return response({error:'Invalid JSON'},400);}
  if(!valid(data))return response({error:'Invalid staging fixture'},400);
  try {const receipt=await write(data);if(receipt!==data.id)throw Error('Missing receipt');return response({ok:true,receipt_id:receipt,staging:true},200);}
  catch(e){return response({error:'Fixture not accepted'},e?.code==='23505'?409:e?.code==='54000'?429:503);}
}
