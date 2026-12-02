import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  File, FileCode, FileImage, FileSpreadsheet, FileText,
  Check, X, AlertCircle, Loader2, type LucideIcon,
} from 'lucide-react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { invoke } from '@tauri-apps/api/core';
import { useI18n } from '../i18n';

const ICONS: Record<string, LucideIcon> = {
  pdf: FileText, docx: FileText, txt: FileText, md: FileText,
  html: FileCode, htm: FileCode, json: FileCode, csv: FileSpreadsheet, xlsx: FileSpreadsheet,
  png: FileImage, jpg: FileImage, jpeg: FileImage, webp: FileImage, bmp: FileImage, gif: FileImage,
};

// Pencere 360x360; halka çevresinde gölge için boşluk bırakır. Pencere saydamdır, yalnızca halka çizilir.
const SIZE = 360;
const CENTER = SIZE / 2;
const R_OUTER = 148;
const R_INNER = 68;
const GAP_DEG = 2.4;
const START_DEG = -90;

const polar = (r: number, deg: number) => {
  const rad = (deg * Math.PI) / 180;
  return { x: CENTER + r * Math.cos(rad), y: CENTER + r * Math.sin(rad) };
};

const wedgePath = (rOuter: number, rInner: number, startDeg: number, endDeg: number) => {
  const s = polar(rOuter, startDeg);
  const e = polar(rOuter, endDeg);
  const s2 = polar(rInner, endDeg);
  const e2 = polar(rInner, startDeg);
  const large = endDeg - startDeg > 180 ? 1 : 0;
  return `M ${s.x} ${s.y} A ${rOuter} ${rOuter} 0 ${large} 1 ${e.x} ${e.y} L ${s2.x} ${s2.y} A ${rInner} ${rInner} 0 ${large} 0 ${e2.x} ${e2.y} Z`;
};

function hashFile(): string {
  if (typeof window === 'undefined') return '';
  const hash = window.location.hash;
  const prefix = '#radial?file=';
  if (!hash.startsWith(prefix)) return '';
  try {
    return decodeURIComponent(hash.slice(prefix.length));
  } catch {
    return hash.slice(prefix.length);
  }
}

const rgb = (v: string, a?: number) => (a == null ? `rgb(var(--${v}))` : `rgb(var(--${v}) / ${a})`);

