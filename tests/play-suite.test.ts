// The suite runner, with the agent and the site faked: a session lost through no fault of the model is left out of
// the cube's time and the test is played again.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fake = vi.hoisted(() => ({ bodies: [] as Record<string, unknown>[], sessions: [] as unknown[], asked: [] as Record<string, unknown>[] }));

vi.mock('../runner/agent.mjs', () => ({
  operator: () => async (_path: string, body: Record<string, unknown>) => {
    fake.bodies.push(body);
    if (body.finish) return { result: 'suite closed', suite: { grade: { gauntlet: 'locked', tests: [] } } };
    if (body.lost) return { lost: { secs: 60 } };
    return {};
  },
  playSession: async (s: Record<string, unknown>) => {
    fake.asked.push(s);
    return fake.sessions.shift();
  },
}));

import { playSuite } from '../runner/play-suite.mjs';

afterEach(() => {
  vi.useRealTimers();
  fake.bodies.length = 0;
  fake.sessions.length = 0;
  fake.asked.length = 0;
});

const play = (kind: string, more: object = {}) =>
  playSuite({
    url: 'http://arena.test',
    token: 'operator',
    suite: { id: 'suite-1', model_name: 'Model', display_name: 'Model', kind },
    tests: [{ size: 3, mode: 'interactive', challenge: 'ladder' }],
    played: new Set(),
    session: { agent: 'api', effort: 'max' },
    logDir: join(mkdtempSync(join(tmpdir(), 'play-suite-')), 'logs'),
    transcript: null,
    ...more,
  });
const stopped = { runId: 'run-1', nudge: 'the model stopped playing before the test was over', usage: {}, minutes: 1, calls: 5, last: null };
const over = { runId: 'run-1', usage: {}, minutes: 1, calls: 9, last: { best_level: 4, replay_url: null } };

describe('playSuite', () => {
  it('leaves a lost session out of the cube time and plays the test again', async () => {
    vi.useFakeTimers();
    fake.sessions.push(
      { retry: 'API error network: HTTP 0', usage: {}, minutes: 0.1, calls: 2, last: null },
      { runId: 'run-1', usage: {}, minutes: 1, calls: 9, last: { best_level: 4, replay_url: null } },
    );
    const done = play('fast');
    await vi.advanceTimersByTimeAsync(61_000);
    const r = await done;
    expect(r.result).toBe('suite closed');
    expect(fake.sessions).toHaveLength(0);
    expect(fake.bodies.find((b) => b.lost)).toMatchObject({ id: 'suite-1', lost: { slot: 0 } });
  });

  it('stops at once when waiting cannot help, and says which test was open', async () => {
    fake.sessions.push({ retry: 'API error 402: insufficient credits', runId: 'run-1', usage: {}, minutes: 1, calls: 5, last: null });
    const r = await play('fast', { final: /^API error 402/ });
    expect(r).toMatchObject({ breach: null, result: null, runId: 'run-1', stopped: 'API error 402: insufficient credits' });
    expect(fake.bodies.some((b) => b.finish)).toBe(false);
  });

  it('carries on in a fresh session when the model stops a persistent test early, with no give_up', async () => {
    fake.sessions.push(stopped, over);
    const r = await play('persistent');
    expect(r.result).toBe('suite closed');
    expect(fake.asked).toHaveLength(2);
    expect(fake.asked[0]).toMatchObject({ persistent: true, headers: { 'x-arena-persistent': '1' } });
    expect(fake.asked[0].prompt).toContain('no giving up');
    expect(fake.asked[1].prompt).toContain('You stopped last time');
    expect(fake.bodies.some((b) => b.stop || b.lost)).toBe(false);
  });

  it('ends a persistent test as given up once the model has stopped too many times', async () => {
    fake.sessions.push(...Array.from({ length: 11 }, () => stopped));
    await play('persistent');
    expect(fake.asked).toHaveLength(11);
    expect(fake.bodies.find((b) => b.stop)).toMatchObject({ id: 'run-1', stop: true, quit: true });
  });

  it('leaves Fast prompts and headers as they were', async () => {
    fake.sessions.push(over);
    await play('fast');
    expect(fake.asked[0].persistent).toBe(false);
    expect(fake.asked[0].headers).not.toHaveProperty('x-arena-persistent');
    expect(fake.asked[0].prompt).not.toContain('giving up');
  });
});
