// The /run form: asks for a run, and answers with its page.
import { createJob } from '@/lib/arena/jobs';
import { ArenaError, hashIp } from '@/lib/arena/service';

export const dynamic = 'force-dynamic';

export async function POST(req: Request) {
  const b = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, 80) : '');
  if (str(b.website)) return Response.json({ error: 'Something went wrong. Please try again.' }, { status: 400 });
  const ip = (req.headers.get('x-forwarded-for') ?? '').split(',')[0].trim() || req.headers.get('x-real-ip');
  try {
    const budget = Number(b.budget_usd);
    const job = await createJob(
      { model: str(b.model), effort: str(b.effort) || null, display_name: str(b.display_name) || null, budget_usd: b.budget_usd && Number.isFinite(budget) ? budget : null },
      { operator: false, ipHash: hashIp(ip) },
    );
    return Response.json({ page: `/run/${job.id}` });
  } catch (e) {
    if (e instanceof ArenaError) return Response.json({ error: e.message }, { status: 400 });
    console.error('run request failed', e);
    return Response.json({ error: 'Something went wrong on our side. Please try again.' }, { status: 500 });
  }
}
