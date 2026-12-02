import { useEffect, useState } from 'react';
import { appIcons } from '../api';
import { cx } from '../components/ui';

// Oturum boyunca simge önbelleği: aynı exe için tekrar sorulmaz (null = çıkarılamadı)
const known = new Map<string, string | null>();

/** Verilen exe yolları için simgeleri getirir; yüklenince yeniden çizilir. */
export function useAppIcons(paths: string[]): Record<string, string | undefined> {
  const [, bump] = useState(0);
  const sig = [...new Set(paths.filter(Boolean))].sort().join('\n');
  useEffect(() => {
    const missing = sig ? sig.split('\n').filter((p) => !known.has(p)) : [];
    if (missing.length === 0) return;
    let alive = true;
    void appIcons(missing).then((map) => {
      for (const p of missing) known.set(p, map[p] ?? null);
      if (alive) bump((n) => n + 1);
    });
    return () => { alive = false; };
  }, [sig]);
  const out: Record<string, string | undefined> = {};
  for (const p of paths) { const v = known.get(p); if (v) out[p] = v; }
  return out;
}

/** Uygulama simgesi; yoksa adın ilk harfi. */
export function AppIcon({ src, name, className }: { src?: string; name: string; className?: string }) {
  if (src) return <img src={src} alt="" draggable={false} className={cx('shrink-0 object-contain', className)} />;
  return (
    <span aria-hidden className={cx('shrink-0 inline-flex items-center justify-center rounded bg-subtle text-fg-faint text-caption font-medium uppercase', className)}>
      {(name.trim()[0] ?? '?')}
    </span>
  );
}
