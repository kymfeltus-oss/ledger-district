import { readinessStatus, submitReadiness } from './mail.mjs';
import { createHash } from 'node:crypto';
import { productionPool, writeInquiry } from '../website-inquiry/db.mjs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET() {
  return readinessStatus(process.env);
}

export function POST(request) {
  const ip = (request.headers.get('x-vercel-forwarded-for') || 'unknown').split(',')[0].trim();
  const token = createHash('sha256').update(ip).digest('hex');
  return submitReadiness(request, process.env, fetch, async (assessment) => {
    const receipt = await writeInquiry(productionPool(), {
      id: assessment.id,
      name: assessment.name,
      email: assessment.address,
      service: 'other',
      title: 'Other',
      path: '/',
      objective: 'Other service inquiry',
      preferred: null,
      privacy: true,
    }, token);
    if (receipt !== assessment.id) throw new Error('CRM receipt mismatch');
  });
}
