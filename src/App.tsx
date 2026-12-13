import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { BottomDock } from './components/BottomDock';
import { Modals } from './components/Modals';
import { TelemetryStrip } from './components/TelemetryStrip';
import { GraphViewMode, ModalId, TopMenuBar } from './components/TopMenuBar';
import { GraphDisplayPrefs, WaveformGraph } from './components/WaveformGraph';
import { ManualYBounds, YScaleMode } from './lib/axis';
import {
  applySoftFilter,
  describeSoftFilter,
  detectNominalGridHz,
  estimateMainsFrequency,
  MainsFreqTracker,
} from './lib/dsp';
import { ExportDataBundle } from './lib/export';
import {
  calcRollWaveBudgetMb,
  clampRollWaveWindowMs,
  computePinnedSampleRange,
  RecPinnedSampleRange,
  RollWaveMaxSec,
  RollWaveRing,
  RollWaveSnapshot,
  zoomFromPinnedRange,
  zoomFromRollingSpan,
} from './lib/rollRing';
import { formatDurationSec } from './lib/stats';
import { rebuildTrendFromRing, TrendAggregator } from './lib/trend';
import {
  DEFAULT_CAPTURE_OPTS,
  DEFAULT_LIVE_INTERVAL_MS,
  DEFAULT_WORKBENCH_PREFS,
  loadPrefs,
  savePrefs,
} from './lib/storage';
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

