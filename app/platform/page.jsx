import Link from 'next/link';
import Script from 'next/script';
import { platformConfig } from '../../lib/platform/http.mjs';
import './platform.css';
export const dynamic = 'force-dynamic';
export const metadata = { title: 'Command Center | Ledger District', robots: { index: false, follow: false }, referrer: 'no-referrer' };
export default function Platform() {
  const open = Boolean(platformConfig(process.env));
  return <main className="ld-platform">
    <header><div className="wrap nav"><Link className="brand" href="/"><span className="mark">LD</span><small>LEDGER DISTRICT<br />BEYOND THE NUMBERS</small></Link><div id="identity"></div></div></header>
    {open ? <>
      <div id="shell"><aside id="nav" hidden></aside><section id="view" aria-live="polite"><p>Loading…</p></section></div>
      <div id="notice" role="status" hidden></div>
      <Script src="/platform/app.js" strategy="afterInteractive" />
    </> : <section className="wrap" style={{ maxWidth: 800, paddingTop: 48, paddingBottom: 48 }}><p className="eyebrow">Private access</p><h1>Command Center</h1><p>The Ledger District client and professional workspace is not open yet. Contact Ledger District at 945-418-7325 for assistance.</p></section>}
    <footer className="ldp-foot">LEDGER DISTRICT · Operated by SecuraFin-AI · Decision support only; professional review required before any financial, tax or legal reliance.</footer>
  </main>;
}
