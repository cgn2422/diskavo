import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { cbHistory, overlayListApps, paletteApps, paletteSearchFiles } from '../api';
import type { AppWindowInfo, ClipItem, PaletteApp, PaletteFileHit } from '../api';
import { recordUse } from './fuzzy';
import { buildItems, fileQueryFor, parseQuery } from './paletteEngine';
import type { PaletteHost, PaletteItem } from './paletteEngine';

const DATA_TTL_MS = 4000;

export interface UsePalette {
  query: string;
  setQuery: (q: string) => void;
  items: PaletteItem[];
  selected: number;
  setSelected: (i: number) => void;
  moveSelection: (delta: number) => void;
  run: (item: PaletteItem | undefined, alt?: boolean) => Promise<void>;
  /** Dosya indeksi hazırlanıyor mu */
  indexing: boolean;
  /** Dosya araması bekleniyor */
  searchingFiles: boolean;
  refresh: () => void;
  /** Sorgu boş mu (öneri kipi) */
  isSuggestions: boolean;
  mode: ReturnType<typeof parseQuery>['mode'];
}

/**
 * Palet durumu: sorgu, veri önbelleği (pencereler/uygulamalar/pano), gecikmeli dosya araması ve eylem çalıştırma.
 * Veri yalnızca panel görünürken ve gerektiğinde yenilenir (arka planda CPU yakmaz).
 */
export function usePalette(host: PaletteHost, visible: boolean): UsePalette {
  const [query, setQueryState] = useState('');
  const [selected, setSelected] = useState(0);
  const [windows, setWindows] = useState<AppWindowInfo[]>([]);
  const [apps, setApps] = useState<PaletteApp[]>([]);
  const [clips, setClips] = useState<ClipItem[]>([]);
  const [files, setFiles] = useState<PaletteFileHit[]>([]);
  const [indexing, setIndexing] = useState(false);
  const [searchingFiles, setSearchingFiles] = useState(false);
  const lastRefresh = useRef(0);
  const appsLoaded = useRef(false);
  const reqId = useRef(0);
  const hostRef = useRef(host);
  hostRef.current = host;

  const refresh = useCallback(() => {
    const now = Date.now();
    if (now - lastRefresh.current < DATA_TTL_MS) return;
    lastRefresh.current = now;
    void overlayListApps().then(setWindows).catch(() => {});
    void cbHistory().then(setClips).catch(() => {});
    if (!appsLoaded.current) {
      appsLoaded.current = true;
      void paletteApps().then(setApps).catch(() => { appsLoaded.current = false; });
      void paletteSearchFiles('', 1).catch(() => {}); // dosya indeksini arka planda başlat
    }
  }, []);

  // Panel görünür olunca veriyi tazele; gizlenince sorguyu sıfırla (görünürlük Rust olayıyla bildirilir)
  useEffect(() => {
    if (visible) { lastRefresh.current = 0; refresh(); }
    else { setQueryState(''); setSelected(0); setFiles([]); }
  }, [visible, refresh]);

  const setQuery = useCallback((q: string) => {
    setQueryState(q);
    setSelected(0);
    if (q) refresh();
  }, [refresh]);

  // Gecikmeli dosya araması (yalnızca gerektiğinde; eski sonuçlar yeni sorguda gösterilmez)
  const fq = useMemo(() => fileQueryFor(query), [query]);
  useEffect(() => {
    const my = ++reqId.current;
    if (!fq) { setFiles([]); setSearchingFiles(false); setIndexing(false); return; }
    setSearchingFiles(true);
    let timer: number | undefined;
    let tries = 0;
    const go = async () => {
      try {
        const res = await paletteSearchFiles(fq, 30);
        if (my !== reqId.current) return;
        setFiles(res.hits);
        setIndexing(!res.ready);
        // İndeks ilk kez kuruluyorsa ya da tazeleniyorsa kısa aralıkla yeniden dene (yeni dosyalar görünsün)
        // Sonuç boşken birkaç kez daha dener: indeks yenileniyor olabilir ya da dosya az önce oluşturulmuş olabilir
        if (!res.ready || res.building) { if (tries++ < 25) { timer = window.setTimeout(go, 700); return; } }
        else if (res.hits.length === 0 && tries++ < 4) { timer = window.setTimeout(go, 1600); return; }
        setSearchingFiles(false);
      } catch {
        if (my === reqId.current) setSearchingFiles(false);
      }
    };
    timer = window.setTimeout(go, 130);
    return () => { if (timer) window.clearTimeout(timer); };
  }, [fq]);

  const items = useMemo(
    () => buildItems(query, host, { windows, apps, clips, files: fq ? files : [] }),
    [query, host, windows, apps, clips, files, fq],
  );

  useEffect(() => { setSelected((s) => Math.min(s, Math.max(0, items.length - 1))); }, [items.length]);

  const moveSelection = useCallback((delta: number) => {
    setSelected((s) => {
      const n = items.length;
      if (n === 0) return 0;
      return (s + delta + n) % n;
    });
  }, [items.length]);

  const run = useCallback(async (item: PaletteItem | undefined, alt = false) => {
    if (!item) return;
    const action = alt ? item.alt : { label: '', run: item.run, keepOpen: item.keepOpen };
    if (!action) return;
    try {
      if (!alt && item.track) recordUse(item.id);
      await action.run();
      const keep = alt ? !!item.alt?.keepOpen : !!item.keepOpen;
      if (keep) { lastRefresh.current = 0; refresh(); }
      else await hostRef.current.hide();
    } catch (e) {
      hostRef.current.flash(e instanceof Error ? e.message : String(e));
    }
  }, [refresh]);

  return { query, setQuery, items, selected, setSelected, moveSelection, run, indexing, searchingFiles, refresh, isSuggestions: !query.trim(), mode: parseQuery(query).mode };
}
