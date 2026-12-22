#!/usr/bin/env node
// Plays one job for scripts/job-worker.mjs, which starts it and sends it the
// job over their private channel (so an approved key never shows in a command
// line, the environment or a file). Reports the suite it made, then how it
// ended. Ending this process ends the model it started.

import { homedir } from 'node:os';
import { join } from 'node:path';
import { operator } from '../runner/agent.mjs';
import { cleanRoomProblem } from '../runner/clean-room.mjs';
import { playSuite } from '../runner/play-suite.mjs';

if (!process.send) {
  console.error('Started by scripts/job-worker.mjs, not by hand.');
  process.exit(2);
}
process.on('disconnect', () => process.exit(1)); // the worker died: it, or the next one, picks the job up again

const tell = (m) => new Promise((r) => process.send(m, r));
process.once('message', async ({ job, url, token, logDir, openrouter }) => {
  let end;
  try {
    end = await play(job, url, token, logDir, openrouter);
  } catch (e) {
    end = { ok: false, note: e.message };
  }
  await tell({ end });
  process.exit(0);
});

async function play(job, url, token, logDir, openrouter) {
  const call = operator(url, token);
  const codexHome = process.env.CODEX_HOME || join(homedir(), '.codex');
  const unclean = job.agent === 'codex' && cleanRoomProblem(codexHome);
  if (unclean) return { ok: false, note: unclean };

  let suite;
  let tests;
  let played = new Set();
  if (job.suite_id) {
    ({ suite, tests } = await call(`/api/admin/suites?id=${job.suite_id}`));
    if (suite.status === 'finished' && !['pending', 'playing'].includes(suite.grade?.gauntlet)) return ended(suite);
    played = new Set(suite.slots_played ?? []);
  } else {
    ({ suite, tests } = await call('/api/admin/suites', {
      kind: job.kind,
      model_name: job.label,
      model: job.name,
      model_id: job.model_id,
      effort: job.effort,
      agent: job.agent,
      harness: { claude: 'claude-code', codex: 'codex', api: 'openrouter' }[job.agent],
      display_name: job.display_name,
    }));
    await tell({ suite: suite.id });
  }
  const session = {
    agent: job.agent,
    model: job.model,
    effort: job.effort,
    ...(job.agent === 'codex' && { codexHome }),
    ...(job.agent === 'api' && { api: { baseUrl: openrouter, apiKey: job.key, provider: 'openrouter', hosts: job.hosts } }),
  };
  const r = await playSuite({
    url,
    token,
    suite,
    tests,
    played,
    session,
    logDir,
    transcript: true,
    // The key ran out, was revoked or may not use this model: only whoever approved it can change that.
    ...(job.agent === 'api' && { final: /^API error (400|401|402|403|404)\b/ }),
  });
  if (r.result) return ended(r.suite);
  // Stopped part way: end the open test and close the suite, which keeps it off the boards.
  if (r.runId && !r.breach) await call('/api/admin/runs', { id: r.runId, stop: true, reason: r.stopped }).catch(() => {});
  await call('/api/admin/suites', { id: suite.id, finish: true }).catch(() => {});
  if (r.breach) return { ok: false, note: r.breach };
  return { ok: false, note: /\b402\b/.test(r.stopped ?? '') ? 'the approved budget ran out' : (r.stopped ?? 'it stopped part way') };
}

const ended = (suite) => (suite.hidden ? { ok: false, note: suite.hidden_reason ?? 'its suite is hidden' } : { ok: true, note: null });
