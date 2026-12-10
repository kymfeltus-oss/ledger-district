// Texas Comptroller public-data adapter (from the implementation package). Server-only: the key
// comes from TEXAS_COMPTROLLER_API_KEY and is never sent to the browser. Read-only, fixed routes.
const root='https://api.comptroller.texas.gov/public-data/v1/public/';
export async function texasLookup(id,{key=process.env.TEXAS_COMPTROLLER_API_KEY,fetcher=fetch}={}){
 if(!/^\d{11}$/.test(id))throw new Error('Texas taxpayer ID must be 11 digits.');
 if(!key)throw new Error('Texas Comptroller API credential is not configured.');
 const now=new Date().toISOString();
 async function get(path){try{let r=await fetcher(root+path,{headers:{'x-api-key':key,accept:'application/json'},redirect:'error',signal:AbortSignal.timeout(12000)});if(r.status===404)return {state:'not_found'};if(!r.ok)return {state:'unavailable',httpStatus:r.status};let j=await r.json();return j.success===true&&j.data!=null?{state:'retrieved',data:j.data}:{state:'unavailable'};}catch{return {state:'unavailable'}}}
 const [sales,franchise,locations]=await Promise.all([get('sales-tax-payer/'+id),get('franchise-tax/'+id),get('sales-tax-payer/'+id+'/locations?page=1&pageSize=50')]);
 // Persist only public operational fields, never FEIN, officer or residential address data.
 const pick=(o,keys)=>Object.fromEntries(keys.filter(k=>o&&typeof o[k]==='string').map(k=>[k,o[k].slice(0,250)]));
 return {retrievedAt:now,source:'Texas Comptroller Public API',sales:{state:sales.state,fields:pick(sales.data,['BUSINESS_NAME','LEGAL_NAME','STATUS','PERMIT_START_DT','PERMIT_END_DT','name','status'])},franchise:{state:franchise.state,fields:pick(franchise.data,['name','dbaName','fileNumber','status','rightToTransactBusiness','accountStatus','sosStatus'])},locations:{state:locations.state,firstPageOnly:true,rows:Array.isArray(locations.data)?locations.data.map(o=>pick(o,['LOCATION_NAME','LOCATION_NUMBER','CITY','STATE','STATUS','PERMIT_START_DT','PERMIT_END_DT'])):[]},interpretation:'Public record evidence only; not confirmation of tax liability, filing status, or compliance.'};
}
