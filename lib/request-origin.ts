export function acceptsBrowserOrigin(request: Request) {
  const site = request.headers.get("sec-fetch-site");
  if (site && site !== "same-origin" && site !== "none") return false;
  const origin = request.headers.get("origin");
  if (!origin) return true;

  try {
    // Next may use an internal host in request.url. The incoming Host identifies
    // the public or loopback address that the browser actually requested.
    const from = new URL(origin);
    const host = request.headers.get("host") ?? new URL(request.url).host;
    const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(from.hostname);
    return from.origin === origin && from.host === host &&
      (from.protocol === "https:" || (loopback && from.protocol === "http:"));
  } catch {
    return false;
  }
}
