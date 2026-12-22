// How the Index ranks suite results (rules.ts and suites.ts tell the players).
// No server imports: the Index explorer sorts in the browser too.

import { effortRank } from './makers';

/** What the Index ranks suites by. */
export interface Ranked {
  score: number | null;
  moves: number;
  cost_usd: number | null;
  secs: number;
}

/** Ascending, with "no value" last. */
const fewer = (a: number | null, b: number | null) => (a ?? Infinity) - (b ?? Infinity) || 0;

/** Scores compared to a millionth of a point, so averages of equal results tie. */
const points = (score: number | null) => Math.round((score ?? -1) * 1e6);

/** The Index order: score (how far up, what got solved), then the fewest moves, then the lowest cost (unknown last), then the least time. */
export const suiteOrder = (a: Ranked, b: Ranked) =>
  points(b.score) - points(a.score) || a.moves - b.moves || fewer(a.cost_usd, b.cost_usd) || a.secs - b.secs;

/** A model with no result at its top effort yet: ranked all the same, with a warning that it may do better. */
export interface Waiting {
  model: string;
  slug: string;
  top: string;
  /** The efforts it has results at, low to high. */
  tested: string[];
}

/**
 * The models with no result at their top effort yet, for the warning beside a
 * ranking. top_effort is null for a model with no effort setting, or one not
 * in the catalog: nothing to warn about.
 */
export function belowTop(entries: { model: string; slug: string; effort: string | null; top_effort: string | null }[]): Waiting[] {
  const byModel = new Map<string, typeof entries>();
  for (const e of entries) byModel.set(e.model, [...(byModel.get(e.model) ?? []), e]);
  const waiting: Waiting[] = [];
  for (const [model, es] of byModel) {
    const top = es.find((e) => e.top_effort)?.top_effort ?? null;
    // An effort past the catalog's top (Codex's persistent) counts as having reached it.
    if (!top || es.some((e) => effortRank(e.effort) >= effortRank(top))) continue;
    const tested = [...new Set(es.map((e) => e.effort).filter((x): x is string => x !== null))];
    tested.sort((a, b) => effortRank(a) - effortRank(b));
    waiting.push({ model, slug: es[0].slug, top, tested });
  }
  return waiting.sort((a, b) => a.model.localeCompare(b.model));
}
