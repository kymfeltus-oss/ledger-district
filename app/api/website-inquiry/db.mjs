import pg from 'pg';
let pool;
export function productionPool(e=process.env){
 if(!pool){pool=new pg.Pool({host:e.LD_PROD_DB_HOST,port:5432,database:'ledgerdistrict_production',user:'ld_prod_web',password:e.LD_PROD_WEB_PASSWORD,ssl:{rejectUnauthorized:true},max:2,connectionTimeoutMillis:10000,idleTimeoutMillis:10000,statement_timeout:15000});pool.on('error',()=>{});}
 return pool;
}
export async function writeInquiry(client,d,token){
 const r=await client.query('SELECT ledger_district.accept_website_inquiry($1::uuid,$2::text,$3::text,$4::text,$5::text,$6::text,$7::text,$8::date,$9::text,$10::boolean) AS receipt',[d.id,d.name,d.email,d.service,d.title,d.path,d.objective,d.preferred,token,true]);
 return r.rows[0]?.receipt;
}
