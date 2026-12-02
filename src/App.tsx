import { useState, useEffect, useCallback, useRef } from 'react';
import { Sidebar, NavTab } from './components/Sidebar';
import { OverviewPage } from './pages/OverviewPage';
import { ScanAnalysisPage } from './pages/ScanAnalysisPage';
import { LargeFilesPage } from './pages/LargeFilesPage';
import { DuplicatesPage } from './pages/DuplicatesPage';
import { CleanupPage } from './pages/CleanupPage';
import { QuarantinePage } from './pages/QuarantinePage';
import { ReportsPage } from './pages/ReportsPage';
import { VaultPage } from './pages/VaultPage';
import { ClipboardPage } from './pages/ClipboardPage';
import { StartupPage } from './pages/StartupPage';
import { SettingsPage } from './pages/SettingsPage';
import { EmptyFoldersPage } from './pages/EmptyFoldersPage';
import { TimeMachinePage } from './pages/TimeMachinePage';
import { AppLibraryPage } from './pages/AppLibraryPage';
import { StoragePlannerPage } from './pages/StoragePlannerPage';
import { RulesPage } from './pages/RulesPage';
import { ProjectArtifactsPage } from './pages/ProjectArtifactsPage';
import { StorageMapPage } from './pages/StorageMapPage';
import { MediaAnalysisPage } from './pages/MediaAnalysisPage';
import { AssistantPage } from './pages/AssistantPage';
import { OrganizerPage } from './pages/OrganizerPage';
import { DetectiveChat } from './components/DetectiveChat';
import { MaintenanceCenterPage } from './pages/MaintenanceCenterPage';
import { LifecyclePage } from './pages/LifecyclePage';
import { UninstallPage } from './pages/UninstallPage';
import { HealthCheckPage } from './pages/HealthCheckPage';
import { GrowthPage } from './pages/GrowthPage';
import { ConverterPage } from './pages/ConverterPage';
import { SpeedTestPage } from './pages/SpeedTestPage';
import { CommandPalette } from './components/CommandPalette';
import { OnboardingWizard } from './components/OnboardingWizard';
import { loadPrefs, savePrefs } from './store';
import { useI18n } from './i18n';
import {
  DriveInfo,
  ScanResult,
  DuplicateResult,
  CleanupSummary,
  QuarantineRecord,
  QuarantineRequest,
  ScanHistoryRecord,
  ScanProgress,
  StartupItem,
  StartupOverview,
} from './types';
import {
  getDrives,
  pickFolder,
  startScan,
  cancelScan,
  findDuplicates,
  getCleanupRecommendations,
  quarantineFiles,
  cleanCandidates,
  takePendingScan,
  takePendingQuarantine,
  takePendingConvert,
  onScanProgress,
  openFile,
  formatBytes,
  restoreQuarantine,
  deleteQuarantinePermanent,
  getQuarantineRecords,
  getScanHistory,
  getStartupOverview,
  setStartupItemEnabled,
  getAdminScanState,
  relaunchElevatedScan,
  relaunchElevated,
  onDiskPressure,
  onTrayDiskCheck,
  onSecondInstance,
  onNavigateTab,
  hudGetConfig,
  hudSetConfig,
} from './api';
import { AlertCircle, CheckCircle2, X } from 'lucide-react';

/** Truncate an error list for toast (cleanup may produce thousands of lines). */
function summarizeErrors(errors: string[], max = 3): string {
  const head = errors.slice(0, max).join(' | ');
  return errors.length > max ? `${head} (+${errors.length - max} hata daha)` : head;
}

