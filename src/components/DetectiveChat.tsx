import React, { useEffect, useMemo, useRef, useState } from 'react';
import { X, RotateCcw, ArrowRight, Search, MessageCircle, Copy, Check, ShieldCheck } from 'lucide-react';
import { Button, cx } from './ui';
import { getGrowthReport } from '../api';
import { askDetective, type DetectiveAnswer, type DetectiveContext, type DetectiveLang } from '../storageDetective';
import type { ScanResult, CleanupSummary, DuplicateResult, QuarantineRecord, DriveInfo, ScanHistoryRecord, GrowthReport, StartupOverview } from '../types';
import type { NavTab } from './Sidebar';
import { useI18n } from '../i18n';

interface Props {
  scan: ScanResult | null;
  cleanup: CleanupSummary | null;
  duplicates: DuplicateResult | null;
  quarantine: QuarantineRecord[];
  drives: DriveInfo[];
  history: ScanHistoryRecord[];
  startup: StartupOverview | null;
  onNavigate: (tab: NavTab) => void;
}

interface QA {
  question: string;
  answer: DetectiveAnswer;
}

const STORAGE_KEY = 'deepclean_detective_qa';
const THINK_MS = 380;

function loadStoredQA(): QA[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x) => x && typeof x.question === 'string' && x.answer && Array.isArray(x.answer.paragraphs)).slice(-30);
  } catch {
    return [];
  }
}

function answerToText(q: string, a: DetectiveAnswer): string {
  const lines = [`Soru: ${q}`, `${a.title}`, ...a.paragraphs];
  if (a.facts.length) lines.push('', ...a.facts.map((f) => `${f.label}: ${f.value}`));
  return lines.join('\n');
}

