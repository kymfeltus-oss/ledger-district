import type {Metadata} from "next";
export const metadata:Metadata={title:"Payment status | Ledger District",robots:{index:false,follow:false},referrer:"no-referrer"};
// eslint-disable-next-line @next/next/no-html-link-for-pages -- Full document navigation required by website controller.
export default function Status(){return <main className="wrap detail-page"><h1>Online payments are not enabled</h1><p>Contact Ledger District directly to discuss your service request.</p><a href="tel:+19454187325">945-418-7325</a><p><a href="/#contact">Contact Ledger District</a></p></main>}
