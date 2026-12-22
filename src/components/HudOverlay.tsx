import React, { useEffect, useState } from 'react';
import { listen, UnlistenFn } from '@tauri-apps/api/event';
import { cx } from './ui';

export interface HudStats {
  cpu: number;
  ram: number;
  disk: number;
  gpu: number | null;
  fps: number | null;
  fps_available: boolean;
  fps_needs_permission?: boolean;
}

export interface HudConfig {
  enabled: boolean;
  corner: string;
  cpu: boolean;
  ram: boolean;
  disk: boolean;
  gpu: boolean;
  fps: boolean;
  opacity: number;
  monitor?: string | null;
}

/** Şeffaf, tıklanabilir olmayan, hep en üstte duran mini istatistik overlay'i. */
export const HudOverlay: React.FC = () => {
  const [stats, setStats] = useState<HudStats | null>(null);
  const [cfg, setCfg] = useState<HudConfig | null>(null);

  useEffect(() => {
    document.documentElement.classList.add('hud-mode');
    let unlisten: UnlistenFn | undefined;
    listen<HudStats>('hud-stats', (event) => setStats(event.payload)).then((u) => { unlisten = u; });
    listen<HudConfig>('hud-config', (event) => setCfg(event.payload)).then((_) => {});
    // Fetch initial config to know which metrics to show and the opacity
    import('../api').then(({ hudGetConfig }) => hudGetConfig().then(setCfg).catch(() => {}));
    return () => { if (unlisten) unlisten(); document.documentElement.classList.remove('hud-mode'); };
  }, []);

  if (!cfg || !cfg.enabled) return null;

  const show = (key: 'cpu' | 'ram' | 'disk' | 'gpu' | 'fps') =>
    ({ cpu: cfg.cpu, ram: cfg.ram, disk: cfg.disk, gpu: cfg.gpu, fps: cfg.fps })[key];

  const chips: React.ReactNode[] = [];
  if (show('cpu')) chips.push(
    <span key="cpu" className="tabular text-accent" title="CPU">CPU <b>{Math.round(stats?.cpu ?? 0)}%</b></span>
  );
  if (show('ram')) chips.push(
    <span key="ram" className="tabular text-accent-2" title="RAM">RAM <b>{Math.round(stats?.ram ?? 0)}%</b></span>
  );
  if (show('disk')) chips.push(
    <span key="disk" className="tabular text-warning" title="Disk — active time (Task Manager)">DSK <b>{Math.round(stats?.disk ?? 0)}%</b></span>
  );
  if (show('gpu')) chips.push(
    <span key="gpu" className="tabular text-success" title="GPU">GPU <b>{stats?.gpu != null ? Math.round(stats.gpu) : '—'}%</b></span>
  );
  if (show('fps')) chips.push(
    <span key="fps" className="tabular text-fg" title="FPS">FPS <b>{stats?.fps != null ? Math.round(stats.fps) : '—'}</b></span>
  );

  if (chips.length === 0) return null;

  return (
    <div
      className={cx(
        'h-9 px-3 flex items-center gap-2.5 rounded-md border border-line bg-canvas/85 backdrop-blur-md shadow-overlay',
        'text-[11px] font-medium select-none'
      )}
      style={{ opacity: cfg.opacity / 100 }}
    >
      {chips}
    </div>
  );
};
