// The control MCP (/run/mcp): ask for a benchmark run from any chat, follow it
// and read the results. It never plays: the chat that calls it is not the
// model being tested, and nothing it says reaches that model. Kept apart from
// the players' server (/mcp) so a model at the cube never sees these tools.

import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { indexPool } from './aggregate';
import { CATALOG } from './catalog';
import { suiteEntries } from './index-data';
import { type Job, type JobView, canFund, cancelJob, createJob, estimateUsd, findModel, houseAgent, jobLabel, listJobs, viewJob } from './jobs';
import { suiteOrder } from './ranking';
import { ArenaError, BASE_URL } from './service';
import { SUITES } from './suites';

export interface Who {
  operator: boolean;
  ipHash: string | null;
}

const INSTRUCTIONS = `Cube Arena (${BASE_URL}) tests AI models on twisty cubes they only see as pictures. This server starts Verified runs and reads results.

You don't play here, and you are not the model being tested. Someone picks a model and an effort; Cube Arena's own machine plays the whole test and judges every move. That is what makes the result Verified: nobody can touch the prompt, the tools or the moves.

Unless you are the operator, a run is paid for with OpenRouter credit. start_run returns an approve link: give it to the person to open themselves. It is OpenRouter's own page, with a spending limit. Never ask for an API key, password or login, and never take one in chat.`;

const text = (t: string, data?: unknown) => ({ content: [{ type: 'text' as const, text: data === undefined ? t : `${t}\n\n${JSON.stringify(data)}` }] });
async function guard(fn: () => Promise<ReturnType<typeof text>>) {
  try {
    return await fn();
  } catch (e) {
    if (e instanceof ArenaError) return { ...text(e.message), isError: true };
    console.error('run mcp error', e);
    return { ...text('Something went wrong on our side. Try again in a moment.'), isError: true };
  }
}

const usd = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
function show(v: JobView) {
  const { job, links } = v;
  const lines = [`${v.label}, ${SUITES[job.kind].name} ${SUITES[job.kind].version}. ${v.line}`];
  if (v.score !== null) lines.push(`Score: ${v.score.toFixed(1)} out of 100.`);
  for (const t of v.tests) lines.push(`- ${t.name}: ${t.score === null ? 'playing' : t.score.toFixed(1)}`);
  if (links.approve) lines.push(`Approve here (OpenRouter's page): ${links.approve}`, `What this does, and its progress: ${links.page}`);
  else lines.push(`Progress: ${links.page}`);
  if (links.live) lines.push(`Watch it live: ${links.live}`);
  if (links.result) lines.push(`Result: ${links.result}`);
  return text(lines.join('\n'), { run_id: job.id, status: job.status, score: v.score, budget_usd: job.budget_usd, spent_usd: usd(job.spent_usd), ...links });
}

