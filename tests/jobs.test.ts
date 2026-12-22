// Runs people ask for: the key they approve stays sealed, only our own callbacks are believed, and what they may choose
// is a model and an effort. The database is faked.
import { createHash } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ rows: [] as unknown[][], seen: [] as { text: string; values: unknown[] }[] }));
vi.mock('../lib/arena/db', async (original) => ({
  ...(await original<object>()),
  withDb: (fn: (sql: unknown) => unknown) => {
    const sql = (strings: TemplateStringsArray | string[], ...values: unknown[]) => {
      if (!('raw' in strings)) return strings;
      db.seen.push({ text: strings.join('?'), values });
      return Promise.resolve(db.rows.shift() ?? []);
    };
    return fn(sql);
  },
}));

import { CATALOG } from '../lib/arena/catalog';
import { approveJob, approveUrl, canFund, createJob, estimateUsd, findModel, jobOfState, seal, stateOf, unseal } from '../lib/arena/jobs';

const ID = '11111111-2222-4333-8444-555555555555';
const OTHER = '11111111-2222-4333-8444-555555555556';
const guest = { operator: false, ipHash: 'x' };
const waiting = { id: ID, lane: 'funded', status: 'waiting', kind: 'fast', model_id: 'claude-opus-5-6', effort: 'low', agent: 'api', budget_usd: '6', spent_usd: null, suite_id: null };
beforeEach(() => {
  process.env.CUBE_OPERATOR_TOKEN = 'test-secret';
  db.rows.length = 0;
  db.seen.length = 0;
});

describe('an approved key', () => {
  it('opens for its own job only, and not once altered', () => {
    const sealed = seal(ID, 'sk-or-v1-abc');
    expect(sealed).not.toContain('sk-or');
    expect(unseal(ID, sealed)).toBe('sk-or-v1-abc');
    expect(() => unseal(OTHER, sealed)).toThrow();
    const b = Buffer.from(sealed, 'base64');
    b[b.length - 1] ^= 1;
    expect(() => unseal(ID, b.toString('base64'))).toThrow();
  });

  it('is only taken for a state we issued', () => {
    expect(jobOfState(stateOf(ID))).toBe(ID);
    expect(jobOfState(stateOf(ID).replace(ID, OTHER))).toBeNull();
    expect(jobOfState(ID)).toBeNull();
    expect(jobOfState('')).toBeNull();
  });

  const openrouter = (data: object, seen: { url: string; body?: string }[] = []) =>
    (async (url: string, init?: { body?: string }) => {
      seen.push({ url, body: init?.body });
      return Response.json(url.endsWith('/auth/keys') ? { key: 'sk-or-v1-abc' } : { data });
    }) as unknown as typeof fetch;

  it('is traded with the verifier behind the approve link, and queues the run sealed', async () => {
    const url = new URL(approveUrl({ ...waiting, budget_usd: 6 }));
    expect(url.origin + url.pathname).toBe('https://openrouter.ai/auth');
    expect(url.searchParams.get('limit')).toBe('6');
    expect(url.searchParams.get('expiration')).toBe('7-days');
    db.rows.push([], [waiting], [{ ...waiting, status: 'queued' }]);
    const seen: { url: string; body?: string }[] = [];
    const job = await approveJob(ID, 'code-1', openrouter({ limit: 6 }, seen));
    expect(job.status).toBe('queued');
    const { code, code_verifier } = JSON.parse(seen[0].body as string);
    expect(code).toBe('code-1');
    expect(createHash('sha256').update(code_verifier).digest('base64url')).toBe(url.searchParams.get('code_challenge'));
    expect(JSON.stringify(db.seen)).not.toContain('sk-or-v1-abc');
  });

  it('is refused without a spending limit, or when it can manage the account', async () => {
    db.rows.push([], [waiting]);
    await expect(approveJob(ID, 'c', openrouter({ limit: null }))).rejects.toMatchObject({ code: 'no_limit' });
    db.rows.push([], [waiting]);
    await expect(approveJob(ID, 'c', openrouter({ limit: 6, is_management_key: true }))).rejects.toMatchObject({ code: 'bad_key' });
    expect(db.seen.some((q) => q.text.includes("status = 'queued'"))).toBe(false);
  });

  it('is not asked for twice when the callback is reloaded', async () => {
    db.rows.push([], [{ ...waiting, status: 'running' }]);
    const ask = vi.fn();
    expect((await approveJob(ID, 'c', ask)).status).toBe('running');
    expect(ask).not.toHaveBeenCalled();
  });
});

describe('asking for a run', () => {
  it('finds a model however it is typed, and says which when unsure', () => {
    expect(findModel('claude opus 5.6').model?.name).toBe('Claude Opus 5.6');
    expect(findModel('gpt 6.3 astra').model?.name).toBe('GPT-6.3-Astra');
    const { model, close } = findModel('opus');
    expect(model).toBeNull();
    expect(close.length).toBeGreaterThan(1);
    expect(findModel('').close).toEqual([]);
  });

  it('refuses what the catalog does not offer', async () => {
    await expect(createJob({ model: 'not-a-model' }, guest)).rejects.toMatchObject({ code: 'bad_model' });
    await expect(createJob({ model: 'Claude Opus 5.6', effort: 'ultra' }, guest)).rejects.toMatchObject({ code: 'bad_effort' });
    await expect(createJob({ model: 'Claude Opus 5.6' }, guest)).rejects.toMatchObject({ code: 'bad_effort' });
    await expect(createJob({ model: 'Claude Opus 5.6', effort: 'low', budget_usd: 5000 }, guest)).rejects.toMatchObject({ code: 'bad_budget' });
    await expect(createJob({ model: 'Claude Opus 5.6', effort: 'low', display_name: 'Cube Arena' }, guest)).rejects.toMatchObject({ code: 'bad_name' });
    const elsewhere = CATALOG.find((m) => m.wanted && m.via.openrouter && !m.hosts) as (typeof CATALOG)[number];
    await expect(createJob({ model: elsewhere.name, effort: elsewhere.efforts[0] }, guest)).rejects.toMatchObject({ code: 'no_route' });
    expect(db.seen).toHaveLength(0);
  });

  it("plays the operator's on their own sign-in, and waits for anyone else's approval", async () => {
    db.rows.push([waiting]);
    await createJob({ model: 'Claude Opus 5.6', effort: 'low' }, { operator: true, ipHash: null });
    expect(db.seen[0].values.slice(0, 2)).toEqual(['house', 'queued']);
    db.seen.length = 0;
    db.rows.push([{ n: 0 }], [waiting]);
    await createJob({ model: 'Claude Opus 5.6', effort: 'low' }, guest);
    expect(db.seen[1].values.slice(0, 2)).toEqual(['funded', 'waiting']);
    db.rows.push([{ n: 10 }]);
    await expect(createJob({ model: 'Claude Opus 5.6', effort: 'low' }, guest)).rejects.toMatchObject({ code: 'rate_limited' });
  });

  it('knows what every run on offer costs', () => {
    for (const m of CATALOG.filter((x) => x.wanted && canFund(x))) for (const e of m.efforts.length ? m.efforts : [null]) expect(estimateUsd(m, e), `${m.name} ${e}`).toBeGreaterThanOrEqual(0);
  });
});
