import React, { useEffect, useState } from 'react';
import { ArrowRight, FileText, FileType2, Image, FolderOpen, RefreshCw, Sparkles, Info } from 'lucide-react';
import { Card, Page, PageHeader, Button, Badge, Banner, TextField, Select, EmptyState, cx } from '../components/ui';
import {
  ConvertOutcome,
  formatBytes,
  pickConvertInput,
  pickConvertOutput,
  convertTargets,
  suggestConvertOutput,
  convertFile,
  openInExplorer,
} from '../api';
import { useI18n } from '../i18n';

interface Props {
  onToast: (msg: string, isError?: boolean) => void;
  /** Pre-selected source file when arriving from the right-click menu (--convert). */
  presetPath?: string | null;
}

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif'];

const extOf = (path: string) => (path.split('.').pop() || '').toLowerCase();

export const ConverterPage: React.FC<Props> = ({ onToast, presetPath }) => {
  const { t } = useI18n();
  const [input, setInput] = useState('');
  const [targets, setTargets] = useState<string[]>([]);
  const [target, setTarget] = useState('');
  const [output, setOutput] = useState('');
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ConvertOutcome | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);

  const sourceExt = extOf(input);

  const refreshTargets = async (path: string, preferred?: string) => {
    if (!path) {
      setTargets([]);
      setTarget('');
      setOutput('');
      return;
    }
    const list = await convertTargets(path);
    setTargets(list);
    const ext = extOf(path);
    const auto = preferred && list.includes(preferred)
      ? preferred
      : ext === 'pdf' && list.includes('docx')
        ? 'docx'
        : ext === 'docx' && list.includes('pdf')
          ? 'pdf'
          : list[0] || '';
    setTarget(auto);
    if (auto) setOutput(await suggestConvertOutput(path, auto));
  };

  const chooseTarget = async (next: string) => {
    setTarget(next);
    if (input) setOutput(await suggestConvertOutput(input, next));
  };

  const pickFile = async () => {
    setPicking(true);
    setError(null);
    try {
      const path = await pickConvertInput();
      if (path) {
        setInput(path);
        setResult(null);
        await refreshTargets(path);
      }
    } catch (e: any) {
      setError(String(e));
    } finally {
      setPicking(false);
    }
  };

  // Explorer sağ tık menüsü ile açıldıysa dosyayı hazır getir.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const preset = params.get('convert');
    if (preset) {
      setInput(preset);
      void refreshTargets(preset);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Sağ tık "dönüştür" isteği: kaynak dosyayı ve hedefleri hazırla.
  useEffect(() => {
    if (presetPath) {
      setInput(presetPath);
      setResult(null);
      void refreshTargets(presetPath);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [presetPath]);

  const run = async () => {
    if (!input.trim()) {
      setError(t('converter.needInput'));
      return;
    }
    setBusy(true);
    setError(null);
    setResult(null);
    try {
      const res = await convertFile(input, output, target);
      setResult(res);
      onToast(t('converter.result.title'), false);
    } catch (e: any) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const presets: Array<{ id: string; label: string; from: string[]; to: string }> = [
    { id: 'pdf-to-word', label: t('converter.preset.pdfToWord'), from: ['pdf'], to: 'docx' },
    { id: 'pdf-to-txt', label: t('converter.preset.pdfToTxt'), from: ['pdf'], to: 'txt' },
    { id: 'word-to-pdf', label: t('converter.preset.wordToPdf'), from: ['docx'], to: 'pdf' },
    { id: 'img-to-pdf', label: t('converter.preset.imgToPdf'), from: IMAGE_EXT, to: 'pdf' },
    { id: 'png-to-webp', label: t('converter.preset.pngToWebp'), from: ['png'], to: 'webp' },
    { id: 'png-to-jpg', label: t('converter.preset.pngToJpg'), from: ['png'], to: 'jpg' },
    { id: 'jpg-to-webp', label: t('converter.preset.jpgToWebp'), from: ['jpg', 'jpeg'], to: 'webp' },
    { id: 'jpg-to-png', label: t('converter.preset.jpgToPng'), from: ['jpg', 'jpeg'], to: 'png' },
    { id: 'webp-to-png', label: t('converter.preset.webpToPng'), from: ['webp'], to: 'png' },
    { id: 'bmp-to-png', label: t('converter.preset.bmpToPng'), from: ['bmp'], to: 'png' },
    { id: 'gif-to-png', label: t('converter.preset.gifToPng'), from: ['gif'], to: 'png' },
    { id: 'csv-to-json', label: t('converter.preset.csvToJson'), from: ['csv'], to: 'json' },
    { id: 'json-to-csv', label: t('converter.preset.jsonToCsv'), from: ['json'], to: 'csv' },
    { id: 'csv-to-xlsx', label: t('converter.preset.csvToXlsx'), from: ['csv'], to: 'xlsx' },
    { id: 'json-to-xlsx', label: t('converter.preset.jsonToXlsx'), from: ['json'], to: 'xlsx' },
    { id: 'xlsx-to-csv', label: t('converter.preset.xlsxToCsv'), from: ['xlsx'], to: 'csv' },
    { id: 'xlsx-to-json', label: t('converter.preset.xlsxToJson'), from: ['xlsx'], to: 'json' },
    { id: 'xlsx-to-pdf', label: t('converter.preset.xlsxToPdf'), from: ['xlsx'], to: 'pdf' },
    { id: 'csv-to-md', label: t('converter.preset.csvToMd'), from: ['csv', 'json', 'xlsx'], to: 'md' },
    { id: 'md-to-html', label: t('converter.preset.mdToHtml'), from: ['md', 'markdown'], to: 'html' },
    { id: 'html-to-txt', label: t('converter.preset.htmlToTxt'), from: ['html', 'htm'], to: 'txt' },
  ];

  const applyPreset = async (to: string) => {
    if (!targets.includes(to)) {
      setError(t('converter.unsupported'));
      return;
    }
    await chooseTarget(to);
  };

  return (
    <Page>
      <PageHeader title={t('converter.title')} description={t('converter.desc')} />

      <Banner tone="accent" icon={Sparkles} title={t('converter.banner.title')}>
        {t('converter.banner.desc')}
      </Banner>

      <Card title={t('converter.file.label')}>
        <div className="flex flex-wrap items-end gap-2">
          <label className="flex-1 min-w-[260px]">
            <span className="text-caption text-fg-faint">{t('converter.file.label')}</span>
            <TextField value={input} onChange={(e) => setInput(e.target.value)} placeholder={t('converter.file.placeholder')} />
          </label>
          <Button icon={FolderOpen} onClick={pickFile} loading={picking}>{t('converter.file.pick')}</Button>
          {sourceExt && <Badge tone="neutral">{sourceExt.toUpperCase()}</Badge>}
        </div>

        <div className="mt-3 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
          <label>
            <span className="text-caption text-fg-faint">{t('converter.target')}</span>
            <Select
              value={target}
              onChange={(e) => void chooseTarget(e.target.value)}
              options={targets.map((x) => ({ value: x, label: x.toUpperCase() }))}
              disabled={targets.length === 0}
            />
          </label>
          <label className="md:col-span-2">
            <span className="text-caption text-fg-faint">{t('converter.output')}</span>
            <div className="flex gap-2">
              <TextField value={output} onChange={(e) => setOutput(e.target.value)} placeholder={t('converter.outputHint')} />
              <Button
                variant="secondary"
                icon={FileType2}
                onClick={async () => {
                  const chosen = await pickConvertOutput(output.split(/[\\/]/).pop() || `donustur.${target}`, target);
                  if (chosen) setOutput(chosen);
                }}
                disabled={!target}
              >
                {t('converter.outputPick')}
              </Button>
            </div>
          </label>
        </div>

        <div className="mt-4 flex items-center gap-2">
          <Button variant="primary" icon={ArrowRight} onClick={run} loading={busy} disabled={!input || !target}>
            {busy ? t('converter.working') : t('converter.convert')}
          </Button>
          <Button
            variant="ghost"
            icon={RefreshCw}
            onClick={() => void refreshTargets(input, target)}
            disabled={!input}
          >
            {t('converter.reset')}
          </Button>
        </div>

        {error && (
          <p className="mt-3 text-small text-danger" role="alert">{error}</p>
        )}
      </Card>

      {result && (
        <Banner tone="success" icon={FileText} title={t('converter.result.title')}>
          <p>{t('converter.result.desc')
            .replace('{from}', result.source_format.toUpperCase())
            .replace('{to}', result.target_format.toUpperCase())
            .replace('{size}', formatBytes(result.written_bytes))}</p>
          <p className="mt-1 font-mono text-caption break-all">{result.output_path}</p>
          {result.note && <p className="mt-1 text-caption opacity-80">{result.note}</p>}
          <div className="mt-2">
            <Button size="sm" variant="secondary" icon={FolderOpen} onClick={() => void openInExplorer(result.output_path).catch(()=>{})}>
              {t('converter.result.open')}
            </Button>
          </div>
        </Banner>
      )}

      <Card title={t('converter.presets.title')} description={t('converter.presets.desc')}>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
          {presets.map((p) => {
            const ready = p.from.includes(sourceExt) && targets.includes(p.to);
            return (
              <button
                key={p.id}
                onClick={() => void applyPreset(p.to)}
                className={cx(
                  'text-left px-3 py-2.5 rounded-md border text-small transition-colors',
                  ready ? 'border-accent bg-accent-soft/40 text-fg' : 'border-line text-fg-muted hover:bg-subtle'
                )}
              >
                {p.label}
              </button>
            );
          })}
        </div>
        {!input && <p className="mt-3 text-caption text-fg-faint">{t('converter.presets.hint')}</p>}
      </Card>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <Card title={t('converter.matrix.title')} description={t('converter.matrix.desc')}>
          <table className="w-full text-small">
            <thead>
              <tr className="text-left text-caption text-fg-faint">
                <th className="py-1 font-medium">{t('converter.matrix.source')}</th>
                <th className="py-1 font-medium">{t('converter.matrix.target')}</th>
              </tr>
            </thead>
            <tbody className="text-fg-muted">
              {[
                ['PDF', 'DOCX, TXT, MD, HTML'],
                ['DOCX', 'PDF, TXT, MD, HTML'],
                ['TXT / MD / HTML', 'PDF, DOCX, MD, HTML, XLSX'],
                ['CSV / JSON / XLSX', 'Birbirine + MD tablosu, TXT, PDF'],
                ['PNG / JPG / WEBP / BMP / GIF', 'PDF + PNG / JPG / WEBP / BMP / GIF (↔)'],
              ].map(([a, b]) => (
                <tr key={a} className="border-t border-line">
                  <td className="py-1.5 pr-2">{a}</td>
                  <td className="py-1.5">{b}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>

        <Card title={<span className="flex items-center gap-2"><Info className="w-4 h-4 text-fg-faint" />{t('converter.limits.title')}</span>}>
          <ul className="text-small text-fg-muted space-y-2">
            <li>{t('converter.limits.scan')}</li>
            <li>{t('converter.limits.font')}</li>
            <li>{t('converter.limits.local')}</li>
            <li>{t('converter.limits.image')}</li>
            <li>{t('converter.limits.xlsx')}</li>
          </ul>
          {!input && (
            <EmptyState icon={Image} title={t('converter.empty.title')} description={t('converter.empty.desc')} />
          )}
        </Card>
      </div>
    </Page>
  );
};


