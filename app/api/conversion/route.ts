import { acceptsBrowserOrigin } from "@/lib/request-origin";

import { readBody, BodyTooLarge } from "@/lib/bounded-body";

const actions = new Set(["buy_click", "book_click", "quote_click"]);

export async function POST(request: Request) {
  if (!acceptsBrowserOrigin(request)) return new Response(null, { status: 403 });
  const length = Number(request.headers.get("content-length"));
  if (length > 32) return new Response(null, { status: 413 });
  let action: string;
  try { action = (await readBody(request, 32)).toString("utf8"); }
  catch (error) { return new Response(null, { status: error instanceof BodyTooLarge ? 413 : 400 }); }
  if (!actions.has(action)) return new Response(null, { status: 400 });
  console.info(JSON.stringify({ event: "ledger_district_conversion", action }));
  return new Response(null, { status: 204 });
}
