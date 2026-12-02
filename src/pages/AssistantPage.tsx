import React, { useMemo, useState } from 'react';
import { Target, ArrowRight, ShieldCheck, CheckCircle2, Archive, Gauge, Sparkles, AlertTriangle, TrendingUp, ListChecks, ChevronDown } from 'lucide-react';
import { Card, Page, PageHeader, Button, Badge, Banner, TextField, Segmented, EmptyState, cx } from '../components/ui';
import { formatBytes } from '../api';
import { useI18n } from '../i18n';
import type { ScanResult, CleanupSummary, ScanHistoryRecord, QuarantineRecord, DriveInfo, DuplicateResult, RiskLevel } from '../types';
import type { NavTab } from '../components/Sidebar';

interface Props {
  scan: ScanResult | null;
  cleanup: CleanupSummary | null;
  history: ScanHistoryRecord[];
  quarantine: QuarantineRecord[];
  drives: DriveInfo[];
  duplicates: DuplicateResult | null;
  onNavigate: (tab: NavTab) => void;
  onCleanCandidates?: (ids: string[]) => void | Promise<void>;
  isProcessing?: boolean;
}

type StepKind = 'execute' | 'navigate' | 'review';
type Goal = 'balanced' | 'safe' | 'max';

interface PlanStep {
  id: string;
  title: string;
  description: string;
  rationale: string;
  why: string[];
  steps: string[];
  gain: number;
  risk: RiskLevel;
  recoverable: boolean;
  kind: StepKind;
  tab?: NavTab;
  candidateIds?: string[];
  details?: string[];
}

interface PlannedStep extends PlanStep {
  plannedGain: number;
}

const GB = 1024 * 1024 * 1024;
const GROWTH_SIGNAL_BYTES = 500 * 1024 * 1024;

