import React, { useState } from 'react';
import { RefreshCw, Archive, ShieldCheck, Sparkles, CircleCheck, Trash2 } from 'lucide-react';
import { CleanupSummary } from '../types';
import { formatBytes, getRecycleBinInfo, emptyRecycleBin, RecycleBinInfo } from '../api';
import { Modal } from '../components/Modal';
import { Badge, Banner, Button, Card, Checkbox, EmptyState, Page, PageHeader, cx } from '../components/ui';
import { getRiskMeta } from '../labels';
import { useI18n } from '../i18n';

interface CleanupPageProps {
  cleanupSummary: CleanupSummary | null;
  onRefreshCleanup: () => void;
  /** Candidate ids to clean; files are resolved via the backend candidate rules. */
  onCleanCandidates: (candidateIds: string[]) => void;
  isLoading: boolean;
  isProcessing: boolean;
}

export const CleanupPage: React.FC<CleanupPageProps> = ({ cleanupSummary, onRefreshCleanup, onCleanCandidates, isLoading, isProcessing }) => {
  const { t } = useI18n();
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [recycle, setRecycle] = useState<RecycleBinInfo | null>(null);
  const [recycleMsg, setRecycleMsg] = useState<string | null>(null);

  // Varsayılan seçim: yalnız güvenli (is_selected_by_default) adaylar
  React.useEffect(() => {
    if (cleanupSummary) {
      setSelectedIds(new Set(cleanupSummary.candidates.filter((c) => c.is_selected_by_default).map((c) => c.id)));
    }
  }, [cleanupSummary]);

  React.useEffect(() => { getRecycleBinInfo().then(setRecycle).catch(() => {}); }, []);

  const candidates = cleanupSummary?.candidates ?? [];
  const toggle = (id: string) =>
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const selected = candidates.filter((c) => selectedIds.has(c.id));
  const selectedSize = selected.reduce((s, c) => s + c.size, 0);
  // Yüksek riskli aday (ör. eski İndirilenler) seçiliyse ayrı onay kutusu zorunludur
  const selectedHighRisk = selected.filter((c) => c.risk_level === 'High');

  const handleConfirm = () => {
    setIsModalOpen(false);
    onCleanCandidates(selected.map((c) => c.id));
  };

  return (
    <Page className="pb-28">
      <PageHeader
        title={t('cleanup.title')}
        description={t('cleanup.desc')}
        actions={
          <Button icon={RefreshCw} onClick={onRefreshCleanup} loading={isLoading}>
            {t('cleanup.review')}
          </Button>
        }
      />

      {candidates.length > 0 ? (
        <Card padded={false}>
          <ul>
            {candidates.map((c) => {
              const isSel = selectedIds.has(c.id);
              const risk = getRiskMeta(t)[c.risk_level];
              return (
                <li
                  key={c.id}
                  className={cx(
                    'flex items-start gap-4 px-5 py-4 border-b border-line last:border-0 cursor-pointer transition-colors',
                    isSel ? 'bg-accent-soft/50' : 'hover:bg-subtle/70'
                  )}
                  onClick={() => toggle(c.id)}
                >
                  <span className="pt-0.5">
                    <Checkbox checked={isSel} onChange={() => toggle(c.id)} label={t('cleanup.select').replace('{name}', c.name)} />
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <p className="text-body font-medium text-fg">{c.name}</p>
                      <Badge tone={risk.tone}>{t(`risk.${c.risk_level}`)}</Badge>
                      <span className="text-caption text-fg-faint">{c.category}</span>
                    </div>
                    <p className="mt-1 text-small text-fg-muted">{c.description}</p>
                    <p className="mt-1.5 text-small text-fg">
                      <span className="text-fg-faint">{t('cleanup.impact')}: </span>
                      {c.potential_impact}
                    </p>
                    <p className="mt-1.5 font-mono text-caption text-fg-faint truncate selectable" title={c.path}>
                      {c.path}
                    </p>
                  </div>
                  <p className="text-heading font-semibold text-fg tabular whitespace-nowrap">{formatBytes(c.size)}</p>
                </li>
              );
            })}
          </ul>
        </Card>
      ) : (
        <Card>
          <EmptyState
            icon={cleanupSummary ? CircleCheck : Sparkles}
            title={cleanupSummary ? t('cleanup.empty.title') : t('cleanup.loading.title')}
            description={cleanupSummary ? t('cleanup.empty.desc') : t('cleanup.loading.desc')}
          />
        </Card>
      )}

      <Banner tone="neutral" icon={ShieldCheck} title={t('cleanup.protected.title')}>
        {t('cleanup.protected.desc')}
      </Banner>

      {recycle?.supported && (
        <Card title={t('cleanup.recycle.title')} description={recycle.note} actions={
          <Button size="sm" variant="danger" icon={Trash2} disabled={isProcessing || recycle.size_bytes === 0}
            onClick={async () => { try { setRecycleMsg(await emptyRecycleBin()); setRecycle(await getRecycleBinInfo()); } catch (e: any) { setRecycleMsg(String(e)); } }}>
            {t('cleanup.recycle.empty')}
          </Button>
        }>
          <p className="text-small text-fg">{t('cleanup.recycle.size')}: <span className="font-semibold tabular">{formatBytes(recycle.size_bytes)}</span> · {t('cleanup.recycle.items')}: <span className="font-semibold tabular">{recycle.item_count.toLocaleString('tr-TR')}</span></p>
          {recycleMsg && <p className="mt-2 text-small text-fg-muted">{recycleMsg}</p>}
          <p className="mt-2 text-caption text-fg-faint">{t('cleanup.recycle.note')}</p>
        </Card>
      )}

      {candidates.length > 0 && (
        <div className="fixed bottom-16 left-[calc(236px+50%)] -translate-x-1/2 z-30 w-[min(760px,calc(100vw-236px-64px))]">
          <div className="flex items-center gap-4 pl-5 pr-2 py-2 rounded-lg bg-surface border border-line shadow-overlay">
            <span className="flex-1 text-small text-fg-muted tabular">
              {t('cleanup.selectedCount').replace('{n}', String(selected.length)).replace('{size}', formatBytes(selectedSize))}
            </span>
            <Button variant="primary" icon={Archive} onClick={() => setIsModalOpen(true)} disabled={selected.length === 0 || isProcessing} loading={isProcessing}>
              {t('cleanup.move')}
            </Button>
          </div>
        </div>
      )}

      <Modal
        isOpen={isModalOpen}
        onClose={() => setIsModalOpen(false)}
        onConfirm={handleConfirm}
        title={t('cleanup.modal.title')}
        description={t('cleanup.modal.desc').replace('{n}', String(selected.length)).replace('{size}', formatBytes(selectedSize))}
        details={selectedHighRisk.map((c) => `${t('cleanup.riskHigh')}: ${c.name} — ${c.path}`)}
        confirmText={t('cleanup.move')}
        isDanger={selectedHighRisk.length > 0}
        requiresCheckboxConfirmation={selectedHighRisk.length > 0}
        checkboxLabel={t('cleanup.modal.checkbox')}
      />
    </Page>
  );
};
