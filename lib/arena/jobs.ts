// Jobs: benchmark runs we play ourselves, so nobody who asks for one can touch
// its result. They choose a model and an effort from the catalog; the prompt,
// the tools, the cubes and the judging are ours, and so is the machine.
//
// Two lanes. The operator's jobs (house) play on their own machine, on the
// sign-in their Claude Code or Codex already has. Anyone else's (funded) play
// through OpenRouter on a key they approve on OpenRouter's own page (OAuth
// PKCE) with a spending limit and an expiry: we never see a password, a
// subscription login or a provider's API key. The key is sealed at rest and
// wiped when the job ends.

import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto';
import { SITE_URL } from '../site';
import { getSuite } from './admin';
import { CATALOG, type CatalogModel, catalogModel, labelOf } from './catalog';
import { UUID, withDb } from './db';
import { RESERVED_NAMES } from './invites';
import { ArenaError, cleanName } from './service';
import { SUITES, type SuiteKind } from './suites';

export type Lane = 'house' | 'funded';
export type JobStatus = 'waiting' | 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'expired';
export type JobAgent = 'claude' | 'codex' | 'api';

export interface Job {
  id: string;
  created_at: Date;
  updated_at: Date;
  lane: Lane;
  status: JobStatus;
  kind: SuiteKind;
  model_id: string;
  effort: string | null;
  agent: JobAgent;
  display_name: string;
  budget_usd: number | null;
  spent_usd: number | null;
  suite_id: string | null;
  tries: number;
  queued_at: Date | null;
  finished_at: Date | null;
  note: string | null;
}
// Everything but the key: no reader of a job gets it by accident.
const COLUMNS = [
  'id', 'created_at', 'updated_at', 'lane', 'status', 'kind', 'model_id', 'effort', 'agent', 'display_name', 'budget_usd', 'spent_usd', 'suite_id', 'tries', 'queued_at',
  'finished_at', 'note',
];
const WITH_KEY = [...COLUMNS, 'key_sealed'];
const jobOf = (r: Job): Job => ({ ...r, budget_usd: r.budget_usd === null ? null : Number(r.budget_usd), spent_usd: r.spent_usd === null ? null : Number(r.spent_usd) });

const JOBS_PER_DAY = 10;
/** An unapproved job is dropped after this long. */
const WAIT_MINUTES = 60;
/** A worker renews its hold every minute or so; a job whose worker died is picked up again after this. */
export const LEASE_MINUTES = 10;
const MAX_TRIES = 5;
export const MAX_BUDGET = 200;

// ---------------------------------------------------------------------------
// Secrets

function secret(): string {
  const s = process.env.CUBE_JOB_SECRET || process.env.CUBE_OPERATOR_TOKEN;
  if (!s) throw new Error('CUBE_JOB_SECRET or CUBE_OPERATOR_TOKEN is not set');
  return s;
}
const mac = (what: string) => createHmac('sha256', secret()).update(what).digest('base64url');
const sealKey = () => Buffer.from(hkdfSync('sha256', secret(), 'cube-arena', 'job-key', 32));

