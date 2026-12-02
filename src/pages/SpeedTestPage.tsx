import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine, Timer, Activity, Globe2, Square, RotateCw, Gamepad2, Tv, Video, Trash2, Check, AlertTriangle } from 'lucide-react';
import { Card, Page, PageHeader, Button, cx } from '../components/ui';
import { useI18n } from '../i18n';
import { runSpeedTest, cancelSpeedTest, onSpeedProgress, type SpeedTestResult, type SpeedPhase } from '../api';

// ---- Kadran geometrisi (hız test sitelerindeki gibi: 240° yay, eşit aralıklı ama doğrusal olmayan ölçek)
const W = 420;
const H = 300;
const CX = W / 2;
const CY = 196;
const R = 150;
const START_DEG = -210;
const SWEEP = 240;
const MARKS = [0, 5, 10, 25, 50, 100, 250, 500, 1000];
const DOWN_POINTS = 84; // ~10 sn / 120 ms
const UP_POINTS = 68;   // ~8 sn / 120 ms

const polar = (deg: number, r: number) => {
  const a = (deg * Math.PI) / 180;
  return { x: CX + r * Math.cos(a), y: CY + r * Math.sin(a) };
};
const arcPath = (from: number, to: number, r: number) => {
  const s = polar(from, r);
  const e = polar(to, r);
  return `M ${s.x} ${s.y} A ${r} ${r} 0 ${Math.abs(to - from) > 180 ? 1 : 0} 1 ${e.x} ${e.y}`;
};

/** Mbps -> 0..1 (parçalı doğrusal; küçük hızlar da okunaklı kalır). */
const fractionFor = (mbps: number) => {
  if (!(mbps > 0)) return 0;
  for (let i = 1; i < MARKS.length; i++) {
    if (mbps <= MARKS[i]) return (i - 1 + (mbps - MARKS[i - 1]) / (MARKS[i] - MARKS[i - 1])) / (MARKS.length - 1);
  }
  return 1;
};

const COLOR: Record<'ping' | 'download' | 'upload' | 'idle', string> = {
  ping: 'rgb(var(--text-primary))',
  download: 'rgb(var(--accent))',
  upload: 'rgb(var(--hl))',
  idle: 'rgb(var(--accent))',
};

type Mode = 'idle' | SpeedPhase | 'done' | 'error';

const Gauge: React.FC<{ mbps: number; color: string; running: boolean; children: React.ReactNode }> = ({ mbps, color, running, children }) => {
  const f = fractionFor(mbps);
  const needle = START_DEG + 90 + f * SWEEP; // çizgi yukarı bakacak şekilde çizildiği için +90
  return (
    <div className="relative mx-auto select-none" style={{ width: W, maxWidth: '100%' }}>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label="Speed gauge">
        <defs>
          <filter id="speed-glow" x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="5" />
          </filter>
        </defs>
        {/* Zemin yayı */}
        <path d={arcPath(START_DEG, START_DEG + SWEEP, R)} pathLength={100} fill="none" strokeLinecap="round" strokeWidth={14} style={{ stroke: 'rgb(var(--bg-subtle))' }} />
        {/* Dolu yay (parlama + keskin) */}
        {f > 0 && <path d={arcPath(START_DEG, START_DEG + SWEEP, R)} pathLength={100} fill="none" strokeLinecap="round" strokeWidth={14}
          style={{ stroke: color, opacity: 0.35, filter: 'url(#speed-glow)', strokeDasharray: `${f * 100} 200`, transition: 'stroke-dasharray 180ms linear, stroke 300ms' }} />}
        {f > 0 && <path d={arcPath(START_DEG, START_DEG + SWEEP, R)} pathLength={100} fill="none" strokeLinecap="round" strokeWidth={14}
          style={{ stroke: color, strokeDasharray: `${f * 100} 200`, transition: 'stroke-dasharray 180ms linear, stroke 300ms' }} />}
        {/* Ölçek çentikleri ve sayıları */}
        {MARKS.map((m, i) => {
          const deg = START_DEG + (i / (MARKS.length - 1)) * SWEEP;
          const a = polar(deg, R - 18);
          const b = polar(deg, R - 28);
          const l = polar(deg, R - 46);
          return (
            <g key={m}>
              <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} strokeWidth={2} strokeLinecap="round" style={{ stroke: 'rgb(var(--border-strong))' }} />
              <text x={l.x} y={l.y + 3.5} textAnchor="middle" fontSize="11" style={{ fill: 'rgb(var(--text-tertiary))' }}>{m}</text>
            </g>
          );
        })}
        {/* İbre */}
        <g style={{ transform: `rotate(${needle}deg)`, transformOrigin: `${CX}px ${CY}px`, transition: 'transform 180ms linear', opacity: running || mbps > 0 ? 1 : 0.0 }}>
          <line x1={CX} y1={CY - R + 62} x2={CX} y2={CY - R + 34} strokeWidth={3} strokeLinecap="round" style={{ stroke: color, transition: 'stroke 300ms' }} />
          <circle cx={CX} cy={CY - R + 34} r={4.5} style={{ fill: color, transition: 'fill 300ms' }} />
        </g>
      </svg>
      <div className="absolute inset-x-0 flex flex-col items-center justify-center" style={{ top: `${((CY - 62) / H) * 100}%`, height: `${(124 / H) * 100}%` }}>
        {children}
      </div>
    </div>
  );
};

