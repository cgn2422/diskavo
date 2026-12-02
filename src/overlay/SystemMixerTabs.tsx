import { useCallback, useEffect, useRef, useState } from 'react';
import { VolumeX, Volume2 } from 'lucide-react';
import {
  mixerList, mixerSetMute, mixerSetVolume, sysGameModeDisable, sysGameModeEnable, sysGameModeStatus, sysSnapshot,
} from '../api';
import type { MixerApp, SysDiagnosis, SysSnapshot } from '../api';
import { cx } from '../components/ui';

type Lang = 'tr' | 'en';
const L = (lang: Lang, tr: string, en: string) => (lang === 'en' ? en : tr);

/** Oyun Modu durumu: panel ve komut paleti aynı durumu paylaşır. */
export function useGameMode(lang: Lang, flash: (m: string) => void) {
  const [on, setOn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [power, setPower] = useState(false);

  useEffect(() => { void sysGameModeStatus().then(setOn).catch(() => {}); }, []);

  const toggle = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    try {
      if (on) {
        const n = await sysGameModeDisable();
        setOn(false);
        flash(L(lang, `Oyun Modu kapandı · ${n} uygulama eski önceliğine döndü`, `Game Mode off · ${n} processes restored`));
      } else {
        const r = await sysGameModeEnable([], power);
        setOn(r.throttled_procs > 0 || r.power_plan_switched);
        flash(r.throttled_apps > 0
          ? L(lang, `Oyun Modu açık · ${r.throttled_apps} arka plan uygulamasının önceliği düşürüldü`, `Game Mode on · ${r.throttled_apps} background apps lowered`)
          : L(lang, 'Oyun Modu: düşürülecek ağır uygulama yok', 'Game Mode: no heavy background apps to lower'));
      }
    } catch (e) {
      flash(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }, [busy, on, power, lang, flash]);

  return { on, busy, power, setPower, toggle };
}

export type GameModeCtl = ReturnType<typeof useGameMode>;

function diagText(d: SysDiagnosis, lang: Lang): string {
  const [name, a, b] = d.detail.split('|');
  if (d.kind === 'cpu') {
    return name
      ? L(lang, `İşlemci %${b} dolu. En büyük pay: ${name} (%${a}).`, `CPU is ${b}% busy. Biggest share: ${name} (${a}%).`)
      : L(lang, `İşlemci %${b} dolu ama tek bir uygulama baskın değil.`, `CPU is ${b}% busy, no single app dominates.`);
  }
  if (d.kind === 'ram') return L(lang, `Bellek %${b} dolu. En çok kullanan: ${name} (${a} MB).`, `Memory is ${b}% full. Biggest user: ${name} (${a} MB).`);
  return L(lang, `Disk çok meşgul: ${name} (~${a} MB okuma/yazma).`, `Disk is busy: ${name} (~${a} MB read/write).`);
}

export function GameStatus({ lang, active, game }: { lang: Lang; active: boolean; game: GameModeCtl }) {
  const [snap, setSnap] = useState<SysSnapshot | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try { const s = await sysSnapshot(); if (alive.current) setSnap(s); } catch { /* sonraki turda yeniden dener */ }
  }, []);

  // Yalnızca sekme açık ve panel görünürken yokla
  useEffect(() => {
    alive.current = true;
    if (!active) return () => { alive.current = false; };
    void load();
    const id = window.setInterval(() => void load(), 3000);
    return () => { alive.current = false; window.clearInterval(id); };
  }, [active, load]);

  const memPct = snap && snap.mem_total > 0 ? Math.round((snap.mem_used / snap.mem_total) * 100) : 0;

  return (
    <div>
      <div className="flex items-center gap-3">
        <div className="flex-1 min-w-0">
          <div className="text-body font-medium text-fg">{L(lang, 'Oyun Modu', 'Game Mode')}</div>
          <div className="text-caption text-fg-muted">{game.on
            ? L(lang, 'Arka plan uygulamaları yavaşlatıldı. Hiçbiri kapatılmadı.', 'Background apps are slowed down. None were closed.')
            : L(lang, 'Arka plandakileri yavaşlatır, oyuna yer açar.', 'Slows what runs in the background to make room for your game.')}</div>
        </div>
        <button onClick={() => void game.toggle()} disabled={game.busy}
          className={cx('h-8 px-3 rounded-md text-small shrink-0 disabled:opacity-60 cursor-pointer', game.on ? 'bg-accent-soft text-accent hover:bg-hover' : 'border border-line text-fg hover:bg-hover')}>
          {game.busy ? '…' : game.on ? L(lang, 'Kapat', 'Turn off') : L(lang, 'Aç', 'Turn on')}
        </button>
      </div>
      {!game.on && (
        <label className="mt-2 flex items-center gap-2 text-caption text-fg-faint cursor-pointer select-none">
          <input type="checkbox" checked={game.power} onChange={(e) => game.setPower(e.target.checked)} />
          {L(lang, 'Yüksek performans güç planını da kullan', 'Also use the high performance power plan')}
        </label>
      )}
      <p className="mt-3 text-small text-fg">
        {!snap ? L(lang, 'Bakıyorum…', 'Checking…')
          : snap.diagnosis.length === 0 ? L(lang, 'Şu an her şey yolunda görünüyor.', 'Everything looks fine right now.')
          : diagText(snap.diagnosis[0], lang)}
      </p>
      {snap && <p className="mt-0.5 text-caption text-fg-faint tabular-nums">{L(lang, 'İşlemci', 'CPU')} %{snap.cpu_percent.toFixed(0)} · {L(lang, 'Bellek', 'Memory')} %{memPct}</p>}
    </div>
  );
}

