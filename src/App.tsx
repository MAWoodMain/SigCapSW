import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BottomDock } from './components/BottomDock';
import { Modals } from './components/Modals';
import { TelemetryStrip } from './components/TelemetryStrip';
import { ModalId, TopMenuBar } from './components/TopMenuBar';
import { GraphDisplayPrefs, WaveformGraph } from './components/WaveformGraph';
import { ManualYBounds, YScaleMode } from './lib/axis';
import {
  applySoftFilter,
  describeSoftFilter,
  detectNominalGridHz,
  estimateMainsFrequency,
  MainsFreqTracker,
} from './lib/dsp';
import {
  parseDirectConnectParams,
  syncDirectConnectUrl,
} from './lib/directConnect';
import { ExportDataBundle } from './lib/export';
import {
  computePinnedSampleRange,
  RecPinnedSampleRange,
  RollWaveRing,
  RollWaveSnapshot,
  zoomFromPinnedRange,
  zoomFromRollingSpan,
} from './lib/rollRing';
import { formatDurationSec } from './lib/stats';
import {
  DEFAULT_CAPTURE_OPTS,
  DEFAULT_WORKBENCH_PREFS,
  loadPrefs,
  savePrefs,
} from './lib/storage';
import { rebuildTrendFromRing, TrendAggregator } from './lib/trend';
import {
  ContinuousStreamUnsupportedError,
  DemoTransport,
  HttpNetworkTransport,
  SigCapTransport,
  WebSerialTransport,
} from './lib/transport';
import {
  AdcRegsResponse,
  CalibrationData,
  CaptureDataset,
  CaptureOptions,
  DEFAULT_SOFT_FILTER,
  DeviceStatus,
  LogEntry,
  MainsFreqSnapshot,
  RollPoint,
  SoftFilterConfig,
  TransportKind,
  WifiStatus,
} from './lib/types';

const REC_MAX_POINTS = 180000; // e.g. 2 hr @ 40 ms, 10 hr @ 200 ms, 50 hr @ 1 s

const LS_THEME = 'sigcap.theme';
const LS_CONTRAST = 'sigcap.contrast';
const LS_COLORBLIND = 'sigcap.colorblind';
const LS_HOSTS = 'sigcap.recentHosts';
const LS_FILTER = 'sigcap.filter';

function loadFilterCfg(): SoftFilterConfig {
  try {
    const raw = localStorage.getItem(LS_FILTER);
    if (!raw) return { ...DEFAULT_SOFT_FILTER };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return { ...DEFAULT_SOFT_FILTER, ...parsed };
    }
  } catch {
    // ignore storage errors
  }
  return { ...DEFAULT_SOFT_FILTER };
}

function loadRecentHosts(): string[] {
  try {
    const raw = localStorage.getItem(LS_HOSTS);
    if (!raw) return ['sigcap-cd5c.local'];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) {
      return parsed.filter((x): x is string => typeof x === 'string').slice(0, 6);
    }
  } catch {
    // ignore storage errors
  }
  return ['sigcap-cd5c.local'];
}

function nowTimeStr(): string {
  const d = new Date();
  return d.toTimeString().slice(0, 8) + '.' + String(d.getMilliseconds()).padStart(3, '0').slice(0, 2);
}

