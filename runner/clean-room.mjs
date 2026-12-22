// Codex puts its home folder's AGENTS.md, and the names of the skills on the
// machine, in front of every model, even with --ignore-user-config. So a
// session on your everyday sign-in runs in a private view of the disk
// (bubblewrap) where those are empty. Nothing is copied or changed: the
// sign-in stays where it is, and outside the session your files read as ever.
// What the model was really given is checked again from the session file
// (codex-session.mjs) before it plays.

import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const real = (path) => {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
};
const hasText = (file) => {
  try {
    return readFileSync(file, 'utf8').trim() !== '';
  } catch {
    return false;
  }
};
/** Skills other than Codex's own (.system). */
const hasSkills = (dir) => {
  try {
    return readdirSync(dir).some((name) => !name.startsWith('.'));
  } catch {
    return false;
  }
};

/** What on this machine would reach a model through Codex: { files, folders }, links followed. */
export function personalFiles(codexHome, home = homedir()) {
  const files = ['AGENTS.override.md', 'AGENTS.md'].map((f) => join(codexHome, f)).filter(hasText);
  const folders = [join(codexHome, 'skills'), join(home, '.agents', 'skills')].filter(hasSkills);
  return { files: [...new Set(files.map(real))].filter(Boolean), folders: [...new Set(folders.map(real))].filter(Boolean) };
}

let works = null;
/** Whether this machine can give a session its own view of the disk. */
function canHide() {
  works ??= process.platform === 'linux' && spawnSync('bwrap', ['--dev-bind', '/', '/', '--unshare-pid', '--proc', '/proc', '--', 'true'], { stdio: 'ignore' }).status === 0;
  return works;
}

/** Why Codex can't play from this home, or null. An AGENTS.md that can't be hidden rules it out. */
export function cleanRoomProblem(codexHome, able = canHide) {
  const { files } = personalFiles(codexHome);
  if (!files.length || able()) return null;
  return (
    `Codex would show the model your own instructions (${files.join(', ')}), and this machine can't hide them.\n` +
    (process.platform === 'linux' ? 'Install bubblewrap (sudo apt install bubblewrap), or give' : 'Give') +
    ' --codex-home a Codex home without an AGENTS.md.'
  );
}

/** The command that runs `file args` with your own files hidden; as it is when there is nothing to hide. `work` is the session's folder. */
export function inCleanRoom({ file, args }, codexHome, work, home = homedir(), able = canHide) {
  const { files, folders } = personalFiles(codexHome, home);
  if ((!files.length && !folders.length) || !able()) return { file, args };
  const empty = join(work, 'empty');
  writeFileSync(empty, '');
  const hide = [...files.flatMap((f) => ['--ro-bind', empty, f]), ...folders.flatMap((d) => ['--tmpfs', d])];
  // Its own process namespace, tied to the runner: ending bwrap ends Codex and all it started.
  return { file: 'bwrap', args: ['--dev-bind', '/', '/', ...hide, '--unshare-pid', '--proc', '/proc', '--die-with-parent', '--', file, ...args] };
}
