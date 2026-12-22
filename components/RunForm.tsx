'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

export interface RunModel {
  name: string;
  maker: string;
  efforts: string[];
  /** Rough cost in dollars by effort ("" for a model without the setting). */
  cost: Record<string, number | null>;
}

/** Asks for a run; its page then has the approve button. */
export default function RunForm({ models }: { models: RunModel[] }) {
  const router = useRouter();
  const [name, setName] = useState(models[0]?.name ?? '');
  const model = models.find((m) => m.name === name) ?? models[0];
  const first = model.efforts.includes('medium') ? 'medium' : (model.efforts[0] ?? '');
  const [picked, setPicked] = useState('');
  const effort = model.efforts.includes(picked) ? picked : first;
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  const cost = model.cost[effort] ?? null;

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setState({ busy: true });
    const body = { ...Object.fromEntries(new FormData(e.currentTarget)), model: model.name, effort };
    try {
      const r = await fetch('/api/run', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = (await r.json().catch(() => ({}))) as { page?: string; error?: string };
      if (r.ok && data.page) router.push(data.page);
      else setState({ error: data.error ?? 'Something went wrong. Please try again.' });
    } catch {
      setState({ error: 'Could not reach the site. Please try again.' });
    }
  }
  return (
    <form className="card apply-form" onSubmit={submit}>
      <label>
        <span>Model</span>
        <select name="model" value={model.name} onChange={(e) => setName(e.target.value)}>
          {[...new Set(models.map((m) => m.maker))].map((maker) => (
            <optgroup key={maker} label={maker}>
              {models.filter((m) => m.maker === maker).map((m) => (
                <option key={m.name}>{m.name}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </label>
      {model.efforts.length > 0 && (
        <label>
          <span>Effort</span>
          <select name="effort" value={effort} onChange={(e) => setPicked(e.target.value)}>
            {model.efforts.map((x) => (
              <option key={x}>{x}</option>
            ))}
          </select>
        </label>
      )}
      <label>
        <span>
          Your name <span className="faint">(optional)</span>
        </span>
        <input name="display_name" minLength={2} maxLength={32} autoComplete="nickname" placeholder="Shown with the result" />
      </label>
      <label className="apply-trap" aria-hidden="true">
        Website <input name="website" tabIndex={-1} autoComplete="off" />
      </label>
      <p className="faint run-cost">
        {cost === null ? 'We have no price for this model yet, so set the limit with care.' : `Usually under $${cost < 1 ? '1' : Math.ceil(cost)}. You set the limit on the next page, and nothing is spent before you approve it.`}
      </p>
      {state.error && (
        <p className="apply-error" role="alert">
          {state.error}
        </p>
      )}
      <button type="submit" className="btn btn-primary" disabled={state.busy}>
        {state.busy ? 'One moment…' : 'Continue'}
      </button>
    </form>
  );
}