export const AssistantPage: React.FC<Props> = ({ scan, cleanup, history, quarantine, drives, duplicates, onNavigate, onCleanCandidates, isProcessing }) => {
  const { t, lang } = useI18n();
  const [goal, setGoal] = useState<Goal>('balanced');
  const [targetGb, setTargetGb] = useState<number>(10);
  const [custom, setCustom] = useState<string>('10');

  const targetBytes = Math.max(1, Math.round(targetGb * GB));
  const tf = (key: string, vars: Record<string, string>) => {
    let out = t(key);
    for (const [k, v] of Object.entries(vars)) out = out.replace(`{${k}}`, v);
    return out;
  };

  // ---- Plan motoru: hedefe, risk iştahına ve mevcut verilere göre adım üretir ----
  const plan = useMemo(() => {
    const steps: PlanStep[] = [];
    const qActive = quarantine.filter((r) => r.status === 'Quarantined');
    const qBytes = qActive.reduce((s, r) => s + r.size, 0);

    if (cleanup) {
      const low = cleanup.candidates.filter((c) => c.risk_level === 'Low');
      const lowBytes = low.reduce((s, c) => s + c.size, 0);
      if (lowBytes > 0) {
        steps.push({
          id: 'cleanup-low',
          title: t('assistant.rec.low.title'),
          description: t('assistant.rec.low.desc'),
          rationale: tf('assistant.rec.low.rationale', { n: String(low.length) }),
          why: [t('assistant.rec.low.why1'), t('assistant.rec.low.why2'), t('assistant.rec.low.why3')],
          steps: [t('assistant.rec.low.step1'), t('assistant.rec.low.step2'), t('assistant.rec.low.step3'), t('assistant.rec.low.step4')],
          gain: lowBytes,
          risk: 'Low',
          recoverable: true,
          kind: onCleanCandidates ? 'execute' : 'navigate',
          tab: 'cleanup',
          candidateIds: low.map((c) => c.id),
          details: low.slice(0, 5).map((c) => `${c.name} — ${formatBytes(c.size)}`),
        });
      }
      const med = cleanup.candidates.filter((c) => c.risk_level === 'Medium');
      const medBytes = med.reduce((s, c) => s + c.size, 0);
      if (medBytes > 0) {
        steps.push({
          id: 'cleanup-med',
          title: t('assistant.rec.med.title'),
          description: t('assistant.rec.med.desc'),
          rationale: t('assistant.rec.med.rationale'),
          why: [t('assistant.rec.med.why1'), t('assistant.rec.med.why2'), t('assistant.rec.med.why3')],
          steps: [t('assistant.rec.med.step1'), t('assistant.rec.med.step2'), t('assistant.rec.med.step3')],
          gain: medBytes,
          risk: 'Medium',
          recoverable: true,
          kind: 'navigate',
          tab: 'cleanup',
          details: med.slice(0, 5).map((c) => `${c.name} — ${formatBytes(c.size)}`),
        });
      }
    }

    if (duplicates && duplicates.total_wasted_bytes > 0) {
      steps.push({
        id: 'duplicates',
        title: t('assistant.rec.dups.title'),
        description: t('assistant.rec.dups.desc'),
        rationale: tf('assistant.rec.dups.rationale', { g: String(duplicates.total_duplicate_groups), size: formatBytes(duplicates.total_wasted_bytes) }),
        why: [t('assistant.rec.dups.why1'), t('assistant.rec.dups.why2'), t('assistant.rec.dups.why3')],
        steps: [t('assistant.rec.dups.step1'), t('assistant.rec.dups.step2'), t('assistant.rec.dups.step3')],
        gain: duplicates.total_wasted_bytes,
        risk: 'Medium',
        recoverable: true,
        kind: 'navigate',
        tab: 'duplicates',
        details: duplicates.groups.slice(0, 4).map((g) => `${g.files[0]?.name ?? '—'} — ${g.files.length} · ${formatBytes(g.wasted_bytes)}`),
      });
    }

    if (scan) {
      const cutoff = Date.now() / 1000 - 180 * 86400; // ~6 ay
      const oldBig = scan.top_files.filter((f) => f.size >= 100 * 1024 * 1024 && f.modified_timestamp > 0 && f.modified_timestamp < cutoff).sort((a, b) => b.size - a.size).slice(0, 30);
      const oldBigBytes = oldBig.reduce((s, f) => s + f.size, 0);
      const big = scan.top_files.slice(0, 20);
      const bigBytes = big.reduce((s, f) => s + f.size, 0);
      if (oldBigBytes > 0) {
        steps.push({
          id: 'old-large',
          title: t('assistant.rec.large.title'),
          description: t('assistant.rec.large.desc'),
          rationale: t('assistant.rec.large.rationale'),
          why: [t('assistant.rec.large.why1'), t('assistant.rec.large.why2'), t('assistant.rec.large.why3')],
          steps: [t('assistant.rec.large.step1'), t('assistant.rec.large.step2'), t('assistant.rec.large.step3')],
          gain: oldBigBytes,
          risk: 'Medium',
          recoverable: true,
          kind: 'navigate',
          tab: 'large_files',
          details: oldBig.slice(0, 5).map((f) => `${f.name} — ${formatBytes(f.size)}`),
        });
      } else if (bigBytes > 0) {
        steps.push({
          id: 'large',
          title: t('assistant.rec.large.title'),
          description: t('assistant.rec.large.desc'),
          rationale: t('assistant.rec.large.rationale'),
          why: [t('assistant.rec.large.why1'), t('assistant.rec.large.why2'), t('assistant.rec.large.why3')],
          steps: [t('assistant.rec.large.step1'), t('assistant.rec.large.step2'), t('assistant.rec.large.step3')],
          gain: Math.round(bigBytes * 0.3),
          risk: 'Medium',
          recoverable: true,
          kind: 'navigate',
          tab: 'large_files',
          details: big.slice(0, 5).map((f) => `${f.name} — ${formatBytes(f.size)}`),
        });
      }
    }

    if (qBytes > 0) {
      steps.push({
        id: 'quarantine-review',
        title: t('assistant.rec.quarantine.title'),
        description: t('assistant.rec.quarantine.desc'),
        rationale: tf('assistant.rec.quarantine.rationale', { n: String(qActive.length), size: formatBytes(qBytes) }),
        why: [t('assistant.rec.quarantine.why1'), t('assistant.rec.quarantine.why2'), t('assistant.rec.quarantine.why3')],
        steps: [t('assistant.rec.quarantine.step1'), t('assistant.rec.quarantine.step2'), t('assistant.rec.quarantine.step3')],
        gain: qBytes,
        risk: 'High',
        recoverable: false,
        kind: 'review',
        tab: 'quarantine',
      });
    }

    // Hedefe göre adım seçimi ve katkı hesabı
    const eligible = goal === 'safe' ? steps.filter((s) => s.risk === 'Low' && s.recoverable && s.id !== 'quarantine-review') : steps;
    const hiddenBytes = goal === 'safe' ? steps.filter((s) => !eligible.includes(s)).reduce((sum, s) => sum + s.gain, 0) : 0;

    let acc = 0;
    const planned: PlannedStep[] = eligible.map((s) => {
      if (goal === 'max') {
        acc += s.gain;
        return { ...s, plannedGain: s.gain };
      }
      const remaining = Math.max(0, targetBytes - acc);
      const willUse = Math.min(s.gain, remaining);
      acc += willUse;
      return { ...s, plannedGain: willUse };
    });

    const totalPotential = eligible.reduce((s, x) => s + x.gain, 0);
    const uncappedTotal = goal === 'max' ? totalPotential : Math.min(totalPotential, targetBytes);
    const coverage = goal === 'max' ? totalPotential : Math.min(acc, targetBytes);
    return {
      steps: planned,
      hiddenBytes,
      totalPotential,
      reachable: uncappedTotal,
      coverage,
      canReach: totalPotential >= targetBytes,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cleanup, duplicates, scan, quarantine, targetBytes, onCleanCandidates, goal, lang]);

  // ---- Sinyaller ------------------------------------------------------------
  const tightDrive = drives
    .filter((d) => d.total_bytes > 0)
    .slice()
    .sort((a, b) => (a.available_bytes / a.total_bytes) - (b.available_bytes / b.total_bytes))[0];
  const pressure = tightDrive && tightDrive.available_bytes / tightDrive.total_bytes < 0.15 ? tightDrive : null;
  const pressurePct = pressure ? Math.round((pressure.used_bytes / pressure.total_bytes) * 100) : 0;

  const growth = useMemo(() => {
    if (history.length < 2) return null;
    const sorted = history.slice().sort((a, b) => new Date(a.scanned_at.replace(' ', 'T')).getTime() - new Date(b.scanned_at.replace(' ', 'T')).getTime());
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    const delta = last.total_bytes - first.total_bytes;
    return delta > GROWTH_SIGNAL_BYTES ? delta : null;
  }, [history]);

  const modeNote = goal === 'safe' ? t('assistant.mode.safe.note') : goal === 'max' ? t('assistant.mode.max.note') : t('assistant.mode.balanced.note');
  const presets = [2, 5, 10, 20, 50];
  const riskTone = (r: RiskLevel) => (r === 'Low' ? 'success' : r === 'Medium' ? 'warning' : 'danger') as 'success' | 'warning' | 'danger';
  const riskLabel = (r: RiskLevel) => (r === 'Low' ? t('assistant.risk.low') : r === 'Medium' ? t('assistant.risk.medium') : t('assistant.risk.high'));
  const coveragePct = targetBytes > 0 ? Math.min(100, Math.round((plan.coverage / targetBytes) * 100)) : 0;

  return (
    <Page>
      <PageHeader title={t('assistant.title')} description={t('assistant.desc')} />

      {/* Signals: disk pressure and growth trend */}
      {pressure && (
        <Banner
          tone="warning"
          icon={AlertTriangle}
          title={t('assistant.signal.title')}
          action={<Button size="sm" variant="secondary" icon={ArrowRight} onClick={() => onNavigate('cleanup')}>{t('nav.cleanup')}</Button>}
        >
          {tf('assistant.signal.pressure', { drive: pressure.mount_point, pct: String(pressurePct), free: formatBytes(pressure.available_bytes) })}
        </Banner>
      )}
      {growth !== null && (
        <Banner
          tone="accent"
          icon={TrendingUp}
          title={t('assistant.signal.title')}
          action={<Button size="sm" variant="secondary" icon={ArrowRight} onClick={() => onNavigate('growth')}>{t('nav.growth')}</Button>}
        >
          {tf('assistant.signal.growth', { size: formatBytes(growth) })}
        </Banner>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] gap-4">
        {/* Target and mode */}
        <Card title={<span className="flex items-center gap-2"><Target className="w-4 h-4" />{t('assistant.goal.title')}</span>} description={modeNote}>
          <Segmented<Goal>
            value={goal}
            onChange={setGoal}
            label={t('assistant.goal.title')}
            options={[
              { value: 'balanced', label: t('assistant.goal.balanced') },
              { value: 'safe', label: t('assistant.goal.safe') },
              { value: 'max', label: t('assistant.goal.max') },
            ]}
          />

          <p className="mt-4 text-caption font-medium text-fg-faint uppercase tracking-wide">{t('assistant.target.label')}</p>
          <div className="mt-1.5 flex flex-wrap items-center gap-2">
            {presets.map((g) => (
              <button
                key={g}
                onClick={() => { setTargetGb(g); setCustom(String(g)); }}
                aria-pressed={targetGb === g}
                className={cx(
                  'px-3 py-1.5 rounded-md border text-small transition-colors',
                  targetGb === g ? 'bg-subtle border-line-strong text-fg font-medium' : 'border-line text-fg-muted hover:bg-hover'
                )}
              >
                {g} GB
              </button>
            ))}
          </div>
          <div className="mt-3 flex items-center gap-2 max-w-xs">
            <TextField
              value={custom}
              inputMode="decimal"
              aria-label={t('assistant.target.custom')}
              onChange={(e) => {
                setCustom(e.target.value);
                const n = parseFloat(e.target.value);
                if (isFinite(n) && n > 0) setTargetGb(n);
              }}
              placeholder={t('assistant.target.custom')}
            />
            <span className="text-small text-fg-muted">GB</span>
          </div>

          {tightDrive && (
            <p className="mt-3 text-small text-fg-muted">
              {t('assistant.tightest')}: <span className="text-fg font-medium">{tightDrive.mount_point}</span> — %{Math.round((tightDrive.used_bytes / tightDrive.total_bytes) * 100)} · {formatBytes(tightDrive.available_bytes)} {t('assistant.free')}
            </p>
          )}
        </Card>

        {/* Plan summary */}
        <Card title={<span className="flex items-center gap-2"><Gauge className="w-4 h-4" />{t('assistant.summary.title')}</span>}>
          <div className="space-y-2 text-small">
            <div className="flex justify-between gap-3"><span className="text-fg-muted">{t('assistant.summary.target')}</span><span className="font-medium text-fg tabular">{formatBytes(targetBytes)}</span></div>
            <div className="flex justify-between gap-3"><span className="text-fg-muted">{t('assistant.summary.reachable')}</span><span className={cx('font-medium tabular', plan.canReach ? 'text-success' : 'text-warning')}>{formatBytes(plan.totalPotential)}</span></div>
            <div className="flex justify-between gap-3"><span className="text-fg-muted">{t('assistant.summary.coverage')}</span><span className="font-medium text-fg tabular">{formatBytes(plan.coverage)} ({coveragePct}%)</span></div>
          </div>
          <div className="mt-3 h-2.5 w-full rounded-full bg-subtle overflow-hidden border border-line" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={coveragePct} aria-label={t('assistant.summary.coverage')}>
            <div className={cx('h-full rounded-full transition-[width] duration-500 ease-out', plan.canReach ? 'bg-success' : 'bg-warning')} style={{ width: `${coveragePct}%` }} />
          </div>
          <p className="mt-3 text-small text-fg-muted">{plan.canReach ? t('assistant.reach.ok') : t('assistant.reach.notOk')}</p>
          {goal === 'safe' && plan.hiddenBytes > 0 && (
            <p className="mt-2 text-caption text-warning">{tf('assistant.mode.hiddenSafe', { size: formatBytes(plan.hiddenBytes) })}</p>
          )}
        </Card>
      </div>

      <Banner tone="neutral" icon={ShieldCheck} title={t('assistant.policy.title')}>
        {t('assistant.policy.1')} {t('assistant.policy.2')}
      </Banner>

      {plan.steps.length === 0 ? (
        <Card>
          <EmptyState
            icon={Sparkles}
            title={t('assistant.rec.scan.title')}
            description={t('assistant.rec.scan.desc')}
            action={
              <div className="flex flex-wrap gap-2 justify-center">
                <Button size="sm" onClick={() => onNavigate('scan')}>{t('assistant.startScan')}</Button>
                <Button size="sm" variant="secondary" onClick={() => onNavigate('cleanup')}>{t('assistant.openCleanup')}</Button>
              </div>
            }
          />
        </Card>
      ) : (
        <ol className="relative space-y-4">
          {plan.steps.map((s, idx) => (
            <li key={s.id} className="relative">
              <Card
                title={
                  <span className="flex items-center gap-2 min-w-0">
                    <span className="w-6 h-6 rounded-full bg-subtle border border-line text-fg text-caption font-semibold inline-flex items-center justify-center shrink-0 tabular">{idx + 1}</span>
                    <span className="truncate">{s.title}</span>
                  </span>
                }
                actions={
                  s.kind === 'execute' && s.candidateIds && onCleanCandidates ? (
                    <Button size="sm" icon={Archive} loading={isProcessing} disabled={isProcessing} onClick={() => onCleanCandidates(s.candidateIds!)}>{t('assistant.step.apply')}</Button>
                  ) : s.tab ? (
                    <Button size="sm" icon={ArrowRight} onClick={() => onNavigate(s.tab!)}>{s.kind === 'review' ? t('assistant.review') : t('assistant.go')}</Button>
                  ) : null
                }
              >
                <p className="text-small text-fg">{s.description}</p>
                <p className="mt-1.5 text-caption text-fg-faint">{s.rationale}</p>

                <div className="mt-2 flex flex-wrap gap-2">
                  <Badge tone={riskTone(s.risk)}>{t('assistant.risk').replace('{risk}', riskLabel(s.risk))}</Badge>
                  <Badge tone="neutral">{tf('assistant.estimated', { size: formatBytes(s.gain) })}</Badge>
                  {s.plannedGain > 0 && s.plannedGain < s.gain && <Badge tone="neutral">{tf('assistant.step.contribution', { size: formatBytes(s.plannedGain) })}</Badge>}
                  <Badge tone={s.recoverable ? 'success' : 'warning'}>{s.recoverable ? t('assistant.recoverable') : t('assistant.irreversible')}</Badge>
                </div>

                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  <div>
                    <p className="text-caption font-medium text-fg-faint uppercase tracking-wide flex items-center gap-1.5"><ShieldCheck className="w-3.5 h-3.5" />{t('assistant.why.title')}</p>
                    <ul className="mt-1.5 space-y-1 text-small text-fg-muted">
                      {s.why.map((w, i) => (
                        <li key={i} className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-fg-faint shrink-0 mt-0.5" /><span className="leading-snug">{w}</span></li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <p className="text-caption font-medium text-fg-faint uppercase tracking-wide flex items-center gap-1.5"><ListChecks className="w-3.5 h-3.5" />{t('assistant.steps.title')}</p>
                    <ol className="mt-1.5 space-y-1 text-small text-fg-muted">
                      {s.steps.map((step, i) => (
                        <li key={i} className="flex gap-2"><span className="tabular text-fg-faint shrink-0">{i + 1}.</span><span className="leading-snug">{step}</span></li>
                      ))}
                    </ol>
                  </div>
                </div>

                {s.details && s.details.length > 0 && (
                  <ul className="mt-3 space-y-1 text-small text-fg-muted border-t border-line/60 pt-2">
                    {s.details.map((d, i) => (
                      <li key={i} className="flex gap-2"><CheckCircle2 className="w-4 h-4 text-fg-faint shrink-0 mt-0.5" /><span className="truncate tabular" title={d}>{d}</span></li>
                    ))}
                  </ul>
                )}
              </Card>
            </li>
          ))}
        </ol>
      )}

      {/* How it works */}
      <details className="group rounded-lg border border-line bg-surface overflow-hidden">
        <summary className="flex cursor-pointer select-none items-center gap-2 px-5 py-3 text-small font-medium text-fg-muted hover:text-fg transition-colors list-none [&::-webkit-details-marker]:hidden">
          <ChevronDown className="w-4 h-4 transition-transform duration-200 group-open:rotate-180" />
          {t('assistant.how.title')}
        </summary>
        <div className="px-5 pb-4 pt-0 text-small text-fg-muted leading-relaxed border-t border-line/60">
          <p className="pt-3">{t('assistant.how.desc')}</p>
        </div>
      </details>
    </Page>
  );
};
