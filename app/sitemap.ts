import type { MetadataRoute } from "next";
import {site} from "@/lib/site";
import {landingPages} from "@/lib/landing-pages";
export default function sitemap():MetadataRoute.Sitemap{return ["/",...Object.keys(landingPages).map(x=>"/"+x)].map(path=>({url:site+path}));}