/** Floating Storage Detective chat in the bottom-right corner. */
export const DetectiveChat: React.FC<Props> = ({ scan, cleanup, duplicates, quarantine, drives, history, startup, onNavigate }) => {
  const { t, lang } = useI18n();
  const dl: DetectiveLang = lang === 'tr' ? 'tr' : 'en';
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [qa, setQa] = useState<QA[]>(() => loadStoredQA());
  const [thinking, setThinking] = useState(false);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const [growth, setGrowth] = useState<GrowthReport | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const thinkTimer = useRef<number | null>(null);

  useEffect(() => {
    let cancelled = false;
    getGrowthReport().then((g) => { if (!cancelled) setGrowth(g); }).catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Sohbeti kalıcı sakla (yerelde kalır, hiçbir yere gitmez)
  useEffect(() => {
    try {
      if (qa.length === 0) localStorage.removeItem(STORAGE_KEY);
      else localStorage.setItem(STORAGE_KEY, JSON.stringify(qa.slice(-30)));
    } catch { /* yoksay: kota dolabilir */ }
  }, [qa]);

  useEffect(() => () => { if (thinkTimer.current) window.clearTimeout(thinkTimer.current); }, []);

  useEffect(() => {
    if (open) {
      const el = listRef.current;
      if (el) el.scrollTop = el.scrollHeight;
      inputRef.current?.focus();
    }
  }, [open, qa, thinking]);

  // Ctrl+/ ile aç/kapat, Escape ile kapat
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === '/') {
        e.preventDefault();
        setOpen((v) => !v);
        return;
      }
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const ctx: DetectiveContext = { scan, cleanup, duplicates, quarantine, drives, history, growth, startup };

  const ask = (text?: string) => {
    const query = (text ?? q).trim();
    if (!query || thinking) return;
    const previous = qa.length > 0 ? qa[qa.length - 1].answer : null;
    setThinking(true);
    setQ('');
    if (thinkTimer.current) window.clearTimeout(thinkTimer.current);
    thinkTimer.current = window.setTimeout(() => {
      const answer = askDetective(query, ctx, dl, previous);
      setQa((prev) => [...prev, { question: query, answer }]);
      setThinking(false);
    }, THINK_MS);
  };

  const clearAll = () => {
    setQa([]);
    try { localStorage.removeItem(STORAGE_KEY); } catch { /* yoksay */ }
  };

  const lastScan = useMemo(() => {
    if (history.length === 0) return null;
    return history.reduce((a, b) => (new Date(a.scanned_at.replace(' ', 'T')).getTime() >= new Date(b.scanned_at.replace(' ', 'T')).getTime() ? a : b));
  }, [history]);

  const chipGroups: Array<{ label: string; items: string[] }> = dl === 'tr'
    ? [
        { label: t('detective.group.analyze'), items: ['Durum özeti ver', 'Disk ne zaman dolacak?', 'Bana 10 GB aç', 'Videolarım ne kadar?', 'Dosyalarımın yaş dağılımı'] },
        { label: t('detective.group.action'), items: ['Kopyalar nerede?', 'Eski dosyaları göster', 'Başlangıçta ne var?', 'Geliştirici önbellekleri'] },
        { label: t('detective.group.tools'), items: ['Raporu PDF kaydet', 'PDF’i Word’e çevir', 'Yaşam döngüsü nedir?', 'Silme güvenli mi?'] },
      ]
    : [
        { label: t('detective.group.analyze'), items: ['Status summary', 'When will my disk fill up?', 'Free 10 GB for me', 'How big are my videos?', 'File age profile'] },
        { label: t('detective.group.action'), items: ['Where are duplicates?', 'Show old files', "What's on startup?", 'Developer caches'] },
        { label: t('detective.group.tools'), items: ['Save the report as PDF', 'Convert PDF to Word', 'What is lifecycle?', 'Is deleting safe?'] },
      ];

  const go = (tab: NavTab) => { setOpen(false); onNavigate(tab); };

  const copyAnswer = (text: string, idx: number) => {
    try {
      void navigator.clipboard?.writeText(text);
    } catch { /* yoksay */ }
    setCopiedAt(idx);
    window.setTimeout(() => setCopiedAt((v) => (v === idx ? null : v)), 1600);
  };

  return (
    <>
      {!open && (
        <button
          onClick={() => setOpen(true)}
          title={`${t('nav.detective')} · ${t('detective.shortcut')}`}
          aria-label={t('nav.detective')}
          aria-expanded={false}
          className="fixed bottom-5 right-5 z-40 h-10 pl-3 pr-4 rounded-full bg-fg text-canvas shadow-overlay hover:bg-fg/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent transition-colors flex items-center gap-2 text-small font-medium"
        >
          <MessageCircle className="w-4 h-4" />
          <span>{t('nav.detective')}</span>
          <kbd className="hidden sm:inline-flex items-center rounded border border-canvas/30 px-1.5 text-[10px] leading-4 opacity-80 font-mono">Ctrl+/</kbd>
        </button>
      )}

      {open && (
        <div
          className="fixed bottom-5 right-5 z-50 w-[440px] max-w-[calc(100vw-2rem)] h-[560px] max-h-[calc(100vh-2.5rem)] flex flex-col rounded-lg border border-line bg-surface shadow-overlay overflow-hidden"
          role="dialog"
          aria-modal="false"
          aria-label={t('nav.detective')}
        >
          {/* Header bar */}
          <div className="flex items-center gap-2.5 px-4 py-3 border-b border-line bg-surface">
            <span className="w-8 h-8 rounded-lg bg-subtle border border-line flex items-center justify-center shrink-0">
              <ShieldCheck className="w-4 h-4 text-fg" aria-hidden />
            </span>
            <div className="min-w-0">
              <span className="text-small font-semibold text-fg block truncate leading-tight">{t('nav.detective')}</span>
              <span className="text-caption text-fg-faint block truncate leading-tight">
                {lastScan ? t('detective.data.fresh').replace('{date}', lastScan.scanned_at) : t('detective.data.none')}
              </span>
            </div>
            <div className="ml-auto flex items-center gap-1">
              {qa.length > 0 && (
                <Button size="sm" variant="ghost" icon={RotateCcw} onClick={clearAll} title={t('detective.clear')}>
                  <span className="sr-only">{t('detective.clear')}</span>
                </Button>
              )}
              <Button size="sm" variant="ghost" icon={X} onClick={() => setOpen(false)} title={t('detective.close')}>
                <span className="sr-only">{t('detective.close')}</span>
              </Button>
            </div>
          </div>

          {/* Messages */}
          <div ref={listRef} className="flex-1 overflow-y-auto px-4 py-3 space-y-4" aria-live="polite">
            {qa.length === 0 && !thinking ? (
              <div className="h-full flex flex-col justify-center gap-4 px-1">
                <div>
                  <p className="text-body font-medium text-fg">{t('detective.askTitle')}</p>
                  <p className="text-small text-fg-muted mt-1 leading-relaxed">{t('detective.empty.desc')}</p>
                </div>
                <div className="space-y-3">
                  {chipGroups.map((group) => (
                    <div key={group.label}>
                      <p className="text-caption font-medium text-fg-faint uppercase tracking-wide mb-1">{group.label}</p>
                      <div className="flex flex-wrap gap-1.5">
                        {group.items.map((ex) => (
                          <button key={ex} onClick={() => ask(ex)} className="px-2.5 py-1.5 rounded-md border border-line text-caption text-fg-muted hover:bg-subtle hover:text-fg hover:border-line-strong transition-colors text-left">
                            {ex}
                          </button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
                <p className="text-caption text-fg-faint font-mono">{t('detective.shortcut')}</p>
              </div>
            ) : (
              qa.map((item, i) => (
                <div key={i} className="space-y-2">
                  <div className="flex justify-end">
                    <div className="max-w-[85%] px-3 py-2 rounded-lg bg-subtle text-fg text-small whitespace-pre-wrap">
                      {item.question}
                    </div>
                  </div>
                  <div className="flex justify-start">
                    <div className="group/answer max-w-[96%] rounded-lg border border-line bg-surface px-3 py-2.5 space-y-2">
                      <div className="flex items-start justify-between gap-2">
                        <p className="text-small font-semibold text-fg leading-snug">{item.answer.title}</p>
                        <button
                          onClick={() => copyAnswer(answerToText(item.question, item.answer), i)}
                          title={copiedAt === i ? t('detective.copied') : t('detective.copy')}
                          aria-label={copiedAt === i ? t('detective.copied') : t('detective.copy')}
                          className="w-6 h-6 rounded-md inline-flex items-center justify-center text-fg-faint hover:text-fg hover:bg-hover opacity-0 group-hover/answer:opacity-100 focus-visible:opacity-100 transition-opacity shrink-0"
                        >
                          {copiedAt === i ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                        </button>
                      </div>
                      {item.answer.paragraphs.map((p, j) => (
                        <p key={j} className={cx('text-caption text-fg-muted whitespace-pre-wrap', j > 0 && 'font-mono break-all selectable')}>{p}</p>
                      ))}
                      {item.answer.facts.length > 0 && (
                        <div className="space-y-1 pt-0.5">
                          {item.answer.facts.slice(0, 10).map((f, j) => (
                            <div key={j} className="flex items-baseline justify-between gap-3 text-caption border-b border-line/60 py-0.5">
                              <span className="text-fg-faint shrink-0 truncate max-w-[55%]">{f.label}</span>
                              <span className="text-fg tabular text-right font-mono">{f.value}</span>
                            </div>
                          ))}
                          {item.answer.facts.length > 10 && <p className="text-caption text-fg-faint">+{item.answer.facts.length - 10}…</p>}
                        </div>
                      )}
                      {item.answer.actions.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {item.answer.actions.map((a) => (
                            <button key={a.tab + a.label} onClick={() => go(a.tab as NavTab)} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md border border-line bg-subtle text-fg text-caption font-medium hover:bg-hover transition-colors">
                              {a.label}
                              <ArrowRight className="w-3 h-3" />
                            </button>
                          ))}
                        </div>
                      )}
                      {i === qa.length - 1 && item.answer.suggestions && item.answer.suggestions.length > 0 && (
                        <div className="flex flex-wrap gap-1.5 pt-1 border-t border-line/60 mt-1">
                          {item.answer.suggestions.map((s) => (
                            <button key={s} onClick={() => ask(s)} className="px-2 py-1 rounded-full border border-line text-caption text-fg-muted hover:bg-subtle hover:text-fg transition-colors">
                              {s}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))
            )}
            {thinking && (
              <div className="flex justify-start" aria-label={t('detective.thinking')}>
                <div className="rounded-lg border border-line bg-surface px-4 py-3 flex items-center gap-2">
                  <span className="text-caption text-fg-faint">{t('detective.thinking')}</span>
                  <span className="flex items-center gap-1">
                    {[0, 1, 2].map((d) => (
                      <span key={d} className="w-1.5 h-1.5 rounded-full bg-fg-faint animate-bounce" style={{ animationDelay: `${d * 140}ms` }} />
                    ))}
                  </span>
                </div>
              </div>
            )}
          </div>

          {/* Input */}
          <div className="px-3 py-3 border-t border-line bg-surface">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-fg-faint absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  ref={inputRef}
                  value={q}
                  onChange={(e) => setQ(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter') ask(); }}
                  placeholder={t('detective.placeholder')}
                  aria-label={t('detective.ask')}
                  className="w-full bg-canvas border border-line rounded-md pl-9 pr-3 py-2 text-small focus:border-line-strong outline-none focus:ring-2 focus:ring-accent/20"
                />
              </div>
              <Button size="sm" variant="primary" icon={ArrowRight} onClick={() => ask()} disabled={!q.trim() || thinking} title={t('detective.ask')}>
                <span className="sr-only">{t('detective.ask')}</span>
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
