import type { MetadataRoute } from "next";
import {indexable,site} from "@/lib/site";
export default function robots():MetadataRoute.Robots{return indexable?{rules:{userAgent:"*",allow:"/",disallow:["/api/","/checkout/","/portal/","/platform"]},sitemap:site+"/sitemap.xml"}:{rules:{userAgent:"*",disallow:"/"}};}
