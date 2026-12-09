import type { NextConfig } from "next";
import { resolve } from "node:path";
const config: NextConfig = {
  turbopack: { root: resolve(process.cwd()) },
  poweredByHeader: false,
  async redirects() {
    return [
      { source: "/readiness-check", destination: "/readiness-check.html", permanent: true },
      { source: "/readiness-check/", destination: "/readiness-check.html", permanent: true },
    ];
  },
  async headers() { return [{ source: "/:path*", headers: [{key:"X-Content-Type-Options",value:"nosniff"},{key:"Referrer-Policy",value:"strict-origin-when-cross-origin"},{key:"X-Frame-Options",value:"DENY"}]}]; }
};
export default config;