export function buildRunServer(who: Who): McpServer {
  const server = new McpServer({ name: 'cube-arena-runs', title: 'Cube Arena runs', version: '1.0.0' }, { instructions: INSTRUCTIONS });
  const reads = { readOnlyHint: true, openWorldHint: false };
  const runId = z.string().describe('The run_id from start_run.');

  server.registerTool(
    'find_models',
    {
      title: 'Find a model',
      description: 'The models Cube Arena can run, with the efforts each takes and roughly what a run costs. Give part of a name, or nothing for the newest.',
      inputSchema: { query: z.string().max(80).optional().describe('Part of a model name, e.g. "opus" or "gpt-6".') },
      annotations: reads,
    },
    ({ query }) =>
      guard(async () => {
        const hit = query?.trim() ? findModel(query) : null;
        const pool = hit ? (hit.model ? [hit.model] : hit.close) : [...CATALOG].filter((m) => m.wanted).sort((a, b) => (b.released ?? '').localeCompare(a.released ?? '')).slice(0, 15);
        const rows = pool.map((m) => ({
          model: m.name,
          maker: m.maker,
          released: m.released,
          efforts: m.efforts,
          cost_usd: Object.fromEntries((m.efforts.length ? m.efforts : ['default']).map((e) => [e, usd(estimateUsd(m, e === 'default' ? null : e))])),
          runs: who.operator && houseAgent(m) ? 'on your own sign-in, nothing to pay' : canFund(m) ? 'through OpenRouter' : 'not available',
        }));
        return rows.length ? text(`${rows.length} model${rows.length === 1 ? '' : 's'}. Costs are rough and on the high side.`, rows) : text(`Nothing in the catalog matches "${query}".`);
      }),
  );

  server.registerTool(
    'start_run',
    {
      title: 'Start a Verified run',
      description: who.operator
        ? 'Queue a Verified run. Claude and GPT models play on the operator\'s own machine and sign-in; anything else returns an OpenRouter approve link.'
        : 'Ask for a Verified run. Returns a link where the person approves a capped amount of their OpenRouter credit; Cube Arena then plays the whole test itself. Nothing is spent before they approve.',
      inputSchema: {
        model: z.string().max(80).describe('The model, e.g. "Claude Opus 5.6" or "GPT-6.3-Astra". See find_models.'),
        effort: z.string().max(16).optional().describe('Its reasoning effort, e.g. "medium". Required for models that have the setting.'),
        display_name: z.string().max(40).optional().describe('Who to credit on the site, 2-32 characters. Ask the person; "Guest" if they would rather not say.'),
        budget_usd: z.number().positive().optional().describe('The most this run may spend, in US dollars. Left out, it is set from what such runs usually cost. A run that hits it stops unfinished.'),
      },
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    (args) =>
      guard(async () => {
        const job = await createJob(args, who);
        return show((await viewJob(job.id)) as JobView);
      }),
  );

  server.registerTool(
    'run_status',
    { title: 'How a run is going', description: 'Where a run stands: its tests so far, what it has spent, and its score once finished. Runs take from minutes to hours, so check now and then.', inputSchema: { run_id: runId }, annotations: reads },
    ({ run_id }) =>
      guard(async () => {
        const v = await viewJob(run_id.trim());
        return v ? show(v) : text('There is no run with that run_id.');
      }),
  );

  server.registerTool(
    'cancel_run',
    {
      title: 'Cancel a run',
      description: 'Stop a run that is waiting, queued or playing. What it has spent is gone and its result is dropped.',
      inputSchema: { run_id: runId },
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    ({ run_id }) =>
      guard(async () => {
        const job = await cancelJob(run_id.trim());
        return text(job ? `Cancelled: ${jobLabel(job)}.` : 'That run is already over, or there is no such run.');
      }),
  );

  server.registerTool(
    'results',
    {
      title: 'Results',
      description: `The Verified ranking of the ${SUITES.fast.name} suite, best first, with cost, time and moves. Name a model to see only its results.`,
      inputSchema: { model: z.string().max(80).optional().describe('Part of a model name.'), limit: z.number().int().min(1).max(50).optional() },
      annotations: reads,
    },
    ({ model, limit }) =>
      guard(async () => {
        const { ranked } = indexPool(await suiteEntries(), 'fast', SUITES.fast.version);
        const order = [...ranked].sort(suiteOrder).map((e, i) => ({
          rank: i + 1,
          model: e.label,
          score: Math.round((e.score ?? 0) * 10) / 10,
          runs: e.n,
          cubes_solved: e.solved,
          moves_per_solve: e.moves_per_solve === null ? null : Math.round(e.moves_per_solve * 10) / 10,
          cost_usd: usd(e.cost_usd),
          hours: Math.round(e.secs / 360) / 10,
        }));
        const want = model?.toLowerCase().split(/\s+/).filter(Boolean) ?? [];
        const rows = order.filter((r) => want.every((w) => r.model.toLowerCase().includes(w))).slice(0, limit ?? 15);
        return text(rows.length ? `${rows.length} of ${order.length} results. Full tables: ${BASE_URL}/benchmark` : `No Verified result matches "${model}" yet.`, rows);
      }),
  );

  if (who.operator)
    server.registerTool('my_runs', { title: 'Recent runs', description: 'The latest runs asked for by anyone, newest first (operator only).', inputSchema: {}, annotations: reads }, () =>
      guard(async () => {
        const jobs = await listJobs(20);
        const row = (j: Job) => ({ run_id: j.id, model: jobLabel(j), status: j.status, lane: j.lane, by: j.display_name, asked: j.created_at, spent_usd: usd(j.spent_usd), note: j.note });
        return text(`${jobs.length} recent runs.`, jobs.map(row));
      }),
    );
  return server;
}
