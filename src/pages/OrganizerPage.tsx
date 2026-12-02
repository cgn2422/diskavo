import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FolderTree, FolderOpen, Play, Wand2, Undo2, ChevronDown, ChevronRight, ShieldCheck, Info, SearchCheck, FileQuestion } from 'lucide-react';
import { Banner, Badge, Button, Card, Checkbox, EmptyState, Page, PageHeader, Stat, TextField, cx } from '../components/ui';
import { Modal } from '../components/Modal';
import { useI18n } from '../i18n';
import {
  formatBytes, formatDate, pickFolder, organizerDefaultFolders, organizerPlan, organizerApply, organizerHistory, organizerUndo, organizerDescribe,
} from '../api';
import type { OrganizePlan, OrganizeItem, OrganizeBatchSummary, OrganizeDefaultFolder, OrganizeFolderReport, OrganizeFolderInsight } from '../types';

const GROUP_PREVIEW = 60;

const confidenceTone = (c: number) => (c >= 0.85 ? 'success' : c >= 0.7 ? 'accent' : 'warning') as 'success' | 'accent' | 'warning';

export const OrganizerPage: React.FC<{ selectedPath: string; onNotify: (message: string, isError?: boolean) => void }> = ({ selectedPath, onNotify }) => {
  const { lang } = useI18n();
  const de = useCallback((tr: string, en: string) => (lang === 'en' ? en : tr), [lang]);

  const [root, setRoot] = useState('');
  const [splitByYear, setSplitByYear] = useState(true);
  const [plan, setPlan] = useState<OrganizePlan | null>(null);
  const [loading, setLoading] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [showSkipped, setShowSkipped] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [applying, setApplying] = useState(false);
  const [history, setHistory] = useState<OrganizeBatchSummary[]>([]);
  const [folders, setFolders] = useState<OrganizeDefaultFolder[]>([]);
  const [report, setReport] = useState<OrganizeFolderReport | null>(null);
  const [describing, setDescribing] = useState(false);
  const [undoing, setUndoing] = useState<string | null>(null);

  const refreshHistory = useCallback(() => { void organizerHistory().then(setHistory).catch(() => {}); }, []);
  useEffect(() => {
    refreshHistory();
    void organizerDefaultFolders().then(setFolders).catch(() => {});
  }, [refreshHistory]);
  // Genel seçili yol değişince alanı doldur; kullanıcı alanı boşaltırsa geri doldurma.
  useEffect(() => { if (selectedPath) setRoot(selectedPath); }, [selectedPath]);

  const runPlan = useCallback(async (folder: string) => {
    if (!folder.trim()) return;
    setLoading(true);
    setReport(null);
    try {
      const p = await organizerPlan(folder, splitByYear);
      setPlan(p);
      // Yüksek güvenli öneriler varsayılan seçili; düşük güvenliler elle seçilir.
      setSelected(new Set(p.items.filter((i) => i.confidence >= 0.7).map((i) => i.path)));
      setExpanded(new Set());
    } catch (e: any) {
      setPlan(null);
      onNotify(String(e?.message ?? e), true);
    } finally {
      setLoading(false);
    }
  }, [splitByYear, onNotify]);

  const browse = async () => {
    const p = await pickFolder();
    if (p) { setRoot(p); void runPlan(p); }
  };

  const groups = useMemo(() => {
    const m = new Map<string, OrganizeItem[]>();
    for (const it of plan?.items ?? []) {
      const arr = m.get(it.dest_rel) ?? [];
      arr.push(it);
      m.set(it.dest_rel, arr);
    }
    return Array.from(m.entries()).map(([rel, items]) => ({
      rel,
      items,
      bytes: items.reduce((s, i) => s + i.size, 0),
      avg: items.reduce((s, i) => s + i.confidence, 0) / items.length,
      label: items[0].category_label,
    }));
  }, [plan]);

  const selectedItems = useMemo(() => (plan?.items ?? []).filter((i) => selected.has(i.path)), [plan, selected]);
  const selectedBytes = selectedItems.reduce((s, i) => s + i.size, 0);

  const toggle = (path: string) => setSelected((prev) => { const n = new Set(prev); if (n.has(path)) n.delete(path); else n.add(path); return n; });
  const toggleGroup = (items: OrganizeItem[]) => setSelected((prev) => {
    const n = new Set(prev);
    const all = items.every((i) => n.has(i.path));
    items.forEach((i) => (all ? n.delete(i.path) : n.add(i.path)));
    return n;
  });
  const toggleExpand = (rel: string) => setExpanded((prev) => { const n = new Set(prev); if (n.has(rel)) n.delete(rel); else n.add(rel); return n; });

  const apply = async () => {
    if (!plan || selectedItems.length === 0) return;
    setApplying(true);
    try {
      const r = await organizerApply(plan.root, selectedItems.map((i) => ({ path: i.path, dest_dir: i.dest_dir })));
      setConfirmOpen(false);
      const skipped = r.skipped.length;
      onNotify(
        de(`${r.moved} dosya düzenlendi (${formatBytes(r.bytes)}).`, `${r.moved} files organized (${formatBytes(r.bytes)}).`)
          + (skipped ? ' ' + de(`${skipped} dosya atlandı.`, `${skipped} files skipped.`) : '')
          + (r.moved > 0 ? ' ' + de('Aşağıdan geri alabilirsin.', 'You can undo below.') : ''),
        r.moved === 0,
      );
      refreshHistory();
      await runPlan(plan.root);
    } catch (e: any) {
      setConfirmOpen(false);
      onNotify(String(e?.message ?? e), true);
    } finally {
      setApplying(false);
    }
  };

  const undo = async (id: string) => {
    setUndoing(id);
    try {
      const r = await organizerUndo(id);
      onNotify(
        de(`${r.restored} dosya özgün yerine döndü.`, `${r.restored} files restored to their original place.`)
          + (r.skipped.length ? ' ' + de(`${r.skipped.length} dosya atlandı.`, `${r.skipped.length} skipped.`) : ''),
        r.restored === 0 && r.skipped.length > 0,
      );
      refreshHistory();
      if (plan) void runPlan(plan.root);
    } catch (e: any) {
      onNotify(String(e?.message ?? e), true);
    } finally {
      setUndoing(null);
    }
  };

  const describe = async () => {
    if (!root.trim()) return;
    setDescribing(true);
    try { setReport(await organizerDescribe(root)); }
    catch (e: any) { onNotify(String(e?.message ?? e), true); }
    finally { setDescribing(false); }
  };

  const kindTone = (kind: string) => (kind === 'project' || kind === 'app' || kind === 'game' ? 'accent' : kind === 'backup' ? 'warning' : 'neutral') as 'accent' | 'warning' | 'neutral';
  const InsightRow: React.FC<{ f: OrganizeFolderInsight; root?: boolean }> = ({ f, root: isRoot }) => (
    <li className={cx('px-6 py-4', isRoot && 'bg-subtle/50')}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-body font-semibold text-fg">{isRoot ? de('Bu klasör', 'This folder') : f.name}</span>
        <Badge tone={kindTone(f.kind)}>{f.kind_label}</Badge>
        <span className="text-caption text-fg-faint tabular">
          {f.total_files.toLocaleString(lang === 'en' ? 'en-GB' : 'tr-TR')} {de('dosya', 'files')} · {formatBytes(f.total_bytes)}
          {f.newest > 0 ? ` · ${de('son değişiklik', 'last change')} ${formatDate(f.newest)}` : ''}
        </span>
      </div>
      <p className="mt-1.5 text-small text-fg-muted leading-relaxed">{f.explanation}</p>
      {f.top_types.length > 0 && (
        <p className="mt-1 text-caption text-fg-faint">
          {f.top_types.map((x) => `${x.label} ${x.count}`).join(' · ')}{f.truncated ? ` · ${de('örneklendi', 'sampled')}` : ''}
        </p>
      )}
    </li>
  );

  return (
    <Page>
      <PageHeader
        title={de('Akıllı Düzenleyici', 'Smart Organizer')}
        description={de(
          'Dağınık klasörleri (İndirilenler, Masaüstü…) dosya adına, türüne ve içeriğine bakarak konularına göre ayırır. Her şey bu bilgisayarda çalışır; hiçbir şey internete gitmez.',
          'Sorts messy folders (Downloads, Desktop…) by topic using file names, types and content. Everything runs on this computer; nothing goes online.',
        )}
      />

      <Banner tone="accent" icon={ShieldCheck} title={de('Güvenli çalışır', 'Safe by design')}>
        {de(
          'Önce yalnızca plan gösterilir. Sadece seçtiğin klasörün doğrudan içindeki dosyalar taşınır; alt klasörlere (projeler, yedekler) dokunulmaz. Hiçbir dosya silinmez ya da üzerine yazılmaz, her düzenleme tek tıkla geri alınır.',
          'You see a plan first. Only files directly inside the folder you pick are moved; subfolders (projects, backups) are untouched. Nothing is deleted or overwritten, and every run can be undone in one click.',
        )}
      </Banner>

      <Card>
        <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); void runPlan(root); }}>
          <div className="flex flex-wrap items-center gap-2">
            <TextField icon={FolderTree} mono value={root} onChange={(e) => setRoot(e.target.value)} placeholder={de('Düzenlenecek klasör', 'Folder to organize')} aria-label={de('Düzenlenecek klasör', 'Folder to organize')} className="flex-1 min-w-[280px]" />
            <Button type="button" icon={FolderOpen} onClick={() => void browse()}>{de('Gözat', 'Browse')}</Button>
            <Button type="submit" variant="primary" icon={Play} disabled={!root.trim()} loading={loading}>{de('Planı oluştur', 'Build plan')}</Button>
          </div>
          {folders.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-caption text-fg-faint">{de('Hızlı seçim:', 'Quick pick:')}</span>
              {folders.map((f) => (
                <button key={f.id} type="button" onClick={() => { setRoot(f.path); void runPlan(f.path); }}
                  className="inline-flex items-center gap-1.5 h-8 px-3 rounded-full border border-line bg-surface text-small text-fg hover:bg-subtle transition-colors">
                  {f.label}
                  <span className="text-caption text-fg-faint tabular">{f.loose_files}</span>
                </button>
              ))}
            </div>
          )}
          <label className="inline-flex items-center gap-2 text-small text-fg-muted cursor-pointer select-none">
            <Checkbox checked={splitByYear} onChange={() => setSplitByYear((v) => !v)} label={de('Fotoğraf, video ve ekran görüntülerini yıla göre ayır', 'Split photos, videos and screenshots by year')} />
            {de('Fotoğraf, video ve ekran görüntülerini yıla göre ayır', 'Split photos, videos and screenshots by year')}
          </label>
        </form>
      </Card>

      {plan && (
        <>
          <Card padded={false}>
            <div className="grid grid-cols-2 md:grid-cols-4 divide-x divide-line">
              <div className="px-6 py-5"><Stat label={de('Taranan dosya', 'Files scanned')} value={plan.scanned.toLocaleString('tr-TR')} /></div>
              <div className="px-6 py-5"><Stat label={de('Düzenlenebilir', 'Can organize')} value={plan.items.length.toLocaleString('tr-TR')} hint={formatBytes(plan.total_bytes)} /></div>
              <div className="px-6 py-5"><Stat label={de('Seçili', 'Selected')} value={selectedItems.length.toLocaleString('tr-TR')} hint={formatBytes(selectedBytes)} tone="accent" /></div>
              <div className="px-6 py-5"><Stat label={de('Atlanan', 'Skipped')} value={plan.skipped.length.toLocaleString('tr-TR')} hint={de('dokunulmayacak', 'left untouched')} /></div>
            </div>
          </Card>

          {groups.length === 0 ? (
            <Card><EmptyState icon={Wand2} title={de('Düzenlenecek dosya yok', 'Nothing to organize')}
              description={de('Bu klasör zaten düzenli görünüyor ya da doğrudan içinde tanınan dosya yok.', 'This folder already looks tidy, or it has no recognizable files directly inside.')} /></Card>
          ) : (
            <Card title={de('Önerilen düzen', 'Proposed layout')} padded={false}
              description={de('Yüksek güvenli öneriler seçili geliyor; düşük güvenlileri elle seçebilirsin.', 'High-confidence suggestions come pre-selected; pick low-confidence ones by hand.')}>
              <ul className="divide-y divide-line">
                {groups.map((g) => {
                  const open = expanded.has(g.rel);
                  const allSel = g.items.every((i) => selected.has(i.path));
                  const someSel = g.items.some((i) => selected.has(i.path));
                  return (
                    <li key={g.rel}>
                      <div className="flex items-center gap-3 px-6 py-3 hover:bg-subtle/50">
                        <Checkbox checked={allSel} indeterminate={someSel && !allSel} onChange={() => toggleGroup(g.items)} label={de(`${g.rel} grubunu seç`, `Select group ${g.rel}`)} />
                        <button type="button" onClick={() => toggleExpand(g.rel)} className="flex-1 min-w-0 flex items-center gap-2 text-left" aria-expanded={open}>
                          {open ? <ChevronDown className="w-4 h-4 text-fg-faint shrink-0" aria-hidden /> : <ChevronRight className="w-4 h-4 text-fg-faint shrink-0" aria-hidden />}
                          <span className="font-mono text-small text-fg truncate" title={g.rel}>{g.rel}</span>
                        </button>
                        <span className="text-caption text-fg-faint tabular whitespace-nowrap">{g.items.length} {de('dosya', 'files')} · {formatBytes(g.bytes)}</span>
                        <Badge tone={confidenceTone(g.avg)}>{Math.round(g.avg * 100)}%</Badge>
                      </div>
                      {open && (
                        <ul className="border-t border-line bg-subtle/30">
                          {g.items.slice(0, GROUP_PREVIEW).map((it) => (
                            <li key={it.path} className="flex items-center gap-3 pl-14 pr-6 py-2 border-b border-line/60 last:border-b-0">
                              <Checkbox checked={selected.has(it.path)} onChange={() => toggle(it.path)} label={de(`${it.name} dosyasını seç`, `Select ${it.name}`)} />
                              <div className="min-w-0 flex-1">
                                <p className="text-small text-fg truncate" title={it.path}>{it.name}</p>
                                <p className="text-caption text-fg-faint truncate">{it.reason}</p>
                              </div>
                              <span className="text-caption text-fg-faint tabular whitespace-nowrap">{formatBytes(it.size)}</span>
                              <Badge tone={confidenceTone(it.confidence)}>{Math.round(it.confidence * 100)}%</Badge>
                            </li>
                          ))}
                          {g.items.length > GROUP_PREVIEW && (
                            <li className="pl-14 pr-6 py-2 text-caption text-fg-faint">{de(`… ve ${g.items.length - GROUP_PREVIEW} dosya daha (grup kutusu hepsini kapsar)`, `… and ${g.items.length - GROUP_PREVIEW} more (the group checkbox covers them all)`)}</li>
                          )}
                        </ul>
                      )}
                    </li>
                  );
                })}
              </ul>
            </Card>
          )}

          {plan.skipped.length > 0 && (
            <Card padded={false} title={de('Atlanan dosyalar', 'Skipped files')}
              description={de('Bunlara dokunulmayacak: yarım indirmeler, kısayollar, sistem dosyaları ve tanınmayan türler.', 'These stay as they are: partial downloads, shortcuts, system files and unrecognized types.')}
              actions={<Button size="sm" variant="ghost" onClick={() => setShowSkipped((v) => !v)}>{showSkipped ? de('Gizle', 'Hide') : de('Göster', 'Show')}</Button>}>
              {showSkipped && (
                <ul className="divide-y divide-line">
                  {plan.skipped.slice(0, 200).map((s) => (
                    <li key={s.path} className="flex items-center gap-3 px-6 py-2">
                      <FileQuestion className="w-4 h-4 text-fg-faint shrink-0" aria-hidden />
                      <span className="flex-1 min-w-0 font-mono text-caption text-fg truncate" title={s.path}>{s.path.split('\\').pop()}</span>
                      <span className="text-caption text-fg-faint whitespace-nowrap">{s.reason}</span>
                    </li>
                  ))}
                </ul>
              )}
            </Card>
          )}
        </>
      )}

      <Card title={de('Bu klasör ne için?', 'What is this folder for?')} padded={false}
        description={de('Seçili klasörü ve alt klasörlerini örnekleyip ne için kullanıldığını açıklar (proje, oyun, yedek, fotoğraf arşivi…). Hiçbir şey değiştirmez.', 'Samples the folder and its subfolders and explains what they are for (project, game, backup, photo archive…). Changes nothing.')}
        actions={<Button size="sm" icon={SearchCheck} onClick={() => void describe()} loading={describing} disabled={!root.trim()}>{de('Klasörü açıkla', 'Explain folder')}</Button>}>
        {report ? (
          <ul className="divide-y divide-line">
            <InsightRow f={report.root} root />
            {report.children.map((c) => <InsightRow key={c.path} f={c} />)}
            {report.children.length === 0 && <li className="px-6 py-4 text-small text-fg-muted">{de('Alt klasör yok.', 'No subfolders.')}</li>}
          </ul>
        ) : (
          <div className="px-6 py-5 flex items-center gap-2 text-small text-fg-muted"><Info className="w-4 h-4 shrink-0" aria-hidden />{de('Bir klasör seçip “Klasörü açıkla”ya bas.', 'Pick a folder and press “Explain folder”.')}</div>
        )}
      </Card>

      <Card title={de('Son düzenlemeler', 'Recent runs')} padded={false}
        description={de('Her düzenleme kayıt altındadır; dosyalar özgün yerlerine geri taşınabilir.', 'Every run is recorded; files can be moved back to where they were.')}>
        {history.length === 0 ? (
          <div className="px-6 py-5 text-small text-fg-muted">{de('Henüz düzenleme yapılmadı.', 'Nothing organized yet.')}</div>
        ) : (
          <ul className="divide-y divide-line">
            {history.map((b) => (
              <li key={b.id} className="flex items-center gap-3 px-6 py-3">
                <div className="min-w-0 flex-1">
                  <p className="text-small text-fg">{formatDate(b.ts)} · {b.count} {de('dosya', 'files')} · {formatBytes(b.bytes)}</p>
                  <p className="font-mono text-caption text-fg-faint truncate" title={b.root}>{b.root}</p>
                </div>
                {b.undone
                  ? <Badge tone="neutral">{de('Geri alındı', 'Undone')}</Badge>
                  : <Button size="sm" icon={Undo2} loading={undoing === b.id} onClick={() => void undo(b.id)}>{de('Geri al', 'Undo')}</Button>}
              </li>
            ))}
          </ul>
        )}
      </Card>

      {selectedItems.length > 0 && (
        <div className="fixed bottom-16 left-[calc(236px+50%)] -translate-x-1/2 z-30 animate-slide-up">
          <div className="flex items-center gap-4 pl-5 pr-2 py-2 rounded-lg bg-surface border border-line shadow-overlay">
            <span className="text-small text-fg tabular">{selectedItems.length} {de('dosya', 'files')} · {formatBytes(selectedBytes)}</span>
            <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>{de('Temizle', 'Clear')}</Button>
            <Button size="sm" variant="primary" icon={Wand2} onClick={() => setConfirmOpen(true)} disabled={applying}>{de('Düzenle', 'Organize')}</Button>
          </div>
        </div>
      )}

      <Modal
        isOpen={confirmOpen}
        onClose={() => setConfirmOpen(false)}
        onConfirm={() => void apply()}
        title={de('Seçili dosyalar düzenlensin mi?', 'Organize the selected files?')}
        description={de(
          `${selectedItems.length} dosya (${formatBytes(selectedBytes)}) konularına göre klasörlere taşınacak. Hiçbir şey silinmez veya üzerine yazılmaz; “Son düzenlemeler”den geri alabilirsin.`,
          `${selectedItems.length} files (${formatBytes(selectedBytes)}) will be moved into topic folders. Nothing is deleted or overwritten; you can undo from “Recent runs”.`,
        )}
        details={groups.map((g) => ({ g, n: g.items.filter((i) => selected.has(i.path)).length })).filter((x) => x.n > 0).map((x) => `${x.g.rel} — ${x.n} ${de('dosya', 'files')}`)}
        confirmText={de('Düzenle', 'Organize')}
        isLoading={applying}
      />
    </Page>
  );
};
