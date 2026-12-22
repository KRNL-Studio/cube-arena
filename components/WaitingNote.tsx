import Link from 'next/link';
import type { Waiting } from '@/lib/arena/ranking';

/** A warning beside a ranking: models in it that may score higher, not yet run at their top effort (ranking.ts belowTop). */
export default function WaitingNote({ waiting }: { waiting: Waiting[] }) {
  if (waiting.length === 0) return null;
  return (
    <p className="ix-waiting">
      Not yet run at their top effort, so these may score higher:{' '}
      {waiting.map((w, i) => (
        <span key={w.model}>
          {i > 0 && ', '}
          <Link href={`/models/${w.slug}`}>{w.model}</Link> ({w.top}
          {w.tested.length > 0 && `; ${w.tested.join(', ')} so far`})
        </span>
      ))}
      .
    </p>
  );
}
