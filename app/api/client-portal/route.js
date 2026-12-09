import {productionPool} from '../website-inquiry/db.mjs';
import {handle} from './core.mjs';
export const dynamic='force-dynamic';
export const runtime='nodejs';
const statements={limit:'SELECT ledger_district.website_portal_limit($1::text,$2::bytea) AS allowed',read:'SELECT * FROM ledger_district.website_portal_read($1::bytea)',redeem:'SELECT ledger_district.website_portal_redeem($1::bytea,$2::bytea)',logout:'SELECT ledger_district.website_portal_logout($1::bytea)'};
async function query(action,args){return (await productionPool().query(statements[action],args)).rows;}
export function GET(req){return handle(req,process.env,query);}
export function POST(req){return handle(req,process.env,query);}
