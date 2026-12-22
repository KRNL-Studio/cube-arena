#!/usr/bin/env node
// Refreshes data/aa-models.json from Artificial Analysis's public model list.
// Run it before build-catalog.mjs:
//
//   node scripts/refresh-aa.mjs [--dry] && node scripts/build-catalog.mjs
//
// Their leaderboard lists only current models, so this merges into what we
// have: listed models are updated or added, and ones that are no longer listed
// are marked deprecated, never dropped (the catalog keeps their names).

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const FILE = join(dirname(fileURLToPath(import.meta.url)), '..', 'data/aa-models.json');
const SITE = 'https://artificialanalysis.ai';
const DRY = process.argv.includes('--dry');
// Companies they have since renamed: ours → theirs.
const RENAMED = { 'Z AI': 'Z.ai' };

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};

/** The JSON array that follows `"key":` in a page's embedded data. */
async function embedded(path, key) {
  const res = await fetch(SITE + path, { signal: AbortSignal.timeout(40_000) });
  if (!res.ok) fail(`${path}: ${res.status}`);
  const html = await res.text();
  const data = [...html.matchAll(/self\.__next_f\.push\(\[1,("(?:[^"\\]|\\.)*")\]\)/g)].map((m) => JSON.parse(m[1])).join('');
  const start = data.indexOf(`"${key}":[{`);
  if (start < 0) fail(`${path}: no "${key}" in the page; its format has changed`);
  const from = start + key.length + 3;
  let depth = 0;
  let quoted = false;
  for (let i = from; i < data.length; i++) {
    const c = data[i];
    if (quoted) {
      if (c === '\\') i++;
      else if (c === '"') quoted = false;
    } else if (c === '"') quoted = true;
    else if (c === '[' || c === '{') depth++;
    else if ((c === ']' || c === '}') && --depth === 0) return JSON.parse(data.slice(from, i + 1));
  }
  return fail(`${path}: "${key}" is cut short`);
}

const listed = await embedded('/leaderboards/models', 'initialModels');
// Release dates are only on the models' own pages; each page has everyone's.
const releases = await embedded(`/models/${listed[0].release.slug}`, 'releases');
const released = new Map(releases.map((r) => [r.slug, r.releaseDate]));

const file = JSON.parse(readFileSync(FILE, 'utf8'));
const old = file.models.map((m) => ({ ...m, creator: RENAMED[m.creator] ?? m.creator }));
// A page that lost most of its rows would mark everything deprecated.
const wasCurrent = new Set(old.filter((m) => !m.deprecated).map((m) => m.base_model));
const nowListed = new Set(listed.map((m) => m.release.name));
const missing = [...wasCurrent].filter((b) => !nowListed.has(b));
if (missing.length > wasCurrent.size / 2) fail(`${missing.length} of ${wasCurrent.size} current models are gone from the page; not trusting it`);

const key = (m) => `${m.base_model}|${m.variant ?? ''}`;
const before = new Map(old.map((m) => [key(m), m]));
const seen = new Set(old.filter((m) => m.sees_images).map((m) => m.base_model));
for (const m of listed) if ('mmmu-pro' in m.scores) seen.add(m.release.name);

const fresh = new Map(
  listed.map((m) => {
    const row = {
      creator: m.modelCreatorName,
      model: m.name,
      base_model: m.release.name,
      variant: m.suffix ?? null,
      reasoning: m.isReasoning,
      open_weights: m.isOpenWeights,
      deprecated: m.deprecated,
      release_date: null,
      sees_images: seen.has(m.release.name) ? true : null,
      price_in: m.price1mInputTokens ?? null,
      price_out: m.price1mOutputTokens ?? null,
      aa_url: null,
    };
    const prev = before.get(key(row));
    row.release_date = released.get(m.release.slug) ?? prev?.release_date ?? null;
    row.aa_url = prev?.aa_url ?? `${SITE}/models/${m.release.slug}`;
    return [key(row), row];
  }),
);

const kept = old.map((m) => fresh.get(key(m)) ?? { ...m, deprecated: true });
const added = [...fresh].filter(([k]) => !before.has(k)).map(([, m]) => m);
const models = [...kept, ...added].sort((a, b) => a.creator.localeCompare(b.creator));

const known = new Set(old.map((m) => m.base_model));
const names = [...new Set(added.map((m) => m.base_model))].filter((b) => !known.has(b)).sort();
console.log(`${models.length} models, ${models.filter((m) => !m.deprecated).length} current`);
console.log(`new (${names.length}): ${names.join(', ')}`);
console.log(`replaced (${missing.length}): ${missing.sort().join(', ')}`);
if (!DRY) writeFileSync(FILE, `${JSON.stringify({ ...file, fetched: new Date().toISOString().slice(0, 10), models }, null, 1)}\n`);
