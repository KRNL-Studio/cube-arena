// Where OpenRouter sends people back after they approve a key for a run.
import { approveJob, jobOfState } from '@/lib/arena/jobs';
import { ArenaError } from '@/lib/arena/service';

export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const u = new URL(req.url);
  const to = (path: string) => new Response(null, { status: 303, headers: { Location: new URL(path, u.origin).toString(), 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store' } });
  const id = jobOfState(u.searchParams.get('state') ?? '');
  const code = u.searchParams.get('code');
  if (!id) return to('/run?problem=approval');
  if (!code) return to(`/run/${id}?problem=declined`);
  try {
    await approveJob(id, code);
    return to(`/run/${id}`);
  } catch (e) {
    if (!(e instanceof ArenaError)) console.error('run approval failed', e);
    return to(`/run/${id}?problem=${e instanceof ArenaError ? e.code : 'approval'}`);
  }
}
