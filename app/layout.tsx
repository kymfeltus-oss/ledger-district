import type { Metadata } from "next";
import "./globals.css";
import { site, indexable } from "@/lib/site";
export const metadata: Metadata = { metadataBase:new URL(site), title:"Ledger District", description:"Professional bookkeeping, financial advisory and technology solutions.", robots:{index:indexable,follow:indexable}, icons:{icon:"/logo.svg"} };
export default function RootLayout({children}:{children:React.ReactNode}){return <html lang="en"><body>{children}</body></html>}
