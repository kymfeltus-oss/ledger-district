import { readinessStatus, submitReadiness } from './mail.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET() {
  return readinessStatus(process.env);
}

export function POST(request) {
  return submitReadiness(request, process.env);
}
