import React, { useEffect, useState } from 'react';
import { ClipboardList, Text, FileText, Image as ImageIcon, Copy, Pin, PinOff, Trash2, Eraser, Search } from 'lucide-react';
import { Card, Page, PageHeader, Button, Switch, EmptyState, cx } from '../components/ui';
import { useI18n } from '../i18n';
import { cbHistory, cbCopy, cbRemove, cbTogglePin, cbClear, cbSetEnabled, cbEnabled, cbGetRetention, cbSetRetention, type ClipItem } from '../api';

const KIND_ICON = {
  text: Text,
  files: FileText,
  image: ImageIcon,
} as const;

export const ClipboardPage: React.FC = () => {
  const { t } = useI18n();
  const [items, setItems] = useState<ClipItem[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [retention, setRetention] = useState('7d');
  const [query, setQuery] = useState('');
  const [copiedId, setCopiedId] = useState<number | null>(null);

  useEffect(() => {
    let timer: number | undefined;
    const load = async () => {
      const [list, on] = await Promise.all([cbHistory(), cbEnabled()]);
      setItems(list);
      setEnabled(on);
    };
    void load();
    cbGetRetention().then(setRetention).catch(() => {});
    timer = window.setInterval(() => { void load(); }, 1500);
    return () => { if (timer) window.clearInterval(timer); };
  }, []);

  const changeRetention = async (value: string) => {
    setRetention(value);
    try {
      await cbSetRetention(value);
      setItems(await cbHistory());
    } catch { /* ignore */ }
  };

  const doCopy = async (item: ClipItem) => {
    try {
      await cbCopy(item.id);
      setCopiedId(item.id);
      window.setTimeout(() => setCopiedId((v) => (v === item.id ? null : v)), 1200);
    } catch { /* ignore */ }
  };

  const filtered = items.filter((i) => {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    return i.preview.toLowerCase().includes(q) || i.text.toLowerCase().includes(q);
  });

  const pinned = filtered.filter((i) => i.pinned);
  const regular = filtered.filter((i) => !i.pinned);

  const renderItem = (item: ClipItem) => {
    const Icon = KIND_ICON[item.kind] ?? Text;
    return (
      <div key={item.id} className="group flex items-center gap-3 px-4 py-2.5 hover:bg-subtle/60 transition-colors border-b border-line last:border-0">
        <span className="w-8 h-8 rounded-md bg-subtle border border-line inline-flex items-center justify-center text-fg-faint shrink-0">
          {item.kind === 'image' && item.image_thumb_png_b64 ? (
            <img src={`data:image/png;base64,${item.image_thumb_png_b64}`} alt="" className="w-7 h-7 object-cover rounded-sm" />
          ) : (
            <Icon className="w-4 h-4" />
          )}
        </span>
        <button onClick={() => doCopy(item)} className="min-w-0 flex-1 text-left" title={t('clipboard.copy')}>
          <p className="text-small text-fg truncate" title={item.preview}>{item.preview || t(`clipboard.kind.${item.kind}`)}</p>
          <p className="text-caption text-fg-faint">{new Date(item.copied_at).toLocaleString()}</p>
        </button>
        <div className="flex items-center gap-0.5 shrink-0 opacity-0 group-hover:opacity-100 transition-opacity">
          <button onClick={() => cbTogglePin(item.id)} className={cx('w-7 h-7 inline-flex items-center justify-center rounded-md', item.pinned ? 'text-warning' : 'text-fg-faint hover:text-fg hover:bg-hover')} title={item.pinned ? t('clipboard.unpin') : t('clipboard.pin')} aria-label={item.pinned ? t('clipboard.unpin') : t('clipboard.pin')}>
            {item.pinned ? <PinOff className="w-4 h-4" /> : <Pin className="w-4 h-4" />}
          </button>
          <button onClick={() => doCopy(item)} className={cx('w-7 h-7 inline-flex items-center justify-center rounded-md', copiedId === item.id ? 'text-success' : 'text-fg-faint hover:text-fg hover:bg-hover')} title={t('clipboard.copy')} aria-label={t('clipboard.copy')}>
            <Copy className="w-4 h-4" />
          </button>
          <button onClick={() => cbRemove(item.id)} className="w-7 h-7 inline-flex items-center justify-center rounded-md text-fg-faint hover:text-danger hover:bg-danger-soft" title={t('clipboard.delete')} aria-label={t('clipboard.delete')}>
            <Trash2 className="w-4 h-4" />
          </button>
        </div>
      </div>
    );
  };

  return (
    <Page>
      <PageHeader
        title={t('clipboard.title')}
        description={t('clipboard.desc')}
        actions={
          <div className="flex items-center gap-3">
            <span className="text-caption text-fg-muted tabular">{t('clipboard.items').replace('{n}', String(items.length))}</span>
            <Switch checked={enabled} onChange={() => { const next = !enabled; setEnabled(next); void cbSetEnabled(next); }} label={enabled ? t('clipboard.pause') : t('clipboard.resume')} />
            <Button size="sm" variant="secondary" icon={Eraser} onClick={() => cbClear()}>{t('clipboard.clear')}</Button>
          </div>
        }
      />

      <div className="flex flex-wrap items-center gap-3">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="w-4 h-4 text-fg-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('clipboard.search')} aria-label={t('clipboard.search')} className="w-full bg-canvas border border-line rounded-md pl-9 pr-3 py-2 text-small focus:outline-none focus:ring-2 focus:ring-accent/20 focus:border-accent" />
        </div>
        <label className="flex items-center gap-2 text-caption text-fg-muted shrink-0" title={t('clipboard.retention.note')}>
          <span>{t('clipboard.retention.label')}</span>
          <select value={retention} onChange={(e) => { void changeRetention(e.target.value); }} aria-label={t('clipboard.retention.label')} className="bg-canvas border border-line rounded-md px-2 py-2 text-small text-fg focus:outline-none focus:ring-2 focus:ring-accent/20 focus:border-accent">
            <option value="off">{t('clipboard.retention.off')}</option>
            <option value="pinned">{t('clipboard.retention.pinned')}</option>
            <option value="7d">{t('clipboard.retention.7d')}</option>
            <option value="30d">{t('clipboard.retention.30d')}</option>
            <option value="forever">{t('clipboard.retention.forever')}</option>
          </select>
        </label>
      </div>

      {items.length === 0 ? (
        <Card>
          <EmptyState icon={ClipboardList} title={t('clipboard.empty.title')} description={t('clipboard.empty.desc')} />
        </Card>
      ) : filtered.length === 0 ? (
        <Card>
          <EmptyState icon={Search} title={t('clipboard.empty.title')} />
        </Card>
      ) : (
        <div className="space-y-4">
          {pinned.length > 0 && (
            <Card padded={false} title={t('clipboard.pinned')}>
              <div className="divide-y divide-line">{pinned.map(renderItem)}</div>
            </Card>
          )}
          <Card padded={false}>
            <div className="divide-y divide-line">{regular.map(renderItem)}</div>
          </Card>
        </div>
      )}
    </Page>
  );
};