export function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('overview');
  const [converterPreset, setConverterPreset] = useState<string | null>(null);
  const [drives, setDrives] = useState<DriveInfo[]>([]);
  const [selectedPath, setSelectedPath] = useState<string>('');
  const [currentScan, setCurrentScan] = useState<ScanResult | null>(null);
  const [currentDuplicates, setCurrentDuplicates] = useState<DuplicateResult | null>(null);
  const [cleanupSummary, setCleanupSummary] = useState<CleanupSummary | null>(null);
  const [quarantineRecords, setQuarantineRecords] = useState<QuarantineRecord[]>([]);
  const [scanHistory, setScanHistory] = useState<ScanHistoryRecord[]>([]);
  const [startupOverview, setStartupOverview] = useState<StartupOverview | null>(null);

  const [isScanning, setIsScanning] = useState<boolean>(false);
  const [scanProgress, setScanProgress] = useState<ScanProgress | null>(null);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [isElevated, setIsElevated] = useState<boolean>(false);
  const [backupPrivilege, setBackupPrivilege] = useState<boolean>(false);
  const [isAdminLaunching, setIsAdminLaunching] = useState<boolean>(false);
  const autoAdminScanDone = useRef(false);
  const [scanStartedAt, setScanStartedAt] = useState<number | null>(null);
  const [toast, setToast] = useState<{ message: string; isError: boolean } | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [onboardingOpen, setOnboardingOpen] = useState<boolean>(() => {
    try {
      return !localStorage.getItem('deepclean_onboarded');
    } catch {
      return false;
    }
  });
  const [autoScanTick, setAutoScanTick] = useState(0);
  const notifiedDrives = useRef<Set<string>>(new Set());

  const { t, lang } = useI18n();
  const locale = lang === 'tr' ? 'tr-TR' : 'en-GB';

  const showToast = useCallback((message: string, isError = false) => {
    setToast({ message, isError });
    setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 4500);
  }, []);

  // Initial data loading: kritik veriler önce, ağır olanlar arka planda
  const loadInitialData = useCallback(async () => {
    try {
      const [drivesList, qRecords, history] = await Promise.all([
        getDrives(),
        getQuarantineRecords(),
        getScanHistory(),
      ]);
      setDrives(drivesList);
      setQuarantineRecords(qRecords);
      setScanHistory(history);
      if (drivesList.length > 0 && !selectedPath) {
        setSelectedPath(drivesList[0].mount_point);
      }
      // Ağır taramalar yalnızca pencere görünürken çalışır; tepsi/arka plan açılışında CPU yakmaz.
      const runWhenVisible = async (job: () => void) => {
        // WebView2, gizli Tauri penceresinde de visibilityState='visible' döner; gerçek durumu pencereden sor.
        try {
          const { getCurrentWindow } = await import('@tauri-apps/api/window');
          const win = getCurrentWindow();
          if (!(await win.isVisible())) {
            const un = await win.onFocusChanged(({ payload }) => { if (payload) { un(); job(); } });
            return;
          }
        } catch { /* tarayıcı/dev: hemen çalıştır */ }
        job();
      };
      void runWhenVisible(() => {
        void getCleanupRecommendations().then(setCleanupSummary).catch((e) => console.error('Cleanup load error:', e));
        void getStartupOverview().then(setStartupOverview).catch((e) => console.error('Startup load error:', e));
      });
    } catch (e: any) {
      console.error('Initial load error:', e);
    }
  }, [selectedPath]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  // Klavye kısayolları: sekmeler ve yenileme (yazı alanlarında devre dışı)
  useEffect(() => {
    const order: NavTab[] = ['overview', 'scan', 'large_files', 'duplicates', 'storage_map', 'cleanup', 'rules', 'quarantine', 'reports'];
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey) {
        const n = Number(e.key);
        if (n >= 1 && n <= 9) { e.preventDefault(); setActiveTab(order[n - 1]); }
        if (e.key.toLowerCase() === 'r') { e.preventDefault(); void loadInitialData(); }
        if (e.key.toLowerCase() === 'k') { e.preventDefault(); setPaletteOpen((p) => !p); }
        if (e.key.toLowerCase() === 'h') { e.preventDefault(); void hudGetConfig().then((c) => hudSetConfig({ ...c, enabled: !c.enabled })); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [loadInitialData]);

  // Haftalık otomatik analiz: uygulama açıkken (tepside) saatte bir kontrol edilir.
  // Yalnızca okuma yapar; hiçbir dosya taşınmaz veya silinmez.
  useEffect(() => {
    const id = window.setInterval(() => setAutoScanTick((t) => t + 1), 60 * 60 * 1000);
    return () => window.clearInterval(id);
  }, []);

  // Tepsideki disk izleyicisinden gelen doluluk uyarısı (oturum başına bir kez).
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    onDiskPressure((drive) => {
      if (notifiedDrives.current.has(drive.mount_point)) return;
      notifiedDrives.current.add(drive.mount_point);
      const pct = drive.total_bytes > 0 ? Math.round((drive.used_bytes / drive.total_bytes) * 100) : 0;
      showToast(
        t('toast.diskFull').replace('{drive}', drive.mount_point).replace('{pct}', String(pct)),
        true
      );
      void getDrives().then(setDrives).catch(() => {});
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [showToast]);

  // Tepsi menüsünden "Diski kontrol et".
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    onTrayDiskCheck(() => {
      void loadInitialData();
      showToast(t('toast.diskUpdated'), false);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [loadInitialData, showToast]);

  const finishOnboarding = useCallback(() => {
    try {
      localStorage.setItem('deepclean_onboarded', '1');
    } catch {
      /* if localStorage is unavailable, the wizard only closes for this session */
    }
    setOnboardingOpen(false);
  }, []);

  // Canlı ilerleme: yalnızca tarama sürerken dinlenir
  useEffect(() => {
    if (!isScanning) {
      setScanProgress(null);
      return;
    }
    let disposed = false;
    let unlisten: (() => void) | undefined;
    onScanProgress((p) => {
      if (!disposed) setScanProgress(p);
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [isScanning]);

  // Folder selection
  const handlePickFolder = async () => {
    try {
      const folder = await pickFolder();
      if (folder) {
        setSelectedPath(folder);
        showToast(t('toast.folderPicked').replace('{path}', folder), false);
      }
    } catch (e: any) {
      showToast(`${t('toast.folderPickFailed')} ${e}`, true);
    }
  };

  // Start Scan
  const handleStartScan = useCallback(
    async (path: string, exclusions: string[] = []) => {
      if (!path.trim()) {
        showToast(t('toast.pathRequired'), true);
        return;
      }

      try {
        setIsScanning(true);
        setScanStartedAt(Date.now());
        setSelectedPath(path);
        showToast(t('toast.scanStarted').replace('{path}', path), false);

        const result = await startScan(path, exclusions);
        setCurrentScan(result);

        // Refresh history
        const history = await getScanHistory();
        setScanHistory(history);

        // Son tarama konumu ve zamanı: haftalık otomatik analiz bu bilgiyi kullanır.
        const prefs = loadPrefs();
        savePrefs({ ...prefs, lastScanPath: path, lastAutoScanAt: Date.now() });

        showToast(
          t('toast.scanDone').replace('{n}', result.total_files.toLocaleString(locale)),
          false
        );
      } catch (e: any) {
        showToast(`${t('toast.scanError')} ${e}`, true);
      } finally {
        setIsScanning(false);
        setScanStartedAt(null);
      }
    },
    [showToast]
  );

  // Otomatik pilot: yalnızca kullanıcı ayarlardan açtıysa, haftalık analizden
  // sonra DÜŞÜK riskli adayları onaylı akışla karantinaya alır (silmez).
  const runAutoPilot = useCallback(async () => {
    if (!loadPrefs().autoPilot) return;
    try {
      const summary = await getCleanupRecommendations();
      setCleanupSummary(summary);
      const ids = summary.candidates.filter((c) => c.risk_level === 'Low' && c.size > 0).map((c) => c.id);
      if (ids.length === 0) {
        showToast(t('toast.autopilot.none'), false);
        return;
      }
      const res = await cleanCandidates(ids);
      if (res.success) {
        showToast(t('toast.autopilot.done').replace('{n}', String(ids.length)), false);
      } else {
        showToast(`${res.message}`, true);
      }
      setCleanupSummary(await getCleanupRecommendations());
      setQuarantineRecords(await getQuarantineRecords());
    } catch (e: any) {
      showToast(`${t('toast.autopilot.failed')} ${e}`, true);
    }
  }, [showToast, t]);

  // Haftalık otomatik analiz zamanlayıcısı (handleStartScan tanımından sonra).
  useEffect(() => {
    if (isScanning || onboardingOpen || isAdminLaunching) return;
    const prefs = loadPrefs();
    if (!prefs.autoWeeklyScan) return;
    const path = prefs.lastScanPath || scanHistory[0]?.root_path || '';
    if (!path) return;
    if (Date.now() - (prefs.lastAutoScanAt ?? 0) < 7 * 86400000) return;
    const timer = window.setTimeout(() => {
      showToast(t('toast.weeklyAuto').replace('{path}', path), false);
      setActiveTab('scan');
      void (async () => {
        await handleStartScan(path);
        await runAutoPilot();
      })();
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [autoScanTick, isScanning, onboardingOpen, isAdminLaunching, scanHistory, handleStartScan, showToast, runAutoPilot]);

  // Explorer sağ tık menüsünden gelen "--scan/--quarantine/--convert" isteklerini tüket.
  // Hem ilk açılışta hem de uygulama tepsiye gömülüyken ikinci örnek ateşlendiğinde çağrılır.
  const drainPending = useCallback(async () => {
    try {
      const scanPath = await takePendingScan();
      if (scanPath) {
        setActiveTab('scan');
        showToast(t('toast.pendingScan').replace('{path}', scanPath), false);
        await handleStartScan(scanPath);
      }
    } catch {
      /* no command-line request: silently skip */
    }
    try {
      const quarantinePath = await takePendingQuarantine();
      if (quarantinePath) {
        setActiveTab('quarantine');
        const res = await quarantineFiles([{ path: quarantinePath, expected_size: null, expected_modified: null }]);
        showToast(
          res.message || t('toast.pendingQuarantine').replace('{path}', quarantinePath),
          !res.success,
        );
      }
    } catch (e) {
      console.error('Failed to handle quarantine request from right-click menu:', e);
    }
    try {
      const convertPath = await takePendingConvert();
      if (convertPath) {
        setActiveTab('converter');
        setConverterPreset(convertPath);
        showToast(t('toast.pendingConvert').replace('{path}', convertPath), false);
      }
    } catch (e) {
      console.error('Failed to handle convert request from right-click menu:', e);
    }
  }, [handleStartScan, showToast, t]);

  useEffect(() => {
    void drainPending();
  }, [drainPending]);

  // Alt+Q komut paletinden gelen "şu sayfayı aç" isteği
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    onNavigateTab((tab) => setActiveTab(tab as NavTab)).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    }).catch(() => {});
    return () => { disposed = true; unlisten?.(); };
  }, []);

  // Uygulama zaten açıkken (tray/tepsi) sağ tık ile ikinci örnek tetiklenirse
  // pending istekleri hemen tüketmek için ikinci-instance olayını dinle.
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    onSecondInstance(() => {
      void drainPending();
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    }).catch(() => {});
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [drainPending]);

  const handleAdminState = useCallback(async () => {
    try {
      const admin = await getAdminScanState();
      setIsElevated(admin.elevated);
      setBackupPrivilege(admin.backup_privilege);
      if (admin.pending_path && !autoAdminScanDone.current) {
        autoAdminScanDone.current = true;
        setActiveTab('scan');
        await handleStartScan(admin.pending_path);
      }
    } catch (e) {
      console.error('Failed to read elevated status:', e);
    }
  }, [handleStartScan]);

  useEffect(() => {
    void handleAdminState();
  }, [handleAdminState]);

  const handleStartAdminScan = async (path: string) => {
    if (!path.trim()) {
      showToast(t('toast.pathRequired'), true);
      return;
    }
    if (isElevated) {
      await handleStartScan(path);
      return;
    }
    try {
      setIsAdminLaunching(true);
      showToast(t('toast.adminPrompt').replace('{path}', path), false);
      await relaunchElevatedScan(path);
    } catch (e: any) {
      showToast(`${t('toast.adminScanFailed')} ${e}`, true);
      setIsAdminLaunching(false);
    }
  };

  // Cancel Scan
  const handleCancelScan = async () => {
    try {
      await cancelScan();
      showToast(t('toast.cancelRequested'), false);
    } catch (e: any) {
      showToast(`${t('toast.cancelError')} ${e}`, true);
    }
  };

  // Find duplicates
  const handleFindDuplicates = async (path: string, minSize: number) => {
    if (!path.trim()) {
      showToast(t('toast.pathRequired'), true);
      return;
    }

    try {
      setIsScanning(true);
      setScanStartedAt(Date.now());
      showToast(t('toast.dupSearching').replace('{path}', path), false);

      const result = await findDuplicates(path, minSize);
      setCurrentDuplicates(result);

      showToast(
        t('toast.dupDone').replace('{n}', String(result.total_duplicate_groups)),
        false
      );
    } catch (e: any) {
      showToast(`${t('toast.dupError')} ${e}`, true);
    } finally {
      setIsScanning(false);
      setScanStartedAt(null);
    }
  };

  // Refresh cleanup
  const handleRefreshCleanup = async () => {
    try {
      setIsProcessing(true);
      const summary = await getCleanupRecommendations();
      setCleanupSummary(summary);
      showToast(t('toast.cleanupUpdated'), false);
    } catch (e: any) {
      showToast(`${t('toast.cleanupError')} ${e}`, true);
    } finally {
      setIsProcessing(false);
    }
  };

  // Taramada görülen boyut/tarih: karantina anında dosya değişmişse backend işlemi iptal eder
  const buildQuarantineRequests = (paths: string[]): QuarantineRequest[] => {
    const known = new Map<string, { size: number; modified: number }>();
    for (const f of currentScan?.top_files ?? []) {
      known.set(f.path, { size: f.size, modified: f.modified_timestamp });
    }
    for (const g of currentDuplicates?.groups ?? []) {
      for (const f of g.files) known.set(f.path, { size: f.size, modified: f.modified_timestamp });
    }
    return paths.map((path) => {
      const meta = known.get(path);
      return {
        path,
        expected_size: meta ? meta.size : null,
        expected_modified: meta ? meta.modified : null,
      };
    });
  };

  const reportOperation = (res: { success: boolean; message: string; errors: string[] }) => {
    if (res.success) {
      showToast(res.message, false);
    } else {
      showToast(
        `${res.message} ${t('toast.errorsLabel')} ${summarizeErrors(res.errors)}`,
        true
      );
    }
  };

  // Quarantine action
  const handleQuarantineFiles = async (paths: string[]) => {
    if (paths.length === 0) return;

    try {
      setIsProcessing(true);
      const res = await quarantineFiles(buildQuarantineRequests(paths));
      reportOperation(res);

      // Refresh quarantine records and cleanup recommendations
      const [qRecords, cleanup] = await Promise.all([
        getQuarantineRecords(),
        getCleanupRecommendations(),
      ]);
      setQuarantineRecords(qRecords);
      setCleanupSummary(cleanup);
    } catch (e: any) {
      showToast(`${t('toast.quarantineFailed')} ${e}`, true);
    } finally {
      setIsProcessing(false);
    }
  };

  // Temizlik adayları: backend adayın dosyalarını (yaş/derinlik kurallarıyla) kendisi toplar
  const handleCleanCandidates = async (candidateIds: string[]) => {
    if (candidateIds.length === 0) return;

    try {
      setIsProcessing(true);
      const res = await cleanCandidates(candidateIds);
      reportOperation(res);

      const [qRecords, cleanup] = await Promise.all([
        getQuarantineRecords(),
        getCleanupRecommendations(),
      ]);
      setQuarantineRecords(qRecords);
      setCleanupSummary(cleanup);
    } catch (e: any) {
      showToast(`${t('toast.cleanFailed')} ${e}`, true);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleOpenFile = async (path: string) => {
    try {
      await openFile(path);
    } catch (e: any) {
      showToast(`${e}`, true);
    }
  };

  // Karantina: tekli veya toplu geri yükleme. Her kayıt ayrı doğrulanır; biri başarısız
  // olsa da (ör. hedef çakışması) diğerleri işlenir, sonuç tek bir bildirimde özetlenir.
  const handleRestoreQuarantine = async (recordIds: number[]) => {
    if (recordIds.length === 0) return;
    setIsProcessing(true);
    const errors: string[] = [];
    let ok = 0;
    for (const id of recordIds) {
      try {
        await restoreQuarantine(id);
        ok++;
      } catch (e: any) {
        errors.push(String(e));
      }
    }
    try {
      setQuarantineRecords(await getQuarantineRecords());
    } finally {
      setIsProcessing(false);
    }
    if (errors.length === 0) {
      showToast(
        ok === 1
          ? t('toast.restoreOne')
          : t('toast.restoreMany').replace('{n}', String(ok)),
        false
      );
    } else {
      showToast(
        `${t('toast.restorePartial')
          .replace('{ok}', String(ok))
          .replace('{failed}', String(errors.length))} ${summarizeErrors(errors)}`,
        true
      );
    }
  };

  // Yönetici yetkisiyle yeniden başlat (başlangıç programları / HKLM erişimi için)
  const handleRequestAdmin = async () => {
    try {
      setIsAdminLaunching(true);
      showToast(t('toast.adminRelaunch'), false);
      await relaunchElevated();
    } catch (e: any) {
      showToast(`${t('toast.adminRelaunchFailed')} ${e}`, true);
      setIsAdminLaunching(false);
    }
  };

  // Startup item toggle
  const handleToggleStartup = async (item: StartupItem, enabled: boolean) => {
    try {
      setIsProcessing(true);
      const res = await setStartupItemEnabled(item.id, enabled);
      if (res.success) {
        showToast(res.message, false);
      } else {
        showToast(res.message || t('toast.operationFailed'), true);
      }
      const overview = await getStartupOverview();
      setStartupOverview(overview);
    } catch (e: any) {
      showToast(`${t('toast.startupFailed')} ${e}`, true);
    } finally {
      setIsProcessing(false);
    }
  };

  const handleRefreshStartup = async () => {
    try {
      setIsProcessing(true);
      const overview = await getStartupOverview();
      setStartupOverview(overview);
      showToast(t('toast.startupUpdated'), false);
    } catch (e: any) {
      showToast(`${t('toast.listRefreshFailed')} ${e}`, true);
    } finally {
      setIsProcessing(false);
    }
  };

  // Kalıcı silme (tekli veya toplu); açılan toplam alan bildirilir.
  const handlePermanentDelete = async (recordIds: number[]) => {
    if (recordIds.length === 0) return;
    setIsProcessing(true);
    const errors: string[] = [];
    let ok = 0;
    let freed = 0;
    for (const id of recordIds) {
      try {
        freed += await deleteQuarantinePermanent(id);
        ok++;
      } catch (e: any) {
        errors.push(String(e));
      }
    }
    try {
      setQuarantineRecords(await getQuarantineRecords());
    } finally {
      setIsProcessing(false);
    }
    if (errors.length === 0) {
      showToast(
        (ok === 1 ? t('toast.deletedOne') : t('toast.deletedMany').replace('{n}', String(ok)))
          .replace('{size}', formatBytes(freed)),
        false
      );
    } else {
      showToast(
        `${t('toast.deletePartial')
          .replace('{ok}', String(ok))
          .replace('{size}', formatBytes(freed))
          .replace('{failed}', String(errors.length))} ${summarizeErrors(errors)}`,
        true
      );
    }
  };

  const activeQuarantineCount = quarantineRecords.filter((r) => r.status === 'Quarantined').length;

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-canvas text-fg">
      <Sidebar activeTab={activeTab} setActiveTab={setActiveTab} quarantineCount={activeQuarantineCount} isElevated={isElevated} />

      <div className="flex-1 flex flex-col min-w-0 overflow-hidden">
        <main className="flex-1 overflow-hidden relative" key={activeTab}>
          {activeTab === 'overview' && (
            <OverviewPage
              drives={drives}
              scanHistory={scanHistory}
              cleanupSummary={cleanupSummary}
              quarantineRecords={quarantineRecords}
              onSelectDrive={(path) => {
                setSelectedPath(path);
                setActiveTab('scan');
                handleStartScan(path);
              }}
              onPickFolder={handlePickFolder}
              onNavigate={setActiveTab}
              onRefresh={loadInitialData}
              isRefreshing={isProcessing}
              isScanning={isScanning}
            />
          )}

          {activeTab === 'scan' && (
            <ScanAnalysisPage
              currentScan={currentScan}
              selectedPath={selectedPath}
              isScanning={isScanning}
              scanProgress={scanProgress}
              scanStartedAt={scanStartedAt}
              onOpenFile={handleOpenFile}
              onPickFolder={handlePickFolder}
              onStartScan={handleStartScan}
              onCancelScan={handleCancelScan}
              isElevated={isElevated}
              backupPrivilege={backupPrivilege}
              isAdminLaunching={isAdminLaunching}
              onStartAdminScan={handleStartAdminScan}
            />
          )}

          {activeTab === 'large_files' && (
            <LargeFilesPage
              currentScan={currentScan}
              onQuarantineFiles={handleQuarantineFiles}
              onOpenFile={handleOpenFile}
              isProcessing={isProcessing}
            />
          )}

          {activeTab === 'duplicates' && (
            <DuplicatesPage
              currentDuplicates={currentDuplicates}
              selectedPath={selectedPath}
              isScanning={isScanning}
              scanProgress={scanProgress}
              scanStartedAt={scanStartedAt}
              onCancelScan={handleCancelScan}
              onPickFolder={handlePickFolder}
              onFindDuplicates={handleFindDuplicates}
              onQuarantineFiles={handleQuarantineFiles}
              isProcessing={isProcessing}
            />
          )}

          {activeTab === 'cleanup' && (
            <CleanupPage
              cleanupSummary={cleanupSummary}
              onRefreshCleanup={handleRefreshCleanup}
              onCleanCandidates={handleCleanCandidates}
              isLoading={isProcessing}
              isProcessing={isProcessing}
            />
          )}

          {activeTab === 'startup' && (
            <StartupPage
              overview={startupOverview}
              onRefresh={handleRefreshStartup}
              onToggle={handleToggleStartup}
              isProcessing={isProcessing}
              isElevated={isElevated}
              isAdminLaunching={isAdminLaunching}
              onRequestAdmin={handleRequestAdmin}
            />
          )}

          {activeTab === 'quarantine' && (
            <QuarantinePage
              records={quarantineRecords}
              onRestore={handleRestoreQuarantine}
              onPermanentDelete={handlePermanentDelete}
              onRefresh={async () => {
                const q = await getQuarantineRecords();
                setQuarantineRecords(q);
              }}
              isProcessing={isProcessing}
            />
          )}

          {activeTab === 'reports' && (
            <ReportsPage
              scanHistory={scanHistory}
              onNotification={showToast}
              available={{
                scan: !!currentScan,
                duplicates: !!currentDuplicates,
                cleanup: !!cleanupSummary,
                quarantine: true,
              }}
            />
          )}
          {activeTab === 'vault' && <VaultPage />}
          {activeTab === 'clipboard' && <ClipboardPage />}

          {activeTab === 'empty_folders' && (
            <EmptyFoldersPage selectedPath={selectedPath} onPickFolder={handlePickFolder} onNotify={showToast} />
          )}

          {activeTab === 'growth' && (
            <GrowthPage history={scanHistory} onNavigate={setActiveTab} />
          )}
          {activeTab === 'storage_map' && <StorageMapPage scan={currentScan} />}
          {activeTab === 'media_analysis' && <MediaAnalysisPage scan={currentScan} selectedPath={selectedPath} />}
          {activeTab === 'assistant' && (
            <AssistantPage
              scan={currentScan}
              cleanup={cleanupSummary}
              history={scanHistory}
              quarantine={quarantineRecords}
              drives={drives}
              duplicates={currentDuplicates}
              onNavigate={setActiveTab}
              onCleanCandidates={handleCleanCandidates}
              isProcessing={isProcessing}
            />
          )}
          {activeTab === 'organizer' && <OrganizerPage selectedPath={selectedPath} onNotify={showToast} />}
          {activeTab === 'time_machine' && <TimeMachinePage history={scanHistory} onNavigate={setActiveTab} />}
          {activeTab === 'project_artifacts' && <ProjectArtifactsPage scan={currentScan} />}
          {activeTab === 'app_library' && <AppLibraryPage />}
          {activeTab === 'storage_planner' && <StoragePlannerPage drives={drives} scan={currentScan} />}
          {activeTab === 'maintenance' && <MaintenanceCenterPage onNavigate={setActiveTab} />}
          {activeTab === 'lifecycle' && <LifecyclePage />}
          {activeTab === 'uninstall' && <UninstallPage />}
          {activeTab === 'health_check' && <HealthCheckPage onNavigate={setActiveTab} onToast={showToast} />}
          {activeTab === 'rules' && <RulesPage scan={currentScan} />}

          {activeTab === 'converter' && <ConverterPage onToast={showToast} presetPath={converterPreset} />}
          {activeTab === 'speed_test' && <SpeedTestPage />}

          {activeTab === 'settings' && <SettingsPage />}
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={setActiveTab}
        onRefresh={loadInitialData}
        onResetOnboarding={() => {
          setOnboardingOpen(true);
          setPaletteOpen(false);
        }}
      />

      {/* Floating Storage Detective chat in the bottom-right corner */}
      <DetectiveChat
        scan={currentScan}
        cleanup={cleanupSummary}
        duplicates={currentDuplicates}
        quarantine={quarantineRecords}
        drives={drives}
        history={scanHistory}
        startup={startupOverview}
        onNavigate={setActiveTab}
      />

      <OnboardingWizard
        open={onboardingOpen}
        drives={drives}
        onClose={finishOnboarding}
        onStartScan={(path) => {
          setActiveTab('scan');
          void handleStartScan(path);
        }}
        onPickFolder={async () => {
          const folder = await pickFolder();
          if (folder) setSelectedPath(folder);
          return folder ?? undefined;
        }}
        onNavigate={setActiveTab}
      />

      {toast && (
        <div
          role={toast.isError ? 'alert' : 'status'}
          aria-live="polite"
          className="fixed top-5 right-5 z-[60] w-[380px] flex items-start gap-3 pl-4 pr-2 py-3.5 rounded-xl bg-surface/95 backdrop-blur-sm border border-line/80 shadow-overlay animate-pop-in"
        >
          {toast.isError ? (
            <AlertCircle className="w-[18px] h-[18px] text-danger shrink-0 mt-px" aria-hidden />
          ) : (
            <CheckCircle2 className="w-[18px] h-[18px] text-success shrink-0 mt-px" aria-hidden />
          )}
          <p className="flex-1 text-small leading-relaxed text-fg break-words">{toast.message}</p>
          <button
            onClick={() => setToast(null)}
            aria-label={t('toast.dismiss')}
            className="p-1.5 rounded-lg text-fg-faint hover:text-fg hover:bg-hover transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
    </div>
  );
}

export default App;
