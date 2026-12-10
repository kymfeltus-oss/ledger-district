import { handlePlatform } from '../../../../lib/platform/http.mjs';
import { platformConnect } from '../../../../lib/platform/pool.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const ACTIONS = new Set(['state', 'login', 'mfa', 'invite', 'reverify', 'logout', 'action']);
async function handle(request, { params }) {
  const { action } = await params;
  if (!ACTIONS.has(action)) return Response.json({ error: 'Not found.' }, { status: 404, headers: { 'Cache-Control': 'no-store' } });
  return handlePlatform(request, action, process.env, { connect: platformConnect(process.env) });
}
export const GET = handle;
export const POST = handle;
