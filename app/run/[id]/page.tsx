import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import Refresh from '@/components/Refresh';
import { fmtCost, fmtScore } from '@/lib/arena/format';
import { viewJob } from '@/lib/arena/jobs';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title: 'Your run', robots: { index: false }, referrer: 'no-referrer' };

const PROBLEM: Record<string, string> = {
  declined: 'You came back without approving. Nothing was spent.',
  no_limit: 'That key had no spending limit, so we did not keep it. Approve one with a limit, and delete the other on OpenRouter.',
  bad_key: 'That was a management key, which can do far more than play. Approve an ordinary one.',
  not_approved: 'OpenRouter did not confirm the approval. Try the button again.',
  approval: 'Something went wrong on our side. Try the button again.',
};

export default async function RunPage(props: { params: Promise<{ id: string }>; searchParams: Promise<{ problem?: string }> }) {
  const [{ id }, { problem }] = await Promise.all([props.params, props.searchParams]);
  const v = await viewJob(id);
  if (!v) notFound();
  const { job, links } = v;
  const over = !['waiting', 'queued', 'running'].includes(job.status);
  return (
    <div className="wrap page-head apply run-page">
      {!over && <Refresh secs={job.status === 'running' ? 20 : 8} />}
      <span className="kicker k-green">Verified run</span>
      <h1>{v.label}</h1>
      <p aria-live="polite">{v.line}</p>
      {job.status === 'waiting' && problem && <p className="apply-error">{PROBLEM[problem] ?? PROBLEM.approval}</p>}

      {links.approve && (
        <div className="card">
          <p>
            The button opens OpenRouter, where you approve a key that can spend up to <strong>${job.budget_usd}</strong> and stops working after 7 days. You
            can lower the limit there. A run that hits it stops unfinished, so leave some room.
          </p>
          <div className="apply-actions">
            <a className="btn btn-primary" href={links.approve} rel="noreferrer">
              Approve on OpenRouter
            </a>
          </div>
        </div>
      )}

      {(v.score !== null || job.spent_usd !== null) && (
        <div className="kpis">
          {v.score !== null && (
            <div className="kpi big">
              <span>Score</span>
              <strong>{fmtScore(v.score)}</strong>
              <em>out of 100</em>
            </div>
          )}
          {job.spent_usd !== null && (
            <div className="kpi">
              <span>Spent</span>
              <strong>{fmtCost(job.spent_usd)}</strong>
              {job.budget_usd !== null && <em>of ${job.budget_usd}</em>}
            </div>
          )}
        </div>
      )}
      {v.tests.length > 0 && (
        <ul>
          {v.tests.map((t) => (
            <li key={t.name}>
              {t.name}: {t.score === null ? 'playing' : fmtScore(t.score)}
            </li>
          ))}
        </ul>
      )}
      <div className="apply-actions">
        {links.live && (
          <Link className="btn" href="/live">
            Watch it live
          </Link>
        )}
        {links.result && job.status === 'done' && (
          <Link className="btn btn-primary" href={links.result}>
            See the full result
          </Link>
        )}
        {over && (
          <Link className="btn" href="/run">
            Run another model
          </Link>
        )}
      </div>
    </div>
  );
}