/** Canlı hız grafiği: alan + çizgi, soldan sağa büyür. */
const SpeedChart: React.FC<{ values: number[]; total: number; color: string; label: string; icon: React.ReactNode; final: number | null }> = ({ values, total, color, label, icon, final }) => {
  const w = 300;
  const h = 96;
  const max = Math.max(10, ...values) * 1.15;
  const pts = values.map((v, i) => [(i / (total - 1)) * w, h - (v / max) * (h - 6) - 2] as const);
  const line = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${p[0].toFixed(1)} ${p[1].toFixed(1)}`).join(' ');
  const area = pts.length > 1 ? `${line} L ${pts[pts.length - 1][0].toFixed(1)} ${h} L 0 ${h} Z` : '';
  const gid = `g-${label}`;
  return (
    <div className="rounded-xl border border-line bg-surface p-4">
      <div className="flex items-center justify-between">
        <span className="flex items-center gap-1.5 text-caption text-fg-muted">{icon}{label}</span>
        <span className="text-small font-semibold tabular" style={{ color: final != null || values.length ? color : undefined }}>
          {final != null ? `${final.toFixed(1)} Mbps` : values.length ? `${values[values.length - 1].toFixed(1)} Mbps` : '—'}
        </span>
      </div>
      <svg viewBox={`0 0 ${w} ${h}`} className="mt-2 w-full h-24" preserveAspectRatio="none" aria-hidden>
        <defs>
          <linearGradient id={gid} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor={color} stopOpacity="0.35" />
            <stop offset="100%" stopColor={color} stopOpacity="0" />
          </linearGradient>
        </defs>
        {[0.25, 0.5, 0.75].map((g) => <line key={g} x1="0" x2={w} y1={h * g} y2={h * g} strokeWidth="1" style={{ stroke: 'rgb(var(--border-default))' }} />)}
        {area && <path d={area} fill={`url(#${gid})`} />}
        {line && <path d={line} fill="none" stroke={color} strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
      </svg>
    </div>
  );
};

interface HistoryItem { t: number; d: number; u: number; p: number; j: number; }
const HKEY = 'dc-speedtest-history';
const loadHistory = (): HistoryItem[] => {
  try { const v = JSON.parse(localStorage.getItem(HKEY) || '[]'); return Array.isArray(v) ? v.slice(0, 10) : []; } catch { return []; }
};
const saveHistory = (h: HistoryItem[]) => { try { localStorage.setItem(HKEY, JSON.stringify(h.slice(0, 10))); } catch { /* yok say */ } };

export const SpeedTestPage: React.FC = () => {
  const { t, lang } = useI18n();
  const tr = lang !== 'en';
  const [mode, setMode] = useState<Mode>('idle');
  const [live, setLive] = useState(0);
  const [livePing, setLivePing] = useState<number | null>(null);
  const [pingProgress, setPingProgress] = useState(0);
  const [phaseProgress, setPhaseProgress] = useState(0);
  const [down, setDown] = useState<number[]>([]);
  const [up, setUp] = useState<number[]>([]);
  const [result, setResult] = useState<SpeedTestResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [history, setHistory] = useState<HistoryItem[]>(loadHistory);
  const modeRef = useRef<Mode>('idle');
  modeRef.current = mode;

  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    void onSpeedProgress((p) => {
      if (dead || modeRef.current === 'idle') return;
      setMode(p.phase);
      setPhaseProgress(p.progress);
      if (p.phase === 'ping') { if (p.ping_ms != null) setLivePing(p.ping_ms); setPingProgress(p.progress); setLive(0); }
      else {
        setLive(p.mbps);
        (p.phase === 'download' ? setDown : setUp)((arr) => [...arr, p.mbps]);
      }
    }).then((u) => { if (dead) u(); else off = u; });
    return () => { dead = true; off?.(); };
  }, []);

  // Sayfadan çıkılırsa süren test durdurulur
  useEffect(() => () => { if (modeRef.current !== 'idle' && modeRef.current !== 'done' && modeRef.current !== 'error') void cancelSpeedTest(); }, []);

  const start = useCallback(async () => {
    setError(null);
    setResult(null);
    setDown([]);
    setUp([]);
    setLive(0);
    setLivePing(null);
    setPingProgress(0);
    setPhaseProgress(0);
    setMode('ping');
    modeRef.current = 'ping';
    try {
      const r = await runSpeedTest();
      setResult(r);
      setLive(r.download_mbps);
      setMode('done');
      const next = [{ t: Date.now(), d: r.download_mbps, u: r.upload_mbps, p: r.ping_ms, j: r.jitter_ms }, ...loadHistory()];
      saveHistory(next);
      setHistory(next.slice(0, 10));
    } catch (e) {
      const msg = String(e);
      if (msg === 'cancelled' || msg.endsWith('cancelled')) { setMode('idle'); modeRef.current = 'idle'; setLive(0); }
      else { setError(msg); setMode('error'); }
    }
  }, []);

  const running = mode === 'ping' || mode === 'download' || mode === 'upload';
  const phaseColor = running ? COLOR[mode as 'ping' | 'download' | 'upload'] : mode === 'done' ? COLOR.download : COLOR.idle;

  // Kadranın merkezi
  const center = (() => {
    if (mode === 'idle' || mode === 'error') {
      return (
        <button onClick={() => { void start(); }} aria-label={t('speedtest.start')}
          className="speed-go relative w-28 h-28 rounded-full text-lg font-semibold tracking-wide cursor-pointer transition-transform hover:scale-105 active:scale-95"
          style={{ background: 'rgb(var(--accent))', color: 'rgb(var(--accent-on))' }}>
          {tr ? 'BAŞLA' : 'GO'}
        </button>
      );
    }
    const isPing = mode === 'ping';
    const value = isPing ? livePing : live;
    const caption = mode === 'ping' ? 'PING' : mode === 'upload' ? (tr ? 'YÜKLEME' : 'UPLOAD') : (tr ? 'İNDİRME' : 'DOWNLOAD');
    return (
      <>
        <span className="text-[56px] leading-none font-semibold tabular tracking-tight" style={{ color: phaseColor }}>
          {value == null ? '—' : isPing ? Math.round(value) : value < 100 ? value.toFixed(1) : Math.round(value)}
        </span>
        <span className="mt-1.5 text-caption font-semibold tracking-[0.22em] text-fg-muted">{isPing ? 'ms' : 'Mbps'}</span>
        <span className="mt-0.5 text-overline tracking-[0.2em] text-fg-faint">{caption}</span>
      </>
    );
  })();

  const gaugeValue = mode === 'ping' || mode === 'idle' || mode === 'error' ? 0 : live;

  const place = result ? [result.city, result.country].filter(Boolean).join(', ') : '';
  const quality = useMemo(() => {
    if (!result) return [];
    return [
      { icon: Gamepad2, label: tr ? 'Oyun' : 'Gaming', ok: result.ping_ms < 50 && result.jitter_ms < 15, hint: tr ? `${result.ping_ms.toFixed(0)} ms ping` : `${result.ping_ms.toFixed(0)} ms ping` },
      { icon: Tv, label: tr ? '4K video' : '4K video', ok: result.download_mbps >= 25, hint: tr ? '25 Mbps gerekir' : 'needs 25 Mbps' },
      { icon: Video, label: tr ? 'Görüntülü görüşme' : 'Video calls', ok: result.upload_mbps >= 5 && result.ping_ms < 100, hint: tr ? '5 Mbps yükleme' : '5 Mbps upload' },
    ];
  }, [result, tr]);

  const stat = (key: 'ping' | 'jitter' | 'download' | 'upload', icon: React.ReactNode, label: string, value: string, unit: string, color: string) => {
    const activeNow = (key === 'ping' && mode === 'ping') || (key === 'download' && mode === 'download') || (key === 'upload' && mode === 'upload');
    const prog = key === 'ping' ? pingProgress : phaseProgress;
    return (
      <div key={key} className={cx('relative rounded-xl border bg-surface px-4 py-3 overflow-hidden transition-colors', activeNow ? 'border-line-strong' : 'border-line')}>
        <span className="flex items-center gap-1.5 text-caption text-fg-muted">{icon}{label}</span>
        <p className="mt-1 text-2xl font-semibold tabular" style={{ color: value === '—' ? undefined : color }}>
          {value}<span className="ml-1 text-sm font-medium text-fg-muted">{unit}</span>
        </p>
        {activeNow && <span aria-hidden className="absolute left-0 bottom-0 h-0.5 transition-[width] duration-200" style={{ width: `${prog * 100}%`, background: color }} />}
      </div>
    );
  };

  const pingVal = result ? result.ping_ms.toFixed(0) : livePing != null && mode !== 'idle' ? livePing.toFixed(0) : '—';
  const jitterVal = result ? result.jitter_ms.toFixed(1) : '—';
  const downVal = result ? result.download_mbps.toFixed(1) : mode === 'download' ? live.toFixed(1) : down.length && mode === 'upload' ? down[down.length - 1].toFixed(1) : '—';
  const upVal = result ? result.upload_mbps.toFixed(1) : mode === 'upload' ? live.toFixed(1) : '—';

  return (
    <Page>
      <PageHeader
        title={t('speedtest.title')}
        description={t('speedtest.desc')}
        actions={
          running ? (
            <Button size="sm" variant="secondary" icon={Square} onClick={() => { void cancelSpeedTest(); }}>{tr ? 'Durdur' : 'Stop'}</Button>
          ) : mode === 'done' ? (
            <Button size="sm" variant="primary" icon={RotateCw} onClick={() => { void start(); }}>{tr ? 'Tekrar test et' : 'Test again'}</Button>
          ) : undefined
        }
      />

      {error && (
        <Card>
          <p className="flex items-start gap-2 text-small text-danger" role="alert"><AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" aria-hidden />{error}</p>
        </Card>
      )}

      <Card padded={false}>
        <div className="pt-6 pb-5 px-4">
          <Gauge mbps={gaugeValue} color={phaseColor} running={running}>{center}</Gauge>
          <div className="mt-1 flex flex-wrap items-center justify-center gap-x-4 gap-y-1 text-caption text-fg-faint">
            <span className="inline-flex items-center gap-1.5"><Globe2 className="w-3.5 h-3.5" aria-hidden />Cloudflare{result?.colo ? ` · ${result.colo}` : ''}{place ? ` · ${tr ? 'Konumun' : 'You'}: ${place}` : ''}</span>
            {result?.isp && <span>{tr ? 'Ağ' : 'Network'}: {result.isp}</span>}
          </div>
        </div>
      </Card>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {stat('ping', <Timer className="w-4 h-4" aria-hidden />, t('speedtest.ping'), pingVal, 'ms', COLOR.ping)}
        {stat('jitter', <Activity className="w-4 h-4" aria-hidden />, t('speedtest.jitter'), jitterVal, 'ms', COLOR.ping)}
        {stat('download', <ArrowDownToLine className="w-4 h-4" aria-hidden />, t('speedtest.download'), downVal, 'Mbps', COLOR.download)}
        {stat('upload', <ArrowUpFromLine className="w-4 h-4" aria-hidden />, t('speedtest.upload'), upVal, 'Mbps', COLOR.upload)}
      </div>

      {(down.length > 0 || up.length > 0 || result) && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <SpeedChart values={down} total={DOWN_POINTS} color={COLOR.download} label={t('speedtest.download')} icon={<ArrowDownToLine className="w-4 h-4" aria-hidden />} final={result?.download_mbps ?? null} />
          <SpeedChart values={up} total={UP_POINTS} color={COLOR.upload} label={t('speedtest.upload')} icon={<ArrowUpFromLine className="w-4 h-4" aria-hidden />} final={result?.upload_mbps ?? null} />
        </div>
      )}

      {result && (
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          {quality.map((q) => (
            <div key={q.label} className="flex items-center gap-3 rounded-xl border border-line bg-surface px-4 py-3">
              <span className="w-9 h-9 rounded-lg inline-flex items-center justify-center shrink-0" style={{ background: q.ok ? 'rgb(var(--success-soft))' : 'rgb(var(--warning-soft))', color: q.ok ? 'rgb(var(--success))' : 'rgb(var(--warning))' }}>
                <q.icon className="w-4 h-4" aria-hidden />
              </span>
              <span className="min-w-0">
                <span className="block text-small font-medium text-fg">{q.label}</span>
                <span className="flex items-center gap-1 text-caption text-fg-muted">
                  {q.ok ? <Check className="w-3.5 h-3.5 text-success" aria-hidden /> : <AlertTriangle className="w-3.5 h-3.5 text-warning" aria-hidden />}
                  {q.ok ? (tr ? 'Rahat' : 'Fine') : (tr ? 'Zorlanabilir' : 'May struggle')} · {q.hint}
                </span>
              </span>
            </div>
          ))}
        </div>
      )}

      {history.length > 0 && (
        <Card>
          <div className="flex items-center justify-between">
            <h3 className="text-small font-semibold text-fg">{tr ? 'Önceki testler' : 'Previous tests'}</h3>
            <button onClick={() => { saveHistory([]); setHistory([]); }} className="inline-flex items-center gap-1 text-caption text-fg-faint hover:text-fg cursor-pointer"><Trash2 className="w-3.5 h-3.5" aria-hidden />{tr ? 'Temizle' : 'Clear'}</button>
          </div>
          <ul className="mt-2 divide-y divide-line/70">
            {history.map((h) => (
              <li key={h.t} className="flex items-center gap-4 py-2 text-small tabular">
                <span className="flex-1 text-fg-muted">{new Date(h.t).toLocaleString(tr ? 'tr-TR' : 'en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
                <span style={{ color: COLOR.download }}>↓ {h.d.toFixed(1)}</span>
                <span style={{ color: COLOR.upload }}>↑ {h.u.toFixed(1)}</span>
                <span className="w-14 text-right text-fg-muted">{h.p.toFixed(0)} ms</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <p className="text-caption text-fg-faint">{t('speedtest.note')}</p>
    </Page>
  );
};