export const App: React.FC = () => {
  const initialPrefs = useMemo(() => loadPrefs(), []);
  const [transport, setTransport] = useState<SigCapTransport | null>(null);
  const transportRef = useRef<SigCapTransport | null>(null);

  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [adcRegs, setAdcRegs] = useState<AdcRegsResponse | null>(null);
  const [dataset, setDataset] = useState<CaptureDataset | null>(null);

  // Recorder ring buffer (1 MiB Uint16 slabs + 1024-sample pyramid) & overview trend
  const recRingRef = useRef<RollWaveRing>(
    new RollWaveRing(initialPrefs.recBudgetMb, { stopWhenFull: initialPrefs.recStopWhenFull }),
  );
  const [recWave, setRecWave] = useState<RollWaveSnapshot | null>(null);
  const [recHistory, setRecHistory] = useState<RollPoint[]>([]);
  const [recTotalDrops, setRecTotalDrops] = useState<number>(0);
  const [recGapEvents, setRecGapEvents] = useState<number>(0);
  const recDropsRef = useRef<number>(0);
  const recTrendAggRef = useRef<TrendAggregator>(new TrendAggregator());
  const [recZoom, setRecZoom] = useState<{ start: number; end: number }>({ start: 0, end: 1 });
  const recZoomRef = useRef(recZoom);
  recZoomRef.current = recZoom;
  const [recViewportFixed, setRecViewportFixed] = useState<boolean>(false);
  const recViewportFixedRef = useRef(recViewportFixed);
  recViewportFixedRef.current = recViewportFixed;
  const recPinnedRangeRef = useRef<RecPinnedSampleRange | null>(null);
  const recRollingSpanRef = useRef<number | null>(null);

  const [streamGapless, setStreamGapless] = useState<boolean>(false);
  const [streamFallback, setStreamFallback] = useState<boolean>(false);
  const [mainsFreq, setMainsFreq] = useState<MainsFreqSnapshot | null>(null);
  const mainsFreqTrackerRef = useRef<MainsFreqTracker>(new MainsFreqTracker(1.0));

  const [captureOpts, setCaptureOpts] = useState<CaptureOptions>(() => ({ ...initialPrefs.captureOpts }));
  const captureOptsRef = useRef(captureOpts);
  captureOptsRef.current = captureOpts;

  const [liveRunning, setLiveRunning] = useState(false);
  const liveRunningRef = useRef(liveRunning);
  liveRunningRef.current = liveRunning;

  const [graphPrefs, setGraphPrefs] = useState<GraphDisplayPrefs>(() => ({
    showV: initialPrefs.showV,
    showI: initialPrefs.showI,
    showP: initialPrefs.showP,
    trendIntervalMs: initialPrefs.trendIntervalMs,
    trendCycleLock: initialPrefs.trendCycleLock,
    recBudgetMb: initialPrefs.recBudgetMb,
    recStopWhenFull: initialPrefs.recStopWhenFull,
    recShowFft: initialPrefs.recShowFft,
    recSyncOverview: initialPrefs.recSyncOverview,
    fftLog: initialPrefs.fftLog,
    fftScope: initialPrefs.fftScope,
    absTimeAxis: initialPrefs.absTimeAxis,
  }));
  const patchGraphPrefs = useCallback((patch: Partial<GraphDisplayPrefs>) => {
    setGraphPrefs((prev) => ({ ...prev, ...patch }));
  }, []);

  const trendCfgInitRef = useRef(false);
  useEffect(() => {
    recTrendAggRef.current.configure(graphPrefs.trendIntervalMs, graphPrefs.trendCycleLock);

    if (!trendCfgInitRef.current) {
      trendCfgInitRef.current = true;
      return;
    }

    // Retroactively recalculate overview trend from stored raw Uint16 slabs
    if (recRingRef.current.length >= 2) {
      const rebuiltRec = rebuildTrendFromRing(
        recRingRef.current,
        graphPrefs.trendIntervalMs,
        graphPrefs.trendCycleLock,
        filterCfgRef.current,
        REC_MAX_POINTS,
      );
      setRecHistory(rebuiltRec);
    }
  }, [graphPrefs.trendIntervalMs, graphPrefs.trendCycleLock]);

  useEffect(() => {
    recRingRef.current.setStopWhenFull(graphPrefs.recStopWhenFull);
    const snap = recRingRef.current.setBudgetMb(graphPrefs.recBudgetMb);
    if (snap.length > 0) setRecWave(snap);
  }, [graphPrefs.recBudgetMb, graphPrefs.recStopWhenFull]);

  const [acCoupling, setAcCoupling] = useState(initialPrefs.acCoupling);
  const [adcMillivolts, setAdcMillivolts] = useState(initialPrefs.adcMillivolts);
  const [yScaleMode, setYScaleMode] = useState<YScaleMode>(initialPrefs.yScaleMode);
  const [manualY, setManualY] = useState<ManualYBounds>(() => ({ ...initialPrefs.manualY }));
  const [filterCfg, setFilterCfg] = useState<SoftFilterConfig>(loadFilterCfg);
  const filterCfgRef = useRef(filterCfg);
  filterCfgRef.current = filterCfg;
  const [dockCollapsed, setDockCollapsed] = useState(initialPrefs.dockCollapsed);
  const [autoReconnect, setAutoReconnect] = useState(initialPrefs.autoReconnect);
  const [lastNetworkHost, setLastNetworkHost] = useState<string | null>(initialPrefs.lastNetworkHost);
  const [wasConnectedNetwork, setWasConnectedNetwork] = useState(initialPrefs.wasConnectedNetwork);
  const [activeModal, setActiveModal] = useState<ModalId>('none');
  const [connectModalPrefill, setConnectModalPrefill] = useState<{ host?: string; error?: string } | null>(null);

  const [theme, setTheme] = useState<'dark' | 'light'>(() =>
    localStorage.getItem(LS_THEME) === 'light' ? 'light' : 'dark',
  );
  const [highContrast, setHighContrast] = useState<boolean>(
    () => localStorage.getItem(LS_CONTRAST) === '1',
  );
  const [colorblind, setColorblind] = useState<boolean>(
    () => localStorage.getItem(LS_COLORBLIND) === '1',
  );
  const [recentHosts, setRecentHosts] = useState<string[]>(loadRecentHosts);

  const [logs, setLogs] = useState<LogEntry[]>([]);
  const logIdRef = useRef(1);
  const [consoleLines, setConsoleLines] = useState<string[]>([]);

  const addLog = useCallback(
    (
      source: LogEntry['source'],
      level: LogEntry['level'],
      type: string,
      message: string,
    ) => {
      const entry: LogEntry = {
        id: logIdRef.current++,
        time: nowTimeStr(),
        source,
        level,
        type,
        message,
      };
      setLogs((prev) => [entry, ...prev].slice(0, 250));
    },
    [],
  );

  // Persist DSP soft filter settings
  useEffect(() => {
    try {
      localStorage.setItem(LS_FILTER, JSON.stringify(filterCfg));
    } catch {
      // ignore
    }
  }, [filterCfg]);

  // Persist workbench preferences & auto-reconnect context across refreshes
  useEffect(() => {
    savePrefs({
      captureOpts,
      trendIntervalMs: graphPrefs.trendIntervalMs,
      trendCycleLock: graphPrefs.trendCycleLock,
      recBudgetMb: graphPrefs.recBudgetMb,
      recStopWhenFull: graphPrefs.recStopWhenFull,
      recShowFft: graphPrefs.recShowFft,
      recSyncOverview: graphPrefs.recSyncOverview,
      showV: graphPrefs.showV,
      showI: graphPrefs.showI,
      showP: graphPrefs.showP,
      fftLog: graphPrefs.fftLog,
      fftScope: graphPrefs.fftScope,
      absTimeAxis: graphPrefs.absTimeAxis,
      acCoupling,
      adcMillivolts,
      yScaleMode,
      manualY,
      dockCollapsed,
      autoReconnect,
      lastNetworkHost,
      wasConnectedNetwork,
    });
  }, [
    captureOpts,
    graphPrefs,
    acCoupling,
    adcMillivolts,
    yScaleMode,
    manualY,
    dockCollapsed,
    autoReconnect,
    lastNetworkHost,
    wasConnectedNetwork,
  ]);

  const handleSetYScaleMode = useCallback(
    (mode: YScaleMode, snapshot?: { vMin: number; vMax: number; iMin: number; iMax: number }) => {
      if (mode === 'lock' && snapshot) {
        setManualY((prev) => ({
          ...prev,
          vMin: snapshot.vMin,
          vMax: snapshot.vMax,
          iMin: snapshot.iMin,
          iMax: snapshot.iMax,
        }));
      }
      setYScaleMode(mode);
    },
    [],
  );

  // Filtered view of latest chunk for TelemetryStrip KPIs
  const displayDataset = useMemo(() => {
    if (!dataset) return null;
    return applySoftFilter(dataset, filterCfg);
  }, [dataset, filterCfg]);

  const toggleFilter = useCallback(() => {
    setFilterCfg((prev) => {
      const next = { ...prev, enabled: !prev.enabled };
      const fs = dataset?.header.achievedRateHz || captureOptsRef.current.rate_hz || 80000;
      addLog('SYS', 'info', 'FILTER', `Soft filter ${next.enabled ? 'ENABLED' : 'DISABLED'}: ${describeSoftFilter(next, fs)}`);
      return next;
    });
  }, [addLog, dataset?.header.achievedRateHz]);

  // Apply theme attributes to documentElement
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.contrast = highContrast ? 'high' : 'normal';
    root.dataset.colorblind = colorblind ? '1' : '0';
    localStorage.setItem(LS_THEME, theme);
    localStorage.setItem(LS_CONTRAST, highContrast ? '1' : '0');
    localStorage.setItem(LS_COLORBLIND, colorblind ? '1' : '0');
  }, [theme, highContrast, colorblind]);

  const rememberHost = useCallback((host: string) => {
    const cleaned = host.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (!cleaned) return;
    setRecentHosts((prev) => {
      const next = [cleaned, ...prev.filter((h) => h !== cleaned)].slice(0, 6);
      localStorage.setItem(LS_HOSTS, JSON.stringify(next));
      return next;
    });
  }, []);

  const disconnect = useCallback(async (clearAutoNetwork = false) => {
    setLiveRunning(false);
    setStreamGapless(false);
    setStreamFallback(false);
    if (clearAutoNetwork) {
      setWasConnectedNetwork(false);
    }
    const cur = transportRef.current;
    transportRef.current = null;
    setTransport(null);
    if (cur) {
      try {
        await cur.disconnect();
      } catch {
        // ignore close errors
      }
      addLog('SYS', 'info', 'DISCONNECT', `Closed ${cur.label}`);
    }
    setStatus(null);
    setAdcRegs(null);
    setDataset(null);
    setMainsFreq(null);
    mainsFreqTrackerRef.current.reset(true);
  }, [addLog]);

  const refreshDeviceState = useCallback(async (t: SigCapTransport) => {
    const [s, regs] = await Promise.all([t.getStatus(), t.getAdcRegs()]);
    setStatus(s);
    setAdcRegs(regs);
    return { s, regs };
  }, []);

  const ingestChunk = useCallback(
    (rawDs: CaptureDataset, tKind: TransportKind, isContinuous: boolean) => {
      setDataset(rawDs);
      const ds = applySoftFilter(rawDs, filterCfgRef.current);

      const dropped = rawDs.header.droppedSamples || 0;
      const fs = rawDs.header.achievedRateHz || rawDs.header.requestedRateHz || 0;
      let freqSnap: MainsFreqSnapshot;
      if (isContinuous) {
        freqSnap = mainsFreqTrackerRef.current.pushChunk(
          rawDs.vVolts,
          fs,
          rawDs.metrics.vAcRms,
          dropped,
        );
        if (freqSnap.freqHz === null && ds.metrics.estFreqHz !== null) {
          const f = ds.metrics.estFreqHz;
          const nom = detectNominalGridHz(f);
          freqSnap = {
            ...freqSnap,
            freqHz: f,
            nominalHz: nom,
            deviationMhz: nom !== null ? (f - nom) * 1000 : null,
            periodMs: 1000 / f,
            windowCycles: 1,
          };
        }
      } else {
        const est = estimateMainsFrequency(rawDs.vVolts, fs, rawDs.metrics.vDc, rawDs.metrics.vAcRms);
        const f = est.freqHz;
        const nom = detectNominalGridHz(f);
        freqSnap = {
          freqHz: f,
          nominalHz: nom,
          deviationMhz: f !== null && nom !== null ? (f - nom) * 1000 : null,
          periodMs: f !== null && f > 0 ? 1000 / f : null,
          windowCycles: est.cycles,
          minHz: null,
          maxHz: null,
        };
      }
      setMainsFreq(freqSnap);

      const src: LogEntry['source'] =
        tKind === 'usb' ? 'USB' : tKind === 'network' ? 'NET' : 'DEMO';

      const recSnap = recRingRef.current.append(rawDs);
      setRecWave(recSnap);

      const newRecPts = recTrendAggRef.current.pushChunk(
        ds,
        rawDs.vVolts,
        rawDs.metrics.vAcRms,
        freqSnap.freqHz ?? ds.metrics.estFreqHz,
        recSnap.latestTimeMs,
      );

      if (recSnap.length >= 2) {
        if (recViewportFixedRef.current && recPinnedRangeRef.current) {
          const nextZ = zoomFromPinnedRange(
            recSnap.ring.oldestSampleId,
            recSnap.length,
            recPinnedRangeRef.current,
          );
          recZoomRef.current = nextZ;
          setRecZoom(nextZ);
        } else if (!recViewportFixedRef.current && recRollingSpanRef.current !== null) {
          const nextZ = zoomFromRollingSpan(recSnap.length, recRollingSpanRef.current);
          recZoomRef.current = nextZ;
          setRecZoom(nextZ);
        }
      }

      if (newRecPts.length > 0) {
        const minT = recSnap.oldestTimeMs - 2000;
        setRecHistory((prev) => {
          let drop = 0;
          while (drop < prev.length && prev[drop].tMs < minT) drop++;
          const base = drop > 0 ? prev.slice(drop) : prev;
          const next = [...base, ...newRecPts];
          return next.length > REC_MAX_POINTS ? next.slice(next.length - REC_MAX_POINTS) : next;
        });
      }

      if (dropped > 0) {
        recDropsRef.current += dropped;
        setRecTotalDrops(recDropsRef.current);
        setRecGapEvents((e) => e + 1);
        addLog(
          src,
          'error',
          'REC_GAP',
          rawDs.header.formatVersion === 3
            ? `GAP before sample #${recSnap.ring.totalWritten - rawDs.vCodes.length} · ${dropped.toLocaleString()} missing pairs (chunk #${ds.id})`
            : `Loss reported in chunk #${ds.id} · ${dropped.toLocaleString()} missing pairs, position unknown on legacy firmware`,
        );
      }

      if (recSnap.atCapacity) {
        setLiveRunning(false);
        addLog(
          'SYS',
          'ok',
          'REC_FULL',
          `Recording reached ${(recSnap.budgetBytes / 1048576).toFixed(0)} MB limit (${formatDurationSec(recSnap.durationSec)}, ${recSnap.length.toLocaleString()} pts)`,
        );
      }
    },
    [addLog],
  );

  const connectUsb = useCallback(
    async (allPorts: boolean) => {
      await disconnect(true);
      syncDirectConnectUrl(null);
      const t = await WebSerialTransport.connect({
        allPorts,
        onLine: (line) => {
          setConsoleLines((prev) => [...prev.slice(-199), line]);
        },
        onDisconnect: () => {
          if (transportRef.current === t) {
            transportRef.current = null;
            setTransport(null);
            setLiveRunning(false);
            addLog('USB', 'warn', 'DETACHED', 'USB serial device disconnected');
          }
        },
      });
      transportRef.current = t;
      setTransport(t);
      setConnectModalPrefill(null);
      const { s } = await refreshDeviceState(t);
      addLog('USB', 'ok', 'CONNECTED', `${t.label} · ${s.board} ${s.rev} v${s.fw_version} (${s.power_source})`);
      setCaptureOpts((prev) => ({ ...prev, count: Math.min(prev.count, 2048) }));
    },
    [addLog, disconnect, refreshDeviceState],
  );

  const connectNetwork = useCallback(
    async (host: string) => {
      await disconnect(false);
      const cleaned = host.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      const t = await HttpNetworkTransport.connect(host);
      transportRef.current = t;
      setTransport(t);
      setConnectModalPrefill(null);
      rememberHost(cleaned);
      setLastNetworkHost(cleaned);
      setWasConnectedNetwork(true);
      syncDirectConnectUrl(cleaned);
      const { s } = await refreshDeviceState(t);
      addLog('NET', 'ok', 'CONNECTED', `${t.label} · ${s.board} ${s.rev} v${s.fw_version} (${s.wifi.ip || cleaned})`);
    },
    [addLog, disconnect, refreshDeviceState, rememberHost],
  );

  // Direct-connect via URL query (?host=sigcap-xxxx.local, e.g. from unit QR label),
  // falling back to auto-reconnecting to the last Network device on page load.
  const autoConnectTriedRef = useRef(false);
  useEffect(() => {
    if (autoConnectTriedRef.current) return;
    autoConnectTriedRef.current = true;

    const direct = parseDirectConnectParams(window.location.search);
    if (direct) {
      rememberHost(direct.host);
      addLog(
        'SYS',
        'info',
        'DIRECT_CONNECT',
        `Direct-connect link (?${direct.paramName}=${direct.host}) — connecting…`,
      );
      void connectNetwork(direct.host)
        .then(() => {
          if (direct.autoLive) {
            setLiveRunning(true);
          }
        })
        .catch((err) => {
          const msg = err instanceof Error ? err.message : String(err);
          addLog('SYS', 'warn', 'DIRECT_CONNECT', `Direct connect to ${direct.host} failed (${msg})`);
          setConnectModalPrefill({ host: direct.host, error: msg });
          setActiveModal('connect');
        });
      return;
    }

    if (!initialPrefs.autoReconnect || !initialPrefs.wasConnectedNetwork || !initialPrefs.lastNetworkHost) {
      return;
    }
    const targetHost = initialPrefs.lastNetworkHost;
    addLog('SYS', 'info', 'AUTO_CONNECT', `Auto-reconnecting to ${targetHost}…`);
    void connectNetwork(targetHost).catch((err) => {
      addLog(
        'SYS',
        'warn',
        'AUTO_CONNECT',
        `Auto-reconnect to ${targetHost} failed (${err instanceof Error ? err.message : String(err)})`,
      );
    });
  }, [addLog, connectNetwork, initialPrefs, rememberHost]);

  const startDemo = useCallback(async () => {
    await disconnect(true);
    syncDirectConnectUrl(null);
    setConnectModalPrefill(null);
    const t = new DemoTransport();
    transportRef.current = t;
    setTransport(t);
    const { s } = await refreshDeviceState(t);
    addLog('DEMO', 'ok', 'CONNECTED', `Demo bench mode active (${s.board} ${s.rev} v${s.fw_version})`);
    setCaptureOpts({ count: 3200, rate_hz: 80000, mode: 'll', sclk_hz: 26666667, osr: 0 });
    setLiveRunning(true);
  }, [addLog, disconnect, refreshDeviceState]);

  // Continuous recording loop (gapless Core-1 stream over HTTP/Demo, burst fallback over USB)
  const deviceModalOpen =
    activeModal === 'telemetry' || activeModal === 'wifi' || activeModal === 'adc' || activeModal === 'cal' || activeModal === 'diag';

  useEffect(() => {
    if (!liveRunning || !transport) {
      setStreamGapless(false);
      return;
    }

    const useContinuous =
      !streamFallback &&
      !deviceModalOpen &&
      typeof transport.streamContinuous === 'function';

    if (useContinuous && transport.streamContinuous) {
      const ac = new AbortController();
      const rawRate = captureOpts.rate_hz || 80000;
      const rateHz = Math.max(500, Math.min(320000, rawRate));
      // Align chunk size to exact 20 ms (1×50 Hz cycle) or 40 ms (2×50 Hz cycles) to prevent partial-cycle KPI bounce
      const chunk = rateHz > 200000 ? Math.round(rateHz * 0.02) : Math.max(64, Math.min(8192, Math.round(rateHz * 0.04)));

      mainsFreqTrackerRef.current.reset(true);
      recTrendAggRef.current.reset();
      if (recRingRef.current.atCapacity) {
        recRingRef.current.clear();
        setRecWave(null);
        setRecHistory([]);
        recDropsRef.current = 0;
        setRecTotalDrops(0);
        setRecGapEvents(0);
        recViewportFixedRef.current = false;
        setRecViewportFixed(false);
        recPinnedRangeRef.current = null;
        recRollingSpanRef.current = null;
        recZoomRef.current = { start: 0, end: 1 };
        setRecZoom({ start: 0, end: 1 });
      }
      setStreamGapless(true);
      void transport
        .streamContinuous(
          { rate_hz: rateHz, chunk, sclk_hz: 26666667, osr: captureOpts.osr ?? 0 },
          (chunkDs) => {
            ingestChunk(chunkDs, transport.kind, true);
          },
          ac.signal,
        )
        .catch((err) => {
          if (ac.signal.aborted) return;
          if (err instanceof ContinuousStreamUnsupportedError) {
            setStreamGapless(false);
            setStreamFallback(true);
            addLog('SYS', 'info', 'STREAM_FALLBACK', 'Transport lacks continuous stream; using block capture fallback');
            return;
          }
          addLog('CAP', 'error', 'STREAM_ERR', err instanceof Error ? err.message : String(err));
          setStreamGapless(false);
          setLiveRunning(false);
        });

      return () => {
        ac.abort();
        setStreamGapless(false);
      };
    }

    if (deviceModalOpen) return;

    // Polled block fallback (e.g. USB WebSerial)
    let cancelled = false;
    let timer: number | undefined;
    const tick = async () => {
      if (cancelled) return;
      try {
        const opts = captureOptsRef.current;
        const rawDs = await transport.capture({
          ...opts,
          count: Math.max(256, Math.min(2048, opts.count || 2048)),
        });
        if (!cancelled) ingestChunk(rawDs, transport.kind, false);
      } catch (e) {
        if (!cancelled) {
          addLog('CAP', 'error', 'CAP_ERR', e instanceof Error ? e.message : String(e));
          setLiveRunning(false);
        }
        return;
      }
      if (!cancelled) {
        timer = window.setTimeout(tick, 40);
      }
    };
    timer = window.setTimeout(tick, 20);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [
    liveRunning,
    transport,
    streamFallback,
    deviceModalOpen,
    captureOpts.rate_hz,
    captureOpts.sclk_hz,
    captureOpts.osr,
    ingestChunk,
    addLog,
  ]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';

      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setActiveModal('connect');
        return;
      }
      if (inInput || activeModal !== 'none') return;

      if (e.code === 'Space') {
        if (transportRef.current) {
          e.preventDefault();
          setLiveRunning((r) => !r);
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeModal]);

  const handleOpenExport = useCallback(() => {
    setActiveModal('export');
  }, []);

  const exportDataBundle = useMemo<ExportDataBundle>(
    () => ({
      rawDataset: null,
      rollWave: null,
      rollHistory: [],
      recWave,
      recHistory,
      waveZoom: recZoom,
      recZoom,
      rollWaveWindowMs: 250,
      rollWindowSec: 30,
      filterCfg,
    }),
    [recWave, recHistory, recZoom, filterCfg],
  );

  const handleSetRecViewportFixed = useCallback((fixed: boolean) => {
    const ring = recRingRef.current;
    if (fixed) {
      recViewportFixedRef.current = true;
      setRecViewportFixed(true);
      if (ring.length >= 2) {
        const pinned = computePinnedSampleRange(ring.oldestSampleId, ring.length, recZoomRef.current);
        recPinnedRangeRef.current = pinned;
        recRollingSpanRef.current = null;
        const nextZ = zoomFromPinnedRange(ring.oldestSampleId, ring.length, pinned);
        recZoomRef.current = nextZ;
        setRecZoom(nextZ);
      }
    } else {
      recViewportFixedRef.current = false;
      setRecViewportFixed(false);
      if (ring.length >= 2) {
        const z = recZoomRef.current;
        let span: number | null = null;
        if (recPinnedRangeRef.current) {
          span = recPinnedRangeRef.current.endSampleId - recPinnedRangeRef.current.startSampleId;
        } else if (z.start > 1e-5 || z.end < 1 - 1e-5) {
          span = Math.round((z.end - z.start) * (ring.length - 1));
        }
        if (span !== null && span >= ring.length - 1) {
          span = null;
        }
        recPinnedRangeRef.current = null;
        recRollingSpanRef.current = span;
        const nextZ = zoomFromRollingSpan(ring.length, span);
        recZoomRef.current = nextZ;
        setRecZoom(nextZ);
      } else {
        recPinnedRangeRef.current = null;
        recRollingSpanRef.current = null;
      }
    }
  }, []);

  const handleChangeRecZoom: React.Dispatch<React.SetStateAction<{ start: number; end: number }>> =
    useCallback((action) => {
      const next = typeof action === 'function' ? action(recZoomRef.current) : action;
      recZoomRef.current = next;
      setRecZoom(next);

      const ring = recRingRef.current;
      if (ring.length < 2) return;
      const isFull = next.start <= 1e-5 && next.end >= 1 - 1e-5;

      if (recViewportFixedRef.current) {
        recPinnedRangeRef.current = computePinnedSampleRange(ring.oldestSampleId, ring.length, next);
        recRollingSpanRef.current = null;
      } else if (isFull) {
        recRollingSpanRef.current = null;
        recPinnedRangeRef.current = null;
      } else if (next.end < 0.995 && liveRunningRef.current) {
        // User selected/panned to an earlier region while recording: auto-pin to FIXED
        recViewportFixedRef.current = true;
        setRecViewportFixed(true);
        recPinnedRangeRef.current = computePinnedSampleRange(ring.oldestSampleId, ring.length, next);
        recRollingSpanRef.current = null;
      } else {
        recRollingSpanRef.current = Math.max(16, Math.round((next.end - next.start) * (ring.length - 1)));
      }
    }, []);

  const handleResetRecZoom = useCallback(() => {
    recViewportFixedRef.current = false;
    setRecViewportFixed(false);
    recPinnedRangeRef.current = null;
    recRollingSpanRef.current = null;
    recZoomRef.current = { start: 0, end: 1 };
    setRecZoom({ start: 0, end: 1 });
  }, []);

  const handleClearRec = useCallback(() => {
    setLiveRunning(false);
    recRingRef.current.clear();
    setRecWave(null);
    setRecHistory([]);
    recDropsRef.current = 0;
    setRecTotalDrops(0);
    setRecGapEvents(0);
    recTrendAggRef.current.reset();
    recViewportFixedRef.current = false;
    setRecViewportFixed(false);
    recPinnedRangeRef.current = null;
    recRollingSpanRef.current = null;
    recZoomRef.current = { start: 0, end: 1 };
    setRecZoom({ start: 0, end: 1 });
    addLog('SYS', 'info', 'REC_CLEAR', 'Cleared recording buffer (RAM freed)');
  }, [addLog]);

  const handleResetCaptureDefaults = useCallback(() => {
    setCaptureOpts({ ...DEFAULT_CAPTURE_OPTS });
    setGraphPrefs({
      showV: DEFAULT_WORKBENCH_PREFS.showV,
      showI: DEFAULT_WORKBENCH_PREFS.showI,
      showP: DEFAULT_WORKBENCH_PREFS.showP,
      trendIntervalMs: DEFAULT_WORKBENCH_PREFS.trendIntervalMs,
      trendCycleLock: DEFAULT_WORKBENCH_PREFS.trendCycleLock,
      recBudgetMb: DEFAULT_WORKBENCH_PREFS.recBudgetMb,
      recStopWhenFull: DEFAULT_WORKBENCH_PREFS.recStopWhenFull,
      recShowFft: DEFAULT_WORKBENCH_PREFS.recShowFft,
      recSyncOverview: DEFAULT_WORKBENCH_PREFS.recSyncOverview,
      fftLog: DEFAULT_WORKBENCH_PREFS.fftLog,
      fftScope: DEFAULT_WORKBENCH_PREFS.fftScope,
      absTimeAxis: DEFAULT_WORKBENCH_PREFS.absTimeAxis,
    });
    setAcCoupling(DEFAULT_WORKBENCH_PREFS.acCoupling);
    setAdcMillivolts(DEFAULT_WORKBENCH_PREFS.adcMillivolts);
    setYScaleMode(DEFAULT_WORKBENCH_PREFS.yScaleMode);
    addLog('SYS', 'info', 'DEFAULTS', 'Restored default recorder settings (80 kSPS · Auto OSR · 256 MB Ring)');
  }, [addLog]);

  const handleApplyPreset = useCallback(
    (preset: Partial<CaptureOptions>, opts?: { startLive?: boolean }) => {
      setCaptureOpts((prev) => {
        const rate = preset.rate_hz ?? prev.rate_hz;
        const next: CaptureOptions = {
          ...prev,
          ...preset,
          count: rate > 200000 ? Math.round(rate * 0.02) : Math.max(64, Math.min(8192, Math.round(rate * 0.04))),
        };
        addLog('SYS', 'info', 'PRESET', `Sample rate set to ${(next.rate_hz / 1000).toFixed(0)} kSPS`);
        return next;
      });
      if (opts?.startLive && transportRef.current) setLiveRunning(true);
    },
    [addLog],
  );

  const handleRefreshStatus = useCallback(() => {
    const t = transportRef.current;
    if (!t) return;
    void refreshDeviceState(t)
      .then(() => addLog('SYS', 'ok', 'STATUS', 'Refreshed device status & ADC registers'))
      .catch((e) => addLog('SYS', 'error', 'STATUS_ERR', e instanceof Error ? e.message : String(e)));
  }, [addLog, refreshDeviceState]);

  const handleSendRawConsole = useCallback(async (cmd: string) => {
    const t = transportRef.current;
    if (!t?.sendRaw) return;
    setConsoleLines((prev) => [...prev.slice(-199), `> ${cmd}`]);
    await t.sendRaw(cmd);
  }, []);

  const handleWifiUpdated = useCallback((w: WifiStatus) => {
    setStatus((prev) => (prev ? { ...prev, wifi: w } : prev));
    if (w.ip && w.ip !== '0.0.0.0') rememberHost(w.ip);
    if (w.mdns_name) rememberHost(w.mdns_name);
  }, [rememberHost]);

  const handleCalUpdated = useCallback((c: CalibrationData) => {
    setStatus((prev) => (prev ? { ...prev, calibration: c } : prev));
  }, []);

  const transportKind: TransportKind = transport ? transport.kind : 'disconnected';
  const transportLabel = transport ? transport.label : 'Disconnected';
  const themeKey = `${theme}-${highContrast ? 'hc' : 'std'}-${colorblind ? 'cb' : 'std'}`;
  const hasData = (recWave?.length ?? 0) > 0 || recHistory.length > 0;

  return (
    <div className="app-shell">
      <TopMenuBar
        transportKind={transportKind}
        transportLabel={transportLabel}
        liveRunning={liveRunning}
        recShowFft={graphPrefs.recShowFft}
        recSyncOverview={graphPrefs.recSyncOverview}
        acCoupling={acCoupling}
        adcMillivolts={adcMillivolts}
        filterEnabled={filterCfg.enabled}
        filterSummary={describeSoftFilter(filterCfg, dataset?.header.achievedRateHz || captureOpts.rate_hz || 80000)}
        theme={theme}
        highContrast={highContrast}
        colorblind={colorblind}
        dockCollapsed={dockCollapsed}
        hasData={hasData}
        onOpenModal={setActiveModal}
        onDisconnect={() => void disconnect(true)}
        onStartDemo={() => void startDemo()}
        onToggleLive={() => setLiveRunning((r) => !r)}
        onClearRec={handleClearRec}
        onApplyPreset={handleApplyPreset}
        onResetCaptureDefaults={handleResetCaptureDefaults}
        onExportCsv={handleOpenExport}
        onToggleShowFft={() => patchGraphPrefs({ recShowFft: !graphPrefs.recShowFft })}
        onToggleSyncOverview={() => patchGraphPrefs({ recSyncOverview: !graphPrefs.recSyncOverview })}
        onToggleAc={() => setAcCoupling((v) => !v)}
        onToggleAdcMv={() => setAdcMillivolts((v) => !v)}
        onToggleFilter={toggleFilter}
        onSetTheme={setTheme}
        onToggleHighContrast={() => setHighContrast((v) => !v)}
        onToggleColorblind={() => setColorblind((v) => !v)}
        onToggleDock={() => setDockCollapsed((v) => !v)}
        onRefreshStatus={handleRefreshStatus}
      />

      <TelemetryStrip
        transportKind={transportKind}
        status={status}
        adcRegs={adcRegs}
        dataset={displayDataset}
        mainsFreq={mainsFreq}
        liveRunning={liveRunning}
        streamGapless={streamGapless}
        streamTotalDrops={recTotalDrops}
        streamGapEvents={recGapEvents}
        adcMillivolts={adcMillivolts}
        onOpenConnect={() => setActiveModal('connect')}
        onOpenWifi={() => setActiveModal('wifi')}
      />

      <main className="workspace">
        <WaveformGraph
          dataset={displayDataset}
          recHistory={recHistory}
          recWave={recWave}
          recTotalDrops={recTotalDrops}
          recGapEvents={recGapEvents}
          recZoom={recZoom}
          onChangeRecZoom={handleChangeRecZoom}
          onResetRecZoom={handleResetRecZoom}
          recViewportFixed={recViewportFixed}
          onSetRecViewportFixed={handleSetRecViewportFixed}
          onClearRec={handleClearRec}
          filterCfg={filterCfg}
          graphPrefs={graphPrefs}
          onPatchGraphPrefs={patchGraphPrefs}
          yScaleMode={yScaleMode}
          manualY={manualY}
          connected={transport !== null}
          liveRunning={liveRunning}
          acCoupling={acCoupling}
          adcMillivolts={adcMillivolts}
          themeKey={themeKey}
          onSetYScaleMode={handleSetYScaleMode}
          onUpdateManualY={setManualY}
          onOpenAxisModal={() => setActiveModal('axis')}
          onToggleLive={() => setLiveRunning((r) => !r)}
          onToggleAc={() => setAcCoupling((v) => !v)}
          onToggleAdcMv={() => setAdcMillivolts((v) => !v)}
          onToggleFilter={toggleFilter}
          onOpenFilter={() => setActiveModal('filter')}
          onExportCsv={handleOpenExport}
          onOpenConnect={() => setActiveModal('connect')}
          onStartDemo={() => void startDemo()}
        />

        <BottomDock
          collapsed={dockCollapsed}
          onToggleCollapse={() => setDockCollapsed((v) => !v)}
          logs={logs}
          onClearLogs={() => setLogs([])}
          recWave={recWave}
          recZoom={recZoom}
          filterCfg={filterCfg}
          adcMillivolts={adcMillivolts}
          liveRunning={liveRunning}
          captureOpts={captureOpts}
          onChangeCaptureOpts={setCaptureOpts}
          onResetCaptureDefaults={handleResetCaptureDefaults}
          transportKind={transportKind}
          status={status}
          adcRegs={adcRegs}
          consoleLines={consoleLines}
          onSendRawConsole={transport?.sendRaw ? handleSendRawConsole : undefined}
          onRefreshStatus={handleRefreshStatus}
          onOpenWifi={() => setActiveModal('wifi')}
          onOpenAdc={() => setActiveModal('adc')}
          onOpenCal={() => setActiveModal('cal')}
        />
      </main>

      <Modals
        activeModal={activeModal}
        onClose={() => {
          setActiveModal('none');
          setConnectModalPrefill(null);
        }}
        initialConnectHost={connectModalPrefill?.host ?? null}
        initialConnectError={connectModalPrefill?.error ?? null}
        transport={transport}
        transportKind={transportKind}
        status={status}
        adcRegs={adcRegs}
        rawDataset={dataset}
        filteredDataset={displayDataset}
        filterCfg={filterCfg}
        onChangeFilterCfg={setFilterCfg}
        yScaleMode={yScaleMode}
        manualY={manualY}
        adcMillivolts={adcMillivolts}
        exportData={exportDataBundle}
        onChangeYScaleMode={(m) => handleSetYScaleMode(m)}
        onChangeManualY={setManualY}
        recentHosts={recentHosts}
        autoReconnect={autoReconnect}
        onChangeAutoReconnect={setAutoReconnect}
        onConnectUsb={connectUsb}
        onConnectNetwork={connectNetwork}
        onStartDemo={startDemo}
        onDisconnect={() => disconnect(true)}
        onStatusUpdated={setStatus}
        onWifiUpdated={handleWifiUpdated}
        onAdcUpdated={setAdcRegs}
        onCalUpdated={handleCalUpdated}
        onLog={addLog}
      />
    </div>
  );
};

export default App;
