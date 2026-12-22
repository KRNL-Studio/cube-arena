'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

/** Reloads the page's data every `secs` while it is on screen. */
export default function Refresh({ secs }: { secs: number }) {
  const router = useRouter();
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === 'visible' && router.refresh(), secs * 1000);
    return () => clearInterval(t);
  }, [router, secs]);
  return null;
}