export const RadialPicker: React.FC = () => {
  const { t, lang } = useI18n();
  const [file, setFile] = useState<string>(() => hashFile());

  useEffect(() => {
    let unlisten: UnlistenFn | undefined;
    listen<string>('radial-file', (event) => {
      if (typeof event?.payload === 'string' && event.payload.length > 0) {
        setFile(event.payload);
      }
    }).then((u) => { unlisten = u; }).catch(() => {});
    return () => { if (unlisten) void unlisten(); };
  }, []);

  const fullName = useMemo(() => (file ? (file.split(/[\\/]/).pop() ?? file) : '—'), [file]);
  const baseName = useMemo(() => fullName.replace(/\.[^.]+$/, ''), [fullName]);
  const ext = useMemo(() => (file ? (file.split('.').pop() ?? '').toUpperCase() : '—'), [file]);

  const [targets, setTargets] = useState<string[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const close = useCallback(() => {
    void invoke('radial_log', { message: 'close invoked (X/esc)' }).catch(() => {});
    void invoke('radial_close').catch(() => {});
  }, []);

  const pick = useCallback(async (target: string) => {
    if (busy || done) return;
    setBusy(target);
    setError(null);
    try {
      await invoke('radial_log', { message: `pick(${target})` }).catch(() => {});
      await invoke('convert_to_downloads', { inputPath: file, target });
      void invoke('radial_log', { message: `pick done(${target})` }).catch(() => {});
      setDone(true);
      window.setTimeout(close, 1500);
    } catch (e) {
      void invoke('radial_log', { message: `pick ERROR(${target}): ${e}` }).catch(() => {});
      setError(String(e));
      setBusy(null);
    }
  }, [busy, done, file, close]);

  useEffect(() => {
    if (!file) return;
    void invoke('radial_log', { message: `mounted for ${file}` }).catch(() => {});
    document.documentElement.classList.add('radial-mode');
    setDone(false);
    setError(null);
    setBusy(null);
    setHoverIdx(null);
    setTargets(null);
    invoke<string[]>('convert_targets', { inputPath: file })
      .then((list) => {
        void invoke('radial_log', { message: `targets for ext=${(file.split('.').pop() ?? '').toLowerCase()} file=${file}: ${JSON.stringify(list)}` }).catch(() => {});
        setTargets(Array.isArray(list) ? list : []);
      })
      .catch((e) => {
        void invoke('radial_log', { message: `targets fetch failed for ${file}: ${String(e)}` }).catch(() => {});
        setTargets([]);
      });
    return () => { document.documentElement.classList.remove('radial-mode'); };
  }, [file]);

  // Klavye: Esc kapatır, 1-9 doğrudan seçer, ←/→ (↑/↓) gezinir, Enter seçili olanı çevirir
  useEffect(() => {
    const list = targets ?? [];
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { close(); return; }
      if (list.length === 0) return;
      if (/^[1-9]$/.test(e.key)) { const tgt = list[Number(e.key) - 1]; if (tgt) void pick(tgt); return; }
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { e.preventDefault(); setHoverIdx((i) => (i == null ? 0 : (i + 1) % list.length)); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { e.preventDefault(); setHoverIdx((i) => (i == null ? list.length - 1 : (i - 1 + list.length) % list.length)); }
      else if (e.key === 'Enter' && hoverIdx != null && list[hoverIdx]) { e.preventDefault(); void pick(list[hoverIdx]); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [targets, hoverIdx, close, pick]);

  const list = targets ?? [];
  const hoverTarget = hoverIdx != null ? list[hoverIdx]?.toUpperCase() : null;
  const noTargets = targets !== null && list.length === 0 && !done && !error;
  const tr = lang !== 'en';

  return (
    // Halkanın dışındaki saydam alana tıklamak paneli kapatır
    <div
      className="fixed inset-0 flex items-center justify-center select-none"
      onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}
    >
      <div className="relative radial-pop" style={{ width: SIZE, height: SIZE }}>
        {noTargets ? (
          <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[260px] rounded-2xl border border-line bg-surface px-5 py-4 text-center shadow-2xl shadow-black/40">
            <p className="text-small font-semibold text-fg truncate" title={fullName}>{fullName}</p>
            <p className="mt-1 text-caption text-fg-muted">{t('radial.noTargets')}</p>
            <button onClick={close} className="mt-3 h-8 px-3 rounded-md border border-line text-small text-fg-muted hover:text-fg hover:bg-hover transition-colors cursor-pointer">{t('radial.close')}</button>
          </div>
        ) : (
          <>
            <svg width={SIZE} height={SIZE} viewBox={`0 0 ${SIZE} ${SIZE}`} style={{ filter: 'drop-shadow(0 14px 28px rgba(0,0,0,0.45))' }} aria-label={t('radial.caption')} role="group">
              {/* Halka zemini */}
              <circle cx={CENTER} cy={CENTER} r={R_OUTER + 2} style={{ fill: rgb('bg-canvas'), stroke: rgb('border-strong'), strokeWidth: 1 }} />

              {list.map((target, i) => {
                const step = 360 / list.length;
                const start = START_DEG + i * step + GAP_DEG / 2;
                const end = START_DEG + (i + 1) * step - GAP_DEG / 2;
                const mid = START_DEG + i * step + step / 2;
                const hot = hoverIdx === i || busy === target;
                const Icon = ICONS[target] ?? File;
                const p = polar((R_OUTER + R_INNER) / 2, mid);
                return (
                  <g
                    key={target}
                    role="button"
                    aria-label={`${ext} → ${target.toUpperCase()}`}
                    className="cursor-pointer"
                    opacity={done && busy !== target ? 0.35 : 1}
                    onClick={() => { void pick(target); }}
                    onMouseEnter={() => setHoverIdx(i)}
                    onMouseLeave={() => setHoverIdx((cur) => (cur === i ? null : cur))}
                  >
                    <path
                      d={wedgePath(R_OUTER - 4, R_INNER + 4, start, end)}
                      style={{ fill: hot ? rgb('accent-soft') : rgb('bg-surface'), stroke: hot ? rgb('accent') : 'transparent', strokeWidth: 1.5, transition: 'fill 120ms, stroke 120ms' }}
                    />
                    <Icon x={p.x - 10} y={p.y - 19} width={20} height={20} strokeWidth={1.7} style={{ color: hot ? rgb('accent') : rgb('text-secondary'), pointerEvents: 'none' }} />
                    <text
                      x={p.x} y={p.y + 18} textAnchor="middle" fontSize="11.5" fontWeight={600}
                      style={{ fill: hot ? rgb('accent') : rgb('text-secondary'), pointerEvents: 'none', letterSpacing: '0.04em' }}
                    >
                      {target.toUpperCase()}
                    </text>
                  </g>
                );
              })}

              {/* İç disk */}
              <circle cx={CENTER} cy={CENTER} r={R_INNER - 2} style={{ fill: rgb('bg-canvas'), stroke: rgb('border-default'), strokeWidth: 1 }} pointerEvents="none" />
            </svg>

            {/* Merkez */}
            <div className="absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 w-[112px] flex flex-col items-center text-center pointer-events-none">
              {done ? (
                <>
                  <span className="w-10 h-10 rounded-full inline-flex items-center justify-center" style={{ background: rgb('success-soft') }}>
                    <Check className="w-5 h-5 text-success" strokeWidth={2.5} aria-hidden />
                  </span>
                  <p className="mt-1.5 text-caption font-medium text-fg leading-tight">{t('radial.done')}</p>
                </>
              ) : error ? (
                <>
                  <AlertCircle className="w-5 h-5 text-danger" aria-hidden />
                  <p className="mt-1 text-[11px] text-danger leading-tight line-clamp-3 break-words">{error}</p>
                </>
              ) : busy ? (
                <>
                  <Loader2 className="w-5 h-5 animate-spin text-accent" aria-hidden />
                  <p className="mt-1.5 text-caption text-fg-muted">{tr ? 'Çevriliyor…' : 'Converting…'}</p>
                </>
              ) : (
                <>
                  <p className="text-small font-semibold text-fg leading-snug line-clamp-2 break-words" title={fullName}>{baseName}</p>
                  <p className="mt-1.5 text-caption tabular-nums text-fg-muted">
                    <span>{ext}</span>
                    <span className="mx-1 text-fg-faint">→</span>
                    <span className={hoverTarget ? 'font-semibold text-accent' : 'text-fg-faint'}>{hoverTarget ?? '?'}</span>
                  </p>
                </>
              )}
            </div>

            {/* Kapat: iç diskin altında küçük düğme */}
            {!done && (
              <button
                onClick={close}
                aria-label={t('radial.close')}
                title={`${t('radial.close')} (Esc)`}
                className="absolute left-1/2 -translate-x-1/2 w-7 h-7 inline-flex items-center justify-center rounded-full text-fg-faint hover:text-fg hover:bg-hover transition-colors cursor-pointer"
                style={{ top: CENTER + R_INNER - 40 }}
              >
                <X className="w-3.5 h-3.5" aria-hidden />
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
};