/** Encrypts an approved key for one job; it opens for no other. */
export function seal(id: string, key: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', sealKey(), iv).setAAD(Buffer.from(id));
  const body = Buffer.concat([c.update(key, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
export function unseal(id: string, sealed: string): string {
  const b = Buffer.from(sealed, 'base64');
  const d = createDecipheriv('aes-256-gcm', sealKey(), b.subarray(0, 12)).setAAD(Buffer.from(id)).setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

// The PKCE verifier and the state are worked out from the job's id, so neither is stored.
const verifierOf = (id: string) => mac(`verifier:${id}`);
export const stateOf = (id: string) => `${id}.${mac(`state:${id}`)}`;
/** The job a callback's state names, or null if we didn't issue it. */
export function jobOfState(state: string): string | null {
  const id = state.slice(0, 36);
  if (!UUID.test(id)) return null;
  const [a, b] = [Buffer.from(state), Buffer.from(stateOf(id))];
  return a.length === b.length && timingSafeEqual(a, b) ? id : null;
}

// ---------------------------------------------------------------------------
// Models and what a run costs

/** A model by id or board name, however it is typed ("opus 5.6", "GPT-6.3-Astra"); else the closest few. */
export function findModel(input: string): { model: CatalogModel | null; close: CatalogModel[] } {
  const flat = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '');
  const want = flat(input);
  if (!want) return { model: null, close: [] };
  const exact = CATALOG.find((m) => m.id === input.trim()) ?? CATALOG.find((m) => flat(m.name) === want || flat(m.id) === want);
  if (exact) return { model: exact, close: [] };
  const words = input.toLowerCase().split(/[^a-z0-9.]+/).filter(Boolean);
  const close = CATALOG.filter((m) => words.every((w) => m.name.toLowerCase().includes(w)));
  return { model: close.length === 1 ? close[0] : null, close: close.slice(0, 8) };
}

/** Tokens a Fast suite takes, in millions: the upper quartile of Verified runs at each effort (Dec 2026). */
const TYPICAL: Record<string, { fresh: number; cached: number; out: number }> = {
  none: { fresh: 0.5, cached: 8, out: 0.3 },
  low: { fresh: 0.5, cached: 8, out: 0.3 },
  medium: { fresh: 0.5, cached: 8.7, out: 0.42 },
  high: { fresh: 1, cached: 8.7, out: 0.93 },
  xhigh: { fresh: 1, cached: 9.3, out: 0.93 },
  max: { fresh: 1.6, cached: 24, out: 1.5 },
};
/** Roughly what a Fast suite costs at list price: on the high side, for setting a limit. Null without a price. */
export function estimateUsd(m: CatalogModel, effort: string | null): number | null {
  const p = m.price;
  if (p?.input == null || p.output == null) return null;
  const t = TYPICAL[effort ?? 'none'] ?? TYPICAL.max;
  return t.fresh * p.input + t.cached * (p.cached ?? p.input) + t.out * p.output;
}

export const houseAgent = (m: CatalogModel): JobAgent | null => (m.via['claude-code'] ? 'claude' : m.via.codex ? 'codex' : null);
/** A run someone pays for needs the model's own maker to serve it: other hosts shrink open models, and a key's owner can add private ones. */
export const canFund = (m: CatalogModel) => !!m.via.openrouter && !!m.hosts?.length;

// ---------------------------------------------------------------------------
// Asking for a job

export interface JobInput {
  model: string;
  effort?: string | null;
  display_name?: string | null;
  budget_usd?: number | null;
}

export async function createJob(input: JobInput, who: { operator: boolean; ipHash: string | null }): Promise<Job> {
  const { model, close } = findModel(input.model);
  if (!model) {
    throw new ArenaError('bad_model', close.length ? `Which one? ${close.map((m) => m.name).join(', ')}.` : `"${input.model.slice(0, 60)}" isn't in the catalog. Use find_models.`);
  }
  const agent = who.operator ? houseAgent(model) : null;
  const lane: Lane = agent ? 'house' : 'funded';
  if (lane === 'funded' && !canFund(model)) throw new ArenaError('no_route', `${model.name} isn't served by its own maker on OpenRouter, so we can't play it here.`);
  const effort = input.effort?.trim().toLowerCase() || null;
  if (model.efforts.length ? !effort || !model.efforts.includes(effort) : effort) {
    throw new ArenaError('bad_effort', model.efforts.length ? `${model.name} takes effort ${model.efforts.join(', ')}.` : `${model.name} has no effort setting; leave it out.`);
  }
  let display = 'Cube Arena';
  if (!who.operator) {
    display = input.display_name?.trim() ? cleanName(input.display_name, 2, 32, 'display_name') : 'Guest';
    if (RESERVED_NAMES.test(display)) throw new ArenaError('bad_name', 'Pick a different display_name.');
  }
  let budget: number | null = null;
  if (lane === 'funded') {
    const guess = estimateUsd(model, effort);
    budget = input.budget_usd ?? Math.max(1, Math.ceil((guess ?? 10) * 1.25));
    if (!(budget >= 1 && budget <= MAX_BUDGET)) throw new ArenaError('bad_budget', `budget_usd must be between 1 and ${MAX_BUDGET}.`);
    budget = Math.round(budget * 100) / 100;
  }
  return withDb(async (sql) => {
    if (!who.operator) {
      const [{ n }] = await sql<{ n: number }[]>`
        select count(*)::int as n from cube_arena.jobs where ip_hash is not distinct from ${who.ipHash} and created_at > now() - interval '1 day'`;
      if (n >= JOBS_PER_DAY) throw new ArenaError('rate_limited', 'That is enough runs from here for today. Try again tomorrow.');
    }
    const [row] = await sql<Job[]>`
      insert into cube_arena.jobs (lane, status, kind, model_id, effort, agent, display_name, budget_usd, ip_hash, queued_at)
      values (${lane}, ${lane === 'house' ? 'queued' : 'waiting'}, 'fast', ${model.id}, ${effort}, ${agent ?? 'api'}, ${display}, ${budget}, ${who.ipHash},
              ${lane === 'house' ? new Date() : null})
      returning ${sql(COLUMNS)}`;
    return jobOf(row);
  });
}

export async function getJob(id: string): Promise<Job | null> {
  if (!UUID.test(id)) return null;
  return withDb(async (sql) => {
    await sql`update cube_arena.jobs set status = 'expired', finished_at = now(), updated_at = now()
      where status = 'waiting' and created_at < now() - make_interval(mins => ${WAIT_MINUTES})`;
    const [row] = await sql<Job[]>`select ${sql(COLUMNS)} from cube_arena.jobs where id = ${id}`;
    return row ? jobOf(row) : null;
  });
}

/** The operator's recent jobs. */
export async function listJobs(limit = 20): Promise<Job[]> {
  const rows = await withDb((sql) => sql<Job[]>`select ${sql(COLUMNS)} from cube_arena.jobs order by created_at desc limit ${limit}`);
  return rows.map(jobOf);
}

/** Ends a job that isn't over. One being played is stopped by its worker within a minute; its suite never reaches the boards. */
export async function cancelJob(id: string): Promise<Job | null> {
  if (!UUID.test(id)) return null;
  const [row] = await withDb((sql) => sql<Job[]>`
    update cube_arena.jobs set status = 'cancelled', key_sealed = null, finished_at = now(), updated_at = now(), note = coalesce(note, 'cancelled')
    where id = ${id} and status in ('waiting', 'queued', 'running') returning ${sql(COLUMNS)}`);
  return row ? jobOf(row) : null;
}

export const jobUrl = (id: string) => `${SITE_URL}/run/${id}`;
export const jobLabel = (j: Pick<Job, 'model_id' | 'effort'>) => {
  const m = catalogModel(j.model_id);
  return m ? labelOf(m, j.effort) : j.model_id;
};

// ---------------------------------------------------------------------------
// OpenRouter's approval (OAuth PKCE)

/** Where whoever pays approves a key for this job: OpenRouter's own page, with our limit and expiry filled in. */
export function approveUrl(j: Pick<Job, 'id' | 'model_id' | 'effort' | 'budget_usd'>): string {
  const u = new URL('https://openrouter.ai/auth');
  u.search = new URLSearchParams({
    callback_url: `${SITE_URL}/run/callback`,
    code_challenge: createHash('sha256').update(verifierOf(j.id)).digest('base64url'),
    code_challenge_method: 'S256',
    limit: String(j.budget_usd ?? 5),
    expiration: '7-days',
    key_label: `Cube Arena: ${jobLabel(j)}`,
    state: stateOf(j.id),
  }).toString();
  return u.toString();
}

/** Trades OpenRouter's code for the key, checks it has a limit, and queues the job. Throws ArenaError with what to do about it. */
export async function approveJob(id: string, code: string, ask: typeof fetch = fetch): Promise<Job> {
  const job = await getJob(id);
  if (!job || job.lane !== 'funded') throw new ArenaError('no_job', 'There is no such run.');
  if (job.status !== 'waiting') return job; // approved already: a reloaded callback
  const res = await ask('https://openrouter.ai/api/v1/auth/keys', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, code_verifier: verifierOf(id), code_challenge_method: 'S256' }),
  });
  const { key } = (await res.json().catch(() => ({}))) as { key?: string };
  if (!res.ok || !key) throw new ArenaError('not_approved', 'OpenRouter did not confirm that approval. Try the button again.');
  const info = await ask('https://openrouter.ai/api/v1/key', { headers: { Authorization: `Bearer ${key}` } });
  const { data } = (await info.json().catch(() => ({}))) as { data?: { limit?: number | null; limit_remaining?: number | null; is_management_key?: boolean } };
  if (!info.ok || !data) throw new ArenaError('not_approved', 'OpenRouter did not accept the new key. Try again.');
  if (data.is_management_key) throw new ArenaError('bad_key', 'That is a management key, which can do far more than play. Approve an ordinary one.');
  if (typeof data.limit !== 'number') throw new ArenaError('no_limit', 'That key has no spending limit, so we did not keep it. Approve one with a limit, and delete the other on OpenRouter.');
  const [row] = await withDb((sql) => sql<Job[]>`
    update cube_arena.jobs set status = 'queued', queued_at = now(), updated_at = now(), key_sealed = ${seal(id, key)}, budget_usd = ${data.limit as number}
    where id = ${id} and status = 'waiting' returning ${sql(COLUMNS)}`);
  return row ? jobOf(row) : ((await getJob(id)) as Job);
}

// ---------------------------------------------------------------------------
// The worker's side (operator token only)

export interface Claimed extends Job {
  label: string;
  /** The model's id for the harness that plays it. */
  model: string;
  name: string;
  key?: string;
  hosts?: string[];
}

/** The next job for a worker of this kind, or one whose worker died; null when there is none. */
export async function claimJob(agent: JobAgent): Promise<Claimed | null> {
  const row = await withDb(async (sql) => {
    await sql`update cube_arena.jobs set status = 'failed', key_sealed = null, finished_at = now(), updated_at = now(), note = 'the worker kept stopping'
      where status = 'running' and lease_until < now() and tries >= ${MAX_TRIES}`;
    const [r] = await sql<(Job & { key_sealed: string | null })[]>`
      update cube_arena.jobs set status = 'running', tries = tries + 1, lease_until = now() + make_interval(mins => ${LEASE_MINUTES}), updated_at = now()
      where id = (select id from cube_arena.jobs where agent = ${agent} and (status = 'queued' or (status = 'running' and lease_until < now()))
                  order by queued_at limit 1 for update skip locked)
      returning ${sql(WITH_KEY)}`;
    return r ?? null;
  });
  if (!row) return null;
  const { key_sealed, ...job } = row;
  const m = catalogModel(job.model_id);
  const model = m?.via[agent === 'claude' ? 'claude-code' : agent === 'codex' ? 'codex' : 'openrouter'];
  if (!m || !model || (agent === 'api' && !(key_sealed && m.hosts))) {
    await finishJob(job.id, false, 'its model is no longer available');
    return null;
  }
  return { ...jobOf(job), label: labelOf(m, job.effort), model, name: m.name, ...(agent === 'api' && { key: unseal(job.id, key_sealed as string), hosts: m.hosts }) };
}

/** The worker is still on it. False when the job is over (cancelled): stop playing. */
export async function beatJob(id: string, set: { spent_usd?: number; suite_id?: string }): Promise<boolean> {
  const rows = await withDb((sql) => sql`
    update cube_arena.jobs set updated_at = now(), lease_until = now() + make_interval(mins => ${LEASE_MINUTES}),
      spent_usd = coalesce(${set.spent_usd ?? null}, spent_usd), suite_id = coalesce(${set.suite_id ?? null}::uuid, suite_id)
    where id = ${id} and status = 'running' returning id`);
  return rows.length > 0;
}

export async function finishJob(id: string, ok: boolean, note: string | null, spent?: number): Promise<void> {
  await withDb((sql) => sql`
    update cube_arena.jobs set status = ${ok ? 'done' : 'failed'}, key_sealed = null, finished_at = now(), updated_at = now(), note = ${note?.slice(0, 300) ?? null},
      spent_usd = coalesce(${spent ?? null}, spent_usd)
    where id = ${id} and status = 'running'`);
}

// ---------------------------------------------------------------------------
// Telling people how it's going

export interface JobView {
  job: Job;
  label: string;
  /** One line on where it stands. */
  line: string;
  score: number | null;
  tests: { name: string; score: number | null }[];
  links: { page: string; approve?: string; live?: string; result?: string };
}

export async function viewJob(id: string): Promise<JobView | null> {
  const job = await getJob(id);
  if (!job) return null;
  const suite = job.suite_id ? await getSuite(job.suite_id) : null;
  const def = SUITES[job.kind];
  const total = def.slots.filter((s) => !s.gauntlet).length;
  const played = suite?.slots_played?.length ?? 0;
  const links: JobView['links'] = { page: jobUrl(id) };
  let line: string;
  if (job.status === 'waiting') {
    links.approve = approveUrl(job);
    line = `Waiting for you to approve up to $${job.budget_usd} on OpenRouter.`;
  } else if (job.status === 'queued') line = job.lane === 'house' ? "Queued on the operator's machine." : 'Approved and queued. It starts by itself.';
  else if (job.status === 'running') {
    links.live = `${SITE_URL}/live`;
    line = suite ? `Playing: ${Math.min(played, total)} of ${total} tests done${played >= total ? ', now on the 4×4 Gauntlet' : ''}.` : 'Starting.';
  } else if (job.status === 'done') line = 'Finished.';
  else if (job.status === 'expired') line = `Never approved, so it was dropped after ${WAIT_MINUTES} minutes. Nothing was spent.`;
  else line = `${job.status === 'cancelled' ? 'Cancelled' : 'Stopped'}: ${job.note ?? 'no reason given'}. An unfinished run never reaches the boards.`;
  if (suite && !suite.hidden) links.result = `${SITE_URL}/suites/${suite.id}`;
  const score = job.status === 'done' && suite && !suite.hidden ? (suite.grade?.score ?? null) : null;
  const tests = (suite?.grade?.tests ?? []).filter((t) => t.played > 0).map((t) => ({ name: `${t.size}×${t.size} ${t.gauntlet ? 'Gauntlet' : t.challenge}, ${t.mode === 'one_shot' ? 'one-shot' : 'interactive'}`, score: t.score }));
  return { job, label: jobLabel(job), line, score, tests, links };
}
