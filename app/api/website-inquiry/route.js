import {handle,status} from './core.mjs';
import {productionPool,writeInquiry} from './db.mjs';
export const runtime='nodejs';
export const dynamic='force-dynamic';
export async function GET(){return status(process.env);}
export async function POST(request){return handle(request,process.env,(d,token)=>writeInquiry(productionPool(),d,token));}
