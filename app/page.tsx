import Script from "next/script";
import { homeMarkup } from "@/lib/design";
import { metadataFor, organization, professional } from "@/lib/site";
export const metadata=metadataFor("/","Accounting, Bookkeeping & Financial Advisory","Bookkeeping, QuickBooks cleanup, fractional CFO and Controller services, financial consulting and systems solutions from Ledger District.");
export default function Home(){return <><div dangerouslySetInnerHTML={{__html:homeMarkup}}/><script type="application/ld+json" dangerouslySetInnerHTML={{__html:JSON.stringify([organization,professional]).replace(/</g,"\\u003c")}}/><Script src="/ledger-district.js" strategy="afterInteractive"/></>}
