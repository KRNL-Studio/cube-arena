#!/usr/bin/env node
// Plays the runs people ask for over MCP (/run/mcp) or on /run. Two of these
// run: on the operator's machine for their own (Claude Code and Codex, on the
// sign-ins they already have there), and on the server for the ones paid for
// through OpenRouter. Neither holds a login of anyone else's.
//
//   node --env-file=.env.local scripts/job-worker.mjs --agents claude,codex
//   node --env-file=.env.local scripts/job-worker.mjs --agents api --each 3
//   ... --once      play what is queued now, then exit
//
// Each run is a process of its own (scripts/play-job.mjs). A run whose worker
// stops is picked up again where it was. Needs CUBE_OPERATOR_TOKEN.

import { fork } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({
  options: {
    agents: { type: 'string' },
    each: { type: 'string', default: '1' }, // runs at a time, per agent
    once: { type: 'boolean', default: false },
    url: { type: 'string', default: process.env.CUBE_ARENA_SITE ?? 'https://cube.krnl.studio' },
  },
});
const TOKEN = process.env.CUBE_OPERATOR_TOKEN;
const SITE = opt.url.replace(/\/$/, '');
const AGENTS = (opt.agents ?? '').split(',').map((a) => a.trim()).filter(Boolean);
// Only the tests point this elsewhere, at a stand-in.
const OPENROUTER = process.env.CUBE_OPENROUTER ?? 'https://openrouter.ai/api/v1';
const EACH = Math.max(1, Number(opt.each) || 1);
const POLL_MS = 20_000;
const BEAT_MS = 60_000;
if (!TOKEN || !AGENTS.length || AGENTS.some((a) => !['claude', 'codex', 'api'].includes(a))) {
  console.error('Needs CUBE_OPERATOR_TOKEN and --agents (claude, codex, api).');
  process.exit(2);
}
const logDir = join(homedir(), '.cube-arena', 'jobs');
mkdirSync(logDir, { recursive: true });
const log = (m) => console.log(`${new Date().toISOString().slice(0, 19)}Z ${m}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(body, tries = 5) {
  for (let i = 1; ; i++) {
    try {
      const res = await fetch(`${SITE}/api/admin/jobs`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(60_000),
      });
      if (!res.ok) throw new Error(`${res.status} ${(await res.text()).slice(0, 160)}`);
      return await res.json();
    } catch (e) {
      if (i >= tries) throw e;
      await sleep(2000 * 2 ** i);
    }
  }
}

/** What an approved key has spent, in dollars; undefined when OpenRouter won't say. */
async function spent(key) {
  if (!key) return undefined;
  try {
    const res = await fetch(`${OPENROUTER}/key`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(30_000) });
    return (await res.json())?.data?.usage;
  } catch {
    return undefined;
  }
}

const playing = new Set();
async function play(job) {
  const tag = `${job.id.slice(0, 8)} ${job.label}`;
  log(`${tag}: start${job.tries > 1 ? ` (try ${job.tries})` : ''}`);
  // The key goes over the channel, and nothing of it to the log.
  const child = fork(fileURLToPath(new URL('./play-job.mjs', import.meta.url)), [], { stdio: ['ignore', 'pipe', 'pipe', 'ipc'], execArgv: [] });
  playing.add(child);
  const clean = (l) => (job.key ? l.replaceAll(job.key, '[key]') : l);
  for (const s of [child.stdout, child.stderr]) {
    let buf = '';
    s.on('data', (d) => {
      const lines = (buf + d).split('\n');
      buf = lines.pop();
      for (const l of lines) if (l.trim()) log(`${tag}: ${clean(l).slice(0, 300)}`);
    });
  }
  let suite;
  let end = null;
  let off = false;
  const beat = async () => {
    const { on } = await api({ id: job.id, beat: true, spent_usd: await spent(job.key), ...(suite && { suite_id: suite }) }, 2).catch(() => ({ on: true }));
    if (!on && !off && !end) {
      off = true;
      log(`${tag}: cancelled`);
      child.kill('SIGTERM');
    }
  };
  child.on('message', (m) => {
    if (m.suite) {
      suite = m.suite;
      void beat();
    }
    if (m.end) end = m.end;
  });
  child.send({ job, url: `${SITE}/mcp`, token: TOKEN, logDir, openrouter: OPENROUTER });
  const heart = setInterval(beat, BEAT_MS);
  const code = await new Promise((r) => child.on('close', r));
  clearInterval(heart);
  playing.delete(child);
  if (off || stopping) return; // cancelled, or left for the next worker
  if (!end) return log(`${tag}: its process ended (exit ${code}); it will be picked up again`);
  await api({ id: job.id, done: end.ok, note: end.note ? clean(end.note) : null, spent_usd: await spent(job.key) });
  log(`${tag}: ${end.ok ? 'done' : `failed: ${clean(end.note ?? '')}`}`);
}

let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    stopping = true;
    for (const c of playing) c.kill('SIGTERM');
    setTimeout(() => process.exit(0), 3000).unref();
    if (!playing.size) process.exit(0);
  });
}

async function lane(agent) {
  while (!stopping) {
    const { job } = await api({ claim: agent }).catch((e) => {
      log(`${agent}: ${e.message}`);
      return { job: null };
    });
    if (job) await play(job).catch((e) => log(`${job.id.slice(0, 8)}: ${e.message}`));
    else if (opt.once) return;
    else await sleep(POLL_MS);
  }
}
log(`waiting for ${AGENTS.join(', ')} runs, ${EACH} at a time each → ${SITE}`);
await Promise.all(AGENTS.flatMap((a) => Array.from({ length: EACH }, () => lane(a))));
