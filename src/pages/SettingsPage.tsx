import React, { useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { Monitor, Sun, Moon, Lock, Archive, Ban, Info, LucideIcon, Globe, Bell } from 'lucide-react';
import { Card, Page, PageHeader, Select, Button, Switch, cx } from '../components/ui';
import { ThemePreference, getThemePreference, setThemePreference } from '../theme';
import { useI18n, Lang } from '../i18n';
import { loadPrefs, savePrefs, Prefs } from '../store';
import { setExplorerIntegration, explorerIntegrationStatus, hudGetConfig, hudSetConfig, hudListMonitors, HudConfig, HudMonitorInfo, presentmonAvailable, installPresentmon, hudFpsNeedsPermission, grantFpsPermission, relaunchElevated, getAutostart, setAutostart } from '../api';

const Row: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <div className="grid grid-cols-[200px_1fr] gap-6 py-3 border-b border-line last:border-0">
    <dt className="text-small text-fg-muted">{label}</dt>
    <dd className="text-small text-fg min-w-0">{children}</dd>
  </div>
);

const Mono: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <span className="font-mono text-caption text-fg selectable break-all">{children}</span>
);

export const SettingsPage: React.FC = () => {
  const [theme, setTheme] = useState<ThemePreference>(getThemePreference());
  const { lang, setLang, t } = useI18n();
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs());
  const [explorerOn, setExplorerOn] = useState(false);
  const [explorerMsg, setExplorerMsg] = useState<string | null>(null);
  const [hud, setHudState] = useState<HudConfig>({ enabled: false, corner: 'tr', cpu: true, ram: true, disk: true, gpu: true, fps: false, opacity: 80, monitor: null });
  const [hudMonitors, setHudMonitors] = useState<HudMonitorInfo[]>([]);
  const [hudError, setHudError] = useState<string | null>(null);
  const [presentmon, setPresentmon] = useState<boolean | null>(null);
  const [installing, setInstalling] = useState(false);
  const [pmMsg, setPmMsg] = useState('');
  const [fpsNeedsPerm, setFpsNeedsPerm] = useState(false);
  const [grantingPerm, setGrantingPerm] = useState(false);
  const [permMsg, setPermMsg] = useState('');
  const [autostart, setAutostartState] = useState(false);

  useEffect(() => {
    void explorerIntegrationStatus().then(setExplorerOn).catch(() => {});
    hudGetConfig().then(setHudState).catch(() => {});
    hudListMonitors().then(setHudMonitors).catch(() => {});
    getAutostart().then(setAutostartState).catch(() => {});
    presentmonAvailable().then(setPresentmon).catch(() => setPresentmon(null));
    hudFpsNeedsPermission().then(setFpsNeedsPerm).catch(() => {});
    let un: (() => void) | undefined;
    let disposed = false;
    void listen<{ fps_needs_permission?: boolean }>('hud-stats', (e) => {
      if (typeof e.payload?.fps_needs_permission === 'boolean') {
        setFpsNeedsPerm(e.payload.fps_needs_permission);
      }
    }).then((fn) => { if (disposed) fn(); else un = fn; }).catch(() => {});
    return () => { disposed = true; un?.(); };
  }, []);

  const setHud = (updater: (h: HudConfig) => HudConfig) => {
    setHudState((prev) => {
      const next = updater(prev);
      setHudError(null);
      void hudSetConfig(next).catch((e) => setHudError(String(e)));
      return next;
    });
  };

  const toggleAutostart = async () => {
    const next = !autostart;
    setAutostartState(next);
    try {
      const applied = await setAutostart(next);
      setAutostartState(applied);
    } catch {
      setAutostartState(!next);
    }
  };

  const toggleExplorer = async () => {
    setExplorerMsg(null);
    try {
      const next = await setExplorerIntegration(!explorerOn);
      setExplorerOn(next);
      setExplorerMsg(t(next ? 'settings.explorer.on' : 'settings.explorer.off'));
    } catch (e: any) {
      setExplorerMsg(String(e));
    }
  };

  const themeOptions: Array<{ value: ThemePreference; label: string; icon: LucideIcon }> = [
    { value: 'system', label: t('settings.theme.system'), icon: Monitor },
    { value: 'light', label: t('settings.theme.light'), icon: Sun },
    { value: 'dark', label: t('settings.theme.dark'), icon: Moon },
  ];

  const chooseTheme = (v: ThemePreference) => { setTheme(v); setThemePreference(v); };
  const updateReminder = (days: number) => { const n = { ...prefs, scanReminderDays: days }; setPrefs(n); savePrefs(n); };
  const updatePrefs = (patch: Partial<Prefs>) => { const n = { ...prefs, ...patch }; setPrefs(n); savePrefs(n); };

  return (
    <Page>
      <PageHeader title={t('settings.title')} description={t('settings.desc')} />

      <Card title={t('settings.language')} description={t('settings.language.desc')}>
        <div className="flex items-center gap-3 max-w-sm">
          <Globe className="w-4 h-4 text-fg-faint" />
          <Select
            aria-label={t('settings.language')}
            value={lang}
            onChange={(e) => setLang(e.target.value as Lang)}
            options={[{ value: 'tr', label: 'Türkçe' }, { value: 'en', label: 'English' }]}
          />
        </div>
        <p className="mt-2 text-caption text-fg-faint">{t('settings.language.note')}</p>
      </Card>

      <Card title={t('settings.reminder')} description={t('settings.reminder.desc')}>
        <div className="flex items-center gap-3 max-w-sm">
          <Bell className="w-4 h-4 text-fg-faint" />
          <Select
            aria-label={t('settings.reminder')}
            value={String(prefs.scanReminderDays)}
            onChange={(e) => updateReminder(Number(e.target.value))}
            options={[
              { value: '0', label: t('settings.reminder.off') },
              { value: '7', label: t('settings.reminder.7') },
              { value: '14', label: t('settings.reminder.14') },
              { value: '30', label: t('settings.reminder.30') },
            ]}
          />
        </div>
      </Card>

      <Card title={t('settings.weekly.title')} description={t('settings.weekly.desc')}>
        <div className="flex items-center gap-3">
          <Switch
            checked={!!prefs.autoWeeklyScan}
            onChange={() => updatePrefs({ autoWeeklyScan: !prefs.autoWeeklyScan })}
            label={t('settings.weekly.label')}
          />
          <div>
            <p className="text-small text-fg">{t('settings.weekly.label')}</p>
            <p className="text-caption text-fg-faint">
              {prefs.lastAutoScanAt
                ? t('settings.weekly.last').replace('{date}', new Date(prefs.lastAutoScanAt).toLocaleDateString(lang === 'tr' ? 'tr-TR' : 'en-GB'))
                : t('settings.weekly.never')}
            </p>
          </div>
        </div>
      </Card>

      <Card title={t('settings.autopilot.title')} description={t('settings.autopilot.desc')}>
        <div className="flex items-center gap-3">
          <Switch
            checked={!!prefs.autoPilot}
            onChange={() => updatePrefs({ autoPilot: !prefs.autoPilot })}
            label={t('settings.autopilot.label')}
          />
          <div>
            <p className="text-small text-fg">{t('settings.autopilot.label')}</p>
            <p className="text-caption text-fg-faint">{t('settings.autopilot.hint')}</p>
          </div>
        </div>
      </Card>

      <Card title={t('settings.explorer.title')} description={t('settings.explorer.desc')}>
        <div className="flex items-center gap-3">
          <Switch checked={explorerOn} onChange={() => void toggleExplorer()} label={t('settings.explorer.label')} />
          <div>
            <p className="text-small text-fg">{t('settings.explorer.label')}</p>
            <p className="text-caption text-fg-faint">{explorerMsg || t('settings.explorer.hint')}</p>
          </div>
        </div>
      </Card>

      <Card title={t('settings.autostart.title')} description={t('settings.autostart.desc')}>
        <div className="flex items-center gap-3">
          <Switch checked={autostart} onChange={() => void toggleAutostart()} label={t('settings.autostart.label')} />
          <div>
            <p className="text-small text-fg">{t('settings.autostart.label')}</p>
            <p className="text-caption text-fg-faint">{t('settings.autostart.hint')}</p>
          </div>
        </div>
      </Card>

      <Card title={t('settings.tray.title')} description={t('settings.tray.desc')}>
        <ul className="space-y-1.5 text-small text-fg-muted">
          <li>• {t('settings.tray.1')}</li>
          <li>• {t('settings.tray.2')}</li>
          <li>• {t('settings.tray.3')}</li>
        </ul>
      </Card>

      <Card title={t('settings.appearance')} description={t('settings.appearance.desc')}>
        <div role="radiogroup" aria-label={t('settings.appearance')} className="grid grid-cols-3 gap-3 max-w-md">
          {themeOptions.map((o) => {
            const Icon = o.icon;
            const active = theme === o.value;
            return (
              <button
                key={o.value}
                role="radio"
                aria-checked={active}
                onClick={() => chooseTheme(o.value)}
                className={cx(
                  'flex flex-col items-center gap-2 py-4 rounded-md border transition-colors duration-150',
                  active ? 'border-accent bg-accent-soft/60 ring-1 ring-accent text-fg' : 'border-line text-fg-muted hover:border-line-strong hover:bg-subtle/70'
                )}
              >
                <Icon className={cx('w-5 h-5', active ? 'text-accent' : 'text-fg-faint')} aria-hidden />
                <span className="text-small font-medium">{o.label}</span>
              </button>
            );
          })}
        </div>
      </Card>

      <Card title={t('settings.hud.title')} description={t('settings.hud.desc')}>
        <div className="space-y-3">
          <div className="flex items-center justify-between gap-3">
            <span className="text-small text-fg">{t('settings.hud.enable')}</span>
            <Switch checked={hud.enabled} onChange={() => setHud((h) => ({ ...h, enabled: !h.enabled }))} label={t('settings.hud.enable')} />
          </div>
          {hudError && <p className="text-caption text-danger break-all" role="alert">{hudError}</p>}
          {hud.enabled && (
            <>
              {hudMonitors.length > 1 && (
                <div>
                  <p className="text-caption font-medium text-fg-faint uppercase tracking-wide mb-1.5">{t('settings.hud.monitor')}</p>
                  <Select
                    aria-label={t('settings.hud.monitor')}
                    value={hud.monitor ?? ''}
                    onChange={(e) => setHud((h) => ({ ...h, monitor: e.target.value || null }))}
                    className="max-w-md"
                    options={[
                      { value: '', label: t('settings.hud.monitor.primary') },
                      ...hudMonitors.map((m) => ({ value: m.id, label: m.label })),
                    ]}
                  />
                </div>
              )}
              <div>
                <p className="text-caption font-medium text-fg-faint uppercase tracking-wide mb-1.5">{t('settings.hud.corner')}</p>
                <div className="grid grid-cols-4 gap-1.5 max-w-md">
                  {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
                    <button
                      key={c}
                      onClick={() => setHud((h) => ({ ...h, corner: c }))}
                      className={cx('h-9 rounded-md border text-caption font-medium transition-colors', hud.corner === c ? 'border-accent bg-accent-soft/50 text-accent' : 'border-line text-fg-muted hover:bg-hover')}
                      aria-pressed={hud.corner === c}
                    >
                      {t(`settings.hud.corner.${c}`)}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <p className="text-caption font-medium text-fg-faint uppercase tracking-wide mb-1.5">{t('settings.hud.metrics')}</p>
                <div className="flex flex-wrap gap-1.5">
                  {(['cpu', 'ram', 'disk', 'gpu', 'fps'] as const).map((m) => {
                    const on = hud[m];
                    return (
                      <button
                        key={m}
                        onClick={() => setHud((h) => ({ ...h, [m]: !h[m] }))}
                        className={cx('px-2.5 py-1.5 rounded-md border text-caption font-medium transition-colors', on ? 'border-accent bg-accent-soft/50 text-accent' : 'border-line text-fg-muted hover:bg-hover')}
                        aria-pressed={on}
                      >
                        {t(`settings.hud.metric.${m}`)}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div>
                <p className="text-caption font-medium text-fg-faint uppercase tracking-wide mb-1.5">{t('settings.hud.opacity')}</p>
                <input
                  type="range"
                  min={20}
                  max={100}
                  value={hud.opacity}
                  onChange={(e) => setHud((h) => ({ ...h, opacity: Number(e.target.value) }))}
                  aria-label={t('settings.hud.opacity')}
                  className="w-full max-w-xs accent-accent"
                />
              </div>
              {hud.fps && (
                <div className="space-y-2">
                  <p className="text-caption text-fg-faint">{t('settings.hud.fpsNote')}</p>
                  {presentmon === false && (
                    <div className="flex items-center gap-2">
                      <Button size="sm" variant="secondary" loading={installing} onClick={async () => {
                        setInstalling(true); setPmMsg('');
                        try {
                          await installPresentmon();
                          setPresentmon(true);
                          setPmMsg(t('settings.hud.pmInstalled'));
                        } catch (e: any) {
                          setPmMsg(String(e?.message ?? e));
                        } finally {
                          setInstalling(false);
                        }
                      }}>{t('settings.hud.installPm')}</Button>
                      {pmMsg && <span className="text-caption text-fg-faint max-w-md">{pmMsg}</span>}
                    </div>
                  )}
                  {presentmon === true && (
                    <div className="space-y-2">
                      <p className="text-caption text-success">{t('settings.hud.pmInstalled')}</p>
                      {fpsNeedsPerm && (
                        <div className="rounded-md border border-warning/40 bg-warning/10 p-2.5 space-y-2">
                          <p className="text-caption text-fg">{t('settings.hud.fpsPermWarn')}</p>
                          <div className="flex flex-wrap items-center gap-2">
                            <Button size="sm" variant="secondary" loading={grantingPerm} onClick={async () => {
                              setGrantingPerm(true); setPermMsg('');
                              try {
                                await grantFpsPermission();
                                setPermMsg(t('settings.hud.fpsPermGranted'));
                              } catch (e: any) {
                                setPermMsg(String(e?.message ?? e));
                              } finally {
                                setGrantingPerm(false);
                              }
                            }}>{t('settings.hud.grantFpsPerm')}</Button>
                            <Button size="sm" variant="primary" onClick={async () => {
                              setPermMsg('');
                              try {
                                await relaunchElevated();
                              } catch (e: any) {
                                setPermMsg(String(e?.message ?? e));
                              }
                            }}>{t('settings.hud.restartAdmin')}</Button>
                            {permMsg && <span className="text-caption text-fg-muted">{permMsg}</span>}
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      <Card title={t('settings.data.title')}>
        <dl>
          <Row label={t('settings.data.quarantine')}>
            <Mono>%LOCALAPPDATA%\DiskavoData\Quarantine</Mono>
          </Row>
          <Row label={t('settings.data.db')}>
            <Mono>%LOCALAPPDATA%\DiskavoData\diskavo.db</Mono>
          </Row>
          <Row label={t('settings.data.startup')}>
            <Mono>%LOCALAPPDATA%\DiskavoData\StartupBackup</Mono>
          </Row>
          <Row label={t('settings.data.network')}>{t('settings.data.networkDesc')}</Row>
        </dl>
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <Card title={<span className="flex items-center gap-2"><Lock className="w-4 h-4 text-fg-faint" aria-hidden />{t('settings.protected.title')}</span>}>
          <p className="text-small text-fg-muted">{t('settings.protected.desc')}</p>
          <ul className="mt-3 space-y-1.5 text-small text-fg">
            <li>{t('settings.protected.1')}</li>
            <li>{t('settings.protected.2')}</li>
            <li>{t('settings.protected.3')}</li>
            <li>{t('settings.protected.4')}</li>
            <li>{t('settings.protected.5')}</li>
          </ul>
        </Card>

        <Card title={<span className="flex items-center gap-2"><Archive className="w-4 h-4 text-fg-faint" aria-hidden />{t('settings.quarantine.title')}</span>}>
          <ul className="space-y-1.5 text-small text-fg">
            <li>{t('settings.quarantine.1')}</li>
            <li>{t('settings.quarantine.2')}</li>
            <li>{t('settings.quarantine.3')}</li>
            <li>{t('settings.quarantine.4')}</li>
            <li>{t('settings.quarantine.5')}</li>
          </ul>
        </Card>
      </div>

      <Card title={<span className="flex items-center gap-2"><Ban className="w-4 h-4 text-fg-faint" aria-hidden />{t('settings.absent.title')}</span>}>
        <p className="text-small text-fg-muted max-w-3xl">{t('settings.absent.desc')}</p>
      </Card>

      <p className="flex items-center gap-2 text-caption text-fg-faint">
        <Info className="w-3.5 h-3.5" aria-hidden />
        {t('settings.footer')}
      </p>
    </Page>
  );
};