export function MixerTab({ lang, active, flash }: { lang: Lang; active: boolean; flash: (m: string) => void }) {
  const [apps, setApps] = useState<MixerApp[] | null>(null);
  const dragging = useRef<string | null>(null);
  const alive = useRef(true);

  const load = useCallback(async () => {
    try {
      const a = await mixerList();
      if (!alive.current) return;
      // Kaydırıcı sürüklenirken o satırın değerini ezme
      setApps((prev) => a.filter((x) => !x.system_sounds).map((n) => (dragging.current === n.key ? { ...n, volume: prev?.find((p) => p.key === n.key)?.volume ?? n.volume } : n)));
    } catch { /* sonraki turda yeniden dener */ }
  }, []);

  useEffect(() => {
    alive.current = true;
    if (!active) return () => { alive.current = false; };
    void load();
    const id = window.setInterval(() => void load(), 2000);
    return () => { alive.current = false; window.clearInterval(id); };
  }, [active, load]);

  const fail = () => flash(L(lang, 'Ses ayarlanamadı', 'Could not change volume'));
  const setVol = (key: string, v: number) => {
    setApps((a) => a?.map((x) => (x.key === key ? { ...x, volume: v, muted: false } : x)) ?? a);
    void mixerSetVolume(key, v).catch(fail);
    void mixerSetMute(key, false).catch(() => {});
  };
  const toggleMute = (a: MixerApp) => {
    setApps((l) => l?.map((x) => (x.key === a.key ? { ...x, muted: !a.muted } : x)) ?? l);
    void mixerSetMute(a.key, !a.muted).catch(fail);
  };

  return (
    <div className="pt-1 max-h-52 overflow-y-auto">
      {apps && apps.length === 0 && (
        <p className="py-6 text-center text-small text-fg-muted">{L(lang, 'Şu an ses çıkaran uygulama yok.', 'No app is playing sound right now.')}</p>
      )}
      <ul className="divide-y divide-line/70">
        {apps?.map((a) => (
          <li key={a.key} className="py-2.5">
            <div className="flex items-center gap-2">
              <button onClick={() => toggleMute(a)} aria-label={a.muted ? L(lang, 'Sesi aç', 'Unmute') : L(lang, 'Sessize al', 'Mute')}
                className={cx('shrink-0 hover:text-fg', a.muted ? 'text-fg-faint' : 'text-fg-muted')}>
                {a.muted ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <span className="flex-1 min-w-0 truncate text-small text-fg">{a.name}</span>
              <span className="text-caption tabular-nums text-fg-faint">{a.muted ? L(lang, 'sessiz', 'muted') : `${a.volume}`}</span>
            </div>
            <input type="range" min={0} max={100} value={a.volume}
              aria-label={`${a.name} ${L(lang, 'ses düzeyi', 'volume')}`}
              onPointerDown={() => { dragging.current = a.key; }} onPointerUp={() => { dragging.current = null; }}
              onChange={(e) => setVol(a.key, Number(e.target.value))}
              className="mt-1.5 w-full accent-accent h-4" />
          </li>
        ))}
      </ul>
    </div>
  );
}