const ROLL_MAX_AGE_MS = 5.5 * 60 * 1000;
const ROLL_MAX_POINTS = 18000;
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
  const [rollHistory, setRollHistory] = useState<RollPoint[]>([]);
  const rollWaveRingRef = useRef<RollWaveRing>(
    new RollWaveRing(
      calcRollWaveBudgetMb(initialPrefs.rollWaveMaxSec, initialPrefs.captureOpts.rate_hz),
    ),
  );
  const [rollWave, setRollWave] = useState<RollWaveSnapshot | null>(null);
  // Dedicated long-duration REC recorder (completely separate from lean ROLL scope mode)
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
  const [rollHz, setRollHz] = useState<number>(0);
  const [streamGapless, setStreamGapless] = useState<boolean>(false);
  const [streamFallback, setStreamFallback] = useState<boolean>(false);
  const [streamTotalDrops, setStreamTotalDrops] = useState<number>(0);
  const [streamGapEvents, setStreamGapEvents] = useState<number>(0);
  const [mainsFreq, setMainsFreq] = useState<MainsFreqSnapshot | null>(null);
  const mainsFreqTrackerRef = useRef<MainsFreqTracker>(new MainsFreqTracker(1.0));
  const trendAggRef = useRef<TrendAggregator>(new TrendAggregator());
  const streamDropsRef = useRef<number>(0);
  const recentPktTimesRef = useRef<number[]>([]);
  const lastCapLogMsRef = useRef<number>(0);

  const [captureOpts, setCaptureOpts] = useState<CaptureOptions>(() => ({ ...initialPrefs.captureOpts }));
  const captureOptsRef = useRef(captureOpts);
  captureOptsRef.current = captureOpts;

  const [liveRunning, setLiveRunning] = useState(false);
  const liveRunningRef = useRef(liveRunning);
  liveRunningRef.current = liveRunning;
  const [liveIntervalMs, setLiveIntervalMs] = useState(initialPrefs.liveIntervalMs);
  const liveIntervalRef = useRef(liveIntervalMs);
  liveIntervalRef.current = liveIntervalMs;
  const [busyCapture, setBusyCapture] = useState(false);
  const capturingRef = useRef(false);

  const [graphView, setGraphView] = useState<GraphViewMode>(initialPrefs.graphView);
  const graphViewRef = useRef(graphView);
  graphViewRef.current = graphView;
  const [graphPrefs, setGraphPrefs] = useState<GraphDisplayPrefs>(() => ({
    showV: initialPrefs.showV,
    showI: initialPrefs.showI,
    showP: initialPrefs.showP,
    rollShowP: initialPrefs.rollShowP,
    rollShowF: initialPrefs.rollShowF,
    rollShowFft: initialPrefs.rollShowFft,
    rollSubMode: initialPrefs.rollSubMode,
    rollWindowSec: initialPrefs.rollWindowSec,
    rollWaveWindowMs: initialPrefs.rollWaveWindowMs,
    rollWaveMaxSec: initialPrefs.rollWaveMaxSec,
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
  const graphPrefsRef = useRef(graphPrefs);
  graphPrefsRef.current = graphPrefs;
  const patchGraphPrefs = useCallback((patch: Partial<GraphDisplayPrefs>) => {
    setGraphPrefs((prev) => ({ ...prev, ...patch }));
  }, []);
  const [waveZoom, setWaveZoom] = useState<{ start: number; end: number }>({ start: 0, end: 1 });

  const trendCfgInitRef = useRef(false);
  useEffect(() => {
    trendAggRef.current.configure(graphPrefs.trendIntervalMs, graphPrefs.trendCycleLock);
    recTrendAggRef.current.configure(graphPrefs.trendIntervalMs, graphPrefs.trendCycleLock);

    if (!trendCfgInitRef.current) {
      trendCfgInitRef.current = true;
      return;
    }

    // Retroactively recalculate existing trend histories from the stored raw Uint16 slabs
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

    if (rollWaveRingRef.current.length >= 2) {
      const oldestRawMs = rollWaveRingRef.current.oldestTimeMs;
      const rebuiltRoll = rebuildTrendFromRing(
        rollWaveRingRef.current,
        graphPrefs.trendIntervalMs,
        graphPrefs.trendCycleLock,
        filterCfgRef.current,
        ROLL_MAX_POINTS,
      );
      setRollHistory((prev) => {
        const older = prev.filter((p) => p.tMs < oldestRawMs - 5);
        const merged = [...older, ...rebuiltRoll];
        return merged.length > ROLL_MAX_POINTS ? merged.slice(merged.length - ROLL_MAX_POINTS) : merged;
      });
    }
  }, [graphPrefs.trendIntervalMs, graphPrefs.trendCycleLock]);

  useEffect(() => {
    recRingRef.current.setStopWhenFull(graphPrefs.recStopWhenFull);
    const snap = recRingRef.current.setBudgetMb(graphPrefs.recBudgetMb);
    if (snap.length > 0) setRecWave(snap);
  }, [graphPrefs.recBudgetMb, graphPrefs.recStopWhenFull]);

  useEffect(() => {
    const effRate = rollWaveRingRef.current.sampleRateHz || captureOpts.rate_hz || 80000;
    const budgetMb = calcRollWaveBudgetMb(graphPrefs.rollWaveMaxSec, effRate);
    const snap = rollWaveRingRef.current.setBudgetMb(budgetMb);
    if (snap.length > 0) setRollWave(snap);
    const clampedWin = clampRollWaveWindowMs(
      graphPrefs.rollWaveWindowMs,
      graphPrefs.rollWaveMaxSec,
    );
    if (clampedWin !== graphPrefs.rollWaveWindowMs) {
      setGraphPrefs((prev) => ({ ...prev, rollWaveWindowMs: clampedWin }));
    }
  }, [graphPrefs.rollWaveMaxSec, graphPrefs.rollWaveWindowMs, captureOpts.rate_hz]);

  const [acCoupling, setAcCoupling] = useState(initialPrefs.acCoupling);
  const [adcMillivolts, setAdcMillivolts] = useState(initialPrefs.adcMillivolts);
  const [yScaleModeWave, setYScaleModeWave] = useState<YScaleMode>(initialPrefs.yScaleModeWave);
  const [yScaleModeRoll, setYScaleModeRoll] = useState<YScaleMode>(initialPrefs.yScaleModeRoll);
  const [manualY, setManualY] = useState<ManualYBounds>(() => ({ ...initialPrefs.manualY }));
  const [filterCfg, setFilterCfg] = useState<SoftFilterConfig>(loadFilterCfg);
  const filterCfgRef = useRef(filterCfg);
  filterCfgRef.current = filterCfg;
  const [dockCollapsed, setDockCollapsed] = useState(initialPrefs.dockCollapsed);
  const [autoReconnect, setAutoReconnect] = useState(initialPrefs.autoReconnect);
  const [lastNetworkHost, setLastNetworkHost] = useState<string | null>(initialPrefs.lastNetworkHost);
  const [wasConnectedNetwork, setWasConnectedNetwork] = useState(initialPrefs.wasConnectedNetwork);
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

  // Persist compact workbench preferences & auto-reconnect context across refreshes
  useEffect(() => {
    savePrefs({
      captureOpts,
      liveIntervalMs,
      graphView,
      rollSubMode: graphPrefs.rollSubMode,
      rollWindowSec: graphPrefs.rollWindowSec,
      rollWaveWindowMs: graphPrefs.rollWaveWindowMs,
      rollWaveMaxSec: graphPrefs.rollWaveMaxSec,
      trendIntervalMs: graphPrefs.trendIntervalMs,
      trendCycleLock: graphPrefs.trendCycleLock,
      recBudgetMb: graphPrefs.recBudgetMb,
      recStopWhenFull: graphPrefs.recStopWhenFull,
      recShowFft: graphPrefs.recShowFft,
      recSyncOverview: graphPrefs.recSyncOverview,
      rollShowFft: graphPrefs.rollShowFft,
      rollShowP: graphPrefs.rollShowP,
      rollShowF: graphPrefs.rollShowF,
      showV: graphPrefs.showV,
      showI: graphPrefs.showI,
      showP: graphPrefs.showP,
      fftLog: graphPrefs.fftLog,
      fftScope: graphPrefs.fftScope,
      absTimeAxis: graphPrefs.absTimeAxis,
      acCoupling,
      adcMillivolts,
      yScaleModeWave,
      yScaleModeRoll,
      manualY,
      dockCollapsed,
      autoReconnect,
      lastNetworkHost,
      wasConnectedNetwork,
    });
  }, [
    captureOpts,
    liveIntervalMs,
    graphView,
    graphPrefs,
    acCoupling,
    adcMillivolts,
    yScaleModeWave,
    yScaleModeRoll,
    manualY,
    dockCollapsed,
    autoReconnect,
    lastNetworkHost,
    wasConnectedNetwork,
  ]);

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

  const disconnect = useCallback(async (userInitiated = false) => {
    if (userInitiated) {
      setWasConnectedNetwork(false);
    }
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
    rollWaveRingRef.current.clear();
    setRollWave(null);
    setRollHz(0);
    setStreamGapless(false);
    setStreamFallback(false);
    setStreamTotalDrops(0);
    setStreamGapEvents(0);
    setMainsFreq(null);
    mainsFreqTrackerRef.current.reset(true);
    trendAggRef.current.reset();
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
    (rawDs: CaptureDataset, tKind: TransportKind, isContinuous: boolean, target: 'scope' | 'rec' = 'scope') => {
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
      const src: LogEntry['source'] =
        tKind === 'usb' ? 'USB' : tKind === 'network' ? 'NET' : 'DEMO';

      if (target === 'rec') {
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
            `GAP in REC #${ds.id}: +${dropped.toLocaleString()} dropped sample(s) (total ${recDropsRef.current.toLocaleString()})`,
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

        const times = recentPktTimesRef.current;
        times.push(now);
        const rateCutoff = now - 3000;
        while (times.length > 0 && times[0] < rateCutoff) times.shift();
        if (times.length >= 2) {
          const spanS = (times[times.length - 1] - times[0]) / 1000;
          setRollHz(spanS > 0.05 ? (times.length - 1) / spanS : 0);
        }
        return;
      }

      const newPoints: RollPoint[] = isContinuous
        ? trendAggRef.current.pushChunk(
            ds,
            rawDs.vVolts,
            rawDs.metrics.vAcRms,
            freqSnap.freqHz ?? ds.metrics.estFreqHz,
          )
        : [
            {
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
              cycleLocked: false,
            },
          ];
      if (newPoints.length > 0) {
        const lastT = newPoints[newPoints.length - 1].tMs;
        setRollHistory((prev) => {
          const cutoff = lastT - ROLL_MAX_AGE_MS;
          let drop = 0;
          while (drop < prev.length && prev[drop].tMs < cutoff) drop++;
          const base = drop > 0 ? prev.slice(drop) : prev;
          const next = [...base, ...newPoints];
          return next.length > ROLL_MAX_POINTS ? next.slice(next.length - ROLL_MAX_POINTS) : next;
        });
      }
      // Store untouched RAW samples in RollWaveRing so FLT can be toggled/tweaked retroactively!
      const needRollMb = calcRollWaveBudgetMb(
        graphPrefsRef.current.rollWaveMaxSec,
        rawDs.header.achievedRateHz || captureOptsRef.current.rate_hz || 80000,
      );
      if (rollWaveRingRef.current.budgetBytes < needRollMb * 1048576) {
        rollWaveRingRef.current.setBudgetMb(needRollMb);
      }
      setRollWave(rollWaveRingRef.current.append(rawDs));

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
      await disconnect(true);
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
      await disconnect(false);
      const cleaned = host.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
      const t = await HttpNetworkTransport.connect(host);
      transportRef.current = t;
      setTransport(t);
      rememberHost(cleaned);
      setLastNetworkHost(cleaned);
      setWasConnectedNetwork(true);
      const { s } = await refreshDeviceState(t);
      addLog('NET', 'ok', 'CONNECTED', `${t.label} · ${s.board} ${s.rev} v${s.fw_version} (${s.wifi.ip || cleaned})`);
      if (graphViewRef.current === 'roll') {
        setLiveRunning(true);
      }
    },
    [addLog, disconnect, refreshDeviceState, rememberHost],
  );

  // Auto-reconnect to the last Network device on page load (USB requires a browser user gesture)
  const autoConnectTriedRef = useRef(false);
  useEffect(() => {
    if (autoConnectTriedRef.current) return;
    autoConnectTriedRef.current = true;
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
  }, [addLog, connectNetwork, initialPrefs]);

  const startDemo = useCallback(async () => {
    await disconnect(true);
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
      (graphView === 'roll' || graphView === 'rec') &&
      !streamFallback &&
      !deviceModalOpen &&
      typeof transport.streamContinuous === 'function';

    if (useContinuous && transport.streamContinuous) {
      const ac = new AbortController();
      const isRec = graphView === 'rec';
      const rawRate = captureOpts.rate_hz || 80000;
      const rateHz = Math.max(500, Math.min(160000, rawRate));
      // Target 40 ms chunks (= exact 2 full 50 Hz cycles, 25 chk/s up to 100 kSPS)
      const chunk = Math.max(64, Math.min(4096, Math.round(rateHz * 0.04)));

      mainsFreqTrackerRef.current.reset(true);
      if (isRec) {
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
      } else {
        streamDropsRef.current = 0;
        trendAggRef.current.reset();
        setStreamTotalDrops(0);
        setStreamGapEvents(0);
      }
      setStreamGapless(true);
      void transport
        .streamContinuous(
          { rate_hz: rateHz, chunk, sclk_hz: 26666667, osr: captureOpts.osr ?? 0 },
          (chunkDs) => {
            ingestCapturedDataset(chunkDs, transport.kind, true, isRec ? 'rec' : 'scope');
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

  const handleOpenExport = useCallback(() => {
    setActiveModal('export');
  }, []);

  const exportDataBundle = useMemo<ExportDataBundle>(
    () => ({
      rawDataset: dataset,
      rollWave,
      rollHistory,
      recWave,
      recHistory,
      waveZoom,
      recZoom,
      rollWaveWindowMs: graphPrefs.rollWaveWindowMs,
      rollWindowSec: graphPrefs.rollWindowSec,
      filterCfg,
    }),
    [
      dataset,
      rollWave,
      rollHistory,
      recWave,
      recHistory,
      waveZoom,
      recZoom,
      graphPrefs.rollWaveWindowMs,
      graphPrefs.rollWindowSec,
      filterCfg,
    ],
  );

  const handleSetGraphView = useCallback(
    (nextView: GraphViewMode) => {
      const prevView = graphViewRef.current;
      setGraphView(nextView);
      if (nextView === 'rec' || prevView === 'rec') {
        // Entering or leaving REC pauses streaming so you explicitly hit ● REC to record
        // and never lose an existing recording or accidentally fill RAM.
        setLiveRunning(false);
        if (nextView === 'rec') {
          const cur = captureOptsRef.current;
          if (cur.rate_hz === 0 || cur.rate_hz > 160000) {
            setCaptureOpts({ count: 3200, rate_hz: 80000, mode: 'll', sclk_hz: 26666667, osr: cur.osr ?? 0 });
          }
        }
        return;
      }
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
        // User selected/panned to an earlier region while recording: auto-pin to FIXED so it doesn't drift away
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

  const handleChangeRollWaveMaxSec = useCallback((maxSec: RollWaveMaxSec) => {
    setGraphPrefs((prev) => ({
      ...prev,
      rollWaveMaxSec: maxSec,
      rollWaveWindowMs: clampRollWaveWindowMs(prev.rollWaveWindowMs, maxSec),
    }));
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
    addLog('SYS', 'info', 'REC_CLEAR', 'Cleared long-duration recording buffer (RAM freed)');
  }, [addLog]);

  const handleClearRoll = useCallback(() => {
    setRollHistory([]);
    rollWaveRingRef.current.clear();
    setRollWave(null);
    setRollHz(0);
    setStreamTotalDrops(0);
    setStreamGapEvents(0);
    mainsFreqTrackerRef.current.reset(true);
    trendAggRef.current.reset();
    streamDropsRef.current = 0;
    recentPktTimesRef.current = [];
  }, []);

  const handleResetCaptureDefaults = useCallback(() => {
    setCaptureOpts({ ...DEFAULT_CAPTURE_OPTS });
    setLiveIntervalMs(DEFAULT_LIVE_INTERVAL_MS);
    setGraphView(DEFAULT_WORKBENCH_PREFS.graphView);
    setGraphPrefs({
      showV: DEFAULT_WORKBENCH_PREFS.showV,
      showI: DEFAULT_WORKBENCH_PREFS.showI,
      showP: DEFAULT_WORKBENCH_PREFS.showP,
      rollShowP: DEFAULT_WORKBENCH_PREFS.rollShowP,
      rollShowF: DEFAULT_WORKBENCH_PREFS.rollShowF,
      rollShowFft: DEFAULT_WORKBENCH_PREFS.rollShowFft,
      rollSubMode: DEFAULT_WORKBENCH_PREFS.rollSubMode,
      rollWindowSec: DEFAULT_WORKBENCH_PREFS.rollWindowSec,
      rollWaveWindowMs: DEFAULT_WORKBENCH_PREFS.rollWaveWindowMs,
      rollWaveMaxSec: DEFAULT_WORKBENCH_PREFS.rollWaveMaxSec,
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
    setYScaleModeWave(DEFAULT_WORKBENCH_PREFS.yScaleModeWave);
    setYScaleModeRoll(DEFAULT_WORKBENCH_PREFS.yScaleModeRoll);
    addLog('SYS', 'info', 'DEFAULTS', 'Restored default capture & rolling view settings (80 kSPS · 2× Auto OSR · ROLL WAVE + FFT)');
  }, [addLog]);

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
        hasDataset={dataset !== null || rollHistory.length > 0 || recHistory.length > 0}
        onOpenModal={setActiveModal}
        onDisconnect={() => void disconnect(true)}
        onStartDemo={() => void startDemo()}
        onToggleLive={() => setLiveRunning((r) => !r)}
        onSingleCapture={() => void triggerSingleCapture()}
        onApplyPreset={handleApplyPreset}
        onResetCaptureDefaults={handleResetCaptureDefaults}
        onExportCsv={handleOpenExport}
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
          rollHz={rollHz}
          streamGapless={streamGapless}
          streamTotalDrops={streamTotalDrops}
          streamGapEvents={streamGapEvents}
          filterCfg={filterCfg}
          graphPrefs={graphPrefs}
          onPatchGraphPrefs={patchGraphPrefs}
          waveZoom={waveZoom}
          onChangeWaveZoom={setWaveZoom}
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
          onExportCsv={handleOpenExport}
          onClearRoll={handleClearRoll}
          onOpenConnect={() => setActiveModal('connect')}
          onStartDemo={() => void startDemo()}
        />

        <BottomDock
          collapsed={dockCollapsed}
          onToggleCollapse={() => setDockCollapsed((v) => !v)}
          logs={logs}
          onClearLogs={() => setLogs([])}
          dataset={displayDataset}
          rollWave={rollWave}
          rollHistory={rollHistory}
          recWave={recWave}
          recZoom={recZoom}
          viewMode={graphView}
          rollSubMode={graphPrefs.rollSubMode}
          rollWindowSec={graphPrefs.rollWindowSec}
          rollWaveWindowMs={graphPrefs.rollWaveWindowMs}
          rollWaveMaxSec={graphPrefs.rollWaveMaxSec}
          onChangeRollWaveMaxSec={handleChangeRollWaveMaxSec}
          waveZoom={waveZoom}
          filterCfg={filterCfg}
          adcMillivolts={adcMillivolts}
          liveRunning={liveRunning}
          captureOpts={captureOpts}
          liveIntervalMs={liveIntervalMs}
          onChangeCaptureOpts={setCaptureOpts}
          onChangeLiveInterval={setLiveIntervalMs}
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
        graphView={graphView}
        rollSubMode={graphPrefs.rollSubMode}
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
