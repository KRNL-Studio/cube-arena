// The job workers' API (Authorization: Bearer <operator token>), used by scripts/job-worker.mjs.
//   GET  /api/admin/jobs                              recent jobs
//   POST /api/admin/jobs {claim: 'claude'|'codex'|'api'}      the next job of that kind (with its key), or null
//   POST /api/admin/jobs {id, beat: true, spent_usd?, suite_id?}   still playing; {on: false} means it was cancelled
//   POST /api/admin/jobs {id, done: true|false, note?, spent_usd?}   over, and the key is wiped
import { authFrom, deny } from '@/lib/arena/auth';
import { UUID } from '@/lib/arena/db';
import { type JobAgent, beatJob, claimJob, finishJob, listJobs } from '@/lib/arena/jobs';

export const dynamic = 'force-dynamic';
const NO_STORE = { headers: { 'Cache-Control': 'no-store' } };

export async function GET(req: Request) {
  const { auth, bad } = await authFrom(req);
  if (auth?.role !== 'operator') return deny(bad);
  return Response.json({ jobs: await listJobs(50) }, NO_STORE);
}

export async function POST(req: Request) {
  const { auth, bad } = await authFrom(req);
  if (auth?.role !== 'operator') return deny(bad);
  const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>;
  if (['claude', 'codex', 'api'].includes(String(body.claim))) return Response.json({ job: await claimJob(body.claim as JobAgent) }, NO_STORE);
  const id = typeof body.id === 'string' && UUID.test(body.id) ? body.id : null;
  if (!id) return Response.json({ error: 'id or claim is missing' }, { status: 400 });
  const spent = Number.isFinite(body.spent_usd) ? Number(body.spent_usd) : undefined;
  if (body.beat === true) {
    const suite = typeof body.suite_id === 'string' && UUID.test(body.suite_id) ? body.suite_id : undefined;
    return Response.json({ on: await beatJob(id, { spent_usd: spent, suite_id: suite }) }, NO_STORE);
  }
  if (typeof body.done === 'boolean') {
    await finishJob(id, body.done, typeof body.note === 'string' ? body.note : null, spent);
    return Response.json({ ok: true }, NO_STORE);
  }
  return Response.json({ error: 'nothing to do' }, { status: 400 });
}
