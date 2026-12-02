import React, { useEffect, useState } from 'react';
import {
  ShieldCheck,
  HardDrive,
  FolderOpen,
  ArrowRight,
  ArrowLeft,
  Sparkles,
  X,
  Check,
  Lock,
  FileType2,
  MessageCircle,
  Gauge,
} from 'lucide-react';
import { Button, Checkbox, UsageBar, cx } from './ui';
import { formatBytes } from '../api';
import type { DriveInfo } from '../types';
import type { NavTab } from './Sidebar';
import { useI18n } from '../i18n';

interface Props {
  open: boolean;
  drives: DriveInfo[];
  onClose: (completed: boolean) => void;
  onStartScan: (path: string) => void;
  onPickFolder: () => Promise<string | void>;
  onNavigate: (tab: NavTab) => void;
}

const STEP_COUNT = 4;

/**
 * Diskavo setup wizard.
 *
 * Custom design: a brand rail on the left (who we are + trust promises), on the right
 * four steps (welcome → location → safety pledge → summary).
 * Nothing runs automatically; everything except "Start analysis" is navigation.
 */
export const OnboardingWizard: React.FC<Props> = ({ open, drives, onClose, onStartScan, onPickFolder, onNavigate }) => {
  const { t } = useI18n();
  const [step, setStep] = useState(0);
  const [path, setPath] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);

  // Sihirbaz yalnızca açıldığında başa döner; sürücü listesi arka planda
  // yenilendiğinde adım korunur (aksi hâlde kullanıcı her yenilemede 1. adıma düşer).
  useEffect(() => {
    if (!open) return;
    setStep(0);
    setConfirmed(false);
  }, [open]);

  // Konum seçilmediyse en dolu sürücüyü öner: kullanıcı en çok orada yer arıyor.
  useEffect(() => {
    if (!open) return;
    setPath((prev) => {
      if (prev) return prev;
      const tightest = drives
        .filter((d) => d.total_bytes > 0)
        .sort((a, b) => a.available_bytes / a.total_bytes - b.available_bytes / b.total_bytes)[0];
      return tightest?.mount_point ?? drives[0]?.mount_point ?? '';
    });
  }, [open, drives]);

  // Klavye: Esc kapatır, Enter ilerletir (form alanlarında değilken).
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose(false);
      }
      if (e.key === 'Enter') {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        e.preventDefault();
        advance();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  if (!open) return null;

  const canAdvance = step !== 1 || Boolean(path);
  const isLast = step === STEP_COUNT - 1;

  const advance = () => {
    if (step === 2 && !confirmed) return;
    if (step === 1 && !path) return;
    setStep((s) => Math.min(STEP_COUNT - 1, s + 1));
  };

  const start = () => {
    if (!path) return;
    onStartScan(path);
    onClose(true);
  };

  const features = [
    { icon: Gauge, title: t('onboard.v2.feat1.title'), desc: t('onboard.v2.feat1.desc') },
    { icon: ShieldCheck, title: t('onboard.v2.feat2.title'), desc: t('onboard.v2.feat2.desc') },
    { icon: FileType2, title: t('onboard.v2.feat3.title'), desc: t('onboard.v2.feat3.desc') },
    { icon: MessageCircle, title: t('onboard.v2.feat4.title'), desc: t('onboard.v2.feat4.desc') },
  ];

  const safety = [
    { icon: Lock, title: t('onboard.v2.safety1.title'), desc: t('onboard.v2.safety1.desc') },
    { icon: ShieldCheck, title: t('onboard.v2.safety2.title'), desc: t('onboard.v2.safety2.desc') },
    { icon: Check, title: t('onboard.v2.safety3.title'), desc: t('onboard.v2.safety3.desc') },
  ];

  const stepTitles = [
    t('onboard.v2.step1.title'),
    t('onboard.v2.step2.title'),
    t('onboard.v2.step3.title'),
    t('onboard.v2.step4.title'),
  ];
  const stepDescs = [
    t('onboard.v2.step1.desc'),
    t('onboard.v2.step2.desc'),
    t('onboard.v2.step3.desc'),
    t('onboard.v2.step4.desc'),
  ];

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/45 p-4 backdrop-blur-[3px]">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="onboarding-title"
        className="w-full max-w-[880px] overflow-hidden rounded-lg border border-line bg-surface shadow-overlay animate-pop-in"
      >
        <div className="grid grid-cols-1 md:grid-cols-[252px_1fr]">
          {/* Left brand rail */}
          <aside className="relative flex flex-col gap-5 bg-accent px-6 py-6 text-accent-on">
            <button
              onClick={() => onClose(false)}
              aria-label={t('onboard.skip')}
              className="absolute right-3 top-3 rounded-md p-1 text-accent-on/70 transition-colors hover:bg-accent-on/15 hover:text-accent-on"
            >
              <X className="h-4 w-4" />
            </button>

            <div className="flex items-center gap-3 pr-6">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-accent-on/25 bg-accent-on/15">
                <ShieldCheck className="h-5 w-5" aria-hidden />
              </span>
              <div className="min-w-0">
                <p className="text-heading font-semibold leading-tight tracking-tight">Diskavo</p>
                <p className="text-overline uppercase opacity-70">{t('onboard.v2.badge')}</p>
              </div>
            </div>

            <p className="text-small leading-relaxed opacity-85">{t('onboard.v2.rail.tagline')}</p>

            <ul className="flex flex-wrap gap-1.5">
              {[t('onboard.v2.rail.chip1'), t('onboard.v2.rail.chip2'), t('onboard.v2.rail.chip3')].map((chip) => (
                <li
                  key={chip}
                  className="inline-flex items-center gap-1 rounded-full border border-accent-on/20 bg-accent-on/10 px-2 py-0.5 text-caption font-medium"
                >
                  <Check className="h-3 w-3" aria-hidden strokeWidth={3} />
                  {chip}
                </li>
              ))}
            </ul>

            <div className="mt-auto space-y-1 border-t border-accent-on/20 pt-4 text-caption opacity-75">
              <p className="font-mono">{t('onboard.v2.rail.version')}</p>
              <p className="leading-relaxed">{t('onboard.v2.rail.hint')}</p>
            </div>
          </aside>

          {/* Right content */}
          <section className="flex min-h-[440px] flex-col bg-surface px-7 py-6">
            <div className="flex items-center justify-between gap-3">
              <span className="text-overline uppercase text-fg-faint">
                {t('onboard.v2.step').replace('{n}', String(step + 1)).replace('{total}', String(STEP_COUNT))}
              </span>
              <div className="flex items-center gap-1" aria-hidden>
                {Array.from({ length: STEP_COUNT }).map((_, i) => (
                  <span
                    key={i}
                    className={cx('h-1 w-6 rounded-full transition-colors', i <= step ? 'bg-accent' : 'bg-subtle')}
                  />
                ))}
              </div>
            </div>

            <div key={step} className="mt-3 flex-1 animate-slide-up">
              <h2 id="onboarding-title" className="text-title font-semibold text-fg">
                {stepTitles[step]}
              </h2>
              <p className="mt-1 max-w-[52ch] text-small leading-relaxed text-fg-muted">{stepDescs[step]}</p>

              {step === 0 && (
                <div className="mt-5 grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                  {features.map(({ icon: Icon, title, desc }) => (
                    <div key={title} className="rounded-md border border-line bg-canvas/60 p-3">
                      <span className="mb-2 inline-flex h-7 w-7 items-center justify-center rounded-md bg-accent-soft text-accent">
                        <Icon className="h-4 w-4" aria-hidden />
                      </span>
                      <p className="text-small font-medium text-fg">{title}</p>
                      <p className="mt-0.5 text-caption leading-relaxed text-fg-muted">{desc}</p>
                    </div>
                  ))}
                </div>
              )}

              {step === 1 && (
                <div className="mt-5 space-y-3">
                  <p className="text-overline uppercase text-fg-faint">{t('onboard.v2.pick.drive')}</p>
                  <div className="space-y-2">
                    {drives.map((d) => {
                      const used = d.total_bytes > 0 ? d.used_bytes / d.total_bytes : 0;
                      const active = path === d.mount_point;
                      const tightest =
                        drives.filter((x) => x.total_bytes > 0).length > 1 &&
                        d.total_bytes > 0 &&
                        drives
                          .filter((x) => x.total_bytes > 0)
                          .every((x) => x.available_bytes / x.total_bytes >= d.available_bytes / d.total_bytes);
                      return (
                        <button
                          key={d.mount_point}
                          onClick={() => setPath(d.mount_point)}
                          aria-pressed={active}
                          className={cx(
                            'w-full rounded-md border px-3.5 py-2.5 text-left transition-colors',
                            active
                              ? 'border-accent bg-accent-soft/60 ring-1 ring-accent/20'
                              : 'border-line hover:border-line-strong hover:bg-subtle/60'
                          )}
                        >
                          <div className="flex items-center gap-2">
                            <span
                              className={cx(
                                'flex h-7 w-7 shrink-0 items-center justify-center rounded-md',
                                active ? 'bg-accent text-accent-on' : 'bg-subtle text-fg-muted'
                              )}
                            >
                              {active ? <Check className="h-4 w-4" aria-hidden strokeWidth={3} /> : <HardDrive className="h-4 w-4" aria-hidden />}
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="flex items-baseline justify-between gap-2">
                                <span className="truncate text-small font-medium text-fg">{d.name}</span>
                                <span className="shrink-0 text-caption tabular text-fg-muted">
                                  {formatBytes(d.available_bytes)} {t('onboard.pick.free')}
                                </span>
                              </span>
                              <UsageBar value={used} className="mt-1.5" label={`${d.name} ${Math.round(used * 100)}%`} />
                            </span>
                            {tightest && (
                              <span className="shrink-0 rounded-full bg-warning-soft px-2 py-0.5 text-overline uppercase text-warning">
                                {Math.round(used * 100)}%
                              </span>
                            )}
                          </div>
                        </button>
                      );
                    })}
                  </div>

                  <div className="flex flex-wrap items-center gap-2 rounded-md border border-dashed border-line-strong bg-canvas/50 px-3 py-2.5">
                    <Button
                      variant="secondary"
                      size="sm"
                      icon={FolderOpen}
                      loading={pickingFolder}
                      onClick={async () => {
                        setPickingFolder(true);
                        try {
                          const picked = await onPickFolder();
                          if (picked) setPath(picked);
                        } finally {
                          setPickingFolder(false);
                        }
                      }}
                    >
                      {t('onboard.v2.pick.folder')}
                    </Button>
                    <span className="min-w-0 flex-1 truncate font-mono text-caption text-fg-muted" title={path}>
                      {path || t('onboard.v2.pick.none')}
                    </span>
                  </div>
                </div>
              )}

              {step === 2 && (
                <div className="mt-5 space-y-2">
                  {safety.map(({ icon: Icon, title, desc }) => (
                    <div key={title} className="flex items-start gap-3 rounded-md border border-line bg-canvas/60 px-3.5 py-2.5">
                      <span className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-md bg-success-soft text-success">
                        <Icon className="h-4 w-4" aria-hidden />
                      </span>
                      <div className="min-w-0">
                        <p className="text-small font-medium text-fg">{title}</p>
                        <p className="text-caption leading-relaxed text-fg-muted">{desc}</p>
                      </div>
                    </div>
                  ))}
                  <label
                    className={cx(
                      'mt-3 flex cursor-pointer items-center gap-3 rounded-md border px-3.5 py-3 transition-colors',
                      confirmed ? 'border-success/40 bg-success-soft/50' : 'border-line bg-subtle/50'
                    )}
                  >
                    <Checkbox checked={confirmed} onChange={() => setConfirmed((v) => !v)} label={t('onboard.v2.safety.confirm')} />
                    <span className="text-small text-fg">{t('onboard.v2.safety.confirm')}</span>
                  </label>
                </div>
              )}

              {step === 3 && (
                <div className="mt-5 space-y-4">
                  <div className="overflow-hidden rounded-md border border-line">
                    <div className="flex items-center gap-2 border-b border-line bg-subtle/60 px-3.5 py-2">
                      <Sparkles className="h-4 w-4 text-accent" aria-hidden />
                      <p className="text-small font-medium text-fg">{t('onboard.v2.summary.title')}</p>
                    </div>
                    <dl className="divide-y divide-line text-small">
                      {[
                        [t('onboard.v2.summary.target'), path || '—'],
                        [t('onboard.v2.summary.mode'), t('onboard.v2.summary.modeVal')],
                        [t('onboard.v2.summary.est'), t('onboard.v2.summary.estVal')],
                      ].map(([label, value]) => (
                        <div key={label} className="flex items-baseline justify-between gap-4 px-3.5 py-2">
                          <dt className="shrink-0 text-fg-faint">{label}</dt>
                          <dd className={cx('min-w-0 truncate text-right text-fg', label === t('onboard.v2.summary.target') && 'font-mono text-caption')}>
                            {value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <Button variant="secondary" size="sm" icon={Gauge} onClick={() => { onNavigate('health_check'); onClose(true); }}>
                      {t('onboard.v2.cta.health')}
                    </Button>
                    <Button variant="ghost" size="sm" icon={Sparkles} onClick={() => { onNavigate('cleanup'); onClose(true); }}>
                      {t('onboard.done.cleanup')}
                    </Button>
                  </div>
                  <p className="text-caption text-fg-faint">{t('onboard.v2.tip')}</p>
                </div>
              )}
            </div>

            <footer className="mt-6 flex items-center justify-between gap-3 border-t border-line pt-4">
              <div>
                {step > 0 ? (
                  <Button variant="ghost" icon={ArrowLeft} onClick={() => setStep((s) => Math.max(0, s - 1))}>
                    {t('onboard.back')}
                  </Button>
                ) : (
                  <Button variant="ghost" onClick={() => onClose(false)}>
                    {t('onboard.skip')}
                  </Button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {!isLast ? (
                  <Button variant="primary" icon={ArrowRight} onClick={advance} disabled={!canAdvance || (step === 2 && !confirmed)}>
                    {t('onboard.next')}
                  </Button>
                ) : (
                  <Button variant="primary" icon={Sparkles} onClick={start} disabled={!path}>
                    {t('onboard.v2.cta.start')}
                  </Button>
                )}
              </div>
            </footer>
          </section>
        </div>
      </div>
    </div>
  );
};
