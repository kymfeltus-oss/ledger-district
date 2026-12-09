import Link from 'next/link';
import PortalClient from './portal-client';
import {enabled} from '../api/client-portal/core.mjs';
export const dynamic='force-dynamic';
export const metadata={title:'Client portal | Ledger District',robots:{index:false,follow:false},referrer:'no-referrer'};
export default function Portal(){return <main><header><div className="wrap nav"><Link className="brand" href="/"><span className="mark">LD</span><small>LEDGER DISTRICT<br/>BEYOND THE NUMBERS</small></Link><Link className="button light" href="/">Home</Link></div></header><section className="wrap" style={{maxWidth:800,paddingTop:48,paddingBottom:48}}><p className="eyebrow">Private client access</p><h1 style={{fontSize:'clamp(36px,6vw,64px)'}}>Client portal</h1>{enabled(process.env)?<PortalClient/>:<p>Online client access is not open yet. Contact Ledger District at 945-418-7325 for assistance.</p>}</section></main>}
