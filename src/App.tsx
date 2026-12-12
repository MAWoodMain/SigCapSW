import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BottomDock } from './components/BottomDock';
import { Modals } from './components/Modals';
import { TelemetryStrip } from './components/TelemetryStrip';
import { GraphViewMode, ModalId, TopMenuBar } from './components/TopMenuBar';
import { WaveformGraph } from './components/WaveformGraph';
import { DEFAULT_MANUAL_Y, ManualYBounds, YScaleMode } from './lib/axis';
import { datasetToCsv, rollHistoryToCsv } from './lib/binary';
import {
  applySoftFilter,
  describeSoftFilter,
  detectNominalGridHz,
  estimateMainsFrequency,
  MainsFreqTracker,
} from './lib/dsp';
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
  RollWaveBuffer,
  SoftFilterConfig,
  TransportKind,
  WifiStatus,
} from './lib/types';

const ROLL_MAX_AGE_MS = 5.5 * 60 * 1000;
const ROLL_MAX_POINTS = 4000;
const ROLL_WAVE_CAP = 16384;

function appendRollWave(prev: RollWaveBuffer | null, ds: CaptureDataset): RollWaveBuffer {
  const fs = ds.header.achievedRateHz || ds.header.requestedRateHz || 80000;
  const nNew = ds.vVolts.length;
  // Reset tape if sample rate changed significantly (>20%)
  const sameRate = prev && Math.abs(prev.sampleRateHz - fs) / Math.max(1, fs) < 0.2;
  const oldLen = sameRate && prev ? prev.length : 0;
  const total = Math.min(ROLL_WAVE_CAP, oldLen + nNew);
  const keepOld = Math.max(0, total - nNew);
  const oldStart = oldLen - keepOld;
  const newStart = Math.max(0, nNew - total);
  const takeNew = total - keepOld;

  const vVolts = new Float64Array(total);
  const iAmps = new Float64Array(total);
  const vAdcMv = new Float64Array(total);
  const iAdcMv = new Float64Array(total);
  const gapOffsets: number[] = [];

  if (sameRate && prev && keepOld > 0) {
    vVolts.set(prev.vVolts.subarray(oldStart, oldLen), 0);
    iAmps.set(prev.iAmps.subarray(oldStart, oldLen), 0);
    vAdcMv.set(prev.vAdcMv.subarray(oldStart, oldLen), 0);
    iAdcMv.set(prev.iAdcMv.subarray(oldStart, oldLen), 0);
    for (const g of prev.gapOffsets) {
      const shifted = g - oldStart;
      if (shifted >= 0 && shifted < keepOld) gapOffsets.push(shifted);
    }
  }
  if (ds.header.droppedSamples > 0) {
    gapOffsets.push(keepOld);
  }
  vVolts.set(ds.vVolts.subarray(newStart, newStart + takeNew), keepOld);
  iAmps.set(ds.iAmps.subarray(newStart, newStart + takeNew), keepOld);
  vAdcMv.set(ds.vAdcMv.subarray(newStart, newStart + takeNew), keepOld);
  iAdcMv.set(ds.iAdcMv.subarray(newStart, newStart + takeNew), keepOld);

  return { vVolts, iAmps, vAdcMv, iAdcMv, length: total, sampleRateHz: fs, gapOffsets };
}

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
  const [transport, setTransport] = useState<SigCapTransport | null>(null);
  const transportRef = useRef<SigCapTransport | null>(null);

  const [status, setStatus] = useState<DeviceStatus | null>(null);
  const [adcRegs, setAdcRegs] = useState<AdcRegsResponse | null>(null);
  const [dataset, setDataset] = useState<CaptureDataset | null>(null);
  const [rollHistory, setRollHistory] = useState<RollPoint[]>([]);
  const [rollWave, setRollWave] = useState<RollWaveBuffer | null>(null);
  const [rollHz, setRollHz] = useState<number>(0);
  const [streamGapless, setStreamGapless] = useState<boolean>(false);
  const [streamFallback, setStreamFallback] = useState<boolean>(false);
  const [streamTotalDrops, setStreamTotalDrops] = useState<number>(0);
  const [streamGapEvents, setStreamGapEvents] = useState<number>(0);
  const [mainsFreq, setMainsFreq] = useState<MainsFreqSnapshot | null>(null);
  const mainsFreqTrackerRef = useRef<MainsFreqTracker>(new MainsFreqTracker(1.0));
  const streamDropsRef = useRef<number>(0);
  const recentPktTimesRef = useRef<number[]>([]);
  const lastCapLogMsRef = useRef<number>(0);

  const [captureOpts, setCaptureOpts] = useState<CaptureOptions>({
    count: 4096,
    rate_hz: 80000,
    mode: 'll',
    sclk_hz: 26666667,
    osr: 0,
  });
  const captureOptsRef = useRef(captureOpts);
  captureOptsRef.current = captureOpts;

  const [liveRunning, setLiveRunning] = useState(false);
  const [liveIntervalMs, setLiveIntervalMs] = useState(500);
  const liveIntervalRef = useRef(liveIntervalMs);
  liveIntervalRef.current = liveIntervalMs;
  const [busyCapture, setBusyCapture] = useState(false);
  const capturingRef = useRef(false);

  const [graphView, setGraphView] = useState<GraphViewMode>('split');
  const [acCoupling, setAcCoupling] = useState(false);
  const [adcMillivolts, setAdcMillivolts] = useState(false);
  const [yScaleModeWave, setYScaleModeWave] = useState<YScaleMode>('sym');
  const [yScaleModeRoll, setYScaleModeRoll] = useState<YScaleMode>('zero');
  const [manualY, setManualY] = useState<ManualYBounds>({ ...DEFAULT_MANUAL_Y });
  const [filterCfg, setFilterCfg] = useState<SoftFilterConfig>(loadFilterCfg);
  const filterCfgRef = useRef(filterCfg);
  filterCfgRef.current = filterCfg;
  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [activeModal, setActiveModal] = useState<ModalId>('none');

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

  // Derived filtered dataset (raw `dataset` stays untouched so toggling FLT works live on frozen captures)
  const displayDataset = useMemo(
    () => (dataset ? applySoftFilter(dataset, filterCfg) : null),
    [dataset, filterCfg],
  );

  // Sync theme attributes to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.dataset.theme = theme;
    root.dataset.contrast = highContrast ? 'high' : 'normal';
    root.dataset.colorblind = colorblind ? 'true' : 'false';
    try {
      localStorage.setItem(LS_THEME, theme);
      localStorage.setItem(LS_CONTRAST, highContrast ? '1' : '0');
      localStorage.setItem(LS_COLORBLIND, colorblind ? '1' : '0');
    } catch {
      // ignore
    }
  }, [theme, highContrast, colorblind]);

  const transportKind: TransportKind = transport?.kind ?? 'disconnected';
  const transportLabel = transport?.label ?? 'Disconnected';

  const rememberHost = useCallback((host: string) => {
    const cleaned = host.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    setRecentHosts((prev) => {
      const next = [cleaned, ...prev.filter((h) => h !== cleaned)].slice(0, 6);
      try {
        localStorage.setItem(LS_HOSTS, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const disconnect = useCallback(async () => {
    setLiveRunning(false);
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
    setRollHistory([]);
    setRollWave(null);
    setRollHz(0);
    setStreamGapless(false);
    setStreamFallback(false);
    setStreamTotalDrops(0);
    setStreamGapEvents(0);
    setMainsFreq(null);
    mainsFreqTrackerRef.current.reset(true);
    streamDropsRef.current = 0;
    recentPktTimesRef.current = [];
  }, [addLog]);

  const refreshDeviceState = useCallback(
    async (t: SigCapTransport) => {
      const [s, regs] = await Promise.all([t.getStatus(), t.getAdcRegs()]);
      setStatus(s);
      setAdcRegs(regs);
      return { s, regs };
    },
    [],
  );

  const ingestCapturedDataset = useCallback(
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

      const now = ds.timestampMs || Date.now();
      const pt: RollPoint = {
        tMs: now,
        vRms: ds.metrics.vRms,
        iRms: ds.metrics.iRms,
        realPowerW: ds.metrics.realPowerW,
        apparentPowerVa: ds.metrics.apparentPowerVa,
        powerFactor: ds.metrics.powerFactor,
        vAdcMeanMv: ds.metrics.vAdcMeanMv,
        iAdcMeanMv: ds.metrics.iAdcMeanMv,
        vAdcNoiseUv: ds.metrics.vAdcNoiseUv,
        iAdcNoiseUv: ds.metrics.iAdcNoiseUv,
        estFreqHz: freqSnap.freqHz ?? ds.metrics.estFreqHz,
        transferMs: ds.transferMs,
        droppedSamples: dropped,
      };
      setRollHistory((prev) => {
        const cutoff = now - ROLL_MAX_AGE_MS;
        let drop = 0;
        while (drop < prev.length && prev[drop].tMs < cutoff) drop++;
        const base = drop > 0 ? prev.slice(drop) : prev;
        const next = [...base, pt];
        return next.length > ROLL_MAX_POINTS ? next.slice(next.length - ROLL_MAX_POINTS) : next;
      });
      setRollWave((prev) => appendRollWave(prev, ds));

      if (dropped > 0) {
        streamDropsRef.current += dropped;
        setStreamTotalDrops(streamDropsRef.current);
        setStreamGapEvents((e) => e + 1);
      }

      const times = recentPktTimesRef.current;
      times.push(now);
      const rateCutoff = now - 3000;
      while (times.length > 0 && times[0] < rateCutoff) times.shift();
      if (times.length >= 2) {
        const spanS = (times[times.length - 1] - times[0]) / 1000;
        setRollHz(spanS > 0.05 ? (times.length - 1) / spanS : 0);
      }

      const src: LogEntry['source'] =
        tKind === 'usb' ? 'USB' : tKind === 'network' ? 'NET' : 'DEMO';
      if (dropped > 0) {
        addLog(
          src,
          'error',
          'GAP_WARN',
          `GAP DETECTED in #${ds.id}: +${dropped.toLocaleString()} dropped sample(s) @ ${(ds.header.achievedRateHz / 1000).toFixed(1)} kSPS (total ${streamDropsRef.current.toLocaleString()})`,
        );
      } else {
        const fastMode = isContinuous || liveIntervalRef.current < 150;
        if (!fastMode || !ds.crcVerified || now - lastCapLogMsRef.current >= 1000) {
          lastCapLogMsRef.current = now;
          addLog(
            src,
            ds.crcVerified ? 'ok' : 'warn',
            isContinuous ? 'STREAM' : 'CAPTURE',
            `#${ds.id} · ${ds.header.sampleCount} pts @ ${(ds.header.achievedRateHz / 1000).toFixed(1)} kSPS · ` +
              `${ds.metrics.vRms.toFixed(1)} Vrms / ${ds.metrics.iRms.toFixed(2)} Arms / ${ds.metrics.realPowerW.toFixed(1)} W (${ds.transferMs.toFixed(0)} ms)`,
          );
        }
      }
    },
    [addLog],
  );

  const triggerSingleCapture = useCallback(
    async (overrideTransport?: SigCapTransport, overrideOpts?: CaptureOptions) => {
      const t = overrideTransport ?? transportRef.current;
      if (!t || capturingRef.current) return;
      capturingRef.current = true;
      setBusyCapture(true);
      try {
        const opts = overrideOpts ?? captureOptsRef.current;
        const rawDs = await t.capture(opts);
        ingestCapturedDataset(rawDs, t.kind, false);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        addLog('CAP', 'error', 'CAP_ERR', msg);
        setLiveRunning(false);
      } finally {
        capturingRef.current = false;
        setBusyCapture(false);
      }
    },
    [addLog, ingestCapturedDataset],
  );

  const connectUsb = useCallback(
    async (allPorts: boolean) => {
      await disconnect();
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
      const { s } = await refreshDeviceState(t);
      addLog('USB', 'ok', 'CONNECTED', `${t.label} · ${s.board} ${s.rev} v${s.fw_version} (${s.power_source})`);
      // Over USB base64, default to a brisk 2048-pair capture for snappy live sweeps
      setCaptureOpts((prev) => ({ ...prev, count: Math.min(prev.count, 2048) }));
    },
    [addLog, disconnect, refreshDeviceState],
  );

  const connectNetwork = useCallback(
    async (host: string) => {
      await disconnect();
      const t = await HttpNetworkTransport.connect(host);
      transportRef.current = t;
      setTransport(t);
      rememberHost(host);
      const { s } = await refreshDeviceState(t);
      addLog('NET', 'ok', 'CONNECTED', `${t.label} · ${s.board} ${s.rev} v${s.fw_version} (${s.wifi.ip || host})`);
    },
    [addLog, disconnect, refreshDeviceState, rememberHost],
  );

  const startDemo = useCallback(async () => {
    await disconnect();
    const t = new DemoTransport();
    transportRef.current = t;
    setTransport(t);
    const { s } = await refreshDeviceState(t);
    addLog('DEMO', 'ok', 'CONNECTED', `Demo bench mode active (${s.board} ${s.rev} v${s.fw_version})`);
    const demoOpts: CaptureOptions = { count: 8192, rate_hz: 200000, mode: 'll', sclk_hz: 20000000 };
    setCaptureOpts(demoOpts);
    await triggerSingleCapture(t, demoOpts);
    setLiveRunning(true);
  }, [addLog, disconnect, refreshDeviceState, triggerSingleCapture]);

  // Live acquisition loop: uses true gapless continuous stream in ROLL mode (SigCapFW v0.4.0+),
  // automatically pausing while device modals are open and falling back to burst polling on older FW.
  const deviceModalOpen =
    activeModal === 'wifi' || activeModal === 'adc' || activeModal === 'cal' || activeModal === 'diag';

  useEffect(() => {
    if (!liveRunning || !transport) {
      setStreamGapless(false);
      return;
    }

    const useContinuous =
      graphView === 'roll' &&
      !streamFallback &&
      !deviceModalOpen &&
      typeof transport.streamContinuous === 'function';

    if (useContinuous && transport.streamContinuous) {
      const ac = new AbortController();
      const rawRate = captureOpts.rate_hz || 80000;
      const rateHz = Math.max(500, Math.min(160000, rawRate));
      // Target 40 ms chunks (= exact 2 full 50 Hz cycles, 25 chk/s up to 100 kSPS)
      const chunk = Math.max(64, Math.min(4096, Math.round(rateHz * 0.04)));

      streamDropsRef.current = 0;
      mainsFreqTrackerRef.current.reset(true);
      setStreamTotalDrops(0);
      setStreamGapEvents(0);
      setStreamGapless(true);
      void transport
        .streamContinuous(
          { rate_hz: rateHz, chunk, sclk_hz: 26666667, osr: captureOpts.osr ?? 0 },
          (chunkDs) => {
            ingestCapturedDataset(chunkDs, transport.kind, true);
          },
          ac.signal,
        )
        .catch((err) => {
          if (ac.signal.aborted) return;
          if (err instanceof ContinuousStreamUnsupportedError) {
            setStreamGapless(false);
            setStreamFallback(true);
            addLog('SYS', 'info', 'STREAM_FALLBACK', 'Firmware lacks /api/stream/continuous; using burst rolling mode');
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

    let cancelled = false;
    let timer: number | undefined;

    const tick = async () => {
      if (cancelled) return;
      await triggerSingleCapture();
      if (!cancelled) {
        const delay = liveIntervalMs <= 0 ? 0 : Math.max(16, liveIntervalMs);
        timer = window.setTimeout(tick, delay);
      }
    };

    timer = window.setTimeout(tick, liveIntervalMs <= 0 ? 0 : 40);
    return () => {
      cancelled = true;
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [
    liveRunning,
    liveIntervalMs,
    transport,
    graphView,
    streamFallback,
    deviceModalOpen,
    captureOpts.rate_hz,
    captureOpts.sclk_hz,
    captureOpts.osr,
    ingestCapturedDataset,
    triggerSingleCapture,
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
      } else if (e.key.toLowerCase() === 's' && !e.ctrlKey && !e.metaKey) {
        if (transportRef.current) {
          e.preventDefault();
          void triggerSingleCapture();
        }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [activeModal, triggerSingleCapture]);

  const handleExportCsv = useCallback(() => {
    if (graphView === 'roll' && rollHistory.length > 0) {
      const csv = rollHistoryToCsv(rollHistory);
      const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sigcap_rolling_${Date.now()}.csv`;
      a.click();
      URL.revokeObjectURL(url);
      addLog('SYS', 'ok', 'EXPORT', `Exported rolling history CSV (${rollHistory.length} pts)`);
      return;
    }
    if (!displayDataset) return;
    const csv = datasetToCsv(displayDataset);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sigcap_capture_${displayDataset.id}${filterCfg.enabled ? '_filtered' : ''}.csv`;
    a.click();
    URL.revokeObjectURL(url);
    addLog('SYS', 'ok', 'EXPORT', `Exported sigcap_capture_${displayDataset.id}.csv (${displayDataset.header.sampleCount} rows)`);
  }, [addLog, displayDataset, filterCfg.enabled, graphView, rollHistory]);

  const handleSetGraphView = useCallback(
    (nextView: GraphViewMode) => {
      setGraphView(nextView);
      if (nextView === 'roll') {
        const cur = captureOptsRef.current;
        if (cur.rate_hz === 0 || cur.rate_hz > 160000) {
          setCaptureOpts({ count: 3200, rate_hz: 80000, mode: 'll', sclk_hz: 26666667 });
          setLiveIntervalMs(0);
          addLog('SYS', 'info', 'ROLL_STREAM', 'Switched to gapless continuous stream (80 kSPS, 40 ms chunks)');
        }
        if (transportRef.current) {
          setLiveRunning(true);
        }
      }
    },
    [addLog],
  );

  const handleClearRoll = useCallback(() => {
    setRollHistory([]);
    setRollWave(null);
    setRollHz(0);
    setStreamTotalDrops(0);
    setStreamGapEvents(0);
    mainsFreqTrackerRef.current.reset(true);
    streamDropsRef.current = 0;
    recentPktTimesRef.current = [];
  }, []);

  const handleApplyPreset = useCallback(
    (
      preset: Partial<CaptureOptions>,
      opts?: { liveIntervalMs?: number; viewMode?: GraphViewMode; startLive?: boolean },
    ) => {
      setCaptureOpts((prev) => {
        const next = { ...prev, ...preset };
        addLog(
          'SYS',
          'info',
          'PRESET',
          `Capture preset: ${next.count} pts @ ${next.rate_hz ? `${(next.rate_hz / 1000).toFixed(0)} kSPS` : 'MAX'} (${next.mode.toUpperCase()})`,
        );
        return next;
      });
      if (opts?.liveIntervalMs !== undefined) setLiveIntervalMs(opts.liveIntervalMs);
      if (opts?.viewMode) setGraphView(opts.viewMode);
      if (opts?.startLive && transportRef.current) setLiveRunning(true);
    },
    [addLog],
  );

  const handleRefreshStatus = useCallback(() => {
    const t = transportRef.current;
    if (!t) return;
    void refreshDeviceState(t)
      .then(() => addLog('SYS', 'info', 'REFRESH', 'Refreshed device status & ADC registers'))
      .catch((e) => addLog('SYS', 'error', 'REFRESH', e instanceof Error ? e.message : String(e)));
  }, [addLog, refreshDeviceState]);

  const handleSendRawConsole = useCallback(
    async (cmd: string) => {
      const t = transportRef.current;
      if (!t?.sendRaw) return;
      setConsoleLines((prev) => [...prev.slice(-199), `> ${cmd}`]);
      try {
        const out = await t.sendRaw(cmd);
        if (out && t.kind !== 'usb') {
          setConsoleLines((prev) => [...prev.slice(-199), out]);
        }
      } catch (e) {
        setConsoleLines((prev) => [...prev.slice(-199), `ERR: ${e instanceof Error ? e.message : String(e)}`]);
      }
    },
    [],
  );

  const handleWifiUpdated = useCallback((w: WifiStatus) => {
    setStatus((prev) => (prev ? { ...prev, wifi: w } : prev));
  }, []);

  const handleCalUpdated = useCallback((c: CalibrationData) => {
    setStatus((prev) => (prev ? { ...prev, calibration: c } : prev));
  }, []);

  const activeYScaleMode: YScaleMode = graphView === 'roll' ? yScaleModeRoll : yScaleModeWave;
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
      if (graphView === 'roll') setYScaleModeRoll(mode);
      else setYScaleModeWave(mode);
    },
    [graphView],
  );

  const activeFsHz = dataset
    ? dataset.header.achievedRateHz || dataset.header.requestedRateHz || 200000
    : captureOpts.rate_hz || 200000;
  const filterSummary = describeSoftFilter(filterCfg, activeFsHz);
  const toggleFilter = useCallback(() => {
    setFilterCfg((prev) => ({ ...prev, enabled: !prev.enabled }));
  }, []);

  const themeKey = `${theme}-${highContrast ? 'hc' : 'n'}-${colorblind ? 'cb' : 'std'}`;

  return (
    <div className="app-shell">
      <TopMenuBar
        transportKind={transportKind}
        transportLabel={transportLabel}
        liveRunning={liveRunning}
        graphView={graphView}
        acCoupling={acCoupling}
        adcMillivolts={adcMillivolts}
        filterEnabled={filterCfg.enabled}
        filterSummary={filterSummary}
        theme={theme}
        highContrast={highContrast}
        colorblind={colorblind}
        dockCollapsed={dockCollapsed}
        hasDataset={dataset !== null || rollHistory.length > 0}
        onOpenModal={setActiveModal}
        onDisconnect={() => void disconnect()}
        onStartDemo={() => void startDemo()}
        onToggleLive={() => setLiveRunning((r) => !r)}
        onSingleCapture={() => void triggerSingleCapture()}
        onApplyPreset={handleApplyPreset}
        onExportCsv={handleExportCsv}
        onSetGraphView={handleSetGraphView}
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
        streamTotalDrops={streamTotalDrops}
        streamGapEvents={streamGapEvents}
        adcMillivolts={adcMillivolts}
        onOpenConnect={() => setActiveModal('connect')}
        onOpenWifi={() => setActiveModal('wifi')}
      />

      <main className="workspace">
        <WaveformGraph
          dataset={displayDataset}
          rollHistory={rollHistory}
          rollWave={rollWave}
          rollHz={rollHz}
          streamGapless={streamGapless}
          streamTotalDrops={streamTotalDrops}
          streamGapEvents={streamGapEvents}
          filterCfg={filterCfg}
          yScaleMode={activeYScaleMode}
          manualY={manualY}
          connected={transport !== null}
          liveRunning={liveRunning}
          busy={busyCapture}
          viewMode={graphView}
          acCoupling={acCoupling}
          adcMillivolts={adcMillivolts}
          themeKey={themeKey}
          onSetViewMode={handleSetGraphView}
          onSetYScaleMode={handleSetYScaleMode}
          onUpdateManualY={setManualY}
          onOpenAxisModal={() => setActiveModal('axis')}
          onToggleLive={() => setLiveRunning((r) => !r)}
          onSingleCapture={() => void triggerSingleCapture()}
          onToggleAc={() => setAcCoupling((v) => !v)}
          onToggleAdcMv={() => setAdcMillivolts((v) => !v)}
          onToggleFilter={toggleFilter}
          onOpenFilter={() => setActiveModal('filter')}
          onExportCsv={handleExportCsv}
          onClearRoll={handleClearRoll}
          onOpenConnect={() => setActiveModal('connect')}
          onStartDemo={() => void startDemo()}
        />

        <BottomDock
          collapsed={dockCollapsed}
          onToggleCollapse={() => setDockCollapsed((v) => !v)}
          logs={logs}
          onClearLogs={() => setLogs([])}
          captureOpts={captureOpts}
          liveIntervalMs={liveIntervalMs}
          onChangeCaptureOpts={setCaptureOpts}
          onChangeLiveInterval={setLiveIntervalMs}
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
        onClose={() => setActiveModal('none')}
        transport={transport}
        transportKind={transportKind}
        status={status}
        adcRegs={adcRegs}
        rawDataset={dataset}
        filteredDataset={displayDataset}
        filterCfg={filterCfg}
        onChangeFilterCfg={setFilterCfg}
        yScaleMode={activeYScaleMode}
        manualY={manualY}
        adcMillivolts={adcMillivolts}
        onChangeYScaleMode={(m) => handleSetYScaleMode(m)}
        onChangeManualY={setManualY}
        recentHosts={recentHosts}
        onConnectUsb={connectUsb}
        onConnectNetwork={connectNetwork}
        onStartDemo={startDemo}
        onDisconnect={disconnect}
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
