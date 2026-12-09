import type { Metadata } from "next";
export const site="https://www.ledgerdistrict.com";
export const indexable=process.env.LD_PUBLIC_INDEXING==="true" && process.env.VERCEL_ENV!=="preview";
export const organization={"@context":"https://schema.org","@type":"Organization","@id":site+"/#organization",name:"Ledger District",url:site,logo:site+"/logo.svg",telephone:"+19454187325"};
export const professional={"@context":"https://schema.org","@type":"Person",name:"Kym Feltus",honorificSuffix:"MBA",worksFor:{"@id":site+"/#organization"},url:site+"/#experience"};
export function metadataFor(path:string,title:string,description:string):Metadata{return {title:title+" | Ledger District",description,alternates:{canonical:site+path},openGraph:{type:"website",siteName:"Ledger District",title,description,url:site+path},robots:{index:indexable,follow:indexable}}}
