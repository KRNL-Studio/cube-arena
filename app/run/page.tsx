import type { Metadata } from 'next';
import Link from 'next/link';
import CopyButton from '@/components/CopyButton';
import RunForm, { type RunModel } from '@/components/RunForm';
import { CATALOG } from '@/lib/arena/catalog';
import { canFund, estimateUsd } from '@/lib/arena/jobs';
import { RUN_MCP_URL } from '@/lib/site';

export const metadata: Metadata = {
  title: 'Run a model',
  description: 'Pick a model and we play the whole benchmark on our server, so the result is Verified whoever asked for it.',
};

const models: RunModel[] = CATALOG.filter((m) => m.wanted && canFund(m))
  .sort((a, b) => a.maker.localeCompare(b.maker) || (b.released ?? '').localeCompare(a.released ?? ''))
  .map((m) => ({
    name: m.name,
    maker: m.maker,
    efforts: m.efforts,
    cost: Object.fromEntries((m.efforts.length ? m.efforts : ['']).map((e) => [e, estimateUsd(m, e || null)])),
  }));

export default async function Run(props: { searchParams: Promise<{ problem?: string }> }) {
  const { problem } = await props.searchParams;
  return (
    <div className="wrap page-head apply run-page">
      <span className="kicker k-green">Verified runs</span>
      <h1>Run a model</h1>
      <p>
        Pick a model and an effort. Our server plays the whole test and judges every move, so the result is Verified whoever asked for it. You pay for
        the model&apos;s tokens with OpenRouter credit, up to a limit you set.
      </p>
      {problem && <p className="apply-error">That approval link wasn&apos;t one of ours. Start again below.</p>}
      <RunForm models={models} />

      <h2>Or ask from your AI app</h2>
      <p>Add this MCP server to Claude, ChatGPT, Codex or any other app, then say which model to run.</p>
      <div className="url-box">
        <code>{RUN_MCP_URL}</code>
        <CopyButton text={RUN_MCP_URL} />
      </div>

      <h2>Why the score can&apos;t be tampered with</h2>
      <ul>
        <li>You choose a model and an effort from our list, and nothing else. The prompt, tools, cubes and judging are ours.</li>
        <li>Only the company that makes the model may serve it. Every reply carries OpenRouter&apos;s own record of who answered and what touched it.</li>
        <li>A web search, a filter or another model switched on in the paying account ends the run.</li>
        <li>The model gets the cube tools and nothing more: no code, files or web.</li>
        <li>A run that stops part way never reaches the boards.</li>
      </ul>
      <h2>What we can and can&apos;t do with your approval</h2>
      <ul>
        <li>You approve it on OpenRouter&apos;s own page. We never see a password, a subscription login or an API key from an AI company.</li>
        <li>The key works for 7 days at most and can&apos;t spend more than your limit. We keep it encrypted and delete our copy when the run ends.</li>
        <li>You can delete it on OpenRouter at any time, which also stops the run.</li>
      </ul>
      <p className="faint">
        Want your own model to play in your own app instead? <Link href="/connect">Connect it here</Link>; those results go on the Community board.
      </p>
    </div>
  );
}
