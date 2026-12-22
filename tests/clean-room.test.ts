import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanRoomProblem, inCleanRoom, personalFiles } from '../runner/clean-room.mjs';
import { contextProblem, sessionContext } from '../runner/codex-session.mjs';

let home: string;
let codex: string;
let work: string;
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), 'clean-room-')));
  codex = join(home, '.codex');
  work = join(home, 'work');
  mkdirSync(join(codex, 'skills', '.system'), { recursive: true });
  mkdirSync(work);
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const yes = () => true;
const no = () => false;

describe('clean room', () => {
  it('leaves a home with nothing of yours in it alone', () => {
    writeFileSync(join(codex, 'AGENTS.md'), '\n');
    expect(personalFiles(codex, home)).toEqual({ files: [], folders: [] });
    expect(inCleanRoom({ file: 'codex', args: ['exec'] }, codex, work, home, yes)).toEqual({ file: 'codex', args: ['exec'] });
    expect(cleanRoomProblem(codex, no)).toBeNull();
  });

  it('refuses an AGENTS.md it cannot hide', () => {
    writeFileSync(join(codex, 'AGENTS.md'), 'secret house rules');
    expect(cleanRoomProblem(codex, no)).toMatch(/AGENTS\.md/);
    expect(cleanRoomProblem(codex, yes)).toBeNull();
  });

  const bwrap = spawnSync('bwrap', ['--dev-bind', '/', '/', '--', 'true']).status === 0;
  it.skipIf(!bwrap)('hides your files from the session only, through links too', () => {
    writeFileSync(join(home, 'rules.md'), 'secret house rules');
    symlinkSync(join(home, 'rules.md'), join(codex, 'AGENTS.md'));
    writeFileSync(join(codex, 'auth.json'), 'signed in');
    mkdirSync(join(home, '.agents', 'skills', 'mine'), { recursive: true });
    const look = ['-c', `cat ${codex}/AGENTS.md; ls ${home}/.agents/skills; cat ${codex}/auth.json`];
    const run = inCleanRoom({ file: 'sh', args: look }, codex, work, home);
    expect(spawnSync(run.file, run.args, { encoding: 'utf8' }).stdout).toBe('signed in');
    expect(readFileSync(join(codex, 'AGENTS.md'), 'utf8')).toBe('secret house rules');
  });
});

// Lines as Codex 0.179 writes them to a session file.
const line = (type: string, payload: object) => JSON.stringify({ timestamp: '2026-12-22T09:02:30.000Z', type, payload });
const said = (role: string, ...texts: string[]) => line('response_item', { type: 'message', role, content: texts.map((text) => ({ type: 'input_text', text })) });
const start = [
  line('session_meta', { id: 'x', cli_version: '0.179.0' }),
  said('developer', '<skills_instructions>\n## Skills\n- imagegen: Makes pictures. (file: /x)\n- my-skill: Mine. (file: /y)\n</skills_instructions>', '<permissions instructions>'),
  line('turn_context', { model: 'gpt-6.3-astra', effort: 'persistent' }),
];
const asked = { model: 'gpt-6.3-astra', effort: 'persistent' };

describe('sessionContext', () => {
  it('waits for the prompt', () => {
    expect(sessionContext([...start, said('user', '<environment_context>')].join('\n'))).toBeNull();
  });

  it('reads the model, effort and skills', () => {
    const seen = sessionContext([...start, said('user', '<environment_context>'), said('user', "Let's play Cube Arena.")].join('\n'))!;
    expect(seen).toEqual({ version: '0.179.0', model: 'gpt-6.3-astra', effort: 'persistent', agentsMd: false, skills: ['imagegen', 'my-skill'] });
    expect(contextProblem(seen, asked)).toBeNull();
    expect(contextProblem(seen, { ...asked, model: 'gpt-6-astra' })).toMatch(/asked for gpt-6-astra/);
    expect(contextProblem(seen, { ...asked, effort: 'max' })).toMatch(/asked for max/);
  });

  it('spots an AGENTS.md', () => {
    const seen = sessionContext([...start, said('user', '# AGENTS.md instructions\n\n<INSTRUCTIONS>', '<environment_context>'), said('user', 'Play.')].join('\n'))!;
    expect(contextProblem(seen, asked)).toMatch(/AGENTS\.md/);
  });
});
