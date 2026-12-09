import pg from 'pg';
import {readFileSync} from 'node:fs';
import {handle} from './core.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
let pool;
async function write(data){
  const e=process.env;
  if(!/^[a-z0-9.-]+\.neon\.tech$/i.test(e.LD_STAGE_HOST||'') || e.LD_STAGE_HOST.includes('-pooler.') || !e.LD_STAGE_PASSWORD || !e.LD_STAGE_CA)throw Error('Staging configuration missing');
  if(!pool){pool=new pg.Pool({host:e.LD_STAGE_HOST,port:5432,database:'ledgerdistrict_staging',user:'ld_stage_web',password:e.LD_STAGE_PASSWORD,ssl:{rejectUnauthorized:true,ca:readFileSync(e.LD_STAGE_CA,'utf8')},max:2,connectionTimeoutMillis:10000,idleTimeoutMillis:10000,statement_timeout:15000});pool.on('error',()=>{ /* no credentials or payloads in logs */ });}
  const result=await pool.query('SELECT ledger_district.stage_web_inquiry($1::uuid,$2::text,$3::text) AS receipt',[data.id,data.service,data.path]);
  return result.rows[0]?.receipt;
}
export async function POST(request){return handle(request,process.env,write);}
